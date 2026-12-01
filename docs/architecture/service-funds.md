# Service Funds — data model and accounting (all five stages)

Owner spec «Service Funds, Warranty Reserve & Employee Commission Management V1.0» (2026-12-01; `D:\lv-tmp\funds\SPEC.md`).
DECISIONS rows 372 (stage 1) to 376. This file is the contract later stages build on; stage 1 ships §1–§4.

Owner rulings: the Warranty Reserve backfills from warranties sold since 2026-11-22, counting collected cash only;
Finance Manager / Operations Manager roles as in the spec (payout approval and reserve release stay with the owner);
packaging / inspection commissions also for orders since 2026-11-22 (recalculated once, owner approves before payable);
each stage live when the full gate is green; the spec overrides row 364 R1 («services profit is the shop's») for the
services that pay employees.

## 0. Principle: no parallel systems

| Spec entity | Is / will be |
| --- | --- |
| service_definitions (customer price) | `printerServices` config (`admin_settings`, `packages/pricing/src/printerServices.ts`) — unchanged. `service_definitions` (0246) only maps a service key to its fund. |
| order snapshot | `order_items.services_snapshot` (0234) — the frozen per-unit fee of each service, after the PRO discount. |
| service_tasks | `order_service_tasks` (0234) — packaging / inspection / academy, one per line and kind. Stage 2 adds `service_task_assignments`. |
| payments / COD | `finance_collections`, `finance_refund_facts`, `orders.due_on_delivery_iqd` / `gini_paid_iqd`. |
| employees, wallets, payouts | `finance_staff`, `finance_order_costs` (accrued wages), `finance_staff_payments`, withdrawals — commissions become cost rows there (stage 2). |
| financial_ledger_entries | `accounting_entries` / `accounting_lines` via `journalPlan` — the one writer. |
| financial_audit_logs | `audit_log` (`auditStatements`), in the same batch as the money. |
| warranty_policies / claims / claim expenses | `order_item_units`, `warranty_claims`, `service_claim_costs` (0236), `care_claim_benefits` — stage 4 links claim costs to the reserve. |
| packaging materials | ordinary products + `inventory_lots` (FIFO cost) — stage 3 adds `packaging_material_usage`. |
| roles | `ops_permissions` capabilities + `admin_capability_grants` (0204) — stage 5. |

## 1. Funds, definitions, rules (stage 1, migration 0246)

- `service_funds` — id, unique `code`, kind `reserve | service | custom`, names ar/en/ckb, active, sort. Never deleted;
  code/kind never change (triggers). Seeded: `warranty_reserve` (reserve), `extra_packaging`, `printer_inspection`,
  `levo_academy`. The owner creates `custom_*` funds from the screen (`POST /funds`, one per form request id).
- `service_definitions` — service key → fund. **Levo Care feeds the Warranty Reserve**: Care is a claim obligation of
  the same kind (a discount on a part after the warranty), its claims are paid from the same pool, and every allocation
  keeps `service_key = 'care'`, so reports still separate it. Moving Care to its own fund later is one new fund + one
  definition change for new orders (allocations already made keep their fund).
- `service_fund_rule_versions` — per fund, IMMUTABLE versions: `employee_pct + levonis_pct + reserve_pct = 100`,
  `employee_fixed_iqd` (per unit, taken first, never above the pool), `basis` gross | net, `expenses_from`
  pool | levonis_share, `approval_required`, `effective_from`. Seeds (v1, from 2026-11-22): warranty 0/0/100 gross;
  packaging 50/50/0 net; inspection 70/30/0 gross, expenses from Levonis's share; academy 0/100/0. An order takes the
  version in force when it was placed (`ruleInForce`), so a rule change never alters a confirmed commitment. Stage 2
  adds the per-employee / per-model scope columns as a new table keyed by rule version (rules stay immutable).

## 2. Allocations — expected revenue (stage 1)

`order_service_allocations` — one row per order line × service (`UNIQUE(order_item_id, service_key)`), immutable:
qty, `unit_fee_iqd` (frozen), `gross_iqd = qty × fee`, `allocated_iqd`, fund, rule version, package, `order_day`.

    base       = what the customer pays for the line before later price changes (original_net_goods: after coupons,
                 the member's discount and points)
    services   = min(gross_line, floor(base × gross_line / line_total))          R1's proportional rule (printerPart.ts)
    service_i  = allocateExact(services, fees)_i ≤ qty × fee_i

So a discount is carried by the printer and its services in proportion (the default; a `method = 'custom'` allocation
is reserved for stage 2's owner override), a free / promotional service is a row at 0 (a commission on it is a
company-funded expense, never revenue), and Σ allocations ≤ what the line charged. The package price does not change
this: packages have no package discount (owner ruling) and the price anchor only moves the printer's part.

Written by `syncOrderServiceFunds` within a minute of checkout (the minute tick, `drainServiceFunds`) and by
`reconcileFinanceOrder`. Determinism makes the delay harmless: the snapshot, the base and the rule version of the
order's day are all fixed at checkout. A cancelled order that never had an allocation gets none; an allocation is
deleted only with a cancelled order that never collected (`orderDeletion.ts`, trigger).

## 3. Fund transactions — collected money (stage 1)

`service_fund_transactions` — append-only (update/delete abort), signed IQD, `event_key UNIQUE`, `reversal_of`,
`txn_day` (Baghdad), kinds:

| kind | stage | meaning |
| --- | --- | --- |
| collection | 1 | the order became paid: + the allocation's collected share |
| refund | 1 | the line's retained revenue fell (return / refund) while paid |
| reversal | 1 | cancelled, or a collection undone: back to 0 (`reversal_of` the last collection) |
| expense | 3 | approved direct expense charged to the fund (materials, claim costs, test filament) |
| release | 4 | owner-approved release of reserve after reviewing obligations |
| transfer | 4 | between funds (two rows, one key prefix) |
| adjustment | 3 | owner correction with a reason |
| allocation | — | reserved for memo rows; never counted in balances |

**Collected** = the order is `delivered` and its collections cover it: non-bank collections ≥ `due_on_delivery_iqd`
and bank collections ≥ `gini_paid_iqd − gini refunds` (wallet / points are paid at checkout). Then each allocation's
target = the services' share of what the line RETAINS (`splitServicedLine` arithmetic: after coupons, points, price
changes and refunds), else 0. The sync appends `target − current` under `sf:<line>:<service>:<n>`, fenced on the balance it
was computed from — re-runs, duplicate webhooks and concurrent ticks write nothing twice. Days: a collection is dated
the day the order became paid (latest of delivery and last collection), a refund its refund day, a reversal today.

Hooks: `reconcileFinanceOrder` (every collection, refund, cancel, delivery path) calls the sync with the profit read it
already holds; the minute tick finds anything else (a courier transfer, a return, the backfill) through
`service_fund_order_state.fingerprint` (status, delivery, payment split, collections, refunds, returns, owner
corrections). Unpaid COD never increases a balance.

Figures (`GET /api/admin/service-funds/*`): collected / refunds / expenses / net per period by `txn_day`; balance =
Σ movements up to the period's end; expected = allocations of non-cancelled orders with nothing collected and never
refunded; earmarked = allocations of orders placed in the period.

## 4. Accounting treatment

- Service revenue is recognised ONCE, as today: the printer line's price (services inside it) is goods revenue 4000 at
  delivery (`sale:` entry). Allocations and fund movements post nothing to the journal.
- **A fund is an internal earmark (sub-ledger), not a liability account.** Choosing a liability (Dr 4000 / Cr 2xxx)
  would restate revenue already recognised and every margin the reports, investors and wages read (rows 313–318, 364),
  and the commercial warranty is earned at sale under the existing books. The reserve is therefore an appropriation
  memo of retained profit: shown beside the books, reconciled to them (Σ collected ≤ the lines' goods revenue), never
  distributed automatically as profit. If the owner later wants it on the balance sheet, stage 4 can add one equity
  appropriation entry per month (Dr 3xxx retained earnings / Cr 3xxx warranty reserve) — still not an expense.
- Fund **expenses** (stage 3–4) are real costs posted once by their existing writers (operating expenses, inventory
  consumption at FIFO cost, `service_claim_costs` as R3 general expenses); the fund row only charges them to the pot.
  An inventory purchase is never also a fund expense: only the consumption is (no double counting of acquisition and
  consumption).
- **Commissions** (stage 2): accrual Dr 5xxx service commission expense / Cr 2100 staff payables when payable
  (completed, approved, paid by the customer); payment Dr 2100 / Cr 1000 settles the payable only and does not reduce
  profit again. A reversal reverses the accrual. Payouts above the payable balance are refused.

## 5a. Stage 2 as built (DECISIONS row 373, migration 0248)

- **Tasks.** `order_service_tasks` keeps `status` (open / done / cancelled) as the dispatch truth and the done-final
  trigger; it gains `work_status` (open / assigned / in_progress / failed / completed / overridden), `started_at`,
  `override_reason`. A failed inspection stays `open`, so `trg_orders_inspection_gate` keeps blocking until a passing
  re-inspection or the owner's override (status done, work overridden, a `service_task_reviews` row 'override' with the
  reason, audited). `service_task_assignments` (task × finance_staff, pct | fixed; Σ pct ≤ 100 by trigger; Σ fixed ≤ the
  pool by the route; frozen once the completion is approved). Reviews are append-only, one approval per task.
- **Inspection.** `service_inspection_reports` (one per attempt: checklist JSON from
  `packages/contracts/src/inspectionChecklist.ts`, AMS item only for multi-material lines, serial + `device_serials`
  check, notes, defects, test object) and `service_inspection_files` (claims/<inspector>/… keys from
  `POST /api/devices/claims/upload`; a media source in mediaRefs). The customer sees the passing report
  (`GET /api/orders/:id` → `inspection_reports`) and may open its printer / test-print / video files only.
- **Commissions.** `service_commissions` (task × staff): base = the allocation's collected money (or its earmark before
  payment, 0 once the order ended); pool = rule (frozen on the allocation) fixed-first then percent, of gross or of net
  (net, or expenses charged to the pool, subtract the fund's `expense` movements of the allocation); split by the
  assignments. Status per `commissionStatus`. On payable it accrues ONCE into `finance_order_costs` (id `oc_<commission>`,
  `rule_id svc_commission:<service>:<staff>`, `group_key service_commission`, state approved, operating expense in
  `exp_service_commissions`, Dr 5100 / Cr 2100 under `order-cost:<id>`); later changes are `finance_cost_adjustments`
  (kind recalculation, key `svc:<cost>:<n>`) with the journal `svc-commission-adjust:<id>`. Participant / investor profit
  and their fingerprints skip `group_key='service_commission'`. Payouts: `finance_staff_payments` (+ `method`,
  `reference`) allocated only to commission costs, Dr 2100 / Cr 1000, never above payable. Sync: the minute tick's own
  read (`syncOrderServiceFunds` → `syncOrderCommissions`) and every task / review / payout route; the reconcile hook does
  not accrue (it forgets the fingerprint, so the tick comes within a minute).
- **The work wallet.** Commissions ARE work-earnings rows (`finance_order_costs`, staff side): «أرباحي», the people
  screens, withdrawals and statements read them as wages; `/api/finance-earnings/commissions` adds the commission view
  (own rows only). Each commission row exposes `accrued_at` / `available_at` (the day it became payable) for the wallets
  stage to map Pending (estimated … pending_approval) → Available (payable / partially paid) → Withdrawn (paid) →
  Cancelled / Refunded (reversed, by reason) → Adjusted (an adjustment row on its cost).

## 6. The wallets (DECISIONS row 379, migration 0249)

Owner rulings (2026-12-01): printer lines are withdrawable 7 days after delivery, other goods and services at once —
work earnings and investor profit alike; work earnings (wages + commissions) also wait for the order's cash (COD
recorded / Gini remitted), then the hold; audit corrections only with the owner's approval, an overpayment netted
against future earnings only when the owner ticks it; a preparation wage and a service commission on one line both pay.

- **One ledger.** `participantSources` still reads every earning row; it now also carries, per row,
  `release_pending_iqd` / `release_wait` (collection | hold) / `release_day` from `finance_hold_policies` — the version
  in force on the order's DELIVERY day (scope printer = a line under a printer catalog, an order-level wage on an order
  with one; service = a commission; goods otherwise). The hold lowers what is available, never the net; a settled wage
  (row 306) is never held; a reservation made before the hold stays valid. Investor profit: the result rows of sales
  still inside the hold, except those already held by the «being redone» rule (`investorResultHeldSql`).
- **Statuses** (`earningStatus`, per row, server-side): pending (reason + expected day) / available / withdrawn / held /
  cancelled / refunded / adjusted (also a tag). `participantSummary.wallets.{work,investor}` = the ledgers by status.
  «أرباحي», People, the staff card, Payroll, the withdrawal dialog and the owner's order detail (effective amounts) all
  read these; none keeps a formula of its own.
- **Withdrawals** carry `wallet` (work | investor, immutable). A wallet request allocates only to its own kind; a legacy
  wallet-less request is stamped when it drew on one kind, else reads «mixed» from its allocations and pays as before.
- **The wage audit** (`wageAudit.ts`): runs → findings (missing / wrong / duplicate / orphan / settled / unverifiable)
  → the owner's decisions; an approval appends a `finance_cost_adjustments` row keyed `audit:<run>:<finding>` (cause
  `audit`; kind recalculation for a wrong amount, manual for a duplicate / orphan / settled row) or the missing wage row,
  with journal 5100/2100 and audit_log, fenced on the amount the run read; a correction row records the overpayment and
  whether it was netted. A wage reversed by hand keeps its key: the planner no longer re-creates it (brief §C4).

## 5. Later stages (data model)

- **Stage 2 — commissions & tasks.** `service_task_assignments` (task × staff, share pct | fixed, Σ ≤ pool),
  `employee_commissions` (allocation × staff × rule version; statuses estimated → pending_completion →
  pending_payment → pending_approval → payable → partially_paid → paid | reversed; amount from the frozen rule: fixed
  first, then pct of gross or of net; no negative commission — a loss is recorded on the fund), accrual into
  `finance_order_costs` / staff payable so existing payouts, statements and wallets carry it; backfill since
  2026-11-22, owner approves. Inspection: payable only when the task is done, approved and the order paid.
- **Stage 3 — expenses & materials.** `service_expenses` (fund, category, amount, order | claim, staff, receipt key,
  approval), `packaging_material_usage` (order × product × qty × FIFO cost from `inventory_lots`), allocation of bulk
  materials across orders with an auditable method; `expense` / `adjustment` movements.
- **Stage 4 — warranty reserve.** Warranty view over units / claims; `service_claim_costs` charged to the reserve
  (`expense`), parts at inventory cost; outstanding commitments, available-after-commitments, minimum threshold and
  alerts; owner-only `release` / `transfer`.
- **Stage 5 — roles & reports.** Capabilities `funds_finance` (finance manager: read, review expenses, commissions,
  settlements) and `funds_operations` (assign tasks, approve completion, operational costs); employees see their own
  tasks and commissions only; owner keeps rules, releases and payout approval. Monthly report and alerts (§14).
