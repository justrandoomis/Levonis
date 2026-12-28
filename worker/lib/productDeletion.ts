import { isSafeMediaKey } from './mediaStorage';
import { deleteMediaObject, isAnonymousPublicMediaKey, isRewritableMediaKey, REWRITABLE_EDGE_GENERATION } from './mediaStorage';
import { deleteVariantsIn, variantEdgeUrl } from './variantKeys';
import { IMAGE_VARIANT_WIDTHS } from '../../packages/contracts/src/imageSizing';
import { membershipDiscountAtLineSql, UNLINKED_MEMBERSHIP_PRODUCTS } from './orderMembership';
import { DELETED_PRODUCT_FINANCE_SCOPE_ACTION } from './financeDeletedProductScope';
import { notCareCouponSql } from './carePartGrants';

/**
 * DELETING A PRODUCT, AND LEAVING NOTHING BEHIND.
 *
 * THE DEFECT. The admin delete ran two statements — `DELETE FROM
 * product_catalogs` and `DELETE FROM products` — and left every other table to
 * `ON DELETE CASCADE`. Reading the real schema shows why that was never going
 * to be enough:
 *
 *   - `reviews.product_id` and both `mystery_allocations` product columns are
 *     declared NO ACTION: the row survives, pointing at an id that is gone.
 *   - `order_items`, `order_item_units`, `warranty_receipts`, `price_history`,
 *     `community_complaints`, and every `color_id` outside the product tables,
 *     carry NO FOREIGN KEY AT ALL.
 *   - Nothing in the Worker sets `PRAGMA foreign_keys`, so even the cascades
 *     that ARE declared are a promise the runtime never confirms.
 *   - And a product named by any past order was never deleted at all: it was
 *     flipped to `status = 'hidden'`, leaving the row and all its children in
 *     place. That is what makes re-importing the same product, or reusing its
 *     slug, collide with data the owner believed was gone.
 *
 * THE SHAPE OF THE FIX. Every table that can name a product is listed here,
 * exactly once, in one of three registries:
 *
 *   OWNED     — the row has no meaning without the product. Deleted.
 *   HISTORY   — the row is a record of something that HAPPENED. Kept; its link
 *               to the product is nulled, because the row already carries its
 *               own snapshot of what it needs.
 *   BLOCKING  — another live object depends on this product. The delete is
 *               refused, with a reason naming what to detach first.
 *
 * `tests/productDeletionRegistry.test.ts` walks the LIVE schema and fails if a
 * product-referencing table appears in none of the three. That test is the
 * actual guarantee: the next migration to add such a table cannot quietly
 * reintroduce a leak, because the suite will name it.
 *
 * Deletion is EXPLICIT rather than cascade-driven. That is what makes it
 * work regardless of the runtime's foreign-key setting, and it is the only way
 * to report `rows_deleted_by_table`, which the owner asked for and which is the
 * only honest proof that the delete did what it says.
 */

/** A table whose rows exist only to describe this product. */
export interface OwnedTable {
  table: string;
  /** The column naming the product, or a subquery joining to it. */
  by: { column: 'product_id' } | { sql: string };
}

/**
 * EVERY TABLE DELETED WITH THE PRODUCT, in dependency order (children before
 * parents) so the sequence is valid whether or not foreign keys are enforced.
 */
export const OWNED_TABLES: OwnedTable[] = [
  // ---- the pricing engine's state, FIRST (0181) ----------------------------
  // An engine-priced product's option, fulfilment and transport rows are
  // locked (ENGINE_MANAGED) and its inputs and rules guarded
  // (PRICING_PREVIEW_REQUIRED) while `product_pricing_state.mode = 'engine'`
  // and the product row exists. Deleting the state row first turns every one
  // of those triggers off for the rest of THIS batch, so a deletion goes
  // through exactly as for a manual product. Nothing else ever deletes it.
  { table: 'product_pricing_state', by: { column: 'product_id' } },
  { table: 'pricing_received_recovery', by: { column: 'product_id' } },
  // ---- the relational product model -------------------------------------
  // Link rows first: they name a group, an option value AND a colour.
  {
    table: 'product_color_option_links',
    by: { sql: 'color_id IN (SELECT id FROM product_colors WHERE product_id = ?1)' },
  },
  // A bundle owns its selector allow-list and component rows. Keep these
  // explicit instead of trusting ON DELETE CASCADE: D1 does not promise that
  // every request has foreign-key enforcement enabled.
  {
    table: 'bundle_component_choices',
    by: { sql: 'component_id IN (SELECT id FROM bundle_components WHERE bundle_product_id = ?1)' },
  },
  // A back-in-stock alert (0092) belongs with the link rows and not down in the
  // customer-state section below, for the reason stated at the top of this list:
  // it names an option value AND a colour, so it has to be gone before
  // `product_option_values` and `product_colors` are. Those two columns carry
  // NO FOREIGN KEY — they are `NOT NULL DEFAULT ''`, and '' is not a row in
  // either table — so nothing in the database will move this row for us, in
  // either direction. Delete it after its targets and there is a window inside
  // this batch where an armed alert points at an option value that no longer
  // exists; the sweep's reconciliation (`dead_reason = 'TARGET_REMOVED'`) is for
  // the owner editing a live product, not for rows this delete is destroying
  // anyway. Deleting by `product_id` means the direct column is enough here —
  // an alert on a model or a colour of this product also carries the product.
  //
  // AND IT TAKES `firing` ROWS WITH IT, WHICH IS ACCEPTED HERE AND SAID OUT
  // LOUD, because the one other place that deletes from this table refuses to.
  // `pruneFinishedStockAlerts` (worker/lib/stockAlerts.ts) names the three
  // FINISHED states one by one and argues at length that a `firing` row must
  // never be erased — its message is in the outbox being retried and
  // `settleFiring` is the only thing allowed to judge it. This DELETE has no
  // state predicate at all, so it erases those rows too, and the outbox rows
  // they belong to are NOT deleted with them (nothing in this Worker deletes
  // from `outbox`). The consequence is small and real: `processOutbox` later
  // sends «رجع للبيع: <name>» pointing at /product/<slug> for a product that no
  // longer exists, the surviving `user_notifications` row points at the same
  // dead page, and nothing records that the message went out because the alert
  // row it would have settled is gone.
  //
  // It is accepted rather than fixed because the product IS gone — a state
  // predicate here would leave alert rows orphaned on a deleted product, which
  // is worse — and because a hard product delete is rare. What is NOT accepted
  // is leaving it unstated: a reader who finds the prune's principle first
  // would otherwise take this line for an oversight and add a guard that
  // strands rows.
  { table: 'product_stock_alerts', by: { column: 'product_id' } },
  // «طلب السعر» (migration 0193): the requests and their per-product counts go with the product (D1 does not
  // enforce the declared ON DELETE CASCADE).
  { table: 'product_price_requests', by: { column: 'product_id' } },
  { table: 'product_price_request_stats', by: { column: 'product_id' } },
  // The Creative Studio's last-seen card state (0215): a sync cursor's memory of a LIVE product, meaningless once
  // the product is gone. The arrivals it detected are creative_events, kept as history (HISTORY_TABLES).
  { table: 'creative_catalog_watch', by: { column: 'product_id' } },
  // ---- the product knowledge model (0194, Bambu import spec §B.9) ----------
  // Each row describes this product and nothing else: where it came from and
  // its stock decision, the source ↔ Levonis id map of its options and images,
  // its typed specs, documents, external ids and colour swatches. The swatch
  // names an option value (no foreign key), so it goes before the values.
  { table: 'product_option_value_swatches', by: { column: 'product_id' } },
  { table: 'product_option_source_refs', by: { column: 'product_id' } },
  { table: 'product_spec_values', by: { column: 'product_id' } },
  { table: 'product_documents', by: { column: 'product_id' } },
  { table: 'product_external_ids', by: { column: 'product_id' } },
  { table: 'product_source_refs', by: { column: 'product_id' } },
  // A relation names a product at BOTH ends, for the reason product_printer_fits
  // gives below: a part deleted stops claiming compatibility, and a printer
  // deleted stops being claimed. It never BLOCKS the delete — a resolved target
  // that disappears is simply no longer a link (an unresolved row has no
  // target_product_id and is untouched by the other end's delete).
  { table: 'product_relations', by: { sql: 'product_id = ?1 OR target_product_id = ?1' } },
  { table: 'product_images', by: { column: 'product_id' } },
  { table: 'product_variants', by: { column: 'product_id' } },
  // The fulfilment/transport cells (migration 0073) hang off an option row and
  // are deleted before it — transports first, since they name a fulfilment.
  { table: 'product_option_transports', by: { column: 'product_id' } },
  { table: 'product_option_fulfillment', by: { column: 'product_id' } },
  { table: 'product_option_values', by: { column: 'product_id' } },
  { table: 'product_option_groups', by: { column: 'product_id' } },
  { table: 'product_colors', by: { column: 'product_id' } },
  // ---- placement, search, i18n ------------------------------------------
  { table: 'product_catalogs', by: { column: 'product_id' } },
  { table: 'product_facets', by: { column: 'product_id' } },
  // Which printer a maintenance part fits (0148). BOTH columns name a product,
  // so the link goes whichever end is deleted: a nozzle deleted stops fitting,
  // and a printer deleted stops being fitted — it is never BLOCKED by the
  // parts that list it, because nothing about them depends on it.
  { table: 'product_printer_fits', by: { sql: 'product_id = ?1 OR printer_id = ?1' } },
  // The search index (migration 0089). It holds the product's NAME, broken
  // into tokens — leave it behind and the shop keeps offering a product that
  // no longer exists to anyone who searches for it.
  { table: 'search_tokens', by: { column: 'product_id' } },
  // Its codes (migration 0206): a colour code or SKU left behind would answer
  // "exact match" with a product that no longer exists.
  { table: 'search_identifiers', by: { column: 'product_id' } },
  // Daily search-selection ranks have no meaning after their catalogue product is gone.
  { table: 'search_selection_visitors', by: { column: 'product_id' } },
  { table: 'product_translations', by: { column: 'product_id' } },
  // ---- stock and pricing history owned by the product --------------------
  { table: 'inventory_ledger', by: { column: 'product_id' } },
  /**
   * 0098 — a reorder threshold and a supplier lead time. Pure configuration:
   * it describes how to RESTOCK a product, so a deleted product's row is
   * advice about nothing. It has no financial content, which is what separates
   * it from the lots below.
   */
  { table: 'inventory_reorder_settings', by: { column: 'product_id' } },
  // Suggested supplier prices and packed measures are editable product
  // configuration. Actual purchase lines retain their independent snapshots.
  { table: 'procurement_selection_cost_defaults', by: { column: 'product_id' } },
  { table: 'price_history', by: { column: 'product_id' } },
  // The pricing engine's private inputs, rules and computed costs (0181):
  // the product's own configuration, worthless without it. Its append-only
  // `pricing_audit` stays (FROZEN_HISTORY).
  { table: 'pricing_inputs', by: { column: 'product_id' } },
  { table: 'pricing_rules', by: { column: 'product_id' } },
  { table: 'pricing_sku_costs', by: { column: 'product_id' } },
  // 0186: editable direct-sale purchase inputs, not the actual purchase or
  // received-lot history. Its owner guard is scoped to the explicit delete
  // below; unlike the engine guards, removing the state does not disable it.
  { table: 'pricing_direct_purchase', by: { column: 'product_id' } },
  // 0183 (FX-7): the engine's per-SKU final prices — public figures (a price
  // a guest is charged), the product's own configuration, worthless without
  // it. Deleted after the state row, so its engine guard is already off.
  { table: 'product_sku_prices', by: { column: 'product_id' } },
  // 0189 (Pricing V2): the dollar price points, the pre-order discount, the
  // V2 results and the legacy snapshot — the product's own private pricing,
  // worthless without it. The results' guard is off once the state row is
  // gone (as 0183's); the points, the discounts and the append-only snapshot
  // stay guarded while the product exists, so their deletes hold a token
  // inside this batch (DELETION_GUARDS below).
  { table: 'pricing_price_points', by: { column: 'product_id' } },
  { table: 'pricing_preorder_discounts', by: { column: 'product_id' } },
  { table: 'pricing_v2_sku_results', by: { column: 'product_id' } },
  { table: 'pricing_legacy_snapshots', by: { column: 'product_id' } },
  // 0190 (the clean start, D1): a confirmed purchase's pending price review — the product's own private
  // pricing, worthless without it (the FK cascades too; listed so the registry stays the whole truth).
  // A decided review is immutable to UPDATE only; a DELETE passes.
  { table: 'pricing_v2_purchase_reviews', by: { column: 'product_id' } },
  // 0184: the product's verdict against the required-field list and its
  // «hide incomplete» hold — derived from the product alone, codes only,
  // worthless without it (the FK cascades too; listed so the registry stays
  // the whole truth).
  { table: 'product_completeness', by: { column: 'product_id' } },
  // 0218 (smart pricing, docs/SMART_PRICING.md §2.2): the product's supplier matches and typed supplier
  // prices, its estimate bookkeeping and preview lines, and its firm SKUs — the owner's private pricing,
  // worthless without the product (the FKs cascade too; listed so the registry stays the whole truth).
  // No 0218 trigger refuses these deletes; the label itself goes with the product row.
  { table: 'supplier_price_matches', by: { column: 'product_id' } },
  { table: 'supplier_price_manual', by: { column: 'product_id' } },
  { table: 'price_estimate_lines', by: { column: 'product_id' } },
  { table: 'price_estimate_firm_skus', by: { column: 'product_id' } },
  { table: 'product_price_estimates', by: { column: 'product_id' } },
  // 0223 (docs/SMART_PRICING.md §3.10): the owner's own supplier links of the product — addresses at
  // other sites, worthless without the product (the FK cascades too). Never a media column: an external
  // URL is not ours to delete.
  { table: 'product_supplier_links', by: { column: 'product_id' } },
  // 0247 (DECISIONS row 378): the supplier feed link a product follows — the supplier's handle, its last
  // price and availability; worthless without the product (the FK cascades too). No media column.
  { table: 'supplier_feed_links', by: { column: 'product_id' } },
  // 0192: the owner's private component reference for a Combo / device (trade-in B.4 rules 2–4) —
  // worthless without the product it values.
  { table: 'trade_in_component_refs', by: { column: 'product_id' } },
  // 0238 (DECISIONS row 353): the owner's smart-value profile of a printer model — worthless without
  // the model. A profile that names a deleted product as its SUCCESSOR keeps its own tuning; a successor
  // that is not on sale simply lowers nothing (worker/lib/tradeInSmart.ts).
  { table: 'trade_in_model_profiles', by: { column: 'product_id' } },
  // A competitor-price report (0093) is OWNED and not HISTORY, and the choice
  // is forced twice over. `product_id` is NOT NULL, so there is nothing to
  // clear — and clearing it would be wrong even if it were possible: the row's
  // only readable content is «somebody found THIS product cheaper», and its
  // frozen `our_price_iqd` is a snapshot of a price column that is going with
  // the product. Detached from the product it names, it is a number with no
  // subject sitting in the owner's working queue forever.
  { table: 'price_reports', by: { column: 'product_id' } },
  // A membership benefit rule SCOPED TO THIS PRODUCT (migration 0074) is the
  // product's own configuration and goes with it. Leaving it behind would let
  // the next product to take this id inherit a discount nobody wrote for it —
  // the exact class of residue this registry exists to prevent. Tier-wide and
  // category rules carry no product_id and are untouched.
  { table: 'membership_benefit_rules', by: { column: 'product_id' } },
  // A serial format rule SCOPED TO THIS PRODUCT (migration 0180, owner
  // decision 2) is the product's own configuration, for the same reason as
  // the benefit rule above: left behind, the next product to take this id
  // would be judged by a format nobody wrote for it. Brand rules carry no
  // product_id and are untouched; the rule's history stays in audit_log.
  { table: 'serial_brand_rules', by: { sql: "scope = 'product' AND product_id = ?1" } },
  // ---- customer state that must not become a ghost -----------------------
  { table: 'favorites', by: { column: 'product_id' } },
  // Before `cart_items`, and by BOTH routes into it: a choice row can name this
  // product's colour, or hang off a cart line for this product. Its foreign
  // keys cascade from `cart_items` — but only if the runtime enforces them,
  // which is exactly the assumption this module refuses to make.
  {
    table: 'cart_bundle_choices',
    by: {
      sql:
        'color_id IN (SELECT id FROM product_colors WHERE product_id = ?1) ' +
        'OR cart_item_id IN (SELECT id FROM cart_items WHERE product_id = ?1) ' +
        'OR component_id IN (SELECT id FROM bundle_components WHERE bundle_product_id = ?1)',
    },
  },
  // Both tables that reference a component are already gone by this point,
  // so this remains valid with foreign keys either enabled or disabled.
  { table: 'bundle_components', by: { sql: 'bundle_product_id = ?1' } },
  { table: 'cart_items', by: { column: 'product_id' } },
  // ---- reviews describe THIS product and nothing else --------------------
  { table: 'reviews', by: { column: 'product_id' } },
  // ---- bundle/mystery configuration OWNED by this product ---------------
  // (`bundle_components.member_product_id` and `mystery_pool_entries` are
  //  BLOCKING, not owned — they belong to a different product's offer.)
  { table: 'bundle_config', by: { column: 'product_id' } },
  { table: 'bundle_items', by: { column: 'product_id' } },
  // Promotion configuration is polymorphic, so it has no product_id column
  // for the registry scanner to discover. Product-scoped rows still belong to
  // the product and must not survive deletion or later id reuse.
  { table: 'offer_limits', by: { sql: "subject_type = 'product' AND subject_id = ?1" } },
  // A dollar sale price's rows (0197, docs/ux/PRODUCT-DISCOUNT.md §5.4); skipped where 0197 is absent.
  { table: 'offer_usd_prices', by: { sql: "subject_type = 'product' AND subject_id = ?1" } },
  { table: 'offer_windows', by: { sql: "subject_type = 'product' AND subject_id = ?1" } },
  { table: 'mystery_offer_secrets', by: { column: 'product_id' } },
  { table: 'mystery_offers', by: { column: 'product_id' } },
  // ---- the product row itself is deleted last, by the caller ------------
];

/**
 * A RECORD OF SOMETHING THAT HAPPENED. Never deleted; the product link is
 * nulled so nothing dangles and nothing JOINs back to a row that is gone.
 *
 * Every one of these already carries its own snapshot — `order_items` holds
 * `name_snapshot`, `image_snapshot`, `option_snapshot`, `pricing_snapshot`,
 * `warranty_snapshot`, `transport_snapshot` and the charged figures;
 * `warranty_receipts` holds `product_description`, `product_model` and
 * `purchase_price_iqd`. So nulling the id costs a customer nothing and keeps
 * the accounting intact, which is the owner's explicit requirement.
 */
export interface HistoryTable {
  table: string;
  /** Columns set to NULL. Every one is verified nullable by the registry test. */
  columns: string[];
}

export const HISTORY_TABLES: HistoryTable[] = [
  // `option_id` and `color_id` on an order line are NOT NULL and stay — see
  // FROZEN_HISTORY below.
  { table: 'order_items', columns: ['product_id'] },
  { table: 'order_item_units', columns: ['product_id'] },
  { table: 'warranty_receipts', columns: ['product_id'] },
  { table: 'community_complaints', columns: ['product_id'] },
  /**
   * The print-quote material catalogue (0078). `product_id` records that the
   * shop SELLS this filament, which is a commercial fact that can end; the
   * material itself is a physical one that cannot. PLA is still 1.24 g/cm³
   * after the last PLA product is delisted, and every stored analysis that
   * weighed grams against that density has to keep resolving. So the pointer
   * is cleared and the row stays — which is also what the schema says
   * (`ON DELETE SET NULL`).
   */
  { table: 'print_materials', columns: ['product_id'] },
  /**
   * 0098 — THE COST HISTORY OF UNITS THAT WERE REALLY SOLD.
   *
   * §56: "Historical financial allocations must not disappear merely because
   * the product is later removed from the catalogue." A lot is pointed at by
   * `order_item_inventory_allocations`, and each of those rows is the only
   * record of what one sold unit actually cost. Cascading the lot away would
   * take the meaning of last quarter's gross profit with it — the report would
   * still render, and its COGS would silently become unknown.
   *
   * So the pointer is cleared and the row stays, exactly like a warranty
   * receipt. `product_id` is nullable on both tables for this reason, and the
   * schema says so rather than relying on this list alone.
   */
  { table: 'inventory_lots', columns: ['product_id'] },
  { table: 'incoming_inventory', columns: ['product_id'] },
  { table: 'stock_count_lines', columns: ['product_id'] },
  /**
   * 0139 — a box serial the shop recorded before the sale. The serial is a
   * physical fact about a box on a shelf (or in a customer's home); the
   * catalogue product it was filed under is a pointer that can end. The row
   * keeps its model code and name, so it stays legible without the product.
   */
  { table: 'serial_inventory', columns: ['product_id', 'variant_id'] },
  /**
   * 0178 — a serial bound to an order unit at preparation. `product_id` /
   * `variant_id` record what the line was when the box was scanned; the
   * serial, the order unit and the timeline stay legible without them.
   */
  { table: 'serial_assignments', columns: ['product_id', 'variant_id'] },
  /**
   * 0175 — A DISABLED GIFT-LEVEL ITEM IS PAST CONFIGURATION. An ACTIVE item
   * blocks the delete (BLOCKING_REFS below), so by the time this runs only
   * disabled items still name the product; a granted gift may point at one
   * (`gift_entitlements.gift_item_id`) and keeps its own frozen selection and
   * snapshot, so the item row stays and only its product link is cleared. A
   * cleared row is never offered: the new flow reads product rows only, and the
   * legacy box reads active rows only.
   */
  { table: 'gift_pool_items', columns: ['product_id'] },
  /**
   * 0215 — THE CREATIVE STUDIO'S HISTORY. A design, its snapshot of the
   * product's marketing facts, an extra product shot, an idea and a detected
   * arrival are records of work the owner did or evidence the studio saw; a
   * product deleted later must not take them along. Each carries what it
   * needs (the snapshot its own allow-listed copy of the facts, the design its
   * own content), so only the link is cleared — and a design bound to a
   * product that no longer exists fails its re-verification («product_missing»)
   * before any approval or final export.
   */
  { table: 'creative_documents', columns: ['product_id'] },
  { table: 'creative_product_snapshots', columns: ['product_id'] },
  { table: 'creative_assets', columns: ['product_id'] },
  { table: 'creative_ideas', columns: ['product_id'] },
  { table: 'creative_events', columns: ['product_id'] },
];

/**
 * KEPT EXACTLY AS THEY ARE.
 *
 * These rows are part of an order record and their product-shaped columns are
 * declared NOT NULL, so there is nothing to clear — and clearing them would be
 * wrong even if it were possible. `order_items.option_id` is not a live pointer
 * the storefront follows; it is part of the frozen description of what was
 * bought, sitting beside `option_snapshot`, `pricing_snapshot` and
 * `transport_snapshot`, which carry everything a receipt or a warranty claim
 * needs. `mystery_draw_audits` is the tamper-evident record of a draw, keyed to
 * an order and deleted only with that order.
 *
 * They are listed rather than ignored so the registry test can tell "we thought
 * about this table" apart from "nobody has looked at this table yet".
 */
export interface FrozenTable {
  table: string;
  columns: string[];
  why: string;
  /**
   * The column is nullable, but the table refuses EVERY update (an append-only
   * audit whose BEFORE UPDATE trigger aborts), so it can never be cleared like
   * a history link. The registry test checks the trigger exists.
   */
  appendOnly?: true;
}

export const FROZEN_HISTORY: FrozenTable[] = [
  {
    table: 'visual_images',
    columns: ['product_id', 'option_value_id', 'color_id', 'variant_id'],
    why:
      '0273. These NOT NULL identifiers describe an image in a versioned search index. Editing a published ' +
      'snapshot would break restore and rollback. Search rechecks live catalogue bindings before returning ' +
      'a hit. Retiring the visual_versions row cascades deletion of its image mappings.',
  },
  {
    table: 'trade_in_stock',
    columns: ['product_id'],
    appendOnly: true,
    why:
      '0192. The provenance of a lot a received trade-in device became (request, lot, draft, cost basis); ' +
      'append-only by trigger, keyed to the request — it outlives the used draft product it names.',
  },
  {
    table: 'product_import_items',
    columns: ['product_id'],
    why:
      '0099. A terminal per-item import checkpoint that carries its own key, name, action and reason; it lives ' +
      'and dies with the import report, and must remain available for idempotent replay after catalogue deletion.',
  },
  /**
   * 0195 — THE CATALOGUE IMPORT LEDGER IS EXEMPT. It keeps the history of a
   * deleted product by id: a rolled-back item (spec §A.10) is re-queued at the
   * end of the run and its conflicts stay readable in the coverage report.
   * `catalog_import_conflicts.product_id` is the only product-shaped column of
   * the ledger; `catalog_import_items.levonis_product_id` is cleared by the
   * rollback transition itself, and `catalog_import_media.source_product_id`
   * is a SOURCE id, not ours.
   */
  {
    table: 'catalog_import_conflicts',
    columns: ['product_id'],
    why:
      '0195. The import ledger keeps the history of a deleted product by id: a conflict row is part of the run report, ' +
      'NOT NULL DEFAULT \'\', and outlives the product it was raised on.',
  },
  /**
   * 0196 — THE TRANSLATION MEMORY'S REFS ARE EXEMPT. A ref says which product shows which committed string
   * (docs/bambu-import/I18N-DESIGN.md §A.2) and carries no content: it is written by the loader from the
   * committed part, whose ledger loads a part once. Kept by id, a deleted product that the import creates
   * again under the same deterministic id shows its translations again without a reload; while the product
   * is gone, nothing reads the row (every read joins a product it was asked about).
   */
  {
    table: 'catalog_translation_refs',
    columns: ['product_id'],
    why:
      '0196. A ref of the translation memory keyed by product id and string hash, written from a committed part ' +
      'the ledger loads once; NOT NULL, no foreign key by design, and read only beside a product that exists.',
  },
  {
    table: 'order_items',
    columns: ['option_id', 'color_id'],
    why: 'NOT NULL, and part of the frozen description of what was bought; option_snapshot carries the display data.',
  },
  {
    table: 'order_price_estimates',
    columns: ['product_id'],
    why:
      '0218. An order line sold at an estimated price and its settlement (estimate, final price, the customer decision); ' +
      'it carries its own order line and figures, and trg_ope_frozen refuses any change to its product_id.',
  },
  {
    table: 'mystery_draw_audits',
    columns: ['offer_product_id'],
    why: 'A tamper-evident draw record keyed to an order; it lives and dies with that order, not with the product.',
  },
  {
    table: 'order_item_inventory_allocations',
    columns: ['order_item_id', 'lot_id', 'scope', 'scope_id'],
    why:
      '0098. Part of the ORDER record, like pricing_snapshot: it states which cost layers one sold line ate and ' +
      'what each unit cost at that moment. Every column is NOT NULL, it carries its own unit_cost_iqd rather than ' +
      'joining the lot for it, and it is deleted only with its order — never with the product.',
  },
  {
    table: 'incoming_inventory_receipts',
    columns: ['incoming_id', 'lot_id'],
    why:
      '0098. The audit trail of a physical receipt, keyed to the purchase and the lot it created and to neither of ' +
      'them a product. §55: once a purchase has received stock its history is not hard-deleted.',
  },
  {
    table: 'mystery_allocations',
    columns: ['product_id', 'offer_product_id', 'color_id'],
    why:
      'Every column is NOT NULL and the row already carries name_snapshot, image_snapshot and variant_snapshot — ' +
      'it is the self-contained record of what a customer actually drew, and it is deleted only with its order.',
  },
  {
    table: 'quick_buy_items',
    columns: ['product_id', 'option_id', 'color_id'],
    why:
      '0176. A Quick Buy line of a CLOSED session: every column is NOT NULL and the row carries its own snapshot ' +
      '(names, option and colour labels, SKU, price, image); the order it became has its own order_items. A line ' +
      'of an open or failed session is not history — it blocks the delete instead (BLOCKING_REFS).',
  },
  {
    table: 'pricing_audit',
    columns: ['product_id'],
    appendOnly: true,
    why:
      '0181. The private, append-only record of every pricing change (rates, inputs, rules, adoptions, prices), ' +
      'values included. Its UPDATE and DELETE triggers abort, so it is neither cleared nor deleted with the product; ' +
      'product_id is NULL on the rows that name no product (a rate change).',
  },
];

/**
 * ANOTHER LIVE OBJECT DEPENDS ON THIS PRODUCT. Deleting would either break that
 * object or silently change what a customer can still buy, so the delete is
 * refused and the admin is told exactly what to detach.
 *
 * Both of these are declared RESTRICT in the schema, so the database would
 * refuse anyway — but a raw constraint error is not an explanation.
 */
export interface BlockingRef {
  table: string;
  /** The column whose EXISTENCE proves the migration that added this ref ran. */
  column: string;
  code: string;
  /** What the admin has to do first. */
  remedy: string;
  /**
   * Replaces the default `column = ?1` when a table can name a product
   * INDIRECTLY — through one of its models or one of its colours. Bind `?1`
   * as many times as needed; the product id is bound once.
   */
  match?: string;
  /**
   * ANDed onto the count, so a row that is already switched off does not block
   * a delete for ever. A blocking ref with no remedy the admin can actually
   * perform is not a guard, it is a dead end.
   */
  where?: string;
}

export const BLOCKING_REFS: BlockingRef[] = [
  {
    table: 'bundle_components',
    column: 'member_product_id',
    code: 'PRODUCT_IN_BUNDLE',
    remedy: 'Remove this product from every bundle that contains it, then delete it.',
  },
  {
    table: 'mystery_pool_entries',
    column: 'product_id',
    code: 'PRODUCT_IN_MYSTERY_POOL',
    remedy: 'Remove this product from every mystery pool, then delete it.',
  },
  /**
   * A COUPON THAT NAMES A PRODUCT MUST NEVER SILENTLY BECOME A COUPON THAT
   * NAMES EVERYTHING.
   *
   * 0077 lets a coupon target a product, one of its MODELS, one of its COLOURS
   * or a bundle. If the product were deleted underneath it, the row would
   * survive with a target that no longer resolves — and a resolver that cannot
   * find the named product has only two options, both wrong: refuse the coupon
   * the owner is still advertising, or match nothing and quietly widen a
   * 950,000 IQD discount to the whole catalogue. So the delete is refused
   * instead, with a remedy the admin can actually carry out.
   *
   * ONLY AN ACTIVE COUPON BLOCKS. A campaign that ended must not pin a product
   * in the catalogue for ever, and `active = 0` is one click away.
   *
   * The indirect arms matter as much as the direct one: deleting a product
   * takes its `product_option_values` and `product_colors` rows with it, so a
   * coupon scoped to "A1 Combo in black" is orphaned by exactly the same
   * delete that orphans one scoped to the A1 itself.
   */
  {
    table: 'coupons',
    column: 'product_id',
    code: 'PRODUCT_IN_COUPON',
    remedy:
      'Deactivate or retarget every active coupon that names this product, one of its models, one of its colours, or a bundle built on it — then delete it.',
    // A Levo Care part offer's coupon (0243, id `cpc_…`) is not the admin's to switch off and stays active after
    // it is used or ended: it never blocks here — its OFFER does, below, and only while it is live.
    where: `active = 1 AND ${notCareCouponSql()}`,
    match: `(product_id = ?1
             OR bundle_product_id = ?1
             OR option_value_id IN (SELECT id FROM product_option_values WHERE product_id = ?1)
             OR color_id IN (SELECT id FROM product_colors WHERE product_id = ?1))`,
  },
  // Kept separate so the original guard also works before column 0220.
  {
    table: 'coupons',
    column: 'product_ids',
    code: 'PRODUCT_IN_COUPON',
    remedy: 'Deactivate or retarget the active promo codes that name this product before deleting it.',
    where: "active = 1 AND scope = 'selections'",
    match: `EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(product_ids) THEN product_ids ELSE '[]' END) t
                    WHERE CASE WHEN t.type = 'object' THEN json_extract(t.value, '$.product_id') END = ?1)`,
  },
  /**
   * A LIVE LEVO CARE PART OFFER NAMES THIS PRODUCT (0243; DECISIONS row 358). A customer was promised a discount
   * on this part and may be about to order it: the delete waits until the offer is used, ends (14 days) or is
   * revoked from its claim on the warranty desk. DECIDED DELIBERATELY: an offer that is no longer live (used,
   * ended, revoked) never blocks and is KEPT as it is — a record of what the claim was given, whose caps
   * (`careEntitlements`) are counted from the order's redemption, not from the product. Its `product_id` then
   * names nothing, and every reader shows the offer with `product: null`.
   */
  {
    table: 'care_part_grants',
    column: 'product_id',
    code: 'PRODUCT_IN_CARE_PART_OFFER',
    remedy:
      'A customer holds a live Levo Care part offer on this product — revoke the offer from its claim on the warranty desk (or wait for it to be used or to end), then delete it.',
    where: `revoked_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            AND NOT EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = care_part_grants.coupon_id AND r.state = 'active')
            AND NOT EXISTS (SELECT 1 FROM coupon_redemption_extras x WHERE x.coupon_id = care_part_grants.coupon_id AND x.state = 'active')`,
  },
  /**
   * A CUSTOMER'S OPEN QUICK BUY ORDER HOLDS THIS PRODUCT (0176): money is held
   * in their wallet and units are reserved for the line. Deleting the product
   * under it would make the finaliser order less than was held, so the delete
   * waits — at most 30 minutes, the session's window, plus the few minutes the
   * system takes to submit it or, when it cannot, to cancel it and release
   * everything by itself (DECISIONS row 188). A `failed` row left from before
   * that release still counts until the next minute's sweep releases it.
   */
  {
    table: 'quick_buy_items',
    column: 'product_id',
    code: 'PRODUCT_IN_QUICK_BUY',
    remedy:
      'A customer\'s open Quick Buy order holds this product. Wait until the system submits it or, if it cannot, cancels it by itself (at most 30 minutes plus a few), then delete it.',
    where: "qty > 0 AND session_id IN (SELECT id FROM quick_buy_sessions WHERE state IN ('open', 'failed'))",
  },
  /**
   * 0175 — A GIFT LEVEL OFFERS THIS PRODUCT. An active level item is a live
   * offer to every customer holding a gift of that level; deleting the product
   * under it would leave them a choice that can never be ordered. Disabling
   * the item is one click in the gifts panel, and a disabled item does not
   * block (HISTORY_TABLES clears its link instead).
   */
  {
    table: 'gift_pool_items',
    column: 'product_id',
    code: 'PRODUCT_IN_GIFT_LEVEL',
    remedy: 'Disable this product in every gift level that offers it (Gifts → Levels), then delete it.',
    where: 'active = 1',
  },
  /**
   * A GIFT CHOSEN OR PINNED TO THIS PRODUCT AND NOT ORDERED YET. The customer
   * holds it as their own; it must stay orderable until it is ordered or the
   * admin cancels it.
   */
  {
    table: 'gift_entitlements',
    column: 'gift_product_id',
    code: 'PRODUCT_IN_OPEN_GIFT',
    remedy: 'A customer holds a gift of this product that is not ordered yet — cancel that gift (Gifts → Grants) or wait until it is ordered, then delete it.',
    where: "state IN ('ready_to_redeem', 'redeemed')",
  },
  /**
   * 0192 — A TRADED-IN DEVICE IS STILL ON THE SHELF AS THIS USED DRAFT. Its lot
   * (`ilot_ti_<request>`, cost = the credit given) is the only record of what the
   * device cost; the draft is the product it is sold as. Once the unit is sold or
   * written off the delete is free (the provenance row stays, FROZEN_HISTORY).
   */
  {
    table: 'trade_in_stock',
    column: 'product_id',
    code: 'PRODUCT_HAS_TRADE_IN_STOCK',
    remedy: 'A traded-in device is still in stock under this used product. Sell it or write it off first, then delete it.',
    where: 'lot_id IN (SELECT id FROM inventory_lots WHERE qty_remaining > 0)',
  },
];

/**
 * WHERE AN R2 KEY CAN HIDE.
 *
 * `product_images.r2_key` is the canonical one, but a key also reaches R2
 * through the option and colour image columns and through four JSON documents
 * on the product row itself. `source_url` is deliberately absent: it holds the
 * VENDOR's URL the image was ingested from, which is not our file to delete.
 */
export const MEDIA_COLUMNS: Array<{ table: string; column: string; by: string }> = [
  { table: 'product_images', column: 'r2_key', by: 'product_id' },
  { table: 'product_images', column: 'url', by: 'product_id' },
  { table: 'product_option_values', column: 'image', by: 'product_id' },
  { table: 'product_colors', column: 'image', by: 'product_id' },
  // 0194: an option value's official colour swatch (its source_url, like
  // product_images.source_url, is the vendor's and stays out).
  { table: 'product_option_value_swatches', column: 'r2_key', by: 'product_id' },
  { table: 'product_option_value_swatches', column: 'url', by: 'product_id' },
];

/**
 * JSON COLUMNS ON A PRODUCT'S OWN CHILD ROWS THAT NAME MEDIA (0194). An
 * in-the-box item `{text, qty, media_key}` keeps its picture inside the list
 * spec's `value_list`. The catalogue import shares objects by content hash
 * across products (spec §B.8, §C.4), so the same key can be product A's box
 * picture and product B's gallery image: collected for the product being
 * deleted, and matched by substring — like MEDIA_JSON_COLUMNS — for the others.
 */
export const MEDIA_JSON_ROW_COLUMNS: Array<{ table: string; column: string; by: string }> = [
  { table: 'product_spec_values', column: 'value_list', by: 'product_id' },
];

/**
 * HOLDERS THAT BELONG TO NO PRODUCT YET (0195). An import item can sit BLOCKED
 * for days between /media and /write; its ingested objects are named in
 * `catalog_import_media.r2_key` and nowhere else, and one of them may already be
 * the same object (by content hash) as a gallery image of the product being
 * deleted. Any row here keeps the object; never collected by a product delete.
 */
export const MEDIA_STAGED_COLUMNS: Array<{ table: string; column: string }> = [
  { table: 'catalog_import_media', column: 'r2_key' },
];

/**
 * JSON/text columns on `products` that can contain media URLs or keys.
 *
 * `options` and `colors` are here because the LEGACY embedded shape stored the
 * whole option and colour list as JSON on the product row, each entry carrying
 * its own `image` — products created before the relational tables existed still
 * hold their media only there. The list is intersected with the live
 * `pragma_table_info` before use, so naming a column a future migration drops
 * degrades to skipping it rather than failing the delete.
 */
export const MEDIA_JSON_COLUMNS = [
  'images',
  'options',
  'colors',
  'description_images',
  'description_videos',
  'content_blocks',
  'usage_guide',
  'how_to_use',
] as const;

/**
 * A STRING IS OURS TO DELETE ONLY IF IT NAMES AN OBJECT IN OUR BUCKET.
 *
 * `/files/<key>` is how the Worker serves R2, and a bare key is what
 * `product_images.r2_key` stores. Anything absolute and off-site — a vendor's
 * CDN, an imgur link — is someone else's file and is returned as null so it
 * can never be queued for deletion.
 */
export function mediaKeyFromRef(ref: unknown): string | null {
  if (typeof ref !== 'string') return null;
  const raw = ref.trim();
  if (!raw) return null;
  /**
   * A QUERY STRING OR A FRAGMENT IS NOT PART OF THE KEY.
   *
   * The absolute-URL branch below has always dropped both, because `new URL`
   * hands back `pathname`. The relative branch sliced the string raw, so
   * `/files/products/catalog/gallery/ab12.webp?v=2` produced the "key"
   * `products/catalog/gallery/ab12.webp?v=2` — which `isSafeMediaKey` then
   * rejects for the `?`, so the reference was DROPPED from the set entirely
   * and the real object looked unreferenced to the sweep.
   *
   * That is reachable by hand: `product_images.url` is free text the admin
   * types or pastes into, the form's own `classifyImageUrl` waves through any
   * string starting with `/`, and a cache-busted path is exactly what somebody
   * writes after re-uploading a picture. The browser ignores the query and the
   * product looks perfect — right up until the next cleanup deletes the file.
   * Both branches now normalise the same way.
   */
  const s = raw.split(/[?#]/)[0];
  if (!s) return null;
  if (s.startsWith('/files/')) return s.slice('/files/'.length) || null;
  // An absolute URL on our own origin still points at /files/.
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.pathname.startsWith('/files/')) return u.pathname.slice('/files/'.length) || null;
    } catch {
      return null;
    }
    return null;
  }
  // A protocol-relative or root-relative path that is not /files/ is not ours.
  if (s.startsWith('//') || s.startsWith('/')) return null;
  // A bare key, as stored in `product_images.r2_key`.
  return s;
}

/** Every media key mentioned anywhere inside a parsed JSON value. */
export function mediaKeysInJson(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    const k = mediaKeyFromRef(value);
    // A JSON document holds prose as well as URLs. Only a string that reads as
    // one of OUR references is taken; `mediaKeyFromRef` returning a bare string
    // for arbitrary prose is the one case to guard, so a bare key is accepted
    // only when it looks like a media path.
    if (
      k &&
      isSafeMediaKey(k) &&
      // `.includes('/files/')` was too weak: a sentence of usage-guide prose
      // that happens to mention the path adopted the whole sentence as a key.
      // The value has to BE a reference — start as one, or be a bare key.
      (value.startsWith('/files/') ||
        /^https?:\/\//i.test(value) ||
        /^[\w.-]+\/[\w./-]+\.[a-z0-9]{2,5}$/i.test(value))
    ) {
      out.add(k);
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) mediaKeysInJson(v, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) mediaKeysInJson(v, out);
  }
  return out;
}

// ===========================================================================
//  THE ENGINE
// ===========================================================================

/** The narrow slice of D1 this module needs, so tests can drive it directly. */
export interface DeletionDb {
  prepare(sql: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

/**
 * WHICH COLUMNS ACTUALLY EXIST, ASKED OF THE DATABASE RATHER THAN ASSUMED.
 *
 * A registry is a claim about the schema, and a claim can go stale between a
 * migration landing and this file being updated. Every query below is built
 * from the LIVE `pragma_table_info`, so a table or column that is not there is
 * skipped instead of aborting a delete halfway through — and
 * `tests/productDeletionRegistry.test.ts` is what makes the skip loud: it fails
 * when the schema grows something this file does not know about.
 */
async function columnsOf(db: DeletionDb, table: string): Promise<Set<string>> {
  // D1 accepts PRAGMA table_info(table), but deployments have differed on
  // whether the table-valued form accepts a bound parameter. Registry table
  // names are compile-time constants; validate them and use the canonical
  // PRAGMA syntax so deletion does not silently see an empty schema and then
  // collide with a foreign-key reference at the final DELETE.
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return new Set();
  const scope = schemaScopes.get(db);
  if (scope) {
    const known = scope.tables.get(table);
    if (known) return known;
    // The whole schema was read at the start of this delete: a table it did not
    // list does not exist, and asking again would be one more round trip.
    if (scope.complete) return new Set();
    const asked = readColumns(db, table);
    scope.tables.set(table, asked);
    return asked;
  }
  return readColumns(db, table);
}

async function readColumns(db: DeletionDb, table: string): Promise<Set<string>> {
  try {
    const rows = await db.prepare(`PRAGMA table_info("${table}")`).all<{ name: string }>();
    return new Set((rows.results ?? []).map((r) => String(r.name)));
  } catch {
    return new Set();
  }
}

async function tableExists(db: DeletionDb, table: string): Promise<boolean> {
  return (await columnsOf(db, table)).size > 0;
}

/**
 * ONE READ OF THE SCHEMA PER DELETE (owner's report 2026-11-18: «sometimes
 * delete answers server error»).
 *
 * Every registry entry asked `PRAGMA table_info` on its own, one awaited round
 * trip after another: a delete waited on the D1 primary 441 times in sequence
 * (about 180 of them schema questions), which from Iraq is minutes. Inside a
 * delete the schema is read ONCE, with the same joined query the media
 * manifest uses (worker/lib/mediaRefs.ts), and every `columnsOf` answers from
 * it. The scope lives for one `deleteProductPermanently` call only, so a
 * migration is never hidden behind a stale answer. If the joined read fails,
 * the per-table PRAGMA path answers as before, each table asked once.
 */
interface SchemaScope {
  complete: boolean;
  tables: Map<string, Promise<Set<string>>>;
}
const schemaScopes = new WeakMap<object, SchemaScope>();

async function openSchemaScope(db: DeletionDb): Promise<SchemaScope> {
  const scope: SchemaScope = { complete: false, tables: new Map() };
  try {
    const rows = await db
      .prepare(
        `SELECT m.name AS tbl, p.name AS col
           FROM sqlite_master m
           JOIN pragma_table_info(m.name) p
          WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'`
      )
      .all<{ tbl: string; col: string }>();
    const byTable = new Map<string, Set<string>>();
    for (const r of rows.results ?? []) {
      const t = String(r.tbl);
      let cols = byTable.get(t);
      if (!cols) byTable.set(t, (cols = new Set()));
      cols.add(String(r.col));
    }
    if (byTable.size) {
      for (const [t, cols] of byTable) scope.tables.set(t, Promise.resolve(cols));
      scope.complete = true;
    }
  } catch {
    // Fall back to asking each table once (memoised in this scope).
  }
  return scope;
}

// ---------------------------------------------------------------------------
//  MEDIA
// ---------------------------------------------------------------------------

export interface ProductMedia {
  /** Every key this product references, whether or not it is ours alone. */
  keys: string[];
  /** Keys also referenced by a row that survives this delete. */
  shared: string[];
  /** Keys referenced by nothing else — the ones safe to remove from R2. */
  owned: string[];
}

/**
 * EVERY R2 KEY THIS PRODUCT POINTS AT.
 *
 * Read BEFORE a single row is deleted, because after the delete there is
 * nothing left to read them from. That ordering is the whole reason
 * `media_cleanup_jobs` exists: the keys are captured and recorded inside the
 * same commit that removes the rows, so a bucket call that fails afterwards is
 * a retryable job rather than a permanently orphaned file.
 */
export async function collectProductMediaKeys(db: DeletionDb, productId: string): Promise<Set<string>> {
  const keys = new Set<string>();

  // Every source is read at once and merged in registry order: the same keys,
  // in the same order, in one wait instead of one per column.
  const readSource = async (source: { table: string; column: string; by: string }) => {
    const cols = await columnsOf(db, source.table);
    if (!cols.has(source.column) || !cols.has(source.by)) return [] as Array<{ v: unknown }>;
    const rows = await db
      .prepare(`SELECT "${source.column}" AS v FROM "${source.table}" WHERE "${source.by}" = ?`)
      .bind(productId)
      .all<{ v: unknown }>();
    return rows.results ?? [];
  };
  const [plainRows, jsonRowRows, productCols] = await Promise.all([
    Promise.all(MEDIA_COLUMNS.map(readSource)),
    Promise.all(MEDIA_JSON_ROW_COLUMNS.map(readSource)),
    columnsOf(db, 'products'),
  ]);

  for (const rows of plainRows) {
    for (const row of rows) {
      const key = mediaKeyFromRef(row.v);
      // `isSafeMediaKey` OR NOTHING. These strings become R2 deletions, and
      // `mediaKeyFromRef` hands back whatever it was given when the value is
      // not a URL — a `data:` URI, a paragraph of Arabic prose, an empty-ish
      // fragment. The validator is the same one every write already passes
      // (length, shape, no traversal), so anything it refuses was never a key
      // this shop stored and has no business in a delete list.
      if (key && isSafeMediaKey(key)) keys.add(key);
    }
  }

  for (const rows of jsonRowRows) {
    for (const row of rows) {
      if (typeof row.v !== 'string' || !row.v.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.v);
      } catch {
        parsed = row.v;
      }
      for (const k of mediaKeysInJson(parsed)) keys.add(k);
    }
  }

  const jsonCols = MEDIA_JSON_COLUMNS.filter((c) => productCols.has(c));
  if (jsonCols.length) {
    const row = await db
      .prepare(`SELECT ${jsonCols.map((c) => `"${c}"`).join(', ')} FROM products WHERE id = ?`)
      .bind(productId)
      .first<Record<string, unknown>>();
    for (const col of jsonCols) {
      const raw = row?.[col];
      if (typeof raw !== 'string' || !raw.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // Not JSON (an older free-text `how_to_use`, say). Scan it as one
        // string: a media reference inside prose is still a reference.
        parsed = raw;
      }
      for (const k of mediaKeysInJson(parsed)) keys.add(k);
    }
  }

  return keys;
}

/**
 * IS THIS FILE STILL SOMEONE ELSE'S?
 *
 * A key reached by importing the same vendor gallery into two products is
 * stored twice, and deleting product A must not blank product B's photo. Each
 * candidate is asked of every place a product can hold a reference, EXCLUDING
 * the product being deleted — if anything answers, the R2 object stays and only
 * the relation goes. That includes another product's in-the-box picture
 * (MEDIA_JSON_ROW_COLUMNS) and an import item's staged media
 * (MEDIA_STAGED_COLUMNS), which belongs to no product yet: `runMediaCleanup`
 * deletes whatever this calls owned without asking again.
 *
 * The JSON columns are matched by SUBSTRING rather than parsed, deliberately: a
 * false POSITIVE here costs one orphaned file, which the scanner reports and an
 * admin can clear; a false negative destroys a live image. The asymmetry decides
 * the design.
 *
 * `instr()`, NOT `LIKE`, AND THAT IS A BUG FIX, NOT A STYLE CHOICE.
 *
 * This read `"col" LIKE '%' || ?2 || '%'` and it broke the delete outright on
 * the live shop:
 *
 *     D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR
 *
 * SQLite evaluates `X LIKE Y` as `like(Y, X)` — the PATTERN is the right-hand
 * side, here `'%' || <r2 key> || '%'` — and refuses a pattern longer than
 * SQLITE_LIMIT_LIKE_PATTERN_LENGTH. D1 sets that limit far below SQLite's own
 * default, low enough that an ordinary key like
 * `products/catalog/gallery/65b35fbf52e44ef996a4.webp` goes over it. Every
 * product whose images live under that prefix was therefore undeletable, with
 * no way for the owner to know why.
 *
 * `instr(col, key) > 0` asks the same question with no pattern at all, so no
 * limit applies — and it is also MORE CORRECT. `_` and `%` are LIKE wildcards,
 * and an R2 key is free to contain them: the old form quietly matched keys it
 * should not have, which on this code path means calling a file SHARED and
 * leaving it in the bucket forever. Nothing is lost by dropping LIKE here; the
 * comparison was never meant to be a pattern match.
 *
 * BOTH SIDES ARE `lower()`, AND THAT IS THE ONE THING THE SWAP MUST NOT DROP.
 * SQLite's LIKE is case-INSENSITIVE for ASCII; `instr` is not. On this code
 * path a comparison that misses is a comparison that calls a file unshared —
 * and then deletes it out of the bucket while another product is still showing
 * it. If any import ever wrote `Products/…` into a JSON column and
 * `products/…` into `product_images.r2_key`, the narrower test would destroy a
 * live image. `lower()` is ASCII-only in SQLite, which is exactly the range
 * LIKE's own case-folding covers, so this restores the old behaviour precisely
 * and keeps only the fix.
 */
/** Statements per read-only batch of `partitionSharedMedia`. */
const PARTITION_BATCH_STATEMENTS = 90;

export async function partitionSharedMedia(
  db: DeletionDb,
  productId: string,
  keys: Iterable<string>
): Promise<{ shared: string[]; owned: string[] }> {
  const shared: string[] = [];
  const owned: string[] = [];

  const productCols = await columnsOf(db, 'products');
  const jsonCols = MEDIA_JSON_COLUMNS.filter((c) => productCols.has(c));
  const probes: Array<{ sql: string }> = [];

  for (const source of MEDIA_COLUMNS) {
    const cols = await columnsOf(db, source.table);
    if (!cols.has(source.column) || !cols.has(source.by)) continue;
    probes.push({
      sql:
        `SELECT 1 AS hit FROM "${source.table}" ` +
        `WHERE "${source.by}" <> ?1 AND ("${source.column}" = ?2 OR "${source.column}" = '/files/' || ?2) LIMIT 1`,
    });
  }
  if (jsonCols.length) {
    probes.push({
      sql:
        `SELECT 1 AS hit FROM products WHERE id <> ?1 AND (` +
        jsonCols.map((c) => `instr(lower("${c}"), lower(?2)) > 0`).join(' OR ') +
        `) LIMIT 1`,
    });
  }
  for (const source of MEDIA_JSON_ROW_COLUMNS) {
    const cols = await columnsOf(db, source.table);
    if (!cols.has(source.column) || !cols.has(source.by)) continue;
    probes.push({
      sql: `SELECT 1 AS hit FROM "${source.table}" WHERE "${source.by}" <> ?1 AND instr(lower("${source.column}"), lower(?2)) > 0 LIMIT 1`,
    });
  }
  for (const source of MEDIA_STAGED_COLUMNS) {
    const cols = await columnsOf(db, source.table);
    if (!cols.has(source.column)) continue;
    // ?1 is bound and unused: every probe takes (productId, key).
    probes.push({
      sql: `SELECT 1 AS hit FROM "${source.table}" WHERE ?1 IS NOT NULL AND ("${source.column}" = ?2 OR "${source.column}" = '/files/' || ?2) LIMIT 1`,
    });
  }

  // Every (key, probe) question at once, in read-only batches: the same
  // questions as the one-by-one loop this replaced (a key is shared when ANY
  // probe answers), without one round trip per question; a product with
  // forty pictures asked hundreds of them in sequence.
  const list = [...keys];
  if (!list.length || !probes.length) {
    for (const key of list) owned.push(key);
    return { shared, owned };
  }
  const keysPerBatch = Math.max(1, Math.floor(PARTITION_BATCH_STATEMENTS / probes.length));
  const chunks: string[][] = [];
  for (let i = 0; i < list.length; i += keysPerBatch) chunks.push(list.slice(i, i + keysPerBatch));
  // One batch after another (a batch is a transaction; one rarely holds fewer than every key).
  const answers: boolean[] = [];
  for (const chunk of chunks) {
    const results = await db.batch<{ hit: number }>(
      chunk.flatMap((key) => probes.map((probe) => db.prepare(probe.sql).bind(productId, key)))
    );
    chunk.forEach((_, k) =>
      answers.push(results.slice(k * probes.length, (k + 1) * probes.length).some((r) => (r.results ?? []).length > 0))
    );
  }
  answers.forEach((isShared, i) => (isShared ? shared : owned).push(list[i]!));
  return { shared, owned };
}

/** Which bucket a key lives in, decided by the same predicate that serves it. */
export function mediaVisibilityOf(key: string): 'public' | 'private' {
  return isAnonymousPublicMediaKey(key) ? 'public' : 'private';
}

// ---------------------------------------------------------------------------
//  THE DELETE
// ---------------------------------------------------------------------------

export interface BlockedDeletion {
  code: string;
  table: string;
  count: number;
  remedy: string;
}

export interface DeletionResult {
  product_deleted: boolean;
  already_deleted: boolean;
  rows_deleted_by_table: Record<string, number>;
  rows_unlinked_by_table: Record<string, number>;
  media_keys_found: string[];
  r2_objects_shared_skipped: string[];
  /** Queued for R2 removal — ids in `media_cleanup_jobs`, to run after commit. */
  media_jobs: Array<{ id: string; key: string; visibility: 'public' | 'private' }>;
  blocked?: BlockedDeletion;
}

/** Why a blocked delete is a refusal and not an error the admin has to decode. */
export async function blockingReferences(db: DeletionDb, productId: string): Promise<BlockedDeletion | null> {
  // Asked together; the FIRST blocking reference in registry order still decides the answer.
  const counts = await Promise.all(
    BLOCKING_REFS.map(async (ref) => {
      const cols = await columnsOf(db, ref.table);
      if (!cols.has(ref.column)) return 0;
      const predicate = ref.match ?? `"${ref.column}" = ?1`;
      const guard = ref.where ? ` AND (${ref.where})` : '';
      const row = await db
        .prepare(`SELECT COUNT(*) AS n FROM "${ref.table}" WHERE ${predicate}${guard}`)
        .bind(productId)
        .first<{ n: number }>();
      return Number(row?.n ?? 0);
    })
  );
  for (let i = 0; i < BLOCKING_REFS.length; i++) {
    const ref = BLOCKING_REFS[i]!;
    const count = counts[i]!;
    if (count > 0) return { code: ref.code, table: ref.table, count, remedy: ref.remedy };
  }
  return null;
}

/**
 * THE PERMANENT DELETE, AS ONE COMMITTED SEQUENCE.
 *
 * Order matters and is not negotiable:
 *
 *   1. Confirm the product is there. Gone already is SUCCESS, not a 500 — the
 *      admin pressing Delete twice is the commonest way this is called, and the
 *      second press must be quiet.
 *   2. Refuse if a live object still depends on it, naming what to detach.
 *   3. COLLECT MEDIA KEYS while the rows that hold them still exist.
 *   4. Partition those keys into ours and shared.
 *   5. In ONE batch: record the cleanup jobs, delete every OWNED row in
 *      dependency order, null every HISTORY link, delete the product.
 *
 * R2 is touched only after that batch returns. D1 and R2 cannot share a
 * transaction, so the choice is which failure to prefer — and a file that
 * outlives its product is recoverable (the job retries, the scanner reports it)
 * while a product that outlives a deleted file is a broken catalogue page.
 */
/** Private engine tables, reported together as `pricing_engine` (never by their own names). */
const ENGINE_PRIVATE_TABLES: ReadonlySet<string> = new Set([
  'product_pricing_state', 'pricing_inputs', 'pricing_rules', 'pricing_sku_costs', 'pricing_direct_purchase',
  'pricing_price_points', 'pricing_preorder_discounts', 'pricing_v2_sku_results', 'pricing_legacy_snapshots',
  'pricing_v2_purchase_reviews', 'pricing_received_recovery',
  // 0218: the owner's supplier matches, typed prices and estimate bookkeeping (supplier data, invariant I6).
  'supplier_price_matches', 'supplier_price_manual', 'product_price_estimates', 'price_estimate_lines',
  // 0223: the owner's own supplier links — whether a product had any is supplier data too.
  'product_supplier_links',
  // 0247: the supplier feed link (the supplier's price is the owner's cost, invariant I6).
  'supplier_feed_links',
]);

/**
 * The guard token an explicit delete of a table must hold while the product
 * still exists, acquired and removed around that one DELETE in this same
 * atomic batch (so a failed deletion leaves no token behind):
 *   - the direct-purchase store (0186) needs the owner-input token even on a
 *     manual product;
 *   - the V2 price points and discount (0189) need the engine's price token,
 *     which their guards ask for whatever the product's mode;
 *   - the V2 legacy snapshot (0189) is append-only and refuses a delete while
 *     the product exists unless this deletion says so ('product-delete:').
 */
const DELETION_GUARDS: ReadonlyMap<string, (productId: string) => string> = new Map([
  ['pricing_direct_purchase', (id: string) => `pricing-input-owner:${id}`],
  ['pricing_price_points', (id: string) => `engine-price:${id}`],
  ['pricing_preorder_discounts', (id: string) => `engine-price:${id}`],
  ['pricing_legacy_snapshots', (id: string) => `product-delete:${id}`],
]);

export async function deleteProductPermanently(
  db: DeletionDb,
  productId: string,
  options: { newId: () => string } = { newId: () => crypto.randomUUID() }
): Promise<DeletionResult> {
  const scope = await openSchemaScope(db);
  schemaScopes.set(db, scope);
  try {
    return await deleteWithin(db, productId, options);
  } finally {
    if (schemaScopes.get(db) === scope) schemaScopes.delete(db);
  }
}

async function deleteWithin(
  db: DeletionDb,
  productId: string,
  options: { newId: () => string }
): Promise<DeletionResult> {
  const empty: DeletionResult = {
    product_deleted: false,
    already_deleted: true,
    rows_deleted_by_table: {},
    rows_unlinked_by_table: {},
    media_keys_found: [],
    r2_objects_shared_skipped: [],
    media_jobs: [],
  };

  const exists = await db.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first<{ id: string }>();
  if (!exists) return empty;

  const blocked = await blockingReferences(db, productId);
  if (blocked) return { ...empty, already_deleted: false, blocked };

  const found = await collectProductMediaKeys(db, productId);
  const { shared, owned } = await partitionSharedMedia(db, productId, found);

  const jobs = owned.map((key) => ({ id: options.newId(), key, visibility: mediaVisibilityOf(key) }));

  const statements: D1PreparedStatement[] = [];
  const ledger: Array<{ kind: 'job' | 'delete' | 'unlink' | 'guard' | 'preserve'; table: string }> = [];
  // A Worker can be deployed seconds before migration 0072 reaches D1. The
  // product row must still be deletable in that window; the returned in-memory
  // jobs let the route remove R2 objects immediately, while deployments with
  // the table keep the durable retry guarantee.
  const durableMediaJobs = await tableExists(db, 'media_cleanup_jobs');

  for (const job of durableMediaJobs ? jobs : []) {
    // OR IGNORE against the partial unique index on (object_key) WHERE pending:
    // deleting two products that shared a key in the same sweep, or retrying a
    // half-finished delete, must not queue the same object twice.
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO media_cleanup_jobs (id, object_key, visibility, reason, source_product_id)
           VALUES (?, ?, ?, 'product_delete', ?)`
        )
        .bind(job.id, job.key, job.visibility, productId)
    );
    ledger.push({ kind: 'job', table: 'media_cleanup_jobs' });
  }

  // Wage revisions still select their effective rules after a product goes
  // away. Preserve only the exact applicability facts, before deleting any
  // catalogue placement. The recursive reads run inside this deletion batch,
  // so concurrent catalogue edits cannot leave an unfenced stale snapshot.
  const [auditColumns, itemColumns, productColumns, catalogColumns, placementColumns] = await Promise.all([
    columnsOf(db, 'audit_log'), columnsOf(db, 'order_items'), columnsOf(db, 'products'),
    columnsOf(db, 'catalogs'), columnsOf(db, 'product_catalogs'),
  ]);
  if (['actor_id', 'action', 'target', 'detail'].every(c => auditColumns.has(c))
    && itemColumns.has('id') && itemColumns.has('product_id')) {
    // Exactly three placement sources keep this compound SELECT below D1's
    // five-term limit; absent schema fields contribute only a NULL row.
    const placementRows = placementColumns.has('product_id') && placementColumns.has('catalog_id')
      ? 'SELECT catalog_id AS id FROM product_catalogs WHERE product_id=?1' : 'SELECT NULL AS id WHERE 0';
    const mainCatalog = productColumns.has('category_id') ? 'category_id' : 'NULL';
    const subCatalog = productColumns.has('sub_category_id') ? 'sub_category_id' : 'NULL';
    const parents = catalogColumns.has('id') && catalogColumns.has('parent_id')
      ? 'SELECT id,parent_id FROM catalogs' : 'SELECT NULL AS id,NULL AS parent_id WHERE 0';
    statements.push(db.prepare(`WITH RECURSIVE
      catalog_parents(id,parent_id) AS (${parents}),
      placements(id) AS (${placementRows}
        UNION SELECT ${mainCatalog} FROM products WHERE id=?1
        UNION SELECT ${subCatalog} FROM products WHERE id=?1),
      ancestors(id) AS (
        SELECT id FROM placements WHERE id IS NOT NULL AND id<>''
        UNION SELECT c.parent_id FROM catalog_parents c JOIN ancestors a ON c.id=a.id
          WHERE c.parent_id IS NOT NULL AND c.parent_id<>''),
      depth_walk(start,id,seen,depth) AS (
        SELECT id,id,json_array(id),1 FROM ancestors
        UNION ALL SELECT w.start,c.parent_id,json_insert(w.seen,'$[#]',c.parent_id),w.depth+1
          FROM depth_walk w JOIN catalog_parents c ON c.id=w.id
          WHERE c.parent_id IS NOT NULL AND c.parent_id<>''
            AND NOT EXISTS(SELECT 1 FROM json_each(w.seen) visited WHERE visited.value=c.parent_id)),
      depths AS (SELECT start,MAX(depth) depth FROM depth_walk GROUP BY start)
      INSERT INTO audit_log(actor_id,action,target,detail)
      SELECT NULL,?2,i.id,json_object('version',1,'product_id',i.product_id,
        'catalog_depths',json((SELECT json_group_object(start,depth) FROM depths)))
      FROM order_items i WHERE i.product_id=?1`).bind(productId, DELETED_PRODUCT_FINANCE_SCOPE_ACTION));
    ledger.push({ kind: 'preserve', table: 'audit_log' });
  }

  for (const child of OWNED_TABLES) {
    if (!(await tableExists(db, child.table))) continue;
    // A guarded private store (DELETION_GUARDS) refuses a delete while the
    // product exists, even in manual mode. Acquire and remove its token in this
    // same atomic batch so explicit deletion works with foreign keys both on and off.
    const ownerGuard = DELETION_GUARDS.get(child.table)?.(productId) ?? null;
    if (ownerGuard) {
      statements.push(db.prepare('INSERT INTO ops_guards (id, ok) VALUES (?, 1)').bind(ownerGuard));
      ledger.push({ kind: 'guard', table: 'ops_guards' });
    }
    const where = 'column' in child.by ? `"${child.by.column}" = ?1` : child.by.sql;
    statements.push(db.prepare(`DELETE FROM "${child.table}" WHERE ${where}`).bind(productId));
    ledger.push({ kind: 'delete', table: child.table });
    if (ownerGuard) {
      statements.push(db.prepare('DELETE FROM ops_guards WHERE id = ?').bind(ownerGuard));
      ledger.push({ kind: 'guard', table: 'ops_guards' });
    }
  }

  // The membership snapshot names products, while history below clears live
  // catalogue links. Preserve the exact item-to-product identity before that
  // unlink, in this same batch, without changing any original benefit or money.
  const orderColumns = await columnsOf(db, 'orders');
  if (orderColumns.has('benefit_snapshot') && itemColumns.has('membership_discount_iqd') && itemColumns.has('membership_rule_id')) {
    statements.push(db.prepare(`UPDATE orders SET benefit_snapshot=json_set(benefit_snapshot,
      '$.${UNLINKED_MEMBERSHIP_PRODUCTS}',json_patch(
        CASE WHEN json_type(benefit_snapshot,'$.${UNLINKED_MEMBERSHIP_PRODUCTS}')='object'
          THEN json_extract(benefit_snapshot,'$.${UNLINKED_MEMBERSHIP_PRODUCTS}') ELSE '{}' END,
        (SELECT json_group_object(mi.id,mi.product_id) FROM order_items mi WHERE mi.order_id=orders.id AND mi.product_id=?1)))
      WHERE CASE WHEN json_valid(benefit_snapshot) THEN json_type(benefit_snapshot)='object' ELSE 0 END
        AND EXISTS(SELECT 1 FROM order_items mi WHERE mi.order_id=orders.id AND mi.product_id=?1
          AND mi.membership_discount_iqd>0 AND (${membershipDiscountAtLineSql('mi')})=0)`)
      .bind(productId));
    ledger.push({ kind: 'preserve', table: 'orders' });
  }

  for (const history of HISTORY_TABLES) {
    const cols = await columnsOf(db, history.table);
    const present = history.columns.filter((c) => cols.has(c));
    if (!present.length) continue;
    // The link is nulled; the row — and its own snapshot of what was bought —
    // stays exactly as it was. `WHERE <col> = ?` also makes this idempotent.
    statements.push(
      db
        .prepare(
          `UPDATE "${history.table}" SET ${present.map((c) => `"${c}" = NULL`).join(', ')} ` +
            `WHERE ${present.map((c) => `"${c}" = ?1`).join(' OR ')}`
        )
        .bind(productId)
    );
    ledger.push({ kind: 'unlink', table: history.table });
  }

  statements.push(db.prepare('DELETE FROM products WHERE id = ?1').bind(productId));
  ledger.push({ kind: 'delete', table: 'products' });

  const results = await db.batch(statements);

  const rows_deleted_by_table: Record<string, number> = {};
  const rows_unlinked_by_table: Record<string, number> = {};
  results.forEach((res, i) => {
    const entry = ledger[i];
    if (!entry) return;
    const changes = Number((res as { meta?: { changes?: number } }).meta?.changes ?? 0);
    // The engine's private tables are counted under one neutral name: their own
    // names are FINANCIAL_FIELDS keys (`pricing_inputs`, `pricing_rules`), and
    // this report reaches every admin who may delete a product.
    const reported = entry.kind === 'delete' && ENGINE_PRIVATE_TABLES.has(entry.table) ? 'pricing_engine' : entry.table;
    if (entry.kind === 'delete') rows_deleted_by_table[reported] = (rows_deleted_by_table[reported] ?? 0) + changes;
    else if (entry.kind === 'unlink') rows_unlinked_by_table[entry.table] = (rows_unlinked_by_table[entry.table] ?? 0) + changes;
  });

  return {
    product_deleted: (rows_deleted_by_table.products ?? 0) > 0,
    already_deleted: false,
    rows_deleted_by_table,
    rows_unlinked_by_table,
    media_keys_found: [...found],
    r2_objects_shared_skipped: shared,
    media_jobs: jobs,
  };
}

// ---------------------------------------------------------------------------
//  THE HALF THAT CANNOT BE IN THE TRANSACTION
// ---------------------------------------------------------------------------

export interface MediaCleanupEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  R2_PUBLIC?: R2Bucket;
  R2_PRIVATE?: R2Bucket;
}

export interface MediaCleanupOutcome {
  deleted: string[];
  failed: Array<{ key: string; error: string }>;
}

/** Product saves get enough time to commit after validating/staging a key. */
export const MEDIA_OBJECT_PROTECTION_MINUTES = 15;
/** R2 deletes are short; a longer lease only bounds recovery after a crash. */
export const MEDIA_OBJECT_CLAIM_MINUTES = 5;

const mediaGuardColumns = async (db: DeletionDb): Promise<Set<string>> =>
  columnsOf(db, 'media_object_guards');

/**
 * Linearize a product-media attachment against every destructive media path.
 *
 * The guard row exists independently of a cleanup job, which matters when an
 * attach starts first and a detach queues the same key a moment later. The
 * UPSERT and cleanup's claim UPDATE are mutually exclusive SQLite writes: the
 * winner either publishes a future protection or a non-empty claim token.
 */
export async function protectMediaObjectFromCleanup(
  db: DeletionDb,
  key: string,
  minutes = MEDIA_OBJECT_PROTECTION_MINUTES
): Promise<boolean> {
  if (!isSafeMediaKey(key)) return false;
  const columns = await mediaGuardColumns(db);
  if (!columns.has('protected_until') || !columns.has('claim_token') || !columns.has('claim_until')) {
    throw new Error('media_object_guards is not installed');
  }
  const modifier = `+${Math.max(1, Math.trunc(minutes))} minutes`;
  // A cleanup may finish between our first no-op UPSERT and read-back. One
  // retry then acquires protection after the claim was released.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await db.prepare(
      `INSERT INTO media_object_guards
         (object_key, protected_until, claim_token, claim_until, updated_at)
       VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ','now', ?), '', '', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(object_key) DO UPDATE SET
         protected_until = max(media_object_guards.protected_until, excluded.protected_until),
         updated_at = excluded.updated_at
       WHERE media_object_guards.claim_token = ''`
    ).bind(key, modifier).run();
    const row = await db.prepare(
      `SELECT claim_token,
              CASE WHEN protected_until > strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END AS protected
         FROM media_object_guards WHERE object_key = ? LIMIT 1`
    ).bind(key).first<{ claim_token: string; protected: number }>();
    if (!row) throw new Error('media object guard could not be persisted');
    if (String(row.claim_token ?? '') !== '') return false;
    if (Number(row.protected ?? 0) === 1) return true;
  }
  return false;
}

/**
 * Atomically claim a key only when no attachment currently protects it.
 * Expired claims are recoverable by another cleanup; attachments themselves
 * never ignore a stale-looking token because its owner may still be deleting.
 */
export async function claimMediaObjectForCleanup(db: DeletionDb, key: string): Promise<string | null> {
  if (!isSafeMediaKey(key)) return null;
  const columns = await mediaGuardColumns(db);
  if (!columns.has('protected_until') || !columns.has('claim_token') || !columns.has('claim_until')) return null;
  await db.prepare(
    `INSERT OR IGNORE INTO media_object_guards
       (object_key, protected_until, claim_token, claim_until)
     VALUES (?, '', '', '')`
  ).bind(key).run();
  const token = `cleanup_${crypto.randomUUID()}`;
  const result = await db.prepare(
    `UPDATE media_object_guards
        SET claim_token = ?,
            claim_until = strftime('%Y-%m-%dT%H:%M:%fZ','now', ?),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE object_key = ?
        AND (protected_until = '' OR protected_until <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        AND (
          claim_token = ''
          OR claim_until = ''
          OR claim_until <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
        )`
  ).bind(token, `+${MEDIA_OBJECT_CLAIM_MINUTES} minutes`, key).run();
  const changes = Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0);
  return changes > 0 ? token : null;
}

/** Release only the lease this cleanup invocation owns. */
export async function releaseMediaObjectCleanupClaim(
  db: DeletionDb,
  key: string,
  token: string
): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE media_object_guards
        SET claim_token = '', claim_until = '',
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE object_key = ? AND claim_token = ?`
  ).bind(key, token).run();
  return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) === 1;
}

/**
 * RUN THE QUEUED BUCKET DELETIONS AND CLOSE THE JOBS.
 *
 * A failure here is recorded, never thrown outward: the product is already gone
 * and telling the admin the delete failed would be a lie. The job stays
 * `pending` with its error and attempt count, and the same function run again
 * (by the retry sweep, or by a second Delete press) finishes it.
 *
 * A MISSING OBJECT IS SUCCESS. R2's `delete` does not distinguish, and neither
 * should we: the job's goal is "this key is not in the bucket", and a key that
 * was never written — an image row whose upload failed — already satisfies it.
 */
export async function runMediaCleanup(
  env: MediaCleanupEnv,
  jobs: Array<{ id: string; key: string; visibility: 'public' | 'private' }>
): Promise<MediaCleanupOutcome> {
  const out: MediaCleanupOutcome = { deleted: [], failed: [] };
  const mark = async (sql: string, values: unknown[]): Promise<void> => {
    try {
      await env.DB.prepare(sql).bind(...values).run();
    } catch (error) {
      // Compatibility for the deploy-before-migrate window described above.
      // Do not turn a successful bucket delete into a failed product delete
      // merely because the optional retry ledger has not landed yet.
      const message = error instanceof Error ? error.message : String(error);
      if (!/no such table|media_cleanup_jobs/i.test(message)) throw error;
    }
  };
  for (const job of jobs) {
    let claim: string | null = null;
    try {
      claim = await claimMediaObjectForCleanup(env.DB, job.key);
      if (!claim) {
        out.failed.push({ key: job.key, error: 'media object is protected by an attach or another cleanup' });
        continue;
      }
      await deleteMediaObject(env, job.visibility, job.key);
      out.deleted.push(job.key);
      if (!(await releaseMediaObjectCleanupClaim(env.DB, job.key, claim))) {
        throw new Error('media cleanup claim ownership was lost before release');
      }
      claim = null;
      await mark(
        `UPDATE media_cleanup_jobs
            SET state = 'done', attempts = attempts + 1, last_error = '',
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE object_key = ? AND state = 'pending'`,
        [job.key]
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      out.failed.push({ key: job.key, error: message });
      if (claim) {
        try {
          await releaseMediaObjectCleanupClaim(env.DB, job.key, claim);
          claim = null;
        } catch {
          // Keep the job pending. Cleanup can recover this claim after expiry;
          // an attach must remain blocked while ownership is uncertain.
        }
      }
      await mark(
        `UPDATE media_cleanup_jobs
            SET attempts = attempts + 1, last_error = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE object_key = ? AND state = 'pending'`,
        [message.slice(0, 400), job.key]
      );
    }
  }
  return out;
}

const mediaCleanupDueSql = (columns: Set<string>): string =>
  columns.has('not_before')
    ? `(not_before = '' OR not_before <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    // Rolling-deploy fallback before 0099: ingest renews `created_at` on any
    // preexisting job for its content key, so every cron job observes the same
    // short claim grace even without the new column. Product-delete's inline
    // cleanup receives its jobs directly and is not delayed by this reader.
    : `created_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')`;

/**
 * Re-check a selected job immediately before R2 deletion. Ingest can renew an
 * old pending job after a cleanup run selected its page; honoring that renewal
 * here closes the page-read -> delete window and also makes overlapping drains
 * stop after the first one closes a row.
 */
export async function mediaCleanupJobStillDue(db: DeletionDb, key: string): Promise<boolean> {
  const columns = await columnsOf(db, 'media_cleanup_jobs');
  if (columns.size === 0) return false;
  const row = await db.prepare(
    `SELECT 1 AS x FROM media_cleanup_jobs
      WHERE object_key = ? AND state = 'pending' AND ${mediaCleanupDueSql(columns)} LIMIT 1`
  ).bind(key).first<{ x: number }>();
  return !!row;
}

/** Pending jobs, oldest first — what the retry sweep and the report both read. */
export async function pendingMediaCleanup(
  db: DeletionDb,
  limit = 200
): Promise<Array<{ id: string; key: string; visibility: 'public' | 'private'; attempts: number }>> {
  const columns = await columnsOf(db, 'media_cleanup_jobs');
  if (columns.size === 0) return [];
  const rows = await db
    .prepare(
      `SELECT id, object_key, visibility, attempts FROM media_cleanup_jobs
        WHERE state = 'pending' AND ${mediaCleanupDueSql(columns)} ORDER BY created_at LIMIT ?`
    )
    .bind(limit)
    .all<{ id: string; object_key: string; visibility: string; attempts: number }>();
  return (rows.results ?? []).map((r) => ({
    id: String(r.id),
    key: String(r.object_key),
    visibility: r.visibility === 'private' ? 'private' : 'public',
    attempts: Number(r.attempts ?? 0),
  }));
}

/**
 * THE EDGE STILL HAS THE PICTURE.
 *
 * `/files/*` participates in `caches.default` with a one-year `immutable`
 * lifetime, which is honest for a key that never changes its bytes — but a
 * DELETED key must stop being served, and an immutable entry would outlive the
 * object by up to a year. Each removed key's URL — and the entries of its
 * small copies — is dropped from the colo cache that this request landed in.
 *
 * SCOPE, STATED PLAINLY: `caches.default.delete` is per-colo. It clears the
 * cache of the datacentre serving the admin's own request, not every edge
 * worldwide — a global purge needs the zone-level Cloudflare API and a token
 * this Worker deliberately does not carry. Other colos stop serving the file
 * when their entry expires or is evicted, and an origin miss then 404s because
 * the object is gone. The returned list is what was actually invalidated, not
 * what we wish had been.
 */
export async function invalidateMediaCache(origin: string, keys: string[]): Promise<string[]> {
  const cache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default ?? null : null;
  if (!cache) return [];
  const invalidated: string[] = [];
  const base = origin.replace(/\/+$/, '');
  for (const key of keys) {
    const generation = isRewritableMediaKey(key) ? REWRITABLE_EDGE_GENERATION : null;
    const plain = `${base}/files/${key}`;
    const urls = [plain, ...(generation ? [`${plain}?__edge=${generation}`] : []), ...variantEdgeUrls(base, key, generation)];
    const outcomes = await Promise.all(
      urls.map((url) =>
        cache.delete(url).then(
          (gone) => (gone ? url : null),
          // A cache that refuses a delete is not a reason to fail a delete that
          // has already committed.
          () => null
        )
      )
    );
    for (const url of outcomes) if (url) invalidated.push(url);
  }
  return invalidated;
}

/**
 * AND ITS SMALL COPIES. `/files/<key>?w=` answers are edge entries of their own
 * (worker/routes/uploads.ts `imageVariantCacheKey`) — one per width and format,
 * under the current key and the older one without `v` — and each would keep
 * answering for a year in this data centre after the picture was deleted.
 * Only a public still picture has copies.
 */
function variantEdgeUrls(origin: string, key: string, generation: string | null): string[] {
  const ext = /\.(webp|jpe?g|png)$/i.exec(key)?.[1]?.toLowerCase();
  if (!ext || !isAnonymousPublicMediaKey(key)) return [];
  const formats = ['avif', 'webp', ...(ext === 'png' ? ['png'] : ext === 'webp' ? [] : ['jpeg'])];
  const urls: string[] = [];
  for (const width of IMAGE_VARIANT_WIDTHS) {
    for (const format of formats) {
      urls.push(variantEdgeUrl(origin, key, width, format, { generation }));
      urls.push(variantEdgeUrl(origin, key, width, format, { generation, legacy: true }));
    }
  }
  return urls;
}

// ---------------------------------------------------------------------------
//  THE SCANNER — WHAT EARLIER DELETES LEFT BEHIND
// ---------------------------------------------------------------------------

/**
 * WHAT IS ALREADY BROKEN, BEFORE ANYTHING IS TOUCHED.
 *
 * Every delete before this module ran two statements, so the live database
 * holds residue that the new path will never create: option rows, colours,
 * images, facets and reviews whose product is gone, and R2 objects nothing
 * references. This reports them.
 *
 * IT DEFAULTS TO A DRY RUN AND THE OWNER ASKED FOR EXACTLY THAT. Nothing is
 * deleted unless `dryRun: false` is passed explicitly, and even then the caller
 * has to have seen the report first — the admin route refuses a destructive run
 * without an `acknowledge` token matching the dry run's own counts.
 */
export interface OrphanGroup {
  table: string;
  column: string;
  orphan_rows: number;
  sample_ids: string[];
}

export interface OrphanReport {
  dry_run: boolean;
  dangling_rows: OrphanGroup[];
  orphan_r2_objects: Array<{ key: string; bytes: number; uploaded: string | null }>;
  r2_scanned: number;
  /** True when the R2 listing hit its cap — the report is a floor, not a total. */
  r2_truncated: boolean;
  pending_media_jobs: number;
  totals: { orphan_rows: number; orphan_r2_objects: number; orphan_bytes: number };
  /** Populated only on a destructive run. */
  removed?: { rows_by_table: Record<string, number>; r2_objects: string[] };
}

/** How many R2 objects one scan will look at. Stated in the report, never silent. */
export const ORPHAN_SCAN_R2_LIMIT = 2_000;

/**
 * A row is an orphan when the id it names is not there any more. Expressed once,
 * per registry entry, so a table added to the registry is scanned automatically.
 */
const ORPHAN_PARENTS: Record<string, { column: string; parent: string; parentKey: string }> = {
  product_id: { column: 'product_id', parent: 'products', parentKey: 'id' },
  color_id: { column: 'color_id', parent: 'product_colors', parentKey: 'id' },
  option_id: { column: 'option_id', parent: 'product_option_values', parentKey: 'id' },
  cart_item_id: { column: 'cart_item_id', parent: 'cart_items', parentKey: 'id' },
  // The printer end of `product_printer_fits` (0148) — the only OWNED table
  // with this column, so it cannot be read as anyone else's printer.
  printer_id: { column: 'printer_id', parent: 'products', parentKey: 'id' },
};

export async function scanProductOrphans(
  db: DeletionDb,
  bucket: R2Bucket | null,
  options: { dryRun?: boolean; r2Limit?: number } = {}
): Promise<OrphanReport> {
  const dryRun = options.dryRun !== false;
  const r2Limit = options.r2Limit ?? ORPHAN_SCAN_R2_LIMIT;

  const dangling: OrphanGroup[] = [];
  const scanned = new Set<string>();

  for (const entry of OWNED_TABLES) {
    const cols = await columnsOf(db, entry.table);
    if (!cols.size) continue;
    for (const [col, parent] of Object.entries(ORPHAN_PARENTS)) {
      if (!cols.has(col)) continue;
      const mark = `${entry.table}.${col}`;
      if (scanned.has(mark)) continue;
      scanned.add(mark);
      const idCol = cols.has('id') ? 'id' : col;
      const rows = await db
        .prepare(
          `SELECT "${idCol}" AS ident FROM "${entry.table}"
            WHERE "${col}" IS NOT NULL
              AND "${col}" NOT IN (SELECT "${parent.parentKey}" FROM "${parent.parent}")`
        )
        .all<{ ident: unknown }>();
      const found = rows.results ?? [];
      if (!found.length) continue;
      dangling.push({
        table: entry.table,
        column: col,
        orphan_rows: found.length,
        sample_ids: found.slice(0, 10).map((r) => String(r.ident)),
      });
    }
  }

  // Every key the database still points at, so an R2 object can be judged.
  const referenced = new Set<string>();
  for (const source of MEDIA_COLUMNS) {
    const cols = await columnsOf(db, source.table);
    if (!cols.has(source.column)) continue;
    const rows = await db
      .prepare(`SELECT "${source.column}" AS v FROM "${source.table}" WHERE "${source.column}" IS NOT NULL`)
      .all<{ v: unknown }>();
    for (const row of rows.results ?? []) {
      const key = mediaKeyFromRef(row.v);
      // Same gate as the collector above — the orphan scanner compares the two
      // sets, so a junk string on one side and not the other reads as an orphan
      // and gets proposed for deletion.
      if (key && isSafeMediaKey(key)) referenced.add(key);
    }
  }
  // The import's holders (0194/0195): an object named only by an in-the-box
  // item, or only by an import item's staged media, is not an orphan.
  for (const source of [...MEDIA_JSON_ROW_COLUMNS, ...MEDIA_STAGED_COLUMNS]) {
    const cols = await columnsOf(db, source.table);
    if (!cols.has(source.column)) continue;
    const rows = await db
      .prepare(`SELECT "${source.column}" AS v FROM "${source.table}" WHERE "${source.column}" IS NOT NULL AND "${source.column}" <> ''`)
      .all<{ v: unknown }>();
    for (const row of rows.results ?? []) {
      if (typeof row.v !== 'string') continue;
      let parsed: unknown = row.v;
      if ('by' in source) {
        try {
          parsed = JSON.parse(row.v);
        } catch {
          parsed = row.v;
        }
        for (const k of mediaKeysInJson(parsed)) referenced.add(k);
      } else {
        const key = mediaKeyFromRef(row.v);
        if (key && isSafeMediaKey(key)) referenced.add(key);
      }
    }
  }
  const productCols = await columnsOf(db, 'products');
  const jsonCols = MEDIA_JSON_COLUMNS.filter((c) => productCols.has(c));
  if (jsonCols.length) {
    const rows = await db.prepare(`SELECT ${jsonCols.map((c) => `"${c}"`).join(', ')} FROM products`).all<Record<string, unknown>>();
    for (const row of rows.results ?? []) {
      for (const col of jsonCols) {
        const raw = row[col];
        if (typeof raw !== 'string' || !raw.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = raw;
        }
        for (const k of mediaKeysInJson(parsed)) referenced.add(k);
      }
    }
  }

  /**
   * `uploaded` is carried so a caller can tell a STAGED upload from an orphan.
   *
   * An object written minutes ago may be sitting in an admin's open product
   * form, where the only thing naming it is React state — no row in this
   * database can point at it until Save. The scan cannot know that; the
   * partition that decides what may be destroyed can, given the date. See
   * `SWEEP_MIN_AGE_MS` in worker/lib/mediaRefs.ts.
   */
  const orphanObjects: Array<{ key: string; bytes: number; uploaded: string | null }> = [];
  let r2Scanned = 0;
  let truncated = false;
  if (bucket) {
    let cursor: string | undefined;
    do {
      const page: R2Objects = await bucket.list({ prefix: 'products/', cursor, limit: 500 });
      for (const obj of page.objects) {
        r2Scanned += 1;
        if (!referenced.has(obj.key)) {
          const uploaded = obj.uploaded instanceof Date ? obj.uploaded.toISOString() : null;
          orphanObjects.push({ key: obj.key, bytes: Number(obj.size ?? 0), uploaded });
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
      if (r2Scanned >= r2Limit && cursor) {
        truncated = true;
        break;
      }
    } while (cursor);
  }

  const pending = await db
    .prepare(`SELECT COUNT(*) AS n FROM media_cleanup_jobs WHERE state = 'pending'`)
    .first<{ n: number }>()
    .catch(() => null);

  const report: OrphanReport = {
    dry_run: dryRun,
    dangling_rows: dangling,
    orphan_r2_objects: orphanObjects,
    r2_scanned: r2Scanned,
    r2_truncated: truncated,
    pending_media_jobs: Number(pending?.n ?? 0),
    totals: {
      orphan_rows: dangling.reduce((n, g) => n + g.orphan_rows, 0),
      orphan_r2_objects: orphanObjects.length,
      orphan_bytes: orphanObjects.reduce((n, o) => n + o.bytes, 0),
    },
  };

  if (dryRun) return report;

  const rows_by_table: Record<string, number> = {};
  for (const group of dangling) {
    const parent = ORPHAN_PARENTS[group.column];
    if (!parent) continue;
    const res = await db
      .prepare(
        `DELETE FROM "${group.table}"
          WHERE "${group.column}" IS NOT NULL
            AND "${group.column}" NOT IN (SELECT "${parent.parentKey}" FROM "${parent.parent}")`
      )
      .run();
    rows_by_table[group.table] = (rows_by_table[group.table] ?? 0) + Number(res.meta?.changes ?? 0);
  }
  const removedKeys: string[] = [];
  if (bucket) {
    for (const obj of orphanObjects) {
      try {
        await bucket.delete(obj.key);
        removedKeys.push(obj.key);
        // Its small copies (worker/lib/variantKeys.ts) go with it, or
        // `/files/<key>?w=` would keep answering for a removed picture.
        await deleteVariantsIn(bucket, obj.key);
      } catch {
        // Reported by the next scan; never fails the sweep.
      }
    }
  }
  report.removed = { rows_by_table, r2_objects: removedKeys };
  return report;
}
