# Community checkout

## Buyer and merchant flow

The cart groups community products by store. The storefront sheet shows its own items and links to the full cart when other stores have lines. In the full cart, buyers can keep a shop for later by deselecting it. Official LEVONIS products still use their own pricing, shipping and checkout rules.

The selected shops use a single saved address and one fulfilment choice. The checkout displays each store’s delivery charge, preparation time, items and total. The total delivery charge is the sum of those fees. Pickup requires coverage from every selected shop. An unsupported address blocks confirmation and identifies the store. Buyers can change the address or return to the cart to select different stores. Each shop handles its own shipment and tracking. The buyer can open a sibling shipment from the tracking section of an order after refresh. Other users and staff do not receive sibling links. There is no physical parcel consolidation service.

Each checkout supports one coupon for its issuing store. Its minimum and discount apply only to goods from that shop. The worker computes all amounts and verifies store and product ownership, private-product access, stock and delivery. A changed quote requires confirmation again.

## Payment and cancellation

Full payment from the Levo wallet is always available. A merchant can also enable a fixed advance in IQD, half or a quarter upfront, payment on receipt, and payment of the delivery fee alone. The buyer chooses at checkout. The shop's defaults cover its regular products together. Each private chat product has its own options. For a new agreement, full payment is initially selected. Pre-0281 chat products keep their previous initial selection and the buyer can switch to full payment.

A store charges delivery once. Within the store, the checkout allocates the coupon discount and delivery fee in proportion to the goods subtotal for each group. It uses cumulative whole-dinar shares so that they add up exactly. Half and quarter advances use the group's discounted total with its share of delivery, rounded up. A fixed advance must be less than that total. Delivery-only requires a positive delivery fee below the total. Paying only delivery for all groups pays that single fee. Each group shows its own choices. The checkout shows what leaves the wallet now and what each seller collects on receipt.

The client sends the selected plan IDs in `paymentSelections`, keyed by `store:<store ID>` for regular goods or `product:<product ID>` for private products. The server determines every amount. It verifies allowed plans, binds the choices and totals to the quote, and compares the original merchant terms again inside the purchase transaction. The order stores its agreed groups in `store_payment_snapshot`. Payment and cancellation never rely on the merchant's current settings for a previously placed order.

The configured store commission defaults to 1.7% of each store’s onsite payment, including delivery collected through Levo and after discounts. It is rounded down to whole IQD per store. The buyer sees the exact retained fee and net refund before confirming. A fee change requires a fresh quote. Eligible cancellations return the wallet payment less the frozen fee. A direct-only sale has no wallet debit, refund or payout. A cancelled order leaves no merchant credit, whether the sale was pending or already released. Stock and coupon use return to the shop.

For example, if goods and delivery total 20,000 IQD, a full payment has a 340 IQD commission and a cancellation returns 19,660 IQD. A half payment collects 10,000 IQD, retains 170 IQD and returns 9,830 IQD. The remaining 10,000 IQD payable directly to the shop is outside the wallet guarantee.

One confirmation creates a distinct order for each store, using a single atomic database batch for orders, wallet debits, inventory, file grants and seller ledgers. Each debit and its reservation belong to one store order, so stores can cancel independently. A failed stock, coupon, cart or delivery check aborts the batch and releases the reservations. A transient write failure allows a retry with the original checkout key. The existing orphan-hold sweep releases abandoned reservations. A committed retry returns all original tracking links.

## Release checklist

1. Apply migrations in numeric order on a staging copy first. Migration 0276 changes the cart triggers, adds immutable private-product payment terms, and links sibling orders. Migration 0279 updates the default fee settings for future orders. Migration 0280 stores the retained commission on each new store order. Migration 0281 enables store and private product options and records the selected plans. Deploy these before enabling the new payment and cancellation terms. Orders without the snapshot retain their original full wallet refund. Check the configured fee and minimum after migration.
2. Deploy the compatible worker and web client together. Check orders with two active test stores, one unsupported governorate, a price change, low stock, insufficient wallet balance, a retry and an individual cancellation. Verify real notification channels separately.
3. Before public rollout, reconcile the current consent and policy documents with this workflow. Review Terms §§4.3, 7.7 and 10, Purchase §4.7, Selling §§6 and 8, Payment §9, Community §7 and FAQ §§8.2 and 12.6. In each language explain shared checkout, separate delivery fees, buyer-bound payment terms, the 1.7% fee on onsite payments including delivery, and the net refund limit. The policy archive is append-only. Use new document versions and append new published hashes to the policy ledger. A Terms version change requires renewed checkout and Quick Buy consent. This feature does not alter signed policy versions.

## Local verification

Run the route tests from the repository root.

```sh
node --import tsx --test --test-concurrency=1 tests/cartSeller.test.ts tests/cartSellerGuard.test.ts tests/merchantCartSeparation.test.ts tests/storeCheckoutIntegrity.test.ts tests/storeDeliveryCheckout.test.ts tests/merchantLedgerFlows.test.ts tests/storeDock.test.ts tests/storeOrderCancel.test.ts tests/storeOrderMoneyReview.test.ts tests/walletHoldSettlement.test.ts
```

The browser fixture uses a scripted API. Start Vite on 127.0.0.1 port 4191 and run `node scripts/e2e-community-checkout.mjs` with Playwright and Chromium available. Set `VITE_ORIGIN`, `PLAYWRIGHT_MODULE`, `CHROME_PATH` or `OUT_DIR` to override the defaults. It checks selection, two store sections, independent payment selections, the confirmed wallet debit, the cancellation fee disclosure, order links and horizontal overflow in Arabic and English at mobile and desktop widths.
