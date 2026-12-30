/**
 * EVERY CUSTOMER-FACING REFUSAL CODE, IN ALL THREE LANGUAGES
 * (docs/BUNDLES_MYSTERY.md §15.3).
 *
 * WHY THIS FILE EXISTS. `HttpError` carries ONE untranslated sentence
 * (`worker/lib/http.ts`), the cart renders `err.message` verbatim, and the
 * product page maps a code through `reasonText`, whose fallback is
 * `map[code] || code` — so a code nobody translated is printed to an Iraqi
 * customer as the literal string `BUNDLE_OPTIONAL_UNAVAILABLE`. That is not a
 * hypothetical: it is what the existing decoders do today with anything new.
 *
 * `tests/refusalStrings.test.ts` walks the contract's own table and fails if
 * any customer-facing code lacks an `ar`, an `en` AND a `ckb` string, so the
 * table in the contract and the strings in the app cannot drift apart.
 *
 * The sentences say what the customer can DO about it wherever there is
 * something to do — un-tick the optional part, choose again, come back when the
 * offer opens — because a refusal that only states a fact leaves them stuck on
 * the screen it appeared on.
 *
 * Every `ckb` is its own Sorani, never the Arabic pasted across
 * (docs/DECISIONS.md row 183); the test walks the whole table for copies.
 *
 * The pricing programme's refusals (owner decision 2: cost is the owner's
 * alone; the engine, batch and profit codes after it) live in their own
 * contract, `packages/contracts/src/costRefusals.ts`, so the server's
 * `serverMessage(code)` and this table read the very same three sentences.
 * It is spread in at the end of the table.
 */
import { COST_REFUSALS, isCostRefusalCode } from '../../packages/contracts/src/costRefusals';
import { DATA_FILE_REFUSALS, isDataFileRefusalCode } from '../../packages/contracts/src/dataFileRefusals';
import { COMPLETENESS_REFUSALS, isCompletenessRefusalCode } from '../../packages/contracts/src/completenessRefusals';
import { MONEY_AUTHORITY_REFUSALS, isMoneyAuthorityCode } from '../../packages/contracts/src/moneyAuthority';
import { OFFER_DISCOUNT_REFUSALS, OFFER_DISCOUNT_WARNINGS, OFFER_OCCASION_REFUSALS } from '../../packages/contracts/src/offerRefusals';

export interface RefusalStrings {
  ar: string;
  en: string;
  ckb: string;
}

export const REFUSAL_STRINGS: Record<string, RefusalStrings> = {
  // «خصص طابعتك» (DECISIONS row 339): the printer-services refusals. The same words as
  // SERVICES_ERRORS in src/components/product/printerServicesStrings.ts, copied rather than
  // imported so this lazy dictionary pulls no printer chunk into the entry (bundle budget);
  // tests/printerServices.test.ts keeps the two identical.

  SERVICES_REQUIRED: {
    ar: 'اختر باقة الطابعة وأكّدها قبل إضافتها إلى السلة.',
    en: 'Choose and confirm the printer package before adding it to the cart.',
    ckb: 'پێش خستنە ناو سەبەتە، پاکێجی پرینتەر هەڵبژێرە و دڵنیای بکەرەوە.',
  },
  SERVICES_NOT_OFFERED: {
    ar: 'خدمات هذه الطابعة تغيّرت أو لم تعد متاحة — اختر من جديد.',
    en: 'The services for this printer have changed or are no longer offered — choose again.',
    ckb: 'خزمەتگوزارییەکانی ئەم پرینتەرە گۆڕاون یان چیتر پێشکەش ناکرێن — دووبارە هەڵبژێرە.',
  },
  SERVICES_WITH_LEGACY_WARRANTY: {
    ar: 'لا يُجمع بين باقة الطابعة والضمان الممدد القديم — اختر الباقة وحدها.',
    en: 'A printer package cannot be combined with the old extended warranty — choose the package alone.',
    ckb: 'پاکێجی پرینتەر لەگەڵ گەرەنتی درێژکراوەی کۆن کۆ ناکرێتەوە — تەنها پاکێجەکە هەڵبژێرە.',
  },
  SERVICES_NOT_CONFIRMED: {
    ar: 'اضغط على باقة لتأكيد اختيارك.',
    en: 'Tap a package to confirm your choice.',
    ckb: 'کرتە لە پاکێجێک بکە بۆ دڵنیاکردنەوەی هەڵبژاردنەکەت.',
  },
  SERVICES_NO_WARRANTY_ACK: {
    ar: 'أكّد أنك تشتري الطابعة بدون ضمان تجاري إضافي.',
    en: 'Confirm that you are buying the printer without an additional commercial warranty.',
    ckb: 'دڵنیای بکەرەوە کە پرینتەرەکە بەبێ گەرەنتی بازرگانی زیادە دەکڕیت.',
  },
  SERVICES_OPTION_UNAVAILABLE: {
    ar: 'أحد الخيارات التي اخترتها غير متوفر لهذه النسخة — غيّره.',
    en: 'One of the options you chose is not available for this version — change it.',
    ckb: 'یەکێک لەو بژاردانەی هەڵتبژاردووە بۆ ئەم وەشانە بەردەست نییە — بیگۆڕە.',
  },
  SERVICES_PACKAGE_MISMATCH: {
    ar: 'محتوى الباقة تغيّر — اختر الباقة من جديد.',
    en: 'What the package includes has changed — choose the package again.',
    ckb: 'ناوەڕۆکی پاکێجەکە گۆڕاوە — دووبارە پاکێجەکە هەڵبژێرە.',
  },
  SERVICES_PACKAGE_UNAVAILABLE: {
    ar: 'هذه الباقة غير متوفرة حالياً — اختر غيرها.',
    en: 'This package is not available right now — choose another.',
    ckb: 'ئەم پاکێجە ئێستا بەردەست نییە — یەکێکی تر هەڵبژێرە.',
  },
  SERVICES_INVALID: {
    ar: 'تعذّرت قراءة اختيار الخدمات — اختر من جديد.',
    en: 'Your services choice could not be read — choose again.',
    ckb: 'هەڵبژاردنی خزمەتگوزارییەکان نەخوێندرایەوە — دووبارە هەڵبژێرە.',
  },
  SERVICES_DELIVERY_REQUIRED: {
    ar: 'اختر طريقة التوصيل لكل طابعة.',
    en: 'Choose a delivery option for each printer.',
    ckb: 'بۆ هەر پرینتەرێک جۆری گەیاندن هەڵبژێرە.',
  },
  SERVICES_DELIVERY_METHOD: {
    ar: 'الطابعة مع خدماتها تُوصَّل إلى المنزل بالتوصيل العادي أو بتوصيل VIP أو تُستلم من المتجر — اختر إحدى هذه الطرق لإتمام الطلب.',
    en: 'A printer with its services is delivered to your home by standard or VIP delivery, or collected from the store — choose one of them to place the order.',
    ckb: 'پرینتەر لەگەڵ خزمەتگوزارییەکانی بە گەیاندنی ئاسایی یان VIP دەگەیەنرێتە ماڵەوە یان لە فرۆشگا وەردەگیرێت — یەکێکیان هەڵبژێرە بۆ تەواوکردنی داواکارییەکە.',
  },
  // Phase 6 (DECISIONS row 362): a printer set to «collect from the warehouse» ordered with another method.
  SERVICES_PICKUP_METHOD: {
    ar: 'اخترت استلام الطابعة من المخزن — اختر «الاستلام من المتجر» طريقةً للتوصيل، أو غيّر توصيل الطابعة إلى اقتصادي أو شخصي من السلة.',
    en: 'You chose to collect the printer from the warehouse — choose store pickup as the delivery method, or change the printer’s delivery to Economy or Personal in the cart.',
    ckb: 'هەڵتبژاردووە پرینتەرەکە لە کۆگا وەربگریت — «وەرگرتن لە فرۆشگا» وەک شێوازی گەیاندن هەڵبژێرە، یان لە سەبەتەکەدا گەیاندنی پرینتەرەکە بگۆڕە بۆ ئابووری یان تایبەت.',
  },
  CART_SERVICES_CONFLICT: {
    ar: 'هذه الطابعة في سلتك بباقة مختلفة — غيّر الباقة من السلة.',
    en: 'This printer is already in your cart with a different package — change it from the cart.',
    ckb: 'ئەم پرینتەرە پێشتر بە پاکێجێکی جیاواز لە سەبەتەکەتدایە — لە سەبەتەوە بیگۆڕە.',
  },
  // Phase 2 (0235): the membership bought with a printer and the owner's filament kits.
  MEMBERSHIP_NOT_OFFERED: {
    ar: 'هذه العضوية غير متاحة مع الطابعة الآن — اختر غيرها أو تخطَّها.',
    en: 'This membership is not offered with the printer right now — choose another or skip it.',
    ckb: 'ئەم ئەندامێتییە ئێستا لەگەڵ پرینتەرەکە پێشکەش ناکرێت — یەکێکی تر هەڵبژێرە یان تێیپەڕێنە.',
  },
  MEMBERSHIP_ORDER_PENDING: {
    ar: 'لديك عضوية مشتراة مع طلب سابق تبدأ عند تسليمه ودفعه — لا تُشترى عضوية ثانية قبل ذلك.',
    en: 'A membership bought with an earlier order starts when that order is delivered and paid — a second one cannot be bought before then.',
    ckb: 'ئەندامێتییەک کە لەگەڵ داواکارییەکی پێشووتر کڕدراوە، کاتێک ئەو داواکارییە گەیەندرا و پارەکەی درا دەست پێدەکات — پێش ئەوە ئەندامێتییەکی دووەم ناکڕدرێت.',
  },
  MEMBERSHIP_PRICE_CHANGED: {
    ar: 'تغيّر سعر العضوية أو رصيد الترقية — راجع الرقم الجديد ثم أكّد الطلب.',
    en: 'The membership price or upgrade credit changed — review the new figure, then confirm the order.',
    ckb: 'نرخی ئەندامێتی یان بڕی بەرزکردنەوە گۆڕاوە — ژمارە نوێیەکە ببینە، پاشان داواکارییەکە پشتڕاست بکەرەوە.',
  },
  CART_MEMBERSHIP_CONFLICT: {
    ar: 'العضوية مختارة مع طابعة أخرى في سلتك — غيّرها من هناك.',
    en: 'The membership is already chosen with another printer in your cart — change it there.',
    ckb: 'ئەندامێتییەکە پێشتر لەگەڵ پرینتەرێکی تر لە سەبەتەکەتدا هەڵبژێردراوە — لەوێ بیگۆڕە.',
  },
  MEMBERSHIP_NOT_RETURNABLE: {
    ar: 'العضوية المشتراة مع الطلب لا تُرجع ولا تُسترد بعد بدئها — يُرجع المنتج فقط.',
    en: 'A membership bought with the order is not returned or refunded once it started — only the product is.',
    ckb: 'ئەندامێتییەک کە لەگەڵ داواکاری کڕدراوە، دوای دەستپێکردنی ناگەڕێندرێتەوە و پارەکەی نادرێتەوە — تەنها بەرهەمەکە دەگەڕێندرێتەوە.',
  },
  ORDER_MEMBERSHIP_ACTIVE: {
    ar: 'بدأت العضوية المشتراة مع هذا الطلب ولا تُسترد، فلا يُلغى الطلب — أرجع الطابعة من المرتجعات.',
    en: 'The membership bought with this order has started and is not refunded, so the order is not cancelled — return the printer through returns.',
    ckb: 'ئەندامێتییەکەی ئەم داواکارییە دەستی پێکردووە و پارەکەی نادرێتەوە، بۆیە داواکارییەکە هەڵناوەشێتەوە — پرینتەرەکە لە ڕێگەی گەڕاندنەوەوە بگەڕێنەوە.',
  },
  // The owner's correction door (POST /api/admin/orders/:id/membership-correction): nothing started to end.
  NO_STARTED_MEMBERSHIP: {
    ar: 'لم تبدأ أي عضوية مع هذا الطلب، فلا حاجة إلى التصحيح — ألغِ الطلب إلغاءً عادياً.',
    en: 'No membership has started with this order, so no correction is needed — cancel the order the ordinary way.',
    ckb: 'هیچ ئەندامێتییەک لەگەڵ ئەم داواکارییە دەستی پێنەکردووە، بۆیە پێویست بە ڕاستکردنەوە ناکات — داواکارییەکە بە شێوەی ئاسایی هەڵبوەشێنەوە.',
  },
  // An owner-corrected order (its started membership ended and the order refunded) is never re-opened.
  ORDER_MEMBERSHIP_CORRECTED: {
    ar: 'صحّح المالك هذا الطلب وأنهى عضويته وأعاد مبلغه، فلا يُعاد فتحه — أنشئ طلباً جديداً.',
    en: 'The owner corrected this order, ended its membership and refunded it, so it cannot be re-opened — create a new order.',
    ckb: 'خاوەن ئەم داواکارییەی ڕاستکردەوە، ئەندامێتییەکەی کۆتایی پێهێنا و پارەکەی گەڕاندەوە، بۆیە دووبارە ناکرێتەوە — داواکارییەکی نوێ دروست بکە.',
  },
  KIT_NOT_OFFERED: {
    ar: 'باقة الفيلامنت هذه غير متاحة مع هذه الطابعة — اختر غيرها أو تخطَّها.',
    en: 'This filament kit is not offered with this printer — choose another or skip it.',
    ckb: 'ئەم پاکێجی فیلامێنتە لەگەڵ ئەم پرینتەرە پێشکەش ناکرێت — یەکێکی تر هەڵبژێرە یان تێیپەڕێنە.',
  },
  KIT_UNAVAILABLE: {
    ar: 'أحد منتجات باقة الفيلامنت غير متوفر الآن بهذه الكمية أو طريقة الشحن — اختر باقة أخرى أو تخطَّها.',
    en: 'An item of the filament kit is not available now in this quantity or shipping type — choose another kit or skip it.',
    ckb: 'یەکێک لە بەرهەمەکانی پاکێجی فیلامێنت ئێستا بەم بڕە یان بەم جۆری ناردنە بەردەست نییە — پاکێجێکی تر هەڵبژێرە یان تێیپەڕێنە.',
  },
  KIT_CHANGED: {
    ar: 'تغيّرت باقة الفيلامنت لهذه الطابعة — اخترها من جديد.',
    en: 'The filament kit for this printer has changed — choose it again.',
    ckb: 'پاکێجی فیلامێنتی ئەم پرینتەرە گۆڕاوە — دووبارە هەڵیبژێرە.',
  },
  // «مهرجان الشتاء» (round 2): an owner kit chosen before the event, while the winter pack replaces the kits.
  KIT_WINTER_PACK_ONLY: {
    ar: 'خلال مهرجان الشتاء تحلّ باقة فلامنت الشتاء محل باقات الفيلامنت — أزل هذه الباقة واختر باقة الشتاء.',
    en: 'During the Winter Festival the winter filament pack replaces the filament kits — remove this kit and choose the winter pack.',
    ckb: 'لە ماوەی فێستیڤاڵی زستاندا پاکێجی فیلامێنتی زستان جێگەی پاکێجەکانی فیلامێنت دەگرێتەوە — ئەم پاکێجە لاببە و پاکێجی زستان هەڵبژێرە.',
  },
  KIT_LINE_LOCKED: {
    ar: 'منتجات باقة الفيلامنت تتبع طابعتها — غيّر الباقة أو أزلها من الطابعة.',
    en: 'Filament-kit items follow their printer — change or remove the kit on the printer.',
    ckb: 'بەرهەمەکانی پاکێجی فیلامێنت شوێن پرینتەرەکەیان دەکەون — پاکێجەکە لەسەر پرینتەرەکە بگۆڕە یان لای ببە.',
  },
  KIT_WITHOUT_PRINTER: {
    ar: 'باقة الفيلامنت تُشترى مع طابعتها — حدّد الطابعة أيضاً.',
    en: 'A filament kit is bought together with its printer — select the printer too.',
    ckb: 'پاکێجی فیلامێنت لەگەڵ پرینتەرەکەی دەکڕدرێت — پرینتەرەکەش دیاری بکە.',
  },
  // Phase 4 (DECISIONS row 355): a kit / add-on colour the customer chose, and the printer's add-ons.
  KIT_COLOR_UNAVAILABLE: {
    ar: 'اللون الذي اخترته غير متوفر الآن بهذه الكمية — اختر لوناً آخر أو «لون عشوائي».',
    en: 'The colour you chose is not available now in this quantity — choose another colour or "random colour".',
    ckb: 'ئەو ڕەنگەی هەڵتبژاردووە ئێستا بەم بڕە بەردەست نییە — ڕەنگێکی تر یان «ڕەنگی هەڕەمەکی» هەڵبژێرە.',
  },
  ADDON_NOT_OFFERED: {
    ar: 'هذه الإضافة غير متاحة مع هذه الطابعة — أزلها أو اختر غيرها.',
    en: 'This add-on is not offered with this printer — remove it or choose another.',
    ckb: 'ئەم پاشکۆیە لەگەڵ ئەم پرینتەرە پێشکەش ناکرێت — لای ببە یان یەکێکی تر هەڵبژێرە.',
  },
  ADDON_UNAVAILABLE: {
    ar: 'هذه الإضافة غير متوفرة الآن بهذه الكمية أو طريقة الشحن — أزلها أو حاول لاحقاً.',
    en: 'This add-on is not available now in this quantity or shipping type — remove it or try again later.',
    ckb: 'ئەم پاشکۆیە ئێستا بەم بڕە یان بەم جۆری ناردنە بەردەست نییە — لای ببە یان دواتر هەوڵ بدەرەوە.',
  },
  // Phase 6 (DECISIONS row 362): the add-on's product sells by pre-order only — a ready printer and a pre-order part never share an order.
  ADDON_PREORDER_SEPARATE: {
    ar: 'هذه الإضافة متوفرة بالطلب المسبق فقط، ولا تُجمع مع طابعة جاهزة في طلب واحد — أزلها هنا واطلبها من صفحتها بطلب مسبق.',
    en: 'This add-on is available by pre-order only and cannot share an order with a ready printer — remove it here and pre-order it from its own page.',
    ckb: 'ئەم پاشکۆیە تەنها بە داواکاریی پێشوەختە بەردەستە و لەگەڵ پرینتەری ئامادە لە یەک داواکاریدا کۆ ناکرێتەوە — لێرە لای ببە و لە پەڕەی خۆیەوە بە داواکاریی پێشوەختە داوای بکە.',
  },
  ADDON_CHANGED: {
    ar: 'تغيّرت إحدى إضافات هذه الطابعة — اخترها من جديد.',
    en: 'An add-on of this printer has changed — choose it again.',
    ckb: 'یەکێک لە پاشکۆکانی ئەم پرینتەرە گۆڕاوە — دووبارە هەڵیبژێرە.',
  },
  ADDON_WITHOUT_PRINTER: {
    ar: 'الإضافة تُشترى مع طابعتها — حدّد الطابعة أيضاً.',
    en: 'An add-on is bought together with its printer — select the printer too.',
    ckb: 'پاشکۆ لەگەڵ پرینتەرەکەی دەکڕدرێت — پرینتەرەکەش دیاری بکە.',
  },
  // The order-options / quote codes a chosen plan can carry (the contract change of the phase 2 review):
  // the sheet, the add, the cart and the checkout all say them; the same words as src/lib/refusalStrings.ts.
  PLAN_UNPRICED: {
    ar: 'لم يُحدَّد سعر هذه العضوية بعد، فلا تُشترى الآن — أزلها أو اختر غيرها.',
    en: 'This membership has no price yet, so it cannot be bought now — remove it or choose another.',
    ckb: 'هێشتا نرخی ئەم ئەندامێتییە دیاری نەکراوە، بۆیە ئێستا ناکڕدرێت — لای ببە یان یەکێکی تر هەڵبژێرە.',
  },
  // «مهرجان الشتاء» (DECISIONS row 386): no membership of any tier is sold while the event pauses them.
  MEMBERSHIPS_PAUSED_WINTER_EVENT: {
    ar: 'الاشتراكات متوقفة خلال مهرجان الشتاء — أزل العضوية من الطلب.',
    en: 'Memberships are paused during the Winter Event — remove the membership from the order.',
    ckb: 'ئەندامێتییەکان لە ماوەی فێستیڤاڵی زستاندا ڕاگیراون — ئەندامێتییەکە لە داواکارییەکە لاببە.',
  },
  PRO_PAUSED: {
    ar: 'الاشتراك الجديد في هذه العضوية متوقف مؤقتاً — أزلها أو اختر غيرها.',
    en: 'New subscriptions to this membership are paused for now — remove it or choose another.',
    ckb: 'بەشداریکردنی نوێ لەم ئەندامێتییەدا بۆ ماوەیەک ڕاگیراوە — لای ببە یان یەکێکی تر هەڵبژێرە.',
  },
  DOWNGRADE_BLOCKED: {
    ar: 'هذه العضوية أدنى من عضويتك الحالية — مع الطابعة تُشترى الترقية إلى مستوى أعلى فقط. أزلها أو اختر مستوى أعلى.',
    en: 'This membership is lower than your current one — with a printer only an upgrade to a higher tier is bought. Remove it or choose a higher tier.',
    ckb: 'ئەم ئەندامێتییە لە ئەندامێتییە ئێستاکەت نزمترە — لەگەڵ پرینتەر تەنها بەرزکردنەوە بۆ ئاستێکی بەرزتر دەکڕدرێت. لای ببە یان ئاستێکی بەرزتر هەڵبژێرە.',
  },
  ALREADY_SUBSCRIBED: {
    ar: 'أنت مشترك في هذا المستوى بالفعل — مع الطابعة تُشترى الترقية فقط، والتجديد من صفحة العضوية. أزلها أو اختر مستوى أعلى.',
    en: 'You already hold this tier — with a printer only an upgrade is bought; renew from the membership page. Remove it or choose a higher tier.',
    ckb: 'پێشتر ئەم ئاستەت هەیە — لەگەڵ پرینتەر تەنها بەرزکردنەوە دەکڕدرێت، نوێکردنەوە لە پەڕەی ئەندامێتییەوەیە. لای ببە یان ئاستێکی بەرزتر هەڵبژێرە.',
  },
  ALREADY_PREPAID: {
    ar: 'لديك عضوية مدفوعة مسبقاً بانتظار التفعيل — لا تُشترى عضوية أخرى معها الآن. أزلها من الطابعة.',
    en: 'You hold a prepaid membership waiting to be activated — another one is not bought with it now. Remove it from the printer.',
    ckb: 'ئەندامێتییەکی پێشپارەدراوت هەیە کە چاوەڕێی چالاککردنە — ئێستا ئەندامێتییەکی تر لەگەڵیدا ناکڕدرێت. لە پرینتەرەکە لای ببە.',
  },
  MEMBERSHIP_NOT_WITH_BNPL: {
    ar: 'لا تُشترى العضوية مع الطابعة عند الدفع لاحقاً — أزل العضوية أو اختر طريقة دفع أخرى.',
    en: 'A membership is not bought with the printer when paying with Buy Now, Pay Later — remove the membership or choose another payment method.',
    ckb: 'کاتێک بە ئێستا بکڕە و دواتر بدە پارە دەدەیت، ئەندامێتی لەگەڵ پرینتەرەکە ناکڕدرێت — ئەندامێتییەکە لابە یان ڕێگایەکی تری پارەدان هەڵبژێرە.',
  },
  EXTRAS_NOT_PRINTER: {
    ar: 'العضوية وباقة الفيلامنت تُختاران مع طابعة مسجّلة وباقتها.',
    en: 'A membership and a filament kit are chosen with an enrolled printer and its package.',
    ckb: 'ئەندامێتی و پاکێجی فیلامێنت لەگەڵ پرینتەرێکی تۆمارکراو و پاکێجەکەی هەڵدەبژێردرێن.',
  },
  // ---- «اجمع النقاط»: the missions and their video ads (0227, DECISIONS row 300) ----
  REWARD_ALREADY_CLAIMED: {
    ar: 'أخذت نقاط هذه المهمة من قبل.',
    en: "You've already earned this mission's points.",
    ckb: 'پێشتر خاڵی ئەم ئەرکەت وەرگرتووە.',
  },
  CHECKIN_ALREADY_DONE: {
    ar: 'سجّلت دخولك اليومي من قبل. عد غدًا.',
    en: "You've already checked in today. Come back tomorrow.",
    ckb: 'ئەمڕۆ پێشتر ئامادەبوونت تۆمار کردووە. سبەی بگەڕێوە.',
  },
  TASK_DISABLED: {
    ar: 'هذه المهمة غير متاحة الآن.',
    en: 'This mission is not available right now.',
    ckb: 'ئەم ئەرکە ئێستا بەردەست نییە.',
  },
  NO_VIDEO: {
    ar: 'لا يوجد إعلان متاح اليوم.',
    en: 'No ad is available today.',
    ckb: 'ئەمڕۆ هیچ ڕیکلامێک بەردەست نییە.',
  },
  NO_TICKET: {
    ar: 'شغّل الإعلان أولًا، ثم اطلب نقاطك بعد انتهائه.',
    en: 'Play the ad first, then claim your points when it ends.',
    ckb: 'سەرەتا ڕیکلامەکە لێبدە، پاشان دوای تەواوبوونی خاڵەکانت داوا بکە.',
  },
  TOO_SOON: {
    ar: 'لم ينتهِ وقت الإعلان بعد. أكمل مشاهدته ثم اطلب نقاطك.',
    en: "The ad's time isn't over yet. Finish watching it, then claim your points.",
    ckb: 'هێشتا کاتی ڕیکلامەکە تەواو نەبووە. بینینەکەی تەواو بکە، پاشان خاڵەکانت داوا بکە.',
  },
  AD_LIMIT_REACHED: {
    ar: 'شاهدت هذا الإعلان كل المرات المتاحة لك.',
    en: "You've used every view of this ad.",
    ckb: 'هەموو جارەکانی بینینی ئەم ڕیکلامەت بەکارهێنا.',
  },
  // The owner's screen: Admin → المكافآت → الإعلانات.
  REWARD_AD_MP4_REQUIRED: {
    ar: 'يجب أن يكون الإعلان فيديو MP4.',
    en: 'An ad must be an MP4 video.',
    ckb: 'ڕیکلام دەبێت ڤیدیۆی MP4 بێت.',
  },
  REWARD_AD_NOT_FASTSTART: {
    ar: 'هذا الفيديو لا يبدأ التشغيل إلا بعد تنزيله كاملًا، وهذا لا يصلح لإعلان يُشاهَد على بيانات الهاتف. صدّره بخيار «Fast start» (محسَّن للويب) ثم ارفعه من جديد.',
    en: 'This video starts playing only after it has fully downloaded, which will not do for an ad watched on mobile data. Export it with “Fast start” (web optimized) and upload it again.',
    ckb: 'ئەم ڤیدیۆیە تەنها دوای داگرتنی تەواوی دەست بە لێدان دەکات، ئەمەش بۆ ڕیکلامێک کە بە داتای مۆبایل دەبینرێت نابێت. بە هەڵبژاردەی «Fast start» (باشکراو بۆ وێب) دەریبکە و دووبارە باری بکە.',
  },
  // Both upload doors, for anyone: a file that claims to be a video and cannot play as one.
  VIDEO_UNSUPPORTED: {
    ar: 'لا يعمل هذا الفيديو في المتصفح: الملف ناقص، أو بلا صورة، أو بترميز غير مدعوم. ارفع فيديو MP4 كاملًا (H.264).',
    en: "This video can't play in a browser: the file is incomplete, has no picture, or uses a codec that isn't supported. Upload a complete MP4 (H.264) video.",
    ckb: 'ئەم ڤیدیۆیە لە وێبگەڕدا لێنادرێت: فایلەکە ناتەواوە، یان وێنەی تێدا نییە، یان کۆدێکی پشتگیرینەکراوی هەیە. ڤیدیۆیەکی MP4ی تەواو (H.264) بار بکە.',
  },
  REWARD_AD_TITLE_REQUIRED: {
    ar: 'اكتب عنوان الإعلان باللغات الثلاث.',
    en: "Write the ad's title in all three languages.",
    ckb: 'ناونیشانی ڕیکلامەکە بە هەر سێ زمانەکە بنووسە.',
  },
  REWARD_AD_SORANI_COPY: {
    ar: 'العنوان الكردي نسخة من العربي. اكتبه بالسورانية.',
    en: 'The Sorani title copies the Arabic. Write it in Sorani.',
    ckb: 'ناونیشانی کوردی کۆپیی عەرەبییەکەیە. بە سۆرانی بینووسە.',
  },
  REWARD_AD_VIDEO_REQUIRED: {
    ar: 'ارفع فيديو الإعلان من هذه الصفحة أولًا.',
    en: "Upload the ad's video on this page first.",
    ckb: 'سەرەتا ڤیدیۆی ڕیکلامەکە لەم پەڕەیەوە بار بکە.',
  },
  REWARD_AD_POSTER_INVALID: {
    ar: 'ارفع صورة الغلاف من هذه الصفحة، أو احذفها.',
    en: 'Upload the poster on this page, or remove it.',
    ckb: 'وێنەی بەرگەکە لەم پەڕەیەوە بار بکە، یان بیسڕەوە.',
  },
  REWARD_AD_SIZE_INVALID: {
    ar: 'تعذّرت قراءة أبعاد الفيديو. اختر الملف من جديد.',
    en: "The video's size couldn't be read. Choose the file again.",
    ckb: 'قەبارەی ڤیدیۆکە نەخوێنرایەوە. فایلەکە دووبارە هەڵبژێرە.',
  },
  REWARD_AD_DURATION_INVALID: {
    ar: 'مدة الإعلان يجب أن تكون بين 5 ثوانٍ وساعة.',
    en: 'An ad must run between 5 seconds and an hour.',
    ckb: 'ماوەی ڕیکلام دەبێت لە نێوان 5 چرکە و کاتژمێرێکدا بێت.',
  },
  REWARD_AD_SECONDS_INVALID: {
    ar: 'أقل مدة مشاهدة يجب أن تكون 5 ثوانٍ على الأقل، ولا تتجاوز مدة الفيديو ولا 10 دقائق.',
    en: "The minimum watch time must be at least 5 seconds, and no longer than the video or 10 minutes.",
    ckb: 'کەمترین کاتی بینین دەبێت لانیکەم 5 چرکە بێت، و لە ماوەی ڤیدیۆکە و 10 خولەک زیاتر نەبێت.',
  },
  REWARD_AD_WINDOW_INVALID: {
    ar: 'تحقّق من التاريخين: النهاية بعد البداية، والمدة سنة على الأكثر.',
    en: 'Check the dates: the end after the start, and a year at most.',
    ckb: 'بەروارەکان بپشکنە: کۆتایی دوای دەستپێک بێت، و ماوەکە لە ساڵێک زیاتر نەبێت.',
  },
  REWARD_AD_VIEWS_INVALID: {
    ar: 'عدد المشاهدات لكل زبون بين 1 و50.',
    en: 'Views per customer must be from 1 to 50.',
    ckb: 'ژمارەی بینین بۆ هەر کڕیارێک دەبێت لە 1 تا 50 بێت.',
  },
  REWARD_AD_SORT_INVALID: {
    ar: 'رقم الترتيب بين -1000 و1000.',
    en: 'The order number must be from -1000 to 1000.',
    ckb: 'ژمارەی ڕیزبەندی دەبێت لە -1000 تا 1000 بێت.',
  },
  REWARD_AD_ACTIVE_REQUIRED: {
    ar: 'حدّد تشغيل الإعلان أو إيقافه.',
    en: 'Say whether to switch the ad on or off.',
    ckb: 'دیاری بکە ڕیکلامەکە چالاک بکرێت یان بوەستێنرێت.',
  },
  // ---- PRO Buy Now, Pay Later --------------------------------------------
  PRO_REQUIRED: {
    ar: 'الدفع لاحقًا متاح حصريًا لعضوية PRO الفعّالة.',
    en: 'Buy Now, Pay Later is available exclusively with an active PRO membership.',
    ckb: 'ئێستا بکڕە و دواتر بدە تەنها بۆ ئەندامێتی چالاکی PRO بەردەستە.',
  },
  BNPL_RESTRICTED: {
    ar: 'ميزة الدفع لاحقًا موقوفة مؤقتًا على هذا الحساب. تواصل مع الدعم لمراجعتها.',
    en: 'Buy Now, Pay Later is temporarily paused on this account. Contact support for a review.',
    ckb: 'خزمەتی ئێستا بکڕە و دواتر بدە بۆ ئەم هەژمارە کاتی ڕاگیراوە. بۆ پێداچوونەوە پەیوەندی بە پشتگیری بکە.',
  },
  BNPL_DISABLED: {
    ar: 'خدمة الدفع لاحقًا غير متاحة حاليًا.',
    en: 'Buy Now, Pay Later is currently unavailable.',
    ckb: 'خزمەتی ئێستا بکڕە و دواتر بدە لە ئێستادا بەردەست نییە.',
  },
  BNPL_NOT_APPROVED: {
    ar: 'يجب اعتماد حد الدفع لاحقًا لحسابك قبل استخدامه.',
    en: 'Your Buy Now, Pay Later limit must be approved before you can use it.',
    ckb: 'پێویستە سنووری ئێستا بکڕە و دواتر بدە بۆ هەژمارەکەت پەسەند بکرێت پێش بەکارهێنان.',
  },
  IDENTITY_VERIFICATION_REQUIRED: {
    ar: 'أكمل توثيق الهوية أولًا لاستخدام الدفع لاحقًا.',
    en: 'Complete identity verification before using Buy Now, Pay Later.',
    ckb: 'پێش بەکارهێنانی ئێستا بکڕە و دواتر بدە، پشتڕاستکردنەوەی ناسنامە تەواو بکە.',
  },
  APPROVED_ADDRESS_REQUIRED: {
    ar: 'اختر عنوانك الافتراضي المعتمد لاستخدام الدفع لاحقًا.',
    en: 'Use your approved default address for Buy Now, Pay Later.',
    ckb: 'بۆ ئێستا بکڕە و دواتر بدە، ناونیشانی بنەڕەتی پەسەندکراوت بەکاربهێنە.',
  },
  BNPL_AMOUNT_TOO_LOW: {
    ar: 'قيمة الطلب أقل من الحد الأدنى المعتمد للدفع لاحقًا.',
    en: 'The order total is below the approved minimum for Buy Now, Pay Later.',
    ckb: 'کۆی داواکارییەکە لە کەمترین سنووری پەسەندکراو بۆ ئێستا بکڕە و دواتر بدە کەمترە.',
  },
  BNPL_AMOUNT_TOO_HIGH: {
    ar: 'قيمة الطلب أعلى من الحد المعتمد للدفع لاحقًا.',
    en: 'The order total is above the approved Buy Now, Pay Later maximum.',
    ckb: 'کۆی داواکارییەکە لە زۆرترین سنووری پەسەندکراو بۆ ئێستا بکڕە و دواتر بدە زیاترە.',
  },
  BNPL_LIMIT_EXCEEDED: {
    ar: 'المبلغ يتجاوز الرصيد المتاح من حد الدفع لاحقًا.',
    en: 'The amount exceeds your available Buy Now, Pay Later limit.',
    ckb: 'بڕەکە لە سنووری بەردەستی ئێستا بکڕە و دواتر بدە زیاترە.',
  },
  BNPL_NOT_ELIGIBLE: {
    ar: 'هذا الطلب غير مؤهل للدفع لاحقًا. راجع العنوان والمبلغ ثم أعد المحاولة.',
    en: 'This order is not eligible for Buy Now, Pay Later. Review the address and amount, then try again.',
    ckb: 'ئەم داواکارییە بۆ ئێستا بکڕە و دواتر بدە گونجاو نییە. ناونیشان و بڕەکە بپشکنەوە و دووبارە هەوڵ بدە.',
  },
  BNPL_REPAYMENT_EXCEEDS_DEBT: {
    ar: 'مبلغ السداد أكبر من الرصيد المستحق. حدّث البيانات واختر مبلغًا أقل.',
    en: 'The repayment is larger than the outstanding balance. Refresh and choose a smaller amount.',
    ckb: 'بڕی دانەوە لە قەرزی ماوە زیاترە. زانیارییەکان نوێ بکەرەوە و بڕێکی کەمتر هەڵبژێرە.',
  },
  BNPL_REPAYMENT_CONFLICT: {
    ar: 'تغيّر رصيد المحفظة أو الدين. حدّث البيانات ثم أعد السداد.',
    en: 'Your wallet or debt balance changed. Refresh and submit the repayment again.',
    ckb: 'باڵانسی جزدان یان قەرزەکە گۆڕاوە. زانیارییەکان نوێ بکەرەوە و دووبارە دانەوە بنێرە.',
  },

  // ---- eligibility and scheduling (§9) ------------------------------------
  MEMBERSHIP_REQUIRED: {
    ar: 'هذا العرض للأعضاء فقط. اشترك للوصول إليه.',
    en: 'This offer is for members only. Subscribe to unlock it.',
    ckb: 'ئەم ئۆفەرە تەنها بۆ ئەندامانە. بەشداری بکە بۆ کردنەوەی.',
  },
  OFFER_INACTIVE: {
    ar: 'هذا العرض غير متاح حاليًا.',
    en: 'This offer is not available right now.',
    ckb: 'ئەم ئۆفەرە ئێستا بەردەست نییە.',
  },
  OFFER_WINDOW_NOT_STARTED: {
    ar: 'لم يبدأ هذا العرض بعد.',
    en: 'This offer has not started yet.',
    ckb: 'ئەم ئۆفەرە هێشتا دەستی پێنەکردووە.',
  },
  OFFER_WINDOW_EXPIRED: {
    ar: 'انتهى هذا العرض.',
    en: 'This offer has ended.',
    ckb: 'ئەم ئۆفەرە کۆتایی هات.',
  },
  PER_USER_LIMIT_REACHED: {
    ar: 'لقد استخدمت هذا العرض بالحد الأقصى المسموح لك.',
    en: 'You have already used this offer the maximum number of times.',
    ckb: 'تۆ ئەم ئۆفەرەت بە زۆرترین ژمارەی ڕێپێدراو بەکارهێناوە.',
  },
  GLOBAL_LIMIT_REACHED: {
    ar: 'وصل هذا العرض إلى حده الأقصى.',
    en: 'This offer has reached its limit.',
    ckb: 'ئەم ئۆفەرە گەیشتە سنووری خۆی.',
  },

  // A pool of reward coupons that takes less than the screen said (0225): nothing was written.
  COUPON_POOL_CHANGED: {
    ar: 'تغيّر خصم كوبوناتك منذ آخر حساب. راجع المجموع الجديد ثم أكّد طلبك.',
    en: 'The discount from your coupons has changed. Check the new total, then confirm your order.',
    ckb: 'داشکاندنی کۆپۆنەکانت گۆڕاوە. کۆی نوێ ببینە و پاشان داواکارییەکەت پشتڕاست بکەوە.',
  },

  // ---- a promo code refused at checkout (validateCoupon's reasons) ---------
  // The checkout answers each as its refusal code (worker/routes/orders.ts), and
  // since S-P1 the order batch's own trigger can answer INACTIVE and
  // CODE_NOT_FOUND too. The sentences are PromoCodeField's, so the cart and the
  // checkout say the same thing.
  CODE_REQUIRED: {
    ar: 'اكتب الكود أولًا.',
    en: 'Enter a code first.',
    ckb: 'سەرەتا کۆد بنووسە.',
  },
  CODE_NOT_FOUND: {
    ar: 'هذا الكود غير موجود.',
    en: 'That code does not exist.',
    ckb: 'ئەم کۆدە بوونی نییە.',
  },
  INACTIVE: {
    ar: 'هذا الكود غير مفعّل.',
    en: 'That code is not active.',
    ckb: 'ئەم کۆدە چالاک نییە.',
  },
  NOT_STARTED: {
    ar: 'لم يبدأ العمل بهذا الكود بعد.',
    en: 'That code has not started yet.',
    ckb: 'ئەم کۆدە هێشتا دەستی پێنەکردووە.',
  },
  EXPIRED: {
    ar: 'انتهت صلاحية هذا الكود.',
    en: 'That code has expired.',
    ckb: 'ماوەی ئەم کۆدە تەواو بووە.',
  },
  MIN_TOTAL_NOT_MET: {
    ar: 'قيمة السلة أقل من الحد الأدنى لهذا الكود.',
    en: 'Your cart is below this code’s minimum.',
    ckb: 'سەبەتەکەت لە کەمترین بڕی ئەم کۆدە کەمترە.',
  },
  TIER_REQUIRED: {
    ar: 'هذا الكود لأعضاء عضوية أعلى.',
    en: 'That code is for a higher membership tier.',
    ckb: 'ئەم کۆدە بۆ ئەندامێتی باڵاترە.',
  },
  NO_DISCOUNT: {
    ar: 'لا ينتج عن هذا الكود أي خصم على سلتك.',
    en: 'That code produces no discount on your cart.',
    ckb: 'ئەم کۆدە هیچ داشکاندنێک لە سەبەتەکەت ناکات.',
  },
  COUPON_INVALID: {
    ar: 'لا يمكن استخدام هذا الكود.',
    en: 'This code cannot be used.',
    ckb: 'ناتوانرێت ئەم کۆدە بەکاربهێنرێت.',
  },

  // ---- composition (§15.3) -----------------------------------------------
  BUNDLE_QTY_LIMIT: {
    ar: 'تجاوزت الحد الأقصى لعدد هذه الحزمة في الطلب الواحد.',
    en: 'That is more of this bundle than one order may hold.',
    ckb: 'لە ژمارەی ڕێپێدراوی ئەم پاکێجە زیاترە بۆ یەک داواکاری.',
  },
  BUNDLE_CHOICE_INVALID: {
    ar: 'أحد اختياراتك لم يعد متاحًا — افتح الحزمة واختر من جديد.',
    en: 'One of your choices is no longer offered — reopen the bundle and choose again.',
    ckb: 'یەکێک لە هەڵبژاردەکانت چیتر بەردەست نییە — پاکێجەکە بکەرەوە و دیسان هەڵبژێرە.',
  },
  BUNDLE_CHOICE_NOT_ALLOWED: {
    ar: 'هذا الجزء محدَّد مسبقًا في الحزمة ولا يمكن تغييره.',
    en: 'That part is fixed by the bundle and cannot be changed.',
    ckb: 'ئەم بەشە لەلایەن پاکێجەکەوە دیاریکراوە و ناگۆڕدرێت.',
  },
  BUNDLE_COMPOSITION_CHANGED: {
    ar: 'تغيّرت محتويات هذه الحزمة — افتحها واختر من جديد.',
    en: 'This bundle’s contents changed — reopen it and choose again.',
    ckb: 'ناوەڕۆکی ئەم پاکێجە گۆڕا — بیکەرەوە و دیسان هەڵبژێرە.',
  },
  BUNDLE_OPTIONAL_UNAVAILABLE: {
    ar: 'القطعة الاختيارية التي أضفتها غير متوفرة — أزلها ثم أعد المحاولة.',
    en: 'The optional item you added is not available — remove it and try again.',
    ckb: 'ئەو پارچە ئارەزوومەندانەیەی زیادت کرد بەردەست نییە — لایبە و دووبارە هەوڵ بدە.',
  },
  BUNDLE_SHIPPING_MIXED: {
    ar: 'قطع هذه الحزمة لا تشترك في طريقة شحن واحدة.',
    en: 'The items in this bundle do not share one shipping method.',
    ckb: 'پارچەکانی ئەم پاکێجە یەک شێوازی گەیاندنیان نییە.',
  },
  // The checkout key. Globally unique before migration 0064, per-user after
  // it: a key another account had spent used to fail this account's checkout
  // with an untranslatable "please try again" it could never escape.
  IDEMPOTENCY_KEY_REUSED: {
    ar: 'انتهت صلاحية جلسة الدفع هذه. ارجع إلى السلة وابدأ الدفع من جديد.',
    en: 'This checkout session has expired. Go back to the cart and start the checkout again.',
    ckb: 'ئەم دانیشتنی پارەدانە بەسەرچووە. بگەڕێوە بۆ سەبەتەکە و پارەدان لە سەرەتاوە دەست پێ بکەوە.',
  },
  // The refusal is COMMERCIAL only (owner decision 3): a change of mind about
  // one part of a bundle is refused, a faulty part is not — so the sentence
  // has to say both, or a customer with a broken spool reads "no" and stops.
  BUNDLE_PARTIAL_RETURN_NOT_ALLOWED: {
    ar: 'يمكن إرجاع الحزمة كاملة فقط. أمّا القطعة المعطوبة فيمكن المطالبة بها وحدها.',
    en: 'A bundle can only be returned whole. A faulty part can be claimed on its own.',
    ckb: 'پاکێج تەنها بە تەواوی دەگەڕێتەوە. بەڵام پارچەی تێکچووی دەکرێت بە تەنها داوا بکرێت.',
  },
  BUNDLE_COMPONENT_ALREADY_CLAIMED: {
    ar: 'إحدى قطع هذه الحزمة عليها طلب مفتوح — أكمِله أولًا ثم أعد المحاولة.',
    en: 'One part of this bundle already has an open case — finish that one first, then try again.',
    ckb: 'یەکێک لە پارچەکانی ئەم پاکێجە داواکاریەکی کراوەی هەیە — سەرەتا ئەوە تەواو بکە.',
  },
  COMPOSITION_TOO_LARGE: {
    ar: 'هذا الطلب يحتوي على قطع أكثر مما يمكن معالجته — قسّمه إلى طلبين.',
    en: 'This order holds more individual items than one order may carry — please split it in two.',
    ckb: 'ئەم داواکارییە پارچەی زیاتری تێدایە لەوەی دەکرێت — تکایە بیکە بە دوو داواکاری.',
  },
  COMPOSITION_NOT_ELIGIBLE: {
    ar: 'الحزمة نفسها غير مشمولة بحماية السعر — قطعها مشمولة كلٌّ على حدة.',
    en: 'A bundle is not price-protected as a whole — its parts are covered individually.',
    ckb: 'پاکێج بە تەواوی پارێزراو نییە لە نرخدا — پارچەکانی بە جیا پارێزراون.',
  },

  // ---- price protection (owner decision 6; policy price_protection v5 §11.8) ----
  FX_ONLY_DROP: {
    ar: 'انخفض السعر بالدينار بسبب تغيّر سعر صرف الدولار فقط، ولم ينخفض سعر المنتج الأساسي بالدولار — حماية السعر لا تشمل تغيّر الصرف.',
    en: "The dinar price fell only because the dollar exchange rate moved; the product's own price in dollars did not fall — price protection does not cover exchange-rate moves.",
    ckb: 'نرخی دینار تەنها بەهۆی گۆڕانی نرخی ئاڵوگۆڕی دۆلارەوە دابەزی؛ نرخی بنەڕەتی بەرهەمەکە بە دۆلار دانەبەزی — پاراستنی نرخ گۆڕانی ئاڵوگۆڕ ناگرێتەوە.',
  },
  NO_ELIGIBLE_DROP: {
    ar: 'لم نجد انخفاضًا في سعر هذه القطعة خلال مدة الحماية.',
    en: 'No eligible price drop was found for this item within the protection period.',
    ckb: 'هیچ داشکانێکی گونجاومان لە نرخی ئەم پارچەیەدا لە ماوەی پاراستنەکەدا نەدۆزییەوە.',
  },
  // The claim route's other refusals (PP-B10; row 183): an Arabic or Sorani
  // customer read the server's English for these six. NOT_DELIVERED is also a
  // return's and a device link's answer, so its sentence fits all three.
  NOT_DELIVERED: {
    ar: 'هذا متاح بعد استلام الطلب.',
    en: 'This is available once the order has been delivered.',
    ckb: 'ئەمە دوای گەیاندنی داواکارییەکە بەردەست دەبێت.',
  },
  WINDOW_CLOSED: {
    ar: 'انتهت مدة حماية السعر (7 أيام من الاستلام).',
    en: 'The 7-day price-protection period has ended.',
    ckb: 'ماوەی ٧ ڕۆژەی پاراستنی نرخ تەواو بوو.',
  },
  CLAIM_PENDING: {
    ar: 'لديك طلب قيد التدقيق لهذه القطعة.',
    en: 'A claim for this item is already under review.',
    ckb: 'داواکارییەک بۆ ئەم کاڵایە لە پشکنیندایە.',
  },
  ALREADY_COMPENSATED: {
    ar: 'التعويضات السابقة تغطي الفرق كاملاً.',
    en: 'Earlier credits already cover the full difference.',
    ckb: 'قەرەبووەکانی پێشوو هەموو جیاوازییەکەیان گرتۆتەوە.',
  },
  VARIANT_UNRESOLVED: {
    ar: 'لا يمكن تسعير هذا الخيار الآن — تواصل مع الدعم.',
    en: 'This option can no longer be priced — please contact support.',
    ckb: 'ئەم هەڵبژاردنە ئێستا نرخی بۆ دانانرێت — پەیوەندی بە پشتگیرییەوە بکە.',
  },
  PRODUCT_MISSING: {
    ar: 'هذا المنتج لم يعد متاحاً للمقارنة — تواصل مع الدعم.',
    en: 'This product is no longer available for comparison — please contact support.',
    ckb: 'ئەم بەرهەمە چیتر بۆ بەراورد بەردەست نییە — پەیوەندی بە پشتگیرییەوە بکە.',
  },

  // ---- the mystery offer (§15.3) -----------------------------------------
  MYSTERY_NO_ELIGIBLE_STOCK: {
    ar: 'لا يوجد مخزون متاح لهذا العرض الآن.',
    en: 'There is no eligible stock for this offer right now.',
    ckb: 'ئێستا هیچ کۆگایەکی گونجاو بۆ ئەم ئۆفەرە نییە.',
  },
  MYSTERY_NOT_ENOUGH_VARIETY: {
    ar: 'لا يمكن تجهيز هذا العدد بخيارات مختلفة الآن — جرّب عددًا أقل.',
    en: 'That many different choices cannot be filled right now — try a smaller quantity.',
    ckb: 'ئەو هەموو هەڵبژاردە جیاوازە ئێستا ناکرێت — ژمارەیەکی کەمتر تاقی بکەرەوە.',
  },
  MYSTERY_MODE_NOT_AVAILABLE: {
    ar: 'طريقة الشراء المطلوبة غير متاحة لهذا العرض.',
    en: 'That way of buying is not available for this offer.',
    ckb: 'ئەو شێوازی کڕینە بۆ ئەم ئۆفەرە بەردەست نییە.',
  },
  MYSTERY_NOT_REVEALED: {
    ar: 'لم يُكشف محتوى هذا العرض بعد.',
    en: 'What you received has not been revealed yet.',
    ckb: 'ئەوەی وەرتگرتووە هێشتا ئاشکرا نەکراوە.',
  },
  MYSTERY_REVEALED_NO_CANCEL: {
    ar: 'لا يمكن إلغاء طلب ظهر محتواه — تواصل مع الدعم.',
    en: 'An order whose contents have been revealed cannot be cancelled — contact support.',
    ckb: 'داواکارییەک کە ناوەڕۆکی ئاشکرا بووە هەڵناوەشێتەوە — پەیوەندی بە پشتگیری بکە.',
  },

  /**
   * SOLD OUT, IN THE CUSTOMER'S OWN LANGUAGE.
   *
   * «يجب التاكد بان المخزون يتحدث ويعطيه اشعارا بان المتبقي فقط 2.»
   *
   * This code was deliberately absent from this table, on the premise stated
   * at the bottom of this file: a reused code "already has a sentence
   * elsewhere". For OUT_OF_STOCK that premise was FALSE in Arabic — the
   * server's sentence is English with the product name interpolated into it
   * (`Only 2 of "بي إل إيه" left in stock`), so an Arabic customer racing
   * another buyer for the last unit read English at the moment they lost.
   *
   * THIS ENTRY IS THE COUNT-FREE ONE. When the server sends a remainder,
   * `stockRefusal` below builds the counted sentence instead; this is what a
   * mystery-pool member gets, where naming the count would be an oracle on the
   * draw (docs/BUNDLES_MYSTERY.md §8.2 row 18), and what any caller with no
   * details to read gets.
   */
  OUT_OF_STOCK: {
    ar: 'الكمية المتاحة لا تكفي لهذا الطلب. قلّل الكمية أو أزل المنتج من السلة.',
    en: 'There is not enough stock for this order. Lower the quantity or remove the item.',
    ckb: 'بڕی بەردەست بۆ ئەم داواکارییە بەس نییە. بڕەکە کەم بکەرەوە یان بەرهەمەکە لاببە.',
  },

  /**
   * THE SAME RACE, ONE SCREEN EARLIER — THE DOOR INTO THE CART.
   *
   * `OUT_OF_STOCK` is "there are none"; this is "there are not that many".
   * `worker/routes/cart.ts` raises it from BOTH cart write doors (add an item,
   * change a quantity) and it carried the same defect for the same reason: it
   * was listed in docs/BUNDLES_MYSTERY.md §15.3 as a "reused code, unchanged in
   * meaning", on the premise that a reused code already has a sentence
   * somewhere. It did not. The server's sentence is `Only 2 left`, in English,
   * and `src/pages/Cart.tsx` appended its Arabic counter note to it — so the
   * customer who lost the race read one line in two languages.
   *
   * THIS ENTRY IS THE COUNT-FREE ONE, exactly as OUT_OF_STOCK's is. When the
   * server sends a remainder, `stockRefusal` below builds the counted sentence
   * instead; this is what a mystery-pool member gets, and what the per-order
   * ceiling gets, where there is no remainder to name at all.
   */
  QTY_UNAVAILABLE: {
    ar: 'الكمية المطلوبة غير متاحة حاليًا. قلّل الكمية.',
    en: 'The requested quantity is not available right now. Lower the quantity.',
    ckb: 'ژمارەی داواکراو ئێستا بەردەست نییە. بڕەکە کەم بکەرەوە.',
  },

  // ---- several colours in one add (docs/ux/COLOUR-QUANTITIES.md §4.5) -----
  /**
   * The batch door adds every line or none, so each of these says that nothing
   * was added and what to do next. CART_LINES_CHANGED is the guard that makes a
   * press whose answer was lost safe to press again — a code of its own, apart
   * from the store checkout's CART_CHANGED (another sentence for another door).
   */
  CART_LINES_CHANGED: {
    ar: 'تغيّرت سلتك من مكان آخر، فلم يُضَف شيء. راجع الكميات ثم اضغط مرة أخرى.',
    en: 'Your cart changed somewhere else, so nothing was added. Check the quantities and tap again.',
    ckb: 'سەبەتەکەت لە شوێنێکی ترەوە گۆڕا، بۆیە هیچ شتێک زیاد نەکرا. بڕەکان بپشکنە و دووبارە کرتە بکە.',
  },
  BATCH_DUPLICATE_LINE: {
    ar: 'اللون نفسه مكرر في هذه الإضافة.',
    en: 'The same colour appears twice in this add.',
    ckb: 'هەمان ڕەنگ دوو جار لەم زیادکردنەدا هاتووە.',
  },
  // «حد الفلامنت الشهري» (0245): the sentence without numbers — `filamentLimitRefusal` names them when the server sends them.
  FILAMENT_LIMIT: {
    ar: 'وصلت إلى الحد الأقصى لهذا النوع من الفلامنت خلال 30 يومًا — قلّل الكمية أو اشترك في باقة أعلى.',
    en: 'You have reached the limit for this filament kind in 30 days — lower the quantity or join a higher plan.',
    ckb: 'گەیشتوویتە سنووری ئەم جۆرە فیلامێنتە لە ماوەی 30 ڕۆژدا — بڕەکە کەم بکەرەوە یان بەشداری پلانێکی بەرزتر بکە.',
  },
  BATCH_TOO_MANY_LINES: {
    ar: 'يمكن إضافة 40 لونًا على الأكثر في المرة الواحدة.',
    en: 'At most 40 colours can be added at once.',
    ckb: 'لە یەک جاردا زۆرترین 40 ڕەنگ زیاد دەکرێت.',
  },
  BATCH_NOT_SUPPORTED: {
    ar: 'هذا المنتج لا يُضاف بعدة ألوان دفعة واحدة — أضفه من صفحته.',
    en: 'This product cannot be added in several colours at once — add it from its page.',
    ckb: 'ئەم بەرهەمە ناتوانرێت بە چەند ڕەنگێک پێکەوە زیاد بکرێت — لە پەڕەکەیەوە زیادی بکە.',
  },

  // ---- the two counters behind one basket (migration 0075) ----------------
  /**
   * THE ONE REFUSAL A CUSTOMER MUST NOT READ AS "SOLD OUT".
   *
   * 0075 put a second counter behind a model: the shelf a direct sale comes
   * off, and the import quota a pre-order consumes. `PREORDER_CAPACITY_EXHAUSTED`
   * says the QUOTA is full while the shelf may be untouched — a different wait,
   * not a different shop — so the sentence has to say so, and has to point at
   * the thing the customer can still do (another route, or later).
   *
   * It was the only customer-facing code this work added and the only one that
   * never reached this table: `Product.tsx` carries its own Arabic, so the same
   * refusal printed in Arabic on the product page and in the server's raw
   * English on the cart and the checkout, which both decode through
   * `apiRefusal`. In an Arabic-first shop that is the worst sentence to leave
   * in English.
   */
  PREORDER_CAPACITY_EXHAUSTED: {
    ar: 'اكتملت حصة الطلب المسبق لهذا الاختيار — وهذا ليس نفادًا للمخزون. جرّب طريقة شحن أخرى أو عُد لاحقًا.',
    en: 'The pre-order quota for this selection is full — this is not a sold-out shelf. Try another shipping route, or come back later.',
    ckb: 'پشکی پێشداواکاری بۆ ئەم هەڵبژاردەیە تەواو بووە — ئەمە بە واتای نەمانی بەرهەم لە کۆگا نییە. ڕێگایەکی تری ناردن تاقی بکەرەوە، یان دواتر بگەڕێوە.',
  },

  /**
   * THE OTHER THREE WAYS A PRE-ORDER CAN BE REFUSED, and none of them is a
   * shelf either.
   *
   * `saleAvailability` (worker/routes/products.ts) reports exactly four codes
   * for a pre-order it cannot sell: the quota above, plus «the route nobody
   * priced», «no route offered at all» and «pre-order is switched off». The
   * cart printed «نفد المخزون» over all three, which is a sentence about a
   * SHELF said of a line that does not come off one — the same untruth the
   * quota entry above exists to stop, arriving by three other doors. A
   * pre-order line whose admin unprices its route is not a sold-out product,
   * and telling the customer it is makes them give up on something the shop
   * still has.
   *
   * THE WORDING IS NOT NEW AND NOT MACHINE-TRANSLATED. These are the sentences
   * src/pages/Product.tsx has carried by hand in all three languages since
   * 0073 (its `REASONS` tables) — the product page and the cart now say one
   * thing about one refusal, out of one table, rather than two screens each
   * keeping their own copy to drift.
   */
  PREORDER_NOT_ENABLED: {
    ar: 'الطلب المسبق غير مفعّل لهذا المنتج.',
    en: 'Pre-order is not enabled for this product.',
    ckb: 'پێشداواکاری بۆ ئەم بەرهەمە چالاک نەکراوە.',
  },
  NO_TRANSPORT_OFFERED: {
    ar: 'الطلب المسبق مفعّل لكن لا توجد وسيلة نقل معروضة.',
    en: 'Pre-order is enabled but no transport option is offered.',
    ckb: 'پێشداواکاری چالاکە بەڵام هیچ شێوازی گواستنەوە پێشکەش نەکراوە.',
  },
  TRANSPORT_COMMISSION_UNCONFIGURED: {
    ar: 'طريقة الشحن هذه غير متاحة حاليًا.',
    en: 'This shipping route is not available right now.',
    ckb: 'ئەم ڕێگای ناردنە لە ئێستادا بەردەست نییە.',
  },

  // ---- delivery address ---------------------------------------------------
  // Both are raised by `worker/routes/addresses.ts` and reach the customer
  // inside a form they are filling in, so each says what to change.
  INVALID_PHONE: {
    ar: 'رقم الهاتف غير صحيح. اكتب رقمًا يمكن للمندوب الاتصال به، مثال: 07701234567.',
    en: 'That phone number is not valid. Enter a number the courier can call, e.g. 07701234567.',
    ckb: 'ژمارەی تەلەفۆن دروست نییە. ژمارەیەک بنووسە کە گەیێنەر بتوانێت پەیوەندی پێوە بکات، نموونە: 07701234567.',
  },
  GOVERNORATE_REQUIRED: {
    ar: 'اختر المحافظة — التوصيل يُوجَّه على أساسها.',
    en: 'Choose a governorate — delivery is routed by it.',
    ckb: 'پارێزگا هەڵبژێرە — گەیاندن بەپێی ئەو ئاڕاستە دەکرێت.',
  },

  // ---- «وجدتها بمكان أرخص» ------------------------------------------------
  // `worker/routes/priceReports.ts` raises these with an Arabic and an English
  // sentence joined by a slash on ONE line, because the route has no language
  // to answer in. Without an entry here that whole pair is what the customer
  // reads, in the sheet, whichever language they chose — the same defect the
  // cancel sheet records for `MYSTERY_REVEALED_NO_CANCEL`.
  REPORT_ALREADY_OPEN: {
    ar: 'بلاغك عن سعر هذا المنتج وصلنا وقيد المراجعة.',
    en: 'We already have your price report for this product and it is being reviewed.',
    ckb: 'ڕاپۆرتەکەت دەربارەی نرخی ئەم بەرهەمە گەیشتووە و لە پێداچوونەوەدایە.',
  },
  REPORT_BAD_URL: {
    ar: 'الرابط مو صحيح. الصقه كامل مع ‎https://‎ أو اتركه فارغ.',
    en: 'That link is not a valid address. Paste the whole link including https://, or leave it empty.',
    ckb: 'بەستەرەکە دروست نییە. بە تەواوی لەگەڵ ‎https://‎ بیلکێنە، یان بەتاڵی جێبهێڵە.',
  },
  REPORT_BAD_URL_SCHEME: {
    ar: 'نقبل روابط http أو https فقط.',
    en: 'Only http and https links are accepted.',
    ckb: 'تەنها بەستەری http یان https قبوڵ دەکرێت.',
  },

  // ---- custom requests, offers and their escrow (merchant platform wave 1) --
  // Raised by worker/routes/marketplace.ts and printRequests.ts. Each says
  // what the customer or merchant can DO next.
  PAYMENT_PLAN_UNAVAILABLE: {
    ar: 'طريقة الدفع المختارة لم تعد متاحة. راجع الخيارات والمبلغ قبل التأكيد.',
    en: 'This payment method is no longer available. Review the options and amount before confirming.',
    ckb: 'ئەم شێوازەی پارەدان بەردەست نییە. پێش پشتڕاستکردنەوە هەڵبژاردەکان و بڕەکە بپشکنە.',
  },
  INVALID_PAYMENT_PLAN: {
    ar: 'راجع خيارات الدفع. يجب أن يكون المقدّم أقل من الإجمالي، ويتطلب خيار التوصيل فقط أجرة توصيل.',
    en: 'Check the payment options. An advance must be below the total. Delivery only requires a delivery fee.',
    ckb: 'پێشەکی کەمتر لە کۆی گشتی بێت. تەنها گەیاندن پێویستی بە کرێی گەیاندن هەیە.',
  },
  REFUND_TERMS_CHANGED: {
    ar: 'تغيّر المبلغ القابل للاسترداد. راجع شروط الدفع قبل القبول.',
    en: 'The refundable amount changed. Review the payment terms before accepting.',
    ckb: 'بڕی گەڕاندنەوە گۆڕا. پێش قبوڵکردن مەرجەکانی پارەدان بپشکنە.',
  },
  OFFER_CHANGED: {
    ar: 'غيّر التاجر هذا العرض بعد أن فتحته. راجع الشروط الجديدة قبل القبول.',
    en: 'The merchant changed this offer after you opened it. Review the new terms before accepting.',
    ckb: 'بازرگانەکە دوای ئەوەی کردتەوە ئەم ئۆفەرەی گۆڕی. پێش قبوڵکردن سەیری مەرجە نوێیەکان بکە.',
  },
  OFFER_STALE: {
    ar: 'عدّلتَ طلبك بعد أن قدّم التاجر هذا العرض، فلا يمكن قبوله حتى يؤكده التاجر من جديد.',
    en: 'You changed your request after this offer was made, so it can be accepted once the merchant re-confirms it.',
    ckb: 'دوای ئەوەی بازرگانەکە ئەم ئۆفەرەی پێشکەش کرد داواکارییەکەت دەستکاری کرد، بۆیە تا بازرگانەکە دووبارە پشتڕاستی نەکاتەوە قبوڵ ناکرێت.',
  },
  OFFER_EXPIRED: {
    ar: 'انتهت صلاحية هذا العرض. اختر عرضًا آخر أو اطلب من التاجر عرضًا جديدًا.',
    en: 'This offer has expired. Choose another offer, or ask the merchant for a new one.',
    ckb: 'ماوەی ئەم ئۆفەرە بەسەرچووە. ئۆفەرێکی تر هەڵبژێرە یان داوای ئۆفەرێکی نوێ لە بازرگانەکە بکە.',
  },
  OFFER_NOT_AVAILABLE: {
    ar: 'هذا العرض لم يعد متاحًا — ربما سحبه التاجر. حدّث الصفحة.',
    en: 'This offer is no longer available — the merchant may have withdrawn it. Refresh the page.',
    ckb: 'ئەم ئۆفەرە چیتر بەردەست نییە — لەوانەیە بازرگانەکە کشاندبێتیەوە. پەڕەکە نوێ بکەرەوە.',
  },
  OFFER_EXISTS: {
    ar: 'لديك عرض قائم على هذا الطلب. اسحبه أولًا إن أردت تقديم عرض جديد.',
    en: 'You already have an active offer on this request. Withdraw it first to make a new one.',
    ckb: 'ئۆفەرێکی چالاکت لەسەر ئەم داواکارییە هەیە. ئەگەر دەتەوێت ئۆفەرێکی نوێ بنێریت، سەرەتا بیکشێنەرەوە.',
  },
  OFFER_NOT_STALE: {
    ar: 'عرضك مطابق للطلب بصيغته الحالية، ولا يحتاج إلى تأكيد.',
    en: 'Your offer already matches the request as it is — there is nothing to re-confirm.',
    ckb: 'ئۆفەرەکەت لەگەڵ داواکارییەکە بەم شێوەیەی ئێستای دەگونجێت و پێویستی بە پشتڕاستکردنەوە نییە.',
  },
  OFFER_EXPIRY_INVALID: {
    ar: 'تاريخ صلاحية العرض غير صحيح. اختر تاريخًا قادمًا.',
    en: 'The offer validity date is not valid. Choose a future date.',
    ckb: 'بەرواری کارابوونی ئۆفەرەکە دروست نییە. بەروارێکی داهاتوو هەڵبژێرە.',
  },
  OWN_REQUEST: {
    ar: 'لا يمكنك تقديم عرض على طلبك.',
    en: 'You cannot make an offer on your own request.',
    ckb: 'ناتوانیت ئۆفەر لەسەر داواکاریی خۆت پێشکەش بکەیت.',
  },
  // The store and product entry doors (worker/lib/directRequests.ts): a
  // workshop pressed «اطلب طباعة» on its own store or product.
  OWN_STORE_REQUEST: {
    ar: 'هذا متجرك، لا يمكنك أن تطلب منه طباعة.',
    en: 'This is your own store, so you cannot send it a print request.',
    ckb: 'ئەمە فرۆشگاکەی خۆتە، ناتوانیت داوای چاپی بۆ بنێریت.',
  },
  // The same doors: the store is paused, restricted or no longer approved. Its
  // own code, because MERCHANT_UNAVAILABLE (the offer door) asks for another offer.
  STORE_NOT_TAKING_WORK: {
    ar: 'هذا المتجر لا يستقبل أعمالًا جديدة حاليًا.',
    en: 'This store is not taking new work right now.',
    ckb: 'ئەم فرۆشگایە ئێستا کاری نوێ وەرناگرێت.',
  },
  REQUEST_NOT_OPEN: {
    ar: 'هذا الطلب لم يعد يستقبل عروضًا.',
    en: 'This request is no longer taking offers.',
    ckb: 'ئەم داواکارییە چیتر ئۆفەر وەرناگرێت.',
  },
  REQUEST_EXPIRED: {
    ar: 'انتهت مدة هذا الطلب ولم يعد يستقبل عروضًا.',
    en: 'This request has expired and no longer takes offers.',
    ckb: 'ماوەی ئەم داواکارییە بەسەرچووە و چیتر ئۆفەر وەرناگرێت.',
  },
  REQUEST_HAS_ORDER: {
    ar: 'لهذا الطلب تنفيذ مدفوع. ألغِ التنفيذ قبل أن يبدأ التاجر، أو افتح نزاعًا.',
    en: 'This request has a paid order. Cancel the order before the merchant starts, or open a dispute.',
    ckb: 'ئەم داواکارییە جێبەجێکردنێکی پارەدراوی هەیە. پێش ئەوەی بازرگانەکە دەست پێ بکات هەڵیبوەشێنەرەوە، یان ناکۆکییەک بکەرەوە.',
  },
  REQUEST_NOT_CANCELLABLE: {
    ar: 'لا يمكن إلغاء هذا الطلب في حالته الحالية.',
    en: 'This request cannot be cancelled in its current state.',
    ckb: 'لە دۆخی ئێستایدا ئەم داواکارییە هەڵناوەشێتەوە.',
  },
  REQUEST_NOT_EDITABLE: {
    ar: 'لم يعد بالإمكان تعديل مرفقات هذا الطلب.',
    en: 'The attachments of this request can no longer change.',
    ckb: 'چیتر ناتوانرێت پاشکۆکانی ئەم داواکارییە بگۆڕدرێن.',
  },
  REQUEST_FILES_FULL: {
    ar: 'يحمل هذا الطلب أقصى عدد من المرفقات (6). احذف ملفًا لتضيف غيره.',
    en: 'This request already carries the most attachments it can (6). Remove one to add another.',
    ckb: 'ئەم داواکارییە زۆرترین ژمارەی پاشکۆی هەیە (٦). فایلێک بسڕەوە بۆ ئەوەی یەکێکی تر زیاد بکەیت.',
  },
  REQUEST_CHANGED: {
    ar: 'تغيّر هذا الطلب أثناء العملية. حدّث الصفحة وحاول مرة أخرى.',
    en: 'This request changed while you were working on it. Refresh the page and try again.',
    ckb: 'ئەم داواکارییە لە کاتی کارەکەدا گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  ACCEPT_CONFLICT: {
    ar: 'تغيّر الطلب أثناء القبول. حدّث الصفحة وحاول مرة أخرى.',
    en: 'The request changed while you were accepting. Refresh the page and try again.',
    ckb: 'داواکارییەکە لە کاتی قبوڵکردندا گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  REQUEST_CLOSED: {
    ar: 'هذا الطلب مغلق، ولم تعد معاينة مجسّمه متاحة.',
    en: 'This request is closed, so its model can no longer be previewed.',
    ckb: 'ئەم داواکارییە داخراوە، بۆیە چیتر پێشبینینی مۆدێلەکەی بەردەست نییە.',
  },
  VIEWER_NOT_ALLOWED: {
    ar: 'المعاينة ثلاثية الأبعاد متاحة لصاحب الطلب وللتجار الذين يمكنهم تقديم عرض عليه.',
    en: 'The 3D preview is available to the request’s owner and to merchants who can make an offer on it.',
    ckb: 'پێشبینینی سێ ڕەهەندی تەنها بۆ خاوەنی داواکارییەکە و ئەو بازرگانانە بەردەستە کە دەتوانن ئۆفەری لەسەر پێشکەش بکەن.',
  },
  // ---- print requests v2 (stream W5-A).
  SOURCE_FILE_REQUIRED: {
    ar: 'أرفق ملف المجسم الذي يدور حوله الطلب، أو اختر مصدرًا آخر.',
    en: 'Attach the model file this request is about, or choose another source.',
    ckb: 'فایلی ئەو مۆدێلەی داواکارییەکە دەربارەیەتی هاوپێچ بکە، یان سەرچاوەیەکی تر هەڵبژێرە.',
  },
  SOURCE_LINK_REQUIRED: {
    ar: 'أضف رابط المجسم، أو اختر مصدرًا آخر.',
    en: 'Add the link to the model, or choose another source.',
    ckb: 'بەستەری مۆدێلەکە زیاد بکە، یان سەرچاوەیەکی تر هەڵبژێرە.',
  },
  SOURCE_IMAGES_REQUIRED: {
    ar: 'أرفق صورة واحدة على الأقل لما تريد طباعته، أو اختر مصدرًا آخر.',
    en: 'Attach at least one picture of what you want printed, or choose another source.',
    ckb: 'لانیکەم یەک وێنە لەوەی دەتەوێت چاپ بکرێت هاوپێچ بکە، یان سەرچاوەیەکی تر هەڵبژێرە.',
  },
  DEADLINE_INVALID: {
    ar: 'اختر موعدًا من اليوم حتى سنة قادمة.',
    en: 'Choose a deadline from today to a year ahead.',
    ckb: 'وادەیەک هەڵبژێرە لە ئەمڕۆوە تا ساڵێکی تر.',
  },
  DIMENSIONS_INVALID: {
    ar: 'كل بُعد بين 1 و5000 ملم. اترك الثلاثة فارغة إن لم تكن متأكدًا.',
    en: 'Each dimension must be between 1 and 5000 mm. Leave all three empty if unsure.',
    ckb: 'هەر ڕەهەندێک دەبێت لە نێوان 1 و 5000 ملم بێت. ئەگەر دڵنیا نیت، هەر سێکیان بەتاڵ جێبهێڵە.',
  },
  REQUEST_NOT_DRAFT: {
    ar: 'نُشر هذا الطلب بالفعل. حدّث الصفحة وعدّله من صفحته.',
    en: 'This request is already published. Refresh and edit it from its page.',
    ckb: 'ئەم داواکارییە پێشتر بڵاوکراوەتەوە. پەڕەکە نوێ بکەرەوە و لە پەڕەکەی خۆیەوە دەستکاری بکە.',
  },
  // ---- the request editor (P1-06, DECISIONS row 268): a draft may be born
  // empty, so the publish asks for the title and the description; a stale
  // window cannot overwrite a newer save; a request for one store is sent to it.
  REQUEST_TITLE_REQUIRED: {
    ar: 'اكتب عنوانًا من 4 إلى 140 حرفًا قبل النشر.',
    en: 'Write a title of 4 to 140 characters before publishing.',
    ckb: 'پێش بڵاوکردنەوە ناونیشانێک بنووسە لە ٤ تا ١٤٠ پیت.',
  },
  REQUEST_DESCRIPTION_REQUIRED: {
    ar: 'صف ما تريده في 10 أحرف على الأقل قبل النشر.',
    en: 'Describe what you need in at least 10 characters before publishing.',
    ckb: 'پێش بڵاوکردنەوە ئەوەی پێویستتە لانیکەم بە ١٠ پیت باس بکە.',
  },
  DRAFT_CHANGED: {
    ar: 'تغيّرت المسودة من نافذة أخرى — حمّل الأحدث.',
    en: 'The draft changed in another window — load the latest.',
    ckb: 'ڕەشنووسەکە لە پەنجەرەیەکی ترەوە گۆڕا — نوێترینەکە بار بکە.',
  },
  // ---- the editor's entries (P1-06, row 268): a project, a product, a store.
  ENTRY_NOT_FOUND: {
    ar: 'لم نجد ما تريد أن تطلب طباعته — ربما حُذف أو لم يعد متاحًا.',
    en: 'We could not find what you want printed. It may have been removed or is no longer available.',
    ckb: 'ئەوەی دەتەوێت چاپ بکرێت نەدۆزرایەوە — لەوانەیە سڕابێتەوە یان ئیتر بەردەست نەبێت.',
  },
  COPY_CHANGED: {
    ar: 'تغيّر الملف أثناء نسخه — حاول مرة أخرى.',
    en: 'The file changed while it was being copied. Try again.',
    ckb: 'فایلەکە لە کاتی کۆپیکردندا گۆڕا — دووبارە هەوڵ بدەرەوە.',
  },
  STORE_UNAVAILABLE: {
    ar: 'هذا المتجر غير متاح الآن.',
    en: 'This store is not available right now.',
    ckb: 'ئەم فرۆشگایە ئێستا بەردەست نییە.',
  },
  REQUEST_IS_DIRECT: {
    ar: 'هذا الطلب لمتجر واحد — أرسله إليه من محادثتك معه.',
    en: 'This request is for one store — send it to the store from your conversation with it.',
    ckb: 'ئەم داواکارییە بۆ یەک فرۆشگایە — لە گفتوگۆکەت لەگەڵ ئەو فرۆشگایەدا بینێرە.',
  },
  // ---- the request model v3 (P1-04, DECISIONS row 266): sources, parts, materials, colours.
  REQUEST_MODEL_V3: {
    ar: 'هذا الطلب فيه أكثر من قطعة أو مادة — حدّث الصفحة لتعديله.',
    en: 'This request has several parts or materials — reload the page to edit it.',
    ckb: 'ئەم داواکارییە چەند پارچە یان کەرەستەیەکی تێدایە — پەڕەکە نوێ بکەرەوە بۆ دەستکاریکردنی.',
  },
  REQUEST_MODEL_UNAVAILABLE: {
    ar: 'لا يمكن حفظ القطع الآن — حاول بعد قليل.',
    en: 'Parts can’t be saved right now — try again shortly.',
    ckb: 'ئێستا پارچەکان پاشەکەوت ناکرێن — کەمێکی تر هەوڵ بدەرەوە.',
  },
  REQUEST_PARTS_NOT_YET: {
    ar: 'لا يمكن نشر طلب بعدة قطع أو مواد بعد — احفظه مسودة.',
    en: 'A request with several parts or materials can’t be published yet — keep it as a draft.',
    ckb: 'هێشتا ناتوانرێت داواکارییەکی چەند پارچە یان چەند کەرەستە بڵاو بکرێتەوە — وەک ڕەشنووس هەڵیبگرە.',
  },
  // ---- readers and offers v3 (P1-05, DECISIONS row 267): a part a publish
  // refuses, and what an offer covers and substitutes. A part code arrives
  // with `{part_id, position}`; the screen puts «القطعة n:» in front.
  PART_PROCESS_MIXED: {
    ar: 'لا يمكن طباعة قطعة واحدة بمادة FDM وريزن معًا — اجعلهما قطعتين.',
    en: 'One part cannot be printed in an FDM material and a resin together — make them two parts.',
    ckb: 'ناتوانرێت یەک پارچە بە کەرەستەی FDM و ڕێزن پێکەوە چاپ بکرێت — بیانکە بە دوو پارچە.',
  },
  PART_RESIN_MULTI_MATERIAL: {
    ar: 'قطعة الريزن تُطبع بمادة واحدة — اختر مادة واحدة أو قسّمها إلى قطع.',
    en: 'A resin part prints in one material — choose one, or split it into parts.',
    ckb: 'پارچەی ڕێزن بە یەک کەرەستە چاپ دەکرێت — یەکێک هەڵبژێرە، یان بیکە بە چەند پارچەیەک.',
  },
  PART_MATERIAL_UNKNOWN: {
    ar: 'إحدى المواد لم تعد في الكتالوج — اختر مادة أخرى.',
    en: 'One of the materials is no longer in the catalogue — choose another.',
    ckb: 'یەکێک لە کەرەستەکان ئیتر لە کاتالۆگدا نییە — یەکێکی تر هەڵبژێرە.',
  },
  OFFER_COVERAGE_INVALID: {
    ar: 'القطع المختارة لا تطابق الطلب كما هو الآن — اخترها من جديد.',
    en: 'The chosen parts do not match this request as it now is — choose them again.',
    ckb: 'پارچە هەڵبژێردراوەکان لەگەڵ داواکارییەکە بەم شێوەیەی ئێستا ناگونجێن — دووبارە هەڵیانبژێرەوە.',
  },
  OFFER_PART_NOT_ELIGIBLE: {
    ar: 'ورشتك لا تستطيع صنع إحدى القطع المختارة — أزلها من العرض.',
    en: 'Your workshop cannot make one of the chosen parts — remove it from the offer.',
    ckb: 'وۆرکشۆپەکەت ناتوانێت یەکێک لە پارچە هەڵبژێردراوەکان دروست بکات — لە ئۆفەرەکە لای ببە.',
  },
  OFFER_SUBSTITUTION_INVALID: {
    ar: 'البديل غير صالح: اختر مادة من الكتالوج بنفس تقنية القطعة، لقطعة يشملها العرض. وإن غيّر الزبون تلك المادة منذ اقترحته فاقترحه من جديد.',
    en: 'That substitute is not valid: choose a catalogue material of the same technology as the part, for a part the offer covers. If the customer changed that material since you proposed it, propose it again.',
    ckb: 'ئەو جێگرەوەیە دروست نییە: کەرەستەیەک لە کاتالۆگ بە هەمان تەکنیکی پارچەکە هەڵبژێرە، بۆ پارچەیەک کە ئۆفەرەکە دەیگرێتەوە. ئەگەر کڕیار دوای پێشنیارەکەت ئەو کەرەستەیەی گۆڕیبێت، دووبارە پێشنیاری بکەرەوە.',
  },
  OFFER_SUBSTITUTION_UNACCEPTED: {
    ar: 'هذا العرض يقترح مادة أو لونًا مختلفًا — وافق على البدائل أولًا.',
    en: 'This offer proposes a different material or colour — accept the substitutes first.',
    ckb: 'ئەم ئۆفەرە کەرەستە یان ڕەنگێکی جیاواز پێشنیار دەکات — سەرەتا جێگرەوەکان قبوڵ بکە.',
  },
  OFFER_PARTIAL_UNACCEPTED: {
    ar: 'هذا العرض لا يشمل كل القطع — أكّد أنك تعلم ذلك أولًا.',
    en: 'This offer does not cover every part — confirm you understand that first.',
    ckb: 'ئەم ئۆفەرە هەموو پارچەکان ناگرێتەوە — سەرەتا پشتڕاستی بکەرەوە کە ئەمە دەزانیت.',
  },
  OFFER_COVERAGE_UNAVAILABLE: {
    ar: 'لا يمكن حفظ القطع المشمولة أو البدائل الآن — حاول بعد قليل.',
    en: 'The covered parts and substitutes cannot be saved right now — try again shortly.',
    ckb: 'ئێستا ناتوانرێت پارچە گیراوەکان یان جێگرەوەکان پاشەکەوت بکرێن — کەمێکی تر هەوڵ بدەرەوە.',
  },
  REQUEST_NOT_REVIEWABLE: {
    ar: 'هذا الطلب ليس مقسّمًا إلى قطع، فلا مراجعة فنية له.',
    en: 'This request is not made of parts, so it has no technical review.',
    ckb: 'ئەم داواکارییە بە پارچە دابەش نەکراوە، بۆیە پێداچوونەوەی تەکنیکی نییە.',
  },
  REVIEW_PARTS_REQUIRED: {
    ar: 'اختر القطع التي راجعتها.',
    en: 'Choose the parts you reviewed.',
    ckb: 'ئەو پارچانە هەڵبژێرە کە پێیاندا چوویتەوە.',
  },
  PARTS_EMPTY: {
    ar: 'أضف قطعة واحدة على الأقل.',
    en: 'Add at least one part.',
    ckb: 'لانیکەم یەک پارچە زیاد بکە.',
  },
  PARTS_TOO_MANY: {
    ar: 'الحدّ الأقصى 12 قطعة في الطلب الواحد.',
    en: 'A request can have at most 12 parts.',
    ckb: 'ناتوانیت لە 12 پارچە زیاتر بۆ یەک داواکاری زیاد بکەیت.',
  },
  PART_MATERIALS_TOO_MANY: {
    ar: 'القطعة الواحدة تأخذ 4 مواد على الأكثر.',
    en: 'One part can take at most 4 materials.',
    ckb: 'یەک پارچە زۆرترین 4 کەرەستە وەردەگرێت.',
  },
  COLOURS_TOO_MANY: {
    ar: 'المادة الواحدة تأخذ 16 لونًا على الأكثر.',
    en: 'One material can take at most 16 colours.',
    ckb: 'یەک کەرەستە زۆرترین 16 ڕەنگ وەردەگرێت.',
  },
  LINKS_TOO_MANY: {
    ar: 'أضف 4 روابط على الأكثر.',
    en: 'Add at most 4 links.',
    ckb: 'زۆرترین 4 بەستەر زیاد بکە.',
  },
  LINK_DUPLICATE: {
    ar: 'هذا الرابط مضاف مسبقًا.',
    en: 'This link is already added.',
    ckb: 'ئەم بەستەرە پێشتر زیاد کراوە.',
  },
  TEXT_REFS_TOO_MANY: {
    ar: 'أضف 4 مراجع نصية على الأكثر.',
    en: 'Add at most 4 text references.',
    ckb: 'زۆرترین 4 سەرچاوەی نووسراو زیاد بکە.',
  },
  SOURCE_PRIMARY_MULTIPLE: {
    ar: 'يمكن اختيار مصدر رئيسي واحد فقط.',
    en: 'Only one source can be the main one.',
    ckb: 'تەنها یەک سەرچاوە دەتوانێت سەرەکی بێت.',
  },
  SOURCE_NOTE_TOO_LONG: {
    ar: 'الملاحظة أطول من 500 حرف.',
    en: 'The note is longer than 500 characters.',
    ckb: 'تێبینییەکە لە 500 پیت درێژترە.',
  },
  SOURCE_ROLE_INVALID: {
    ar: 'لا يُعلَّم ملفًا أصليًا إلا ملفٌ مرفوع.',
    en: 'Only an uploaded file can be marked as the original.',
    ckb: 'تەنها فایلێکی بارکراو دەتوانرێت وەک فایلی ڕەسەن دیاری بکرێت.',
  },
  SOURCE_ORIGINAL_PRIVATE: {
    ar: 'الملف الأصلي لا يراه إلا التاجر الذي تقبل عرضه، فلا يكون المصدر الرئيسي ولا المجسّم الذي تُقاس منه قطعة.',
    en: 'The original file is shown only to the merchant whose offer you accept, so it can’t be the main source or the model a part is measured from.',
    ckb: 'فایلی ڕەسەن تەنها بۆ ئەو بازرگانە دەردەکەوێت کە ئۆفەرەکەی قبوڵ دەکەیت، بۆیە ناتوانێت سەرچاوەی سەرەکی بێت یان ئەو مۆدێلەی پارچەیەکی لێوە دەپێورێت.',
  },
  PART_MEASURED_FILE_INVALID: {
    ar: 'اختر ملف مجسّم من ملفات هذا الطلب.',
    en: 'Choose a model file from this request’s files.',
    ckb: 'فایلێکی مۆدێل لە فایلەکانی ئەم داواکارییە هەڵبژێرە.',
  },
  PART_SOURCE_INVALID: {
    ar: 'القطعة تشير إلى مصدر غير موجود في هذا الطلب.',
    en: 'A part points to a source that isn’t on this request.',
    ckb: 'پارچەیەک ئاماژە بە سەرچاوەیەک دەکات کە لەم داواکارییەدا نییە.',
  },
  COLOUR_REF_INVALID: {
    ar: 'اللون «كما في المرجع» يشير إلى مصدر غير موجود.',
    en: '“As in the reference” points to a source that isn’t there.',
    ckb: 'ڕەنگی «وەک لە سەرچاوەکەدا» ئاماژە بە سەرچاوەیەک دەکات کە بوونی نییە.',
  },
  OFFER_DELIVERY_INVALID: {
    ar: 'اختر طريقة التسليم من القائمة.',
    en: 'Choose the handover method from the list.',
    ckb: 'ڕێگای ڕادەستکردن لە لیستەکە هەڵبژێرە.',
  },
  OFFER_MATERIAL_INVALID: {
    ar: 'اختر حتى 5 مواد من القائمة.',
    en: 'Choose up to 5 materials from the list.',
    ckb: 'هەتا 5 ماددە لە لیستەکە هەڵبژێرە.',
  },
  BAD_URL: {
    ar: 'الرابط غير صالح. الصق رابط التصميم كاملًا مع ‎https://‎.',
    en: 'That link is not valid. Paste the full design link, including https://.',
    ckb: 'بەستەرەکە دروست نییە. بەستەری تەواوی دیزاینەکە لەگەڵ ‎https://‎ بلکێنە.',
  },
  INSUFFICIENT_FUNDS: {
    ar: 'رصيد محفظتك لا يغطي هذا المبلغ. اشحن المحفظة ثم حاول مرة أخرى.',
    en: 'Your wallet balance does not cover this amount. Top up your wallet and try again.',
    ckb: 'باڵانسی جزدانەکەت ئەم بڕە داناپۆشێت. جزدانەکەت پڕ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  ESCROW_FAILED: {
    ar: 'تعذّر حجز المبلغ لهذا العرض. حاول مرة أخرى بعد قليل.',
    en: 'The money for this offer could not be reserved. Try again shortly.',
    ckb: 'نەتوانرا پارەی ئەم ئۆفەرە ڕابگیرێت. کەمێکی تر دووبارە هەوڵ بدەرەوە.',
  },
  ESCROW_RELEASE_FAILED: {
    ar: 'تعذّر تحويل المبلغ للتاجر الآن. حاول مرة أخرى أو تواصل مع الدعم.',
    en: 'The payment to the merchant could not be released right now. Try again, or contact support.',
    ckb: 'ئێستا نەتوانرا پارەکە بۆ بازرگانەکە بنێردرێت. دووبارە هەوڵ بدەرەوە یان پەیوەندی بە پشتگیری بکە.',
  },
  ESCROW_REFUND_FAILED: {
    ar: 'تعذّر إرجاع المبلغ الآن. حاول مرة أخرى أو تواصل مع الدعم.',
    en: 'The refund could not be made right now. Try again, or contact support.',
    ckb: 'ئێستا نەتوانرا پارەکە بگەڕێنرێتەوە. دووبارە هەوڵ بدەرەوە یان پەیوەندی بە پشتگیری بکە.',
  },
  ORDER_SETTLED: {
    ar: 'تمت تسوية هذا الطلب بالفعل. حدّث الصفحة.',
    en: 'This order has already been settled. Refresh the page.',
    ckb: 'ئەم داواکارییە پێشتر یەکلایی کراوەتەوە. پەڕەکە نوێ بکەرەوە.',
  },
  // Wave 1 review (F2, the older NO_PREVIEW): the merchant's «ابدأ العمل» on an
  // order whose money is not held, and a model with no 3D preview.
  ESCROW_NOT_HELD: {
    ar: 'المبلغ غير محجوز لهذا الطلب، لذلك لا يمكن بدء العمل. تواصل مع الدعم.',
    en: 'The money for this order is not held, so work cannot start. Contact support.',
    ckb: 'پارەی ئەم داواکارییە ڕانەگیراوە، بۆیە ناتوانرێت کار دەست پێ بکات. پەیوەندی بە پشتگیری بکە.',
  },
  NO_PREVIEW: {
    ar: 'لا تتوفر معاينة ثلاثية الأبعاد لهذا الملف.',
    en: 'This file has no 3D preview.',
    ckb: 'ئەم فایلە پێشبینینی سێ ڕەهەندیی نییە.',
  },
  // Why a merchant cannot make, edit or re-confirm an offer — the selling gate
  // in worker/lib/merchantAuth.ts, each sanction by its own code. The three the
  // store banner already words (src/components/merchant/StoreCta.tsx) carry
  // that banner's sentences, Sorani included, verbatim; the rest follow this
  // block's rule above.
  MERCHANT_RESTRICTED: {
    ar: 'قيّدت Levonis حساب التاجر: لا يمكنك تقديم عروض جديدة أو تأكيدها حتى يُرفع التقييد. أعمالك المقبولة مستمرة — تواصل مع الدعم.',
    en: 'Levonis has restricted your merchant account: you cannot make or re-confirm offers until the restriction is lifted. Your accepted work continues — contact support.',
    ckb: 'Levonis هەژماری بازرگانییەکەتی سنووردار کردووە: تا سنووردارکردنەکە لانەبرێت ناتوانیت ئۆفەری نوێ پێشکەش بکەیت یان پشتڕاستیان بکەیتەوە. کارە قبوڵکراوەکانت بەردەوام دەبن — پەیوەندی بە پشتگیری بکە.',
  },
  MERCHANT_SUSPENDED: {
    ar: 'المتجر موقوف من إدارة Levonis. تواصل مع الدعم لمعرفة التفاصيل.',
    en: 'This store is suspended by Levonis. Contact support for details.',
    ckb: 'فرۆشگاکە لەلایەن LEVONIS ڕاگیراوە. پەیوەندی بە پشتیوانییەوە بکە.',
  },
  STORE_SUSPENDED: {
    ar: 'المتجر موقوف من إدارة Levonis. تواصل مع الدعم لمعرفة التفاصيل.',
    en: 'This store is suspended by Levonis. Contact support for details.',
    ckb: 'فرۆشگاکە لەلایەن LEVONIS ڕاگیراوە. پەیوەندی بە پشتیوانییەوە بکە.',
  },
  // Store settings (review of the settings screen, 2026-09-28): the screen
  // marks the field itself; these are the sentence any other door shows.
  STORE_FIELD_INVALID: {
    ar: 'أحد الحقول غير صالح أو أطول من المسموح. راجعه ثم احفظ.',
    en: 'One of the fields is not valid or is longer than allowed. Check it, then save.',
    ckb: 'یەکێک لە خانەکان دروست نییە یان لە ڕێگەپێدراو درێژترە. بیپشکنە و پاشان پاشەکەوت بکە.',
  },
  MEDIA_NOT_OWNED: {
    ar: 'اختر صورة رفعتها أنت لهذا المتجر.',
    en: 'Choose a picture you uploaded to this store.',
    ckb: 'وێنەیەک هەڵبژێرە کە خۆت بۆ ئەم فرۆشگایە بارت کردووە.',
  },
  STORE_PAUSED: {
    ar: 'متجرك متوقّف مؤقتًا بطلبك. أعِد فتحه من إعدادات المتجر.',
    en: 'You paused your store. Re-open it from store settings.',
    ckb: 'فرۆشگاکەت لەلایەن خۆتەوە ڕاگیراوە. لە ڕێکخستنەکانەوە بیکەرەوە.',
  },
  // The merchant approval gate (Community V3 push 1.1, DECISIONS row 256): a
  // store opens only after a human reviewer approves a merchant application.
  // None of these names a person, a value or another applicant's state.
  MERCHANT_APPLICATION_REQUIRED: {
    ar: 'قدّم طلب اعتماد التاجر أولًا. بعد موافقة المراجعة تستطيع فتح متجرك.',
    en: 'Apply to become a merchant first. Once the review approves you, you can open your store.',
    ckb: 'سەرەتا داواکاریی پەسەندکردنی بازرگان پێشکەش بکە. دوای ئەوەی پێداچوونەوەکە پەسەندی کرد دەتوانیت فرۆشگاکەت بکەیتەوە.',
  },
  // Push 1.4 (DECISIONS row 259): a store exists, but no reviewer approved the
  // account, so nothing new is published, priced or promised. The merchant
  // alone hears it; the public sees only STORE_UNAVAILABLE (C9). Push 1.3
  // (row 260): the ONE sentence every held control already shows beside it —
  // the words of src/lib/approvalGate.ts `APPROVAL_GATE_WORDS`, so a toast and
  // a disabled button never say two different things. Written out, not
  // imported: an import would make the gate a chunk every lazy import of this
  // table preloads (tests/bundleBudget.test.ts); tests/merchantApprovalWave1Ui
  // .test.ts holds the two equal.
  MERCHANT_NOT_APPROVED: {
    ar: 'يُفعَّل بعد اعتماد متجرك',
    en: 'Available once your store is approved',
    ckb: 'دوای پەسەندکردنی فرۆشگاکەت چالاک دەبێت',
  },
  MERCHANT_ALREADY_APPROVED: {
    ar: 'أنت تاجر معتمد بالفعل. افتح متجرك من صفحة التاجر.',
    en: 'You are already an approved merchant. Open your store from the merchant page.',
    ckb: 'تۆ پێشتر وەک بازرگان پەسەند کراویت. فرۆشگاکەت لە پەڕەی بازرگانەوە بکەرەوە.',
  },
  MERCHANT_APPLICATIONS_UNAVAILABLE: {
    ar: 'طلبات اعتماد التجار غير متاحة الآن. حاول لاحقًا.',
    en: 'Merchant applications are not available right now. Try again later.',
    ckb: 'ئێستا داواکاریی پەسەندکردنی بازرگان بەردەست نییە. دواتر هەوڵ بدەرەوە.',
  },
  MERCHANT_REVIEW_NOT_CONFIGURED: {
    ar: 'لا يمكن استقبال طلبات اعتماد التجار الآن لأن أحد إعدادات الحماية غير مكتمل. حاول لاحقًا.',
    en: 'Merchant applications cannot be received right now because a protection setting is incomplete. Try again later.',
    ckb: 'ئێستا ناتوانرێت داواکاریی بازرگان وەربگیرێت، چونکە یەکێک لە ڕێکخستنەکانی پاراستن تەواو نییە. دواتر هەوڵ بدەرەوە.',
  },
  APPLICATION_LOCKED: {
    ar: 'طلبك قيد المراجعة الآن ولا يمكن تعديله حتى يصدر القرار.',
    en: 'Your application is being reviewed and cannot be edited until a decision is made.',
    ckb: 'داواکارییەکەت ئێستا لە ژێر پێداچوونەوەدایە و تا بڕیار نەدرێت دەستکاری ناکرێت.',
  },
  APPLICATION_CHANGED: {
    ar: 'تغيّر الطلب للتو. حدّث الصفحة ثم أعد المحاولة.',
    en: 'The application just changed. Refresh the page and try again.',
    ckb: 'داواکارییەکە ئێستا گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  APPLICATION_STATE_INVALID: {
    ar: 'لا يمكن تنفيذ هذا الإجراء على الطلب في حالته الحالية. حدّث الصفحة.',
    en: "This action is not possible in the application's current state. Refresh the page.",
    ckb: 'ئەم کارە لە دۆخی ئێستای داواکارییەکەدا ناکرێت. پەڕەکە نوێ بکەرەوە.',
  },
  APPLICATION_INCOMPLETE: {
    ar: 'الطلب غير مكتمل: أكمل الاسم الثلاثي وتاريخ الميلاد ورابط النشاط والصورة الشخصية والاسم العام ثم أرسله.',
    en: 'The application is not complete: add the three-part name, date of birth, activity link, personal photo and public name, then send it.',
    ckb: 'داواکارییەکە تەواو نییە: ناوی سیانی، ڕێکەوتی لەدایکبوون، بەستەری چالاکی، وێنەی کەسی و ناوی گشتی تەواو بکە، پاشان بینێرە.',
  },
  APPLICATION_FIELD_INVALID: {
    ar: 'أحد حقول الطلب غير صالح. راجعه ثم احفظ.',
    en: 'One of the application fields is not valid. Check it, then save.',
    ckb: 'یەکێک لە خانەکانی داواکارییەکە دروست نییە. بیپشکنە و پاشان پاشەکەوت بکە.',
  },
  APPLICANT_UNDER_18: {
    ar: 'يجب أن يكون عمر مقدّم طلب اعتماد التاجر 18 سنة على الأقل.',
    en: 'You must be at least 18 years old to apply as a merchant.',
    ckb: 'بۆ پێشکەشکردنی داواکاریی بازرگان دەبێت تەمەنت لانیکەم 18 ساڵ بێت.',
  },
  PHONE_NOT_VERIFIED: {
    ar: 'وثّق رقم هاتفك عبر تيليغرام أولًا من الإعدادات ← الأمان.',
    en: 'Verify your phone number through Telegram first (Settings → Security).',
    ckb: 'سەرەتا ژمارەی تەلەفۆنەکەت لە ڕێگەی تەلەگرامەوە پشتڕاست بکەرەوە (ڕێکخستنەکان ← ئاسایش).',
  },
  PHOTO_TYPE_UNSUPPORTED: {
    ar: 'ارفع صورة شخصية بصيغة JPEG أو PNG.',
    en: 'Upload a personal photo as a JPEG or PNG.',
    ckb: 'وێنەیەکی کەسی بە شێوەی JPEG یان PNG بار بکە.',
  },
  PHOTO_TOO_LARGE: {
    ar: 'الصورة أكبر من 8 ميغابايت. اختر صورة أصغر.',
    en: 'The photo is larger than 8 MB. Choose a smaller one.',
    ckb: 'وێنەکە لە 8 مێگابایت گەورەترە. وێنەیەکی بچووکتر هەڵبژێرە.',
  },
  PHOTO_UNREADABLE: {
    ar: 'تعذّرت قراءة الصورة. جرّب صورة أخرى.',
    en: 'The photo could not be read. Try another one.',
    ckb: 'وێنەکە نەخوێندرایەوە. وێنەیەکی تر تاقی بکەرەوە.',
  },
  // The reviewer's side of the merchant application (Community V3 push 1.2, DECISIONS row 257).
  MERCHANT_REVIEW_FORBIDDEN: {
    ar: 'مراجعة طلبات اعتماد التجار ليست ضمن صلاحياتك. يمنحها المالك للمساعدين.',
    en: 'Reviewing merchant applications is not within your access. The owner grants it to assistants.',
    ckb: 'پێداچوونەوە بە داواکارییەکانی پەسەندکردنی بازرگان لە دەسەڵاتەکانی تۆدا نییە. خاوەن بە یاریدەدەرەکانی دەدات.',
  },
  APPLICATION_REVISION_REQUIRED: {
    ar: 'حدّث الطلب ثم قرّر على المراجعة التي تراها.',
    en: 'Refresh the application, then decide on the revision you see.',
    ckb: 'داواکارییەکە نوێ بکەرەوە، پاشان لەسەر ئەو پێداچوونەوەیەی دەیبینیت بڕیار بدە.',
  },
  DECISION_REASON_REQUIRED: {
    ar: 'اكتب سببًا يقرؤه مقدّم الطلب (5 أحرف على الأقل).',
    en: 'Write a reason the applicant will read (at least 5 characters).',
    ckb: 'هۆکارێک بنووسە کە پێشکەشکار دەیخوێنێتەوە (بەلایەنی کەمەوە ٥ پیت).',
  },
  // The owner's grants (C5) cover three desks now: merchant review, KYC and disputes (DECISIONS row 261).
  CAPABILITY_GRANT_TARGET_INVALID: {
    ar: 'يُمنح هذا الإذن لمساعد إداري فقط.',
    en: 'This access is granted to an assistant admin only.',
    ckb: 'ئەم مۆڵەتە تەنها بە یاریدەدەرێکی بەڕێوەبەر دەدرێت.',
  },
  CAPABILITY_GRANT_NOT_NEEDED: {
    ar: 'المدير الكامل يملك هذه الصلاحية دون إذن إضافي.',
    en: 'A full admin has this access without an extra grant.',
    ckb: 'بەڕێوەبەری تەواو بەبێ مۆڵەتی زیادە ئەم دەسەڵاتەی هەیە.',
  },
  CAPABILITY_GRANT_KEY_INVALID: {
    ar: 'هذا الإذن غير معروف. حدّث الصفحة ثم أعد المحاولة.',
    en: 'This access grant is not recognised. Refresh the page and try again.',
    ckb: 'ئەم مۆڵەتە نەناسراوە. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  // The KYC console and the disputes desk (P1-02, DECISIONS row 261): owner and full admins, assistants by grant.
  KYC_REVIEW_FORBIDDEN: {
    ar: 'مراجعة التحقق من الهوية والعناوين ليست ضمن صلاحياتك. يمنحها المالك للمساعدين.',
    en: 'Reviewing identity and address verification is not within your access. The owner grants it to assistants.',
    ckb: 'پێداچوونەوە بە پشتڕاستکردنەوەی ناسنامە و ناونیشانەکان لە دەسەڵاتەکانی تۆدا نییە. خاوەن بە یاریدەدەرەکانی دەدات.',
  },
  DISPUTES_FORBIDDEN: {
    ar: 'معالجة الشكاوى والنزاعات ليست ضمن صلاحياتك. يمنحها المالك للمساعدين.',
    en: 'Handling complaints and disputes is not within your access. The owner grants it to assistants.',
    ckb: 'چارەسەرکردنی سکاڵا و ناکۆکییەکان لە دەسەڵاتەکانی تۆدا نییە. خاوەن بە یاریدەدەرەکانی دەدات.',
  },
  APPROVAL_REVOKE_STORE_EXISTS: {
    ar: 'فتح هذا التاجر متجره بالفعل، فلا يُسحب اعتماده. أوقف التاجر من إدارة المجتمع بدلًا من ذلك.',
    en: 'This merchant has already opened a store, so the approval cannot be revoked. Suspend the merchant from community administration instead.',
    ckb: 'ئەم بازرگانە پێشتر فرۆشگاکەی کردووەتەوە، بۆیە پەسەندکردنەکەی ناکێشرێتەوە. لە جیاتی ئەوە بازرگانەکە لە بەڕێوەبردنی کۆمەڵگاوە ڕابگرە.',
  },
  // Every reviewer door (KYC's two decisions, the merchant application): nobody decides their own.
  SELF_DECISION_FORBIDDEN: {
    ar: 'لا يمكنك البتّ في طلبك أنت؛ يقرّره مراجع آخر.',
    en: 'You cannot decide your own request; another reviewer decides it.',
    ckb: 'ناتوانیت بڕیار لەسەر داواکاریی خۆت بدەیت؛ پێداچەرەوەیەکی تر بڕیاری لەسەر دەدات.',
  },
  SUBSCRIPTION_INACTIVE: {
    ar: 'اشتراك PLUS غير فعّال. متجرك وسجلّه محفوظان — جدّد الاشتراك للبيع من جديد.',
    en: 'Your PLUS subscription is not active. Your store and its history are kept — renew to sell again.',
    ckb: 'ئەندامێتی PLUS چالاک نییە. فرۆشگا و مێژووەکەی پارێزراون — نوێی بکەرەوە بۆ فرۆشتنەوە.',
  },
  // The customer's side: a standing offer from a merchant Levonis has since
  // restricted or suspended cannot be accepted (worker/routes/marketplace.ts).
  MERCHANT_UNAVAILABLE: {
    ar: 'هذا التاجر لا يستقبل أعمالًا جديدة حاليًا. اختر عرضًا آخر.',
    en: 'This merchant is not taking new work right now. Choose another offer.',
    ckb: 'ئەم بازرگانە ئێستا کاری نوێ وەرناگرێت. ئۆفەرێکی تر هەڵبژێرە.',
  },

  // ---- community-store cart, checkout and orders (merchant platform wave 1) --
  // Raised by worker/routes/cart.ts, storeOrders.ts, orders.ts, returns.ts and
  // the merchant's order door in merchant.ts.
  // The store's conversation (docs/COMMUNITY_COMMERCE_CHAT.md): a card names an
  // entity of THIS thread or it is refused.
  CARD_NOT_IN_THREAD: {
    ar: 'هذا العنصر ليس من هذه المحادثة، فلا يمكن إرساله هنا.',
    en: 'This item is not part of this conversation, so it cannot be sent here.',
    ckb: 'ئەم بابەتە بەشێک نییە لەم گفتوگۆیە، بۆیە لێرە نانێردرێت.',
  },
  CARD_NOT_ALLOWED_HERE: {
    ar: 'البطاقات تُرسل في المحادثة مع متجر فقط.',
    en: 'Cards can only be sent in a conversation with a store.',
    ckb: 'کارتەکان تەنها لە گفتوگۆ لەگەڵ فرۆشگایەک دەنێردرێن.',
  },
  CARD_NOT_ALLOWED: {
    ar: 'لا يرسل البطاقات هنا إلا الزبون والمتجر.',
    en: 'Only the customer and the store send cards here.',
    ckb: 'لێرە تەنها کڕیار و فرۆشگاکە کارت دەنێرن.',
  },
  CARD_TYPE_UNSUPPORTED: {
    ar: 'لا يمكن إرسال هذه البطاقة بهذه الطريقة.',
    en: 'That card cannot be sent this way.',
    ckb: 'ئەم کارتە بەم شێوەیە نانێردرێت.',
  },
  CUSTOM_PRODUCT_LOCKED: {
    ar: 'هذا منتج خاص صُنع لزبون واحد، ولا يُعدَّل. ألغه من المحادثة وأرسل منتجًا جديدًا.',
    en: 'This is a private product made for one customer and cannot be changed. Cancel it from the conversation and send a new one.',
    ckb: 'ئەمە بەرهەمێکی تایبەتە کە بۆ یەک کڕیار دروستکراوە و دەستکاری ناکرێت. لە گفتوگۆکەوە هەڵیبوەشێنەرەوە و بەرهەمێکی نوێ بنێرە.',
  },
  QUOTE_ALREADY_ACCEPTED: {
    ar: 'قبل الزبون هذا العرض وطلبه قيد التنفيذ، فلا يتحول إلى منتج خاص.',
    en: 'The customer accepted this quote and its order is under way, so it cannot become a private product.',
    ckb: 'کڕیارەکە ئەم ئۆفەرەی قبوڵ کردووە و داواکارییەکەی لە جێبەجێکردندایە، بۆیە ناکرێت بە بەرهەمی تایبەت.',
  },
  STORE_NOT_SELLING: {
    ar: 'متجرك لا يبيع المنتجات الآن. فعّل البيع من إعدادات المتجر أولًا.',
    en: 'Your store is not selling products right now. Turn selling on in the store settings first.',
    ckb: 'فرۆشگاکەت ئێستا بەرهەم نافرۆشێت. سەرەتا لە ڕێکخستنەکانی فرۆشگاوە فرۆشتن چالاک بکە.',
  },
  STORE_NO_CUSTOM_REQUESTS: {
    ar: 'هذا المتجر لا يستقبل طلبات الطباعة المخصصة حاليًا.',
    en: 'This store is not taking custom print requests right now.',
    ckb: 'ئەم فرۆشگایە ئێستا داواکاریی چاپی تایبەت وەرناگرێت.',
  },
  IMAGE_NOT_OWNED: {
    ar: 'اختر صورة رفعتها إلى متجرك.',
    en: 'Choose a picture you uploaded to your store.',
    ckb: 'وێنەیەک هەڵبژێرە کە بۆ فرۆشگاکەت بارت کردووە.',
  },
  CLIENT_ID_REUSED: {
    ar: 'هذا الإرسال استُخدم لرسالة أخرى. أغلق النافذة وافتحها من جديد.',
    en: 'This send was already used for another message. Close the window and open it again.',
    ckb: 'ئەم ناردنە پێشتر بۆ نامەیەکی تر بەکارهاتووە. پەنجەرەکە دابخە و دووبارە بیکەرەوە.',
  },
  PRODUCT_NOT_PUBLISHED: {
    ar: 'هذا المنتج غير منشور الآن، فلا يمكن إرساله.',
    en: 'This product is not published right now, so it cannot be sent.',
    ckb: 'ئەم بەرهەمە ئێستا بڵاو نەکراوەتەوە، بۆیە نانێردرێت.',
  },
  // «إدارة التوصيل» (owner, 2026-10-18): the address's governorate is stopped.
  DELIVERY_GOVERNORATE_STOPPED: {
    ar: 'التوصيل متوقف حالياً إلى هذه المحافظة — اختر عنواناً آخر أو الاستلام من المتجر',
    en: 'Delivery to this governorate is currently stopped — choose another address or store pickup',
    ckb: 'گەیاندن بۆ ئەم پارێزگایە ئێستا ڕاگیراوە — ناونیشانێکی تر یان وەرگرتن لە فرۆشگا هەڵبژێرە',
  },
  CART_EMPTY: {
    ar: 'سلتك فارغة. أضف منتجًا ثم أكمل الطلب.',
    en: 'Your cart is empty. Add a product, then check out.',
    ckb: 'سەبەتەکەت بەتاڵە. بەرهەمێک زیاد بکە و پاشان داواکارییەکە تەواو بکە.',
  },
  CART_SELLER_CONFLICT: {
    ar: 'يمكنك جمع منتجات متاجر المجتمع. أكمل طلب المتجر الرسمي بشكل منفصل.',
    en: 'Community stores can be combined. Check out official store items separately.',
    ckb: 'دەتوانیت بەرهەمەکانی فرۆشگاکانی کۆمەڵگە پێکەوە بکڕیت. داواکاری فرۆشگای فەرمی بەجیا تەواو بکە.',
  },
  DEMO_STORE_PURCHASE: {
    ar: 'متجر تجريبي — لا يمكن الشراء منه.',
    en: 'Demo store — purchases are disabled.',
    ckb: 'فرۆشگای تاقیکاری — کڕین لێی ناکرێت.',
  },
  STORE_CLOSED: {
    ar: 'هذا المتجر لا يستقبل طلبات حاليًا. جرّب لاحقًا.',
    en: 'This store is not taking orders right now. Try again later.',
    ckb: 'ئەم فرۆشگایە ئێستا داواکاری وەرناگرێت. دواتر هەوڵ بدەرەوە.',
  },
  OWN_STORE_PURCHASE: {
    ar: 'لا يمكنك الشراء من متجرك.',
    en: 'You cannot buy from your own store.',
    ckb: 'ناتوانیت لە فرۆشگاکەی خۆت بکڕیت.',
  },
  PRODUCT_UNAVAILABLE: {
    ar: 'أحد المنتجات لم يعد متاحًا. احذفه من السلة للمتابعة.',
    en: 'One of the items is no longer available. Remove it from the cart to continue.',
    ckb: 'یەکێک لە بەرهەمەکان چیتر بەردەست نییە. بۆ بەردەوامبوون لە سەبەتەکە لایببە.',
  },
  OPTION_UNAVAILABLE: {
    ar: 'الخيار الذي اخترته لأحد المنتجات لم يعد متاحًا. احذف المنتج ثم أضفه من جديد.',
    en: 'An option you chose is no longer offered. Remove the item, then add it again.',
    ckb: 'هەڵبژاردەیەک کە هەڵتبژاردووە چیتر پێشکەش ناکرێت. بەرهەمەکە لاببە و پاشان دووبارە زیادی بکەرەوە.',
  },
  OPTION_INVALID: {
    ar: 'هذا الخيار غير متاح لهذا المنتج. اختر من الخيارات المعروضة.',
    en: 'That option is not offered for this product. Choose one of the options shown.',
    ckb: 'ئەم هەڵبژاردەیە بۆ ئەم بەرهەمە پێشکەش ناکرێت. یەکێک لە هەڵبژاردە پیشاندراوەکان هەڵبژێرە.',
  },
  COLOR_INVALID: {
    ar: 'هذا اللون غير متاح لهذا المنتج. اختر من الألوان المعروضة.',
    en: 'That colour is not offered for this product. Choose one of the colours shown.',
    ckb: 'ئەم ڕەنگە بۆ ئەم بەرهەمە پێشکەش ناکرێت. یەکێک لە ڕەنگە پیشاندراوەکان هەڵبژێرە.',
  },
  COUPON_EXHAUSTED: {
    ar: 'نفد هذا الكوبون للتو. أزِله ثم أكّد الطلب.',
    en: 'This coupon has just run out. Remove it, then place the order.',
    ckb: 'ئەم کۆپۆنە تازە تەواو بوو. لایببە و پاشان داواکارییەکە بنێرە.',
  },
  QUOTE_CHANGED: {
    ar: 'تغيّر السعر منذ أن عُرض عليك. راجع الإجمالي الجديد ثم أكّد مرة أخرى.',
    en: 'The price changed since it was shown to you. Review the new total, then confirm again.',
    ckb: 'نرخەکە لەو کاتەوەی پیشانت درا گۆڕاوە. کۆی گشتیی نوێ ببینە و پاشان دووبارە پشتڕاستی بکەرەوە.',
  },
  STORE_PREPAID_ONLY: {
    ar: 'راجع طريقة الدفع المحددة لكل منتج قبل تأكيد الطلب.',
    en: 'Review the payment terms for each item before confirming your order.',
    ckb: 'پێش پشتڕاستکردنەوەی داواکارییەکەت شێوازی پارەدانی هەر بەرهەمێک بپشکنە.',
  },
  RECEIPT_NOT_APPLICABLE: {
    ar: 'تأكيد الاستلام خاص بطلبات متاجر المجتمع.',
    en: 'Confirming receipt applies to community-store orders only.',
    ckb: 'پشتڕاستکردنەوەی وەرگرتن تەنها بۆ داواکارییەکانی فرۆشگاکانی کۆمەڵگایە.',
  },
  ORDER_NOT_DELIVERED: {
    ar: 'لم يُسلَّم هذا الطلب بعد. يمكنك ذلك بعد أن تصبح حالته «تم التسليم».',
    en: 'This order has not been delivered yet. You can do this once it is marked delivered.',
    ckb: 'ئەم داواکارییە هێشتا نەگەیەندراوە. کاتێک دۆخەکەی بوو بە «گەیەندرا» دەتوانیت ئەمە بکەیت.',
  },
  STORE_ORDER_RETURN_VIA_SUPPORT: {
    ar: 'إرجاع طلبات المتاجر يتم عبر الدعم. افتح تذكرة من صفحة الطلب.',
    en: 'Returns for store orders go through support. Open a ticket from the order page.',
    ckb: 'گەڕاندنەوەی داواکارییەکانی فرۆشگاکان لە ڕێگەی پشتگیرییەوە دەکرێت. لە پەڕەی داواکارییەکەوە تیکێتێک بکەرەوە.',
  },
  ORDER_CHANGED: {
    ar: 'تغيّر هذا الطلب أثناء عملك عليه. حدّث الصفحة ثم حاول مرة أخرى.',
    en: 'This order changed while you were working on it. Refresh the page, then try again.',
    ckb: 'ئەم داواکارییە لە کاتی کارکردنت لەسەری گۆڕا. پەڕەکە نوێ بکەرەوە و پاشان دووبارە هەوڵ بدەرەوە.',
  },
  ORDER_TRANSITION_INVALID: {
    ar: 'لا يمكن نقل الطلب إلى هذه الحالة من حالته الحالية. حدّث الصفحة.',
    en: 'The order cannot move to that status from where it is now. Refresh the page.',
    ckb: 'ناتوانرێت داواکارییەکە لە دۆخی ئێستایەوە بۆ ئەم دۆخە بگوازرێتەوە. پەڕەکە نوێ بکەرەوە.',
  },
  // The orders list's bulk move and the ship-with-tracking sheet (merchant
  // platform v2 §4.2; worker/routes/merchantOrders.ts, merchant.ts).
  BULK_TOO_MANY: {
    ar: 'حدّد 50 طلبًا على الأكثر في المرة الواحدة.',
    en: 'Select at most 50 orders at a time.',
    ckb: 'لە هەر جارێکدا زۆرترین ٥٠ داواکاری هەڵبژێرە.',
  },
  BULK_CANCEL_NOT_ALLOWED: {
    ar: 'الإلغاء يُعيد المال للزبون، لذا يتم طلبًا طلبًا من صفحة الطلب.',
    en: 'A cancellation refunds the customer, so it is done one order at a time from the order page.',
    ckb: 'هەڵوەشاندنەوە پارە بۆ کڕیار دەگەڕێنێتەوە، بۆیە یەک بە یەک لە پەڕەی داواکارییەکەوە دەکرێت.',
  },
  TRACKING_NO_TOO_LONG: {
    ar: 'رقم التتبع طويل — 60 حرفًا على الأكثر.',
    en: 'The tracking number is too long — at most 60 characters.',
    ckb: 'ژمارەی بەدواداچوون درێژە — زۆرترین ٦٠ پیت.',
  },
  // Wave 1 review: the store cart's own "gone" (the merchant-line quantity
  // door), the wallet reservation a checkout could not make, and a cart another
  // tab already checked out (F7).
  UNAVAILABLE: {
    ar: 'هذا المنتج لم يعد متاحًا. احذفه من السلة للمتابعة.',
    en: 'This product is no longer available. Remove it from the cart to continue.',
    ckb: 'ئەم بەرهەمە چیتر بەردەست نییە. بۆ بەردەوامبوون لە سەبەتەکە لایببە.',
  },
  WALLET_ERROR: {
    ar: 'تعذّر حجز المبلغ من محفظتك الآن. لم يُخصم شيء — حاول مرة أخرى بعد قليل.',
    en: 'The payment could not be reserved from your wallet right now. Nothing was charged — try again shortly.',
    ckb: 'ئێستا نەتوانرا پارەکە لە جزدانەکەت ڕابگیرێت. هیچ پارەیەک نەبڕدرا — کەمێکی تر دووبارە هەوڵ بدەرەوە.',
  },
  CART_CHANGED: {
    ar: 'تغيّرت سلتك أثناء إتمام الطلب — ربما أُكمل الطلب من نافذة أخرى. راجع «طلباتي» قبل المحاولة مجددًا.',
    en: 'Your cart changed while you were checking out — it may have been ordered from another tab. Check your orders before trying again.',
    ckb: 'سەبەتەکەت لە کاتی تەواوکردنی داواکارییەکەدا گۆڕا — لەوانەیە لە پەنجەرەیەکی ترەوە داواکرابێت. پێش ئەوەی دووبارە هەوڵ بدەیتەوە «داواکارییەکانم» ببینە.',
  },
  // Wave 2 (W2-A): the store's delivery is priced from the customer's SAVED
  // address (worker/lib/merchantDelivery.ts). The checkout draws its own panel
  // for these three; these sentences are for any other door that meets them.
  ADDRESS_REQUIRED: {
    ar: 'أضف عنوان التوصيل لإكمال الطلب.',
    en: 'Add a delivery address to finish the order.',
    ckb: 'بۆ تەواوکردنی داواکارییەکە ناونیشانی گەیاندن زیاد بکە.',
  },
  ADDRESS_GOVERNORATE_REQUIRED: {
    ar: 'هذا العنوان بلا محافظة. أضف المحافظة لنعرف أجرة التوصيل.',
    en: 'This address has no governorate. Add it so the delivery can be priced.',
    ckb: 'ئەم ناونیشانە پارێزگای نییە. پارێزگاکە زیاد بکە تا کرێی گەیاندن دیاری بکرێت.',
  },
  DELIVERY_UNAVAILABLE: {
    ar: 'هذا المتجر لا يوصل إلى محافظة هذا العنوان. اختر عنوانًا آخر أو الاستلام من المتجر إن كان متاحًا.',
    en: 'This store does not deliver to that governorate. Choose another address, or pickup if the store offers it.',
    ckb: 'ئەم فرۆشگایە بۆ پارێزگای ئەم ناونیشانە ناگەیەنێت. ناونیشانێکی تر هەڵبژێرە، یان وەرگرتن لە فرۆشگاکە ئەگەر بەردەست بێت.',
  },
  ADDRESS_NOT_FOUND: {
    ar: 'لم نجد هذا العنوان في دفتر عناوينك. اختر عنوانًا آخر.',
    en: 'That address is not in your address book. Choose another.',
    ckb: 'ئەم ناونیشانە لە ناونیشانەکانتدا نییە. ناونیشانێکی تر هەڵبژێرە.',
  },
  // Wave 2 (W2-F): a product sold by VARIANT is added as one of its variants
  // (worker/routes/cart.ts). The storefront product page picks one before the
  // add, so these meet a stale page or another door.
  VARIANT_REQUIRED: {
    ar: 'اختر من خيارات المنتج أولًا (المقاس أو اللون…).',
    en: 'Choose from the product’s options first (size, colour…).',
    ckb: 'سەرەتا لە هەڵبژاردەکانی بەرهەمەکە هەڵبژێرە (قەبارە، ڕەنگ…).',
  },
  VARIANT_INVALID: {
    ar: 'هذا الاختيار لا يخص هذا المنتج. حدّث الصفحة واختر من جديد.',
    en: 'That choice does not belong to this product. Refresh the page and choose again.',
    ckb: 'ئەم هەڵبژاردنە هی ئەم بەرهەمە نییە. پەڕەکە نوێ بکەرەوە و دووبارە هەڵبژێرە.',
  },
  VARIANT_UNAVAILABLE: {
    ar: 'هذا الاختيار لم يعد معروضًا للبيع. اختر خيارًا آخر.',
    en: 'That choice is no longer for sale. Choose another option.',
    ckb: 'ئەم هەڵبژاردنە چیتر بۆ فرۆشتن نییە. هەڵبژاردەیەکی تر هەڵبژێرە.',
  },
  // Wave 3 (W3-B): the analytics page, the order screen and the customers
  // screen (worker/routes/merchantAnalytics.ts, merchantOrders.ts,
  // merchantCustomers.ts). Merchant-facing.
  ORDER_NOT_FOUND: {
    ar: 'لا يوجد طلب بهذا الرقم في متجرك.',
    en: 'There is no order with this number in your store.',
    ckb: 'هیچ داواکارییەک بەم ژمارەیە لە فرۆشگاکەتدا نییە.',
  },
  CUSTOMER_NOT_FOUND: {
    ar: 'هذا الشخص ليس من زبائن متجرك.',
    en: 'This person is not a customer of your store.',
    ckb: 'ئەم کەسە کڕیاری فرۆشگاکەت نییە.',
  },
  BAD_CURSOR: {
    ar: 'تغيّرت القائمة. حدّث الصفحة وحاول مرة أخرى.',
    en: 'The list changed. Refresh the page and try again.',
    ckb: 'لیستەکە گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  BAD_RANGE: {
    ar: 'هذه الفترة غير صالحة: اختر بدايةً قبل النهاية، وبحدّ أقصى 366 يومًا.',
    en: 'That range is not valid: choose a start before the end, at most 366 days.',
    ckb: 'ئەم ماوەیە دروست نییە: سەرەتایەک پێش کۆتایی هەڵبژێرە، بە زۆرترین 366 ڕۆژ.',
  },
  ANALYTICS_NOT_INCLUDED: {
    ar: 'الأرقام جزء من LEVO PLUS. جدّد الاشتراك لتعود.',
    en: 'The figures are part of LEVO PLUS. Renew to see them again.',
    ckb: 'ژمارەکان بەشێکن لە LEVO PLUS. بەشداریکردنەکەت نوێ بکەرەوە بۆ ئەوەی دووبارە بیانبینیت.',
  },
  SEARCH_QUERY_TOO_SHORT: {
    ar: 'اكتب حرفين على الأقل للبحث.',
    en: 'Type at least 2 characters to search.',
    ckb: 'بۆ گەڕان لانیکەم 2 پیت بنووسە.',
  },
  // Shared by the workspace searches and the community's unified search
  // (worker/routes/communitySearch.ts, docs/COMMUNITY_ECOSYSTEM.md §9.3 — a
  // community string carries real Sorani, D6).
  SEARCH_QUERY_TOO_LONG: {
    ar: 'نص البحث طويل جدًا — 60 حرفًا على الأكثر.',
    en: 'The search is too long — at most 60 characters.',
    ckb: 'دەقی گەڕان زۆر درێژە — زۆرترین 60 پیت.',
  },
  // «قد يعجبك» asked for something that is not post:<id>, store:<id> or
  // product:<id> (the community search, §9.3).
  RECOMMEND_ANCHOR_INVALID: {
    ar: 'تعذّر اقتراح ما يشبه هذا العنصر.',
    en: 'Nothing to recommend from: that item reference is not valid.',
    ckb: 'نەتوانرا شتی هاوشێوەی ئەم بابەتە پێشنیار بکرێت.',
  },
  // Review W2-5 (admin payout queue): approve / paid refused while a claw-back
  // left the merchant owing the platform. Admin-facing.
  // Review W2-5 p3: public store media (uploads purpose=community). Merchant-
  // facing.
  STORE_REQUIRED: {
    ar: 'افتح متجرك أولًا — صور المتجر وفيديوهاته تخصّ متجرًا.',
    en: 'Open your store first — store pictures and videos belong to a store.',
    ckb: 'سەرەتا فرۆشگاکەت بکەرەوە — وێنە و ڤیدیۆکانی فرۆشگا هی فرۆشگایەکن.',
  },
  // A WARNING, NOT A REFUSAL (perf plan §B.1 #9): the upload succeeded and
  // the file is stored; the MP4's index sits after its frames, so it starts
  // playing only once fully downloaded. The pickers show this as a hint.
  VIDEO_NOT_FASTSTART: {
    ar: 'رُفع الفيديو، لكنه سيبدأ التشغيل بعد تنزيله كاملًا. لتشغيلٍ فوري صدّره من برنامجك بخيار «Fast start» (محسَّن للويب) ثم ارفعه من جديد.',
    en: 'The video was uploaded, but it will start playing only after it has fully downloaded. For instant playback, export it from your editor with “Fast start” (web optimized) and upload it again.',
    ckb: 'ڤیدیۆکە بارکرا، بەڵام تەنها دوای داگرتنی تەواوی دەست بە لێدان دەکات. بۆ لێدانی دەستبەجێ، لە بەرنامەکەتەوە بە هەڵبژاردەی «Fast start» (باشکراو بۆ وێب) هەناردەی بکە و دووبارە باری بکە.',
  },
  VIDEO_QUOTA_EXCEEDED: {
    ar: 'بلغ متجرك حدّ مساحة الفيديو (1 غيغابايت). احذف فيديو لم تعد تستخدمه ثم أعد المحاولة.',
    en: 'Your store has reached its video storage limit (1 GB). Remove a video you no longer use and try again.',
    ckb: 'فرۆشگاکەت گەیشتووەتە سنووری بیرگەی ڤیدیۆ (1 گیگابایت). ڤیدیۆیەک بسڕەوە کە چیتر بەکاری ناهێنیت و دووبارە هەوڵ بدەرەوە.',
  },
  // Owner decision 2026-09-25 (review W2-5 finding 2): a published product
  // costs something, and a store's delivery fee has a platform maximum.
  // PRODUCT_PRICE_REQUIRED reaches a customer at checkout (a product left at
  // 0 IQD is not for sale) and a merchant in the editor.
  PRODUCT_PRICE_REQUIRED: {
    ar: 'هذا المنتج بلا سعر حاليًا فلا يمكن شراؤه. أزله من السلة للمتابعة.',
    en: 'This product has no price right now, so it cannot be bought. Remove it from the cart to continue.',
    ckb: 'ئەم بەرهەمە ئێستا نرخی نییە، بۆیە ناکڕدرێت. بۆ بەردەوامبوون لە سەبەتەکە لایببە.',
  },
  DELIVERY_FEE_ABOVE_MAX: {
    ar: 'أجرة التوصيل أعلى من الحد الذي تسمح به Levonis. خفّضها ثم احفظ.',
    en: 'The delivery fee is above the maximum Levonis allows. Lower it, then save.',
    ckb: 'کرێی گەیاندن لە زۆرترین سنووری ڕێگەپێدراوی Levonis زیاترە. کەمی بکەرەوە و پاشان پاشەکەوت بکە.',
  },
  MERCHANT_IN_DEBT: {
    ar: 'على هذا التاجر دين للمنصة (استُرد مبلغ بعد تحويله إلى رصيده). لا يُوافَق على التحويل ولا يُسجَّل حتى يُغطّى الدين — أو ارفض الطلب ليعود المبلغ إلى رصيده.',
    en: 'This merchant owes the platform (a credit was clawed back). The payout cannot be approved or recorded until the debt is covered — or fail it to return the amount to their balance.',
    ckb: 'ئەم بازرگانە قەرزاری پلاتفۆرمەکەیە (بڕێک دوای خستنە سەر باڵانسەکەی گەڕێنرایەوە). تا قەرزەکە پڕ نەکرێتەوە ناردنی پارەکە پەسەند یان تۆمار ناکرێت — یان داواکارییەکە ڕەت بکەرەوە تا بڕەکە بگەڕێتەوە بۆ باڵانسەکەی.',
  },
  OFFER_NOT_ELIGIBLE: {
    ar: 'ورشتك لا تستطيع تنفيذ هذا الطلب كما هو الآن — راجع الأسباب في بطاقة «ورشتك».',
    en: 'Your workshop cannot make this request as it stands — see the reasons on the “Your workshop” card.',
    ckb: 'وۆرکشۆپەکەت ناتوانێت ئەم داواکارییە وەک ئێستا هەیە جێبەجێ بکات — هۆکارەکان لە کارتی «وۆرکشۆپەکەت» ببینە.',
  },
  FILE_ORIGINAL_RESTRICTED: {
    ar: 'الملف الأصلي يصلك بعد قبول عرضك. قبل ذلك تستطيع معاينة المجسم.',
    en: 'The original file is yours once your offer is accepted. Until then you can preview the model.',
    ckb: 'فایلە ڕەسەنەکە دوای قبوڵکردنی ئۆفەرەکەت دەگاتە دەستت. تا ئەو کاتە دەتوانیت پێشبینینی مۆدێلەکە بکەیت.',
  },
  FILE_NOT_ALLOWED: {
    ar: 'هذا الملف للعميل وللورش التي تستطيع تنفيذ الطلب فقط.',
    en: 'This file is only for the customer and the workshops that can make the request.',
    ckb: 'ئەم فایلە تەنها بۆ کڕیار و ئەو وۆرکشۆپانەیە کە دەتوانن داواکارییەکە جێبەجێ بکەن.',
  },
  COSTING_NOT_ELIGIBLE: {
    ar: 'تحسب الورشة تكلفة طلب تستطيع تنفيذه فقط.',
    en: 'A workshop can only cost a request it can make.',
    ckb: 'وۆرکشۆپ تەنها دەتوانێت تێچووی ئەو داواکارییە حیساب بکات کە دەتوانێت جێبەجێی بکات.',
  },
  COSTING_NO_MODEL: {
    ar: 'لا يوجد مجسم ثلاثي الأبعاد في هذا الطلب لحساب تكلفته.',
    en: 'This request has no 3D model to cost.',
    ckb: 'ئەم داواکارییە هیچ مۆدێلێکی سێ ڕەهەندیی نییە بۆ حیسابکردنی تێچوو.',
  },
  COSTING_NO_PRINTER: {
    ar: 'أضف طابعة أولًا لتحسب التكلفة عليها.',
    en: 'Add a printer first to cost on it.',
    ckb: 'سەرەتا چاپکەرێک زیاد بکە بۆ ئەوەی تێچووی لەسەر حیساب بکەیت.',
  },
  COSTING_RESIN_UNSUPPORTED: {
    ar: 'حساب تكلفة الريزن من الملف غير متاح بعد — اختر طابعة FDM.',
    en: 'Costing resin from the file is not available yet — pick an FDM printer.',
    ckb: 'حیسابکردنی تێچووی ڕێزن لە فایلەکەوە هێشتا بەردەست نییە — چاپکەرێکی FDM هەڵبژێرە.',
  },
  COSTING_MATERIAL_REQUIRED: {
    ar: 'اختر الخامة التي ستطبع بها لتُحسب التكلفة.',
    en: 'Choose the material you will print it in to cost it.',
    ckb: 'ئەو کەرەستەیە هەڵبژێرە کە پێی چاپ دەکەیت بۆ ئەوەی تێچووەکەی حیساب بکرێت.',
  },
  PRINTER_MODEL_UNKNOWN: {
    ar: 'هذه الطابعة غير موجودة في القائمة.',
    en: 'That printer is not in the list.',
    ckb: 'ئەم چاپکەرە لە لیستەکەدا نییە.',
  },
  PRINTER_NOZZLE_INVALID: {
    ar: 'هذه الفوهة لا تركب على هذه الطابعة.',
    en: 'That nozzle does not fit this printer.',
    ckb: 'ئەم نۆزڵە لەگەڵ ئەم چاپکەرە ناگونجێت.',
  },
  PRINTER_HARDENED_UNAVAILABLE: {
    ar: 'هذه الطابعة لا تقبل فوهة مقوّاة.',
    en: 'This printer cannot take a hardened nozzle.',
    ckb: 'ئەم چاپکەرە نۆزڵی پتەوکراو وەرناگرێت.',
  },
  PRINTER_MULTICOLOR_UNAVAILABLE: {
    ar: 'هذه الطابعة لا تطبع أكثر من خامة في المرة.',
    en: 'This printer cannot print several materials at once.',
    ckb: 'ئەم چاپکەرە ناتوانێت لە یەک کاتدا چەند کەرەستەیەک چاپ بکات.',
  },
  PRINTER_MATERIAL_INVALID: {
    ar: 'إحدى الخامات لا تناسب تقنية هذه الطابعة.',
    en: 'One of the materials does not suit this printer’s technology.',
    ckb: 'یەکێک لە کەرەستەکان لەگەڵ تەکنەلۆژیای ئەم چاپکەرە ناگونجێت.',
  },
  PRINTER_DATE_INVALID: {
    ar: 'اكتب تاريخ الشراء بصيغة تاريخ.',
    en: 'Enter the purchase date as a date.',
    ckb: 'بەرواری کڕین بە شێوەی بەروار بنووسە.',
  },
  STOCK_INVALID: {
    ar: 'تعذّر قراءة أسطر المخزون.',
    en: 'The stock lines could not be read.',
    ckb: 'نەتوانرا دێڕەکانی کۆگا بخوێندرێنەوە.',
  },
  STOCK_TOO_MANY: {
    ar: 'عدد أسطر المخزون أكثر من المسموح.',
    en: 'There are more stock lines than allowed.',
    ckb: 'ژمارەی دێڕەکانی کۆگا لە ڕێگەپێدراو زیاترە.',
  },
  STOCK_UNTRACK_CONFIRM: {
    ar: 'تفريغ المخزون يوقف تتبّعه — أكّد ذلك أولًا.',
    en: 'Emptying the stock stops tracking it — confirm that first.',
    ckb: 'بەتاڵکردنی کۆگا بەدواداچوونی ڕادەگرێت — سەرەتا ئەمە پشتڕاست بکەرەوە.',
  },
  STOCK_MATERIAL_INVALID: {
    ar: 'خامة غير معروفة في المخزون.',
    en: 'An unknown material in the stock.',
    ckb: 'کەرەستەیەکی نەناسراو لە کۆگادا هەیە.',
  },
  STOCK_COLOR_INVALID: {
    ar: 'لون غير صالح في المخزون.',
    en: 'An invalid colour in the stock.',
    ckb: 'ڕەنگێکی نادروست لە کۆگادا هەیە.',
  },
  STOCK_GRAMS_INVALID: {
    ar: 'الغرامات يجب أن تكون عددًا صحيحًا.',
    en: 'Grams must be a whole number.',
    ckb: 'گرامەکان دەبێت ژمارەیەکی تەواو بن.',
  },
  STOCK_DUPLICATE: {
    ar: 'الخامة واللون نفسهما مكرران في المخزون.',
    en: 'The same material and colour appear twice.',
    ckb: 'هەمان کەرەستە و ڕەنگ دوو جار هاتوون.',
  },
  // Review of the live merchant platform (F12): the coupon form's refusals,
  // the custom order's lifecycle doors and a customer's cancel after the
  // order moved on.
  BAD_COUPON_CODE: {
    ar: 'رمز الكوبون من 3 إلى 30 حرفًا: أحرف إنجليزية وأرقام وشرطات فقط.',
    en: 'A coupon code is 3–30 characters: letters, numbers and hyphens only.',
    ckb: 'کۆدی کۆپۆن لە 3 تا 30 پیتە: تەنها پیتی ئینگلیزی، ژمارە و هێڵی کورت (-).',
  },
  COUPON_CODE_TAKEN: {
    ar: 'لديك كوبون بهذا الرمز بالفعل. اختر رمزًا آخر.',
    en: 'You already have a coupon with this code. Choose another code.',
    ckb: 'پێشتر کۆپۆنێکت بەم کۆدە هەیە. کۆدێکی تر هەڵبژێرە.',
  },
  CUSTOM_ORDER_CANNOT_START: {
    ar: 'لا يمكن بدء العمل على هذا الطلب في حالته الحالية. حدّث الصفحة.',
    en: 'Work cannot start on this order in its current state. Refresh the page.',
    ckb: 'لە دۆخی ئێستایدا ناتوانرێت کار لەسەر ئەم داواکارییە دەست پێ بکرێت. پەڕەکە نوێ بکەرەوە.',
  },
  CUSTOM_ORDER_CANNOT_DELIVER: {
    ar: 'لا يمكن تسجيل تسليم هذا الطلب في حالته الحالية. حدّث الصفحة.',
    en: 'This order cannot be marked delivered in its current state. Refresh the page.',
    ckb: 'لە دۆخی ئێستایدا ناتوانرێت گەیاندنی ئەم داواکارییە تۆمار بکرێت. پەڕەکە نوێ بکەرەوە.',
  },
  CUSTOM_ORDER_CANNOT_CONFIRM: {
    ar: 'لا يمكن تأكيد استلام هذا الطلب الآن — لم تسلّمه الورشة بعد أو تغيّرت حالته. حدّث الصفحة.',
    en: 'This order cannot be confirmed now — the workshop has not delivered it, or it changed. Refresh the page.',
    ckb: 'ئێستا ناتوانرێت وەرگرتنی ئەم داواکارییە پشتڕاست بکرێتەوە — وۆرکشۆپەکە هێشتا نەیگەیاندووە یان دۆخەکەی گۆڕاوە. پەڕەکە نوێ بکەرەوە.',
  },
  CUSTOM_ORDER_NO_ESCROW: {
    ar: 'لا يوجد مبلغ محجوز لهذا الطلب. تواصل مع الدعم.',
    en: 'There is no held payment for this order. Contact support.',
    ckb: 'هیچ پارەیەکی ڕاگیراو بۆ ئەم داواکارییە نییە. پەیوەندی بە پشتگیری بکە.',
  },
  CUSTOM_ORDER_CANCEL_NEEDS_DISPUTE: {
    ar: 'بدأ العمل على هذا الطلب، فلا يُلغى مباشرة. افتح نزاعًا وستقرّر Levonis.',
    en: 'Work on this order has started, so it cannot simply be cancelled. Open a dispute and Levonis will decide.',
    ckb: 'کار لەسەر ئەم داواکارییە دەستی پێکردووە، بۆیە ڕاستەوخۆ هەڵناوەشێتەوە. ناکۆکییەک بکەرەوە و Levonis بڕیار دەدات.',
  },
  CUSTOM_ORDER_CANNOT_CANCEL: {
    ar: 'لا يمكن إلغاء هذا الطلب في حالته الحالية. حدّث الصفحة.',
    en: 'This order cannot be cancelled in its current state. Refresh the page.',
    ckb: 'لە دۆخی ئێستایدا ناتوانرێت ئەم داواکارییە هەڵبوەشێنرێتەوە. پەڕەکە نوێ بکەرەوە.',
  },
  ORDER_NOT_CANCELLABLE: {
    ar: 'يمكن إلغاء الطلب بنفسك ما دام بانتظار التأكيد فقط. بعد ذلك تواصل مع الدعم.',
    en: 'You can cancel an order yourself only while it is waiting for confirmation. After that, contact support.',
    ckb: 'تەنها تا ئەو کاتەی داواکارییەکە چاوەڕێی پشتڕاستکردنەوەیە دەتوانیت خۆت هەڵیبوەشێنیتەوە. دوای ئەوە پەیوەندی بە پشتگیری بکە.',
  },
  // Catalog discovery (docs/ux/CATALOG_DISCOVERY.md §6, §2): a category link
  // that names no section holding products, and the admin choosing the slug
  // the listing reserves.
  CATALOG_NOT_FOUND: {
    ar: 'هذه الفئة غير موجودة أو لا تحتوي منتجات حاليًا. تصفّح كل الفئات.',
    en: 'This category does not exist or has no products right now. Browse all categories.',
    ckb: 'ئەم پۆلە بوونی نییە یان ئێستا هیچ بەرهەمێکی تێدا نییە. سەیری هەموو پۆلەکان بکە.',
  },
  CATALOG_SLUG_RESERVED: {
    ar: 'الرابط «all» محجوز لصفحة «كل المنتجات» داخل القسم. اختر رابطًا آخر.',
    en: 'The slug “all” is reserved for a section’s “all products” page. Choose another slug.',
    ckb: 'بەستەری «all» بۆ پەڕەی «هەموو بەرهەمەکان»ی ناو بەشەکە تەرخان کراوە. بەستەرێکی تر هەڵبژێرە.',
  },
  // «تعديل السعر النهائي» (migration 0140, worker/lib/orderPriceAdjust.ts).
  PRICE_APPROVAL_PENDING: {
    ar: 'الطلب بانتظار موافقة الزبون على السعر الجديد. اسحب الاقتراح أو انتظر قرار الزبون.',
    en: 'This order is waiting for the customer to approve a new price. Withdraw the proposal or wait for their decision.',
    ckb: 'ئەم داواکارییە چاوەڕێی پەسەندکردنی نرخی نوێیە لەلایەن کڕیارەوە. پێشنیارەکە بکشێنەرەوە یان چاوەڕێی بڕیاری کڕیار بکە.',
  },
  PRICE_ADJUST_STAGE: {
    ar: 'يمكن تعديل السعر قبل شحن الطلب فقط.',
    en: 'The price can only be changed before the order ships.',
    ckb: 'نرخ تەنها پێش ناردنی داواکارییەکە دەگۆڕدرێت.',
  },
  PRICE_ADJUST_FINANCED: {
    ar: 'لا يمكن تعديل سعر طلب بالأقساط (BNPL أو جني).',
    en: 'An instalment order (BNPL or Gini) cannot be re-priced.',
    ckb: 'نرخی داواکارییەکی قیستی (BNPL یان Gini) ناگۆڕدرێت.',
  },
  PRICE_ADJUST_STORE_ORDER: {
    ar: 'هذا طلب من متجر مجتمعي ويسعّره التاجر.',
    en: 'This is a community store order; its merchant sets the price.',
    ckb: 'ئەمە داواکارییەکی فرۆشگای کۆمەڵگایە؛ نرخەکەی بازرگانەکە دیاری دەکات.',
  },
  PRICE_ADJUST_COURIER_BOOKED: {
    ar: 'أُنشئت شحنة التوصيل بمبلغها. ألغِ الشحنة أولًا ثم عدّل السعر.',
    en: 'A courier shipment already carries the amount. Cancel the shipment first, then change the price.',
    ckb: 'باری گەیێنەر پێشتر بەم بڕە تۆمار کراوە. سەرەتا بارەکە هەڵبوەشێنەرەوە و پاشان نرخەکە بگۆڕە.',
  },
  PRICE_ADJUST_INVALID_TOTAL: {
    ar: 'أدخل مبلغًا صحيحًا بالدينار أكبر من صفر.',
    en: 'Enter a whole number of dinars above zero.',
    ckb: 'بڕێکی تەواو بە دینار بنووسە کە لە سفر زیاتر بێت.',
  },
  PRICE_ADJUST_SAME_TOTAL: {
    ar: 'السعر الجديد يساوي السعر الحالي.',
    en: 'The new price is the same as the current one.',
    ckb: 'نرخە نوێیەکە هەمان نرخی ئێستایە.',
  },
  PRICE_ADJUST_UNSUPPORTED_PAYMENT: {
    ar: 'طريقة دفع هذا الطلب لا تسمح بتعديل تلقائي للسعر.',
    en: 'This order’s payment split cannot be re-priced automatically.',
    ckb: 'شێوازی پارەدانی ئەم داواکارییە ڕێگە نادات نرخەکەی بە خۆکاری بگۆڕدرێت.',
  },
  PRICE_ADJUST_NOT_PENDING: {
    ar: 'حُسم اقتراح السعر هذا أو سُحب. حدّث الصفحة.',
    en: 'This price proposal was already decided or withdrawn. Refresh the page.',
    ckb: 'بڕیار لەسەر ئەم پێشنیاری نرخە دراوە یان کشێنراوەتەوە. پەڕەکە نوێ بکەرەوە.',
  },
  PRICE_ADJUST_STALE: {
    ar: 'تغيّر الطلب قبل حفظ القرار. حدّث الصفحة وحاول مرة أخرى.',
    en: 'The order changed before your decision was saved. Refresh and try again.',
    ckb: 'داواکارییەکە پێش پاشەکەوتکردنی بڕیارەکەت گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  // «الاستبدال» (migration 0143, worker/lib/tradeIn.ts).
  TRADE_IN_NOT_DELIVERED: {
    ar: 'يمكن استبدال الأجهزة من الطلبات المستلَمة فقط.',
    en: 'Only devices from delivered orders can be traded in.',
    ckb: 'تەنها ئامێرەکانی داواکارییە گەیەندراوەکان دەگۆڕدرێنەوە.',
  },
  TRADE_IN_NOT_ELIGIBLE: {
    ar: 'هذا المنتج غير مشمول بالاستبدال. الاستبدال للطابعات وأجهزة الليزر وAMS والملحقات المشتراة من LEVONIS.',
    en: 'This item is not eligible. Trade-in covers printers, lasers, AMS units and accessories bought from LEVONIS.',
    ckb: 'ئەم بەرهەمە بۆ گۆڕینەوە گونجاو نییە. گۆڕینەوە تەنها بۆ ئەو چاپکەر و ئامێری لەیزەر و AMS و ئێکسسوارانەیە کە لە LEVONIS کڕدراون.',
  },
  TRADE_IN_ALREADY_CLAIMED: {
    ar: 'هذا الجهاز ضمن طلب استبدال آخر. افتح طلباتك للاستبدال لمتابعته.',
    en: 'This device is already part of a trade-in. Open your trade-in requests to follow it.',
    ckb: 'ئەم ئامێرە پێشتر بەشێکە لە داواکارییەکی گۆڕینەوە. داواکارییەکانی گۆڕینەوەت بکەرەوە بۆ بەدواداچوونی.',
  },
  TRADE_IN_RETURN_OPEN: {
    ar: 'على هذا المنتج طلب إرجاع، فلا يمكن استبداله.',
    en: 'This item has a return case, so it cannot be traded in.',
    ckb: 'ئەم بەرهەمە داواکاریی گەڕاندنەوەی لەسەرە، بۆیە ناگۆڕدرێتەوە.',
  },
  TRADE_IN_BELOW_MINIMUM: {
    ar: 'قيمة هذا المنتج أقل من الحد الأدنى للاستبدال.',
    en: 'This item is below the minimum value for a trade-in.',
    ckb: 'بەهای ئەم بەرهەمە لە کەمترین سنووری گۆڕینەوە کەمترە.',
  },
  TRADE_IN_GIFT: {
    ar: 'وصلك هذا الجهاز هدية، والاستبدال للأجهزة التي اشتريتها من LEVONIS.',
    en: 'This device came to you as a gift. Trade-in is for devices you bought from LEVONIS.',
    ckb: 'ئەم ئامێرە وەک دیاری پێت گەیشتووە. گۆڕینەوە بۆ ئەو ئامێرانەیە کە لە LEVONIS کڕیوتن.',
  },
  // Owner decision 3 (2026-10-09): a trade-in takes the device from whoever
  // holds it, so a device the buyer passed on is released by its holder first.
  TRADE_IN_LINKED_ELSEWHERE: {
    ar: 'هذا الجهاز مربوط بحساب آخر. يجب فكّ ربطه من ذلك الحساب قبل استبداله.',
    en: 'This device is linked to another account. It must be released from that account before it can be traded in.',
    ckb: 'ئەم ئامێرە بە هەژمارێکی ترەوە بەستراوە. پێش گۆڕینەوەی دەبێت لەو هەژمارە جیا بکرێتەوە.',
  },
  TRADE_IN_SCOPE_UNAVAILABLE: {
    ar: 'لا يمكن استبدال هذا الجزء وحده لهذا الجهاز. اختر «الجهاز كاملاً».',
    en: 'This part cannot be traded on its own for this device. Choose “the whole device”.',
    ckb: 'ئەم بەشە بە تەنها بۆ ئەم ئامێرە ناگۆڕدرێتەوە. «هەموو ئامێرەکە» هەڵبژێرە.',
  },
  TRADE_IN_DRAFT_LIMIT: {
    ar: 'لديك طلبات استبدال غير مكتملة كثيرة. أكمل أحدها أو ألغه أولاً.',
    en: 'You have too many unfinished trade-in requests. Finish or cancel one first.',
    ckb: 'داواکارییە تەواونەکراوەکانی گۆڕینەوەت زۆرن. سەرەتا یەکێکیان تەواو بکە یان هەڵیبوەشێنەرەوە.',
  },
  TRADE_IN_NOT_EDITABLE: {
    ar: 'أُرسل هذا الطلب ولا يمكن تعديله الآن.',
    en: 'This request was already sent and can no longer be edited.',
    ckb: 'ئەم داواکارییە نێردراوە و چیتر دەستکاری ناکرێت.',
  },
  TRADE_IN_INPUTS_INVALID: {
    ar: 'بعض إجابات حالة الجهاز ناقصة أو غير صحيحة. راجعها ثم أعد المحاولة.',
    en: 'Some answers about the device are missing or invalid. Check them and try again.',
    ckb: 'هەندێک لە وەڵامەکانی دۆخی ئامێرەکە کەمن یان نادروستن. بیانپشکنە و دووبارە هەوڵ بدەرەوە.',
  },
  TRADE_IN_PHOTOS_MISSING: {
    ar: 'بعض الصور الإلزامية ناقصة. ارفع كل الزوايا المطلوبة.',
    en: 'Some required photos are missing. Upload every required angle.',
    ckb: 'هەندێک لە وێنە پێویستەکان کەمن. وێنەی هەموو گۆشە داواکراوەکان بار بکە.',
  },
  TRADE_IN_PHOTO_LIMIT: {
    ar: 'وصلت للحد الأقصى من الصور لهذه الزاوية أو لهذا الطلب. احذف صورة لتضيف غيرها.',
    en: 'You reached the photo limit for this angle or request. Remove one to add another.',
    ckb: 'گەیشتیتە زۆرترین ژمارەی وێنە بۆ ئەم گۆشەیە یان ئەم داواکارییە. یەکێک بسڕەوە بۆ زیادکردنی یەکێکی تر.',
  },
  TRADE_IN_PHOTO_ANGLE: {
    ar: 'هذه الزاوية لا تخص هذا الجهاز.',
    en: 'That photo angle does not apply to this device.',
    ckb: 'ئەم گۆشەی وێنەیە پەیوەندی بەم ئامێرەوە نییە.',
  },
  TRADE_IN_TARGET_REQUIRED: {
    ar: 'اختر الجهاز الجديد أولاً.',
    en: 'Choose the new device first.',
    ckb: 'سەرەتا ئامێرە نوێیەکە هەڵبژێرە.',
  },
  TRADE_IN_TARGET_UNAVAILABLE: {
    ar: 'الجهاز الجديد الذي اخترته غير متاح للبيع المباشر الآن. اختر موديلاً أو جهازاً آخر.',
    en: 'The new device you chose is not available for direct sale right now. Choose another model or device.',
    ckb: 'ئەو ئامێرە نوێیەی هەڵتبژاردووە ئێستا بۆ فرۆشتنی ڕاستەوخۆ بەردەست نییە. مۆدێل یان ئامێرێکی تر هەڵبژێرە.',
  },
  TRADE_IN_BAD_STATE: {
    ar: 'حالة الطلب لا تسمح بهذا الإجراء. حدّث الصفحة.',
    en: 'This request’s status does not allow this action. Refresh the page.',
    ckb: 'دۆخی ئەم داواکارییە ڕێگە بەم کارە نادات. پەڕەکە نوێ بکەرەوە.',
  },
  TRADE_IN_OFFER_STALE: {
    ar: 'تغيّرت القيمة منذ فتحت هذه الصفحة. حدّثها ثم قرّر من جديد.',
    en: 'The value changed since this screen was opened. Refresh and decide again.',
    ckb: 'بەهاکە لەو کاتەوەی ئەم پەڕەیەت کردەوە گۆڕاوە. پەڕەکە نوێ بکەرەوە و دووبارە بڕیار بدە.',
  },
  TRADE_IN_ORDER_ACTIVE: {
    ar: 'استُخدم رصيد هذا الاستبدال في طلب شراء قائم. ألغِ ذلك الطلب أولاً.',
    en: 'An order already used this trade-in credit. Cancel that order first.',
    ckb: 'باڵانسی ئەم گۆڕینەوەیە لە داواکارییەکی کڕینی کراوەدا بەکارهاتووە. سەرەتا ئەو داواکارییە هەڵبوەشێنەرەوە.',
  },
  TRADE_IN_NO_ORDER: {
    ar: 'لم يُنشئ الزبون طلب شراء الجهاز الجديد بعد.',
    en: 'The customer has not placed the order for the new device yet.',
    ckb: 'کڕیارەکە هێشتا داواکاریی کڕینی ئامێرە نوێیەکەی نەناردووە.',
  },
  TRADE_IN_INVALID_VALUE: {
    ar: 'أدخل قيمة صحيحة بالدينار.',
    en: 'Enter a whole number of dinars.',
    ckb: 'بەهایەکی تەواو بە دینار بنووسە.',
  },
  TRADE_IN_RULES_INVALID: {
    ar: 'بعض قيم القواعد غير صحيحة. راجع الحقول المعلَّمة.',
    en: 'Some rule values are invalid. Check the highlighted fields.',
    ckb: 'هەندێک لە بەهاکانی ڕێساکان نادروستن. خانە دیاریکراوەکان بپشکنە.',
  },
  TRADE_IN_COUPON_MISMATCH: {
    ar: 'رصيد الاستبدال يُطبَّق فقط على الجهاز الجديد المختار، بالبيع المباشر، ولصاحب الطلب. تأكد أنه في سلتك.',
    en: 'This trade-in credit applies only to the chosen new device, bought directly, by its owner. Make sure it is in your cart.',
    ckb: 'باڵانسی گۆڕینەوە تەنها بۆ ئامێرە نوێ هەڵبژێردراوەکە بەکاردێت، بە فرۆشتنی ڕاستەوخۆ و بۆ خاوەنی داواکارییەکە. دڵنیابە کە لە سەبەتەکەتدایە.',
  },
  TRADE_IN_STALE: {
    ar: 'تغيّر الطلب أثناء عملك عليه. حدّث الصفحة وحاول مرة أخرى.',
    en: 'The request changed while you were working on it. Refresh and try again.',
    ckb: 'داواکارییەکە لە کاتی کارکردنت لەسەری گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  // ---- one money process per unit (Services V2 plan §1.3, row 223) --------
  // A device on the repair bench, or a line whose price-protection claim is
  // still being decided, is not valued for a trade-in until that is over.
  TRADE_IN_SERVICE_OPEN: {
    ar: 'على هذا الجهاز طلب ضمان أو صيانة مفتوح. يمكن استبداله بعد إغلاق ذلك الطلب.',
    en: 'This device has an open warranty or repair request. It can be traded in once that request is closed.',
    ckb: 'داواکارییەکی گەرەنتی یان چاککردنەوەی کراوە لەسەر ئەم ئامێرەیە. دوای داخستنی ئەو داواکارییە دەتوانرێت بگۆڕدرێتەوە.',
  },
  TRADE_IN_PROTECTION_OPEN: {
    ar: 'على هذا المنتج مطالبة حماية سعر قيد المراجعة. يمكن استبداله بعد البت فيها.',
    en: 'This item has a price-protection claim under review. It can be traded in once that claim is decided.',
    ckb: 'داواکارییەکی پاراستنی نرخ لەسەر ئەم بەرهەمە لە ژێر پێداچوونەوەدایە. دوای بڕیاردان لەسەری دەتوانرێت بگۆڕدرێتەوە.',
  },
  // Owner decision 2: the credit is usable for a limited time.
  TRADE_IN_CREDIT_EXPIRED: {
    ar: 'انتهت صلاحية رصيد الاستبدال. تواصل معنا لمراجعة الطلب.',
    en: 'The trade-in credit has expired. Contact us to review the request.',
    ckb: 'ماوەی باڵانسی گۆڕینەوە بەسەرچووە. پەیوەندیمان پێوە بکە بۆ پێداچوونەوەی داواکارییەکە.',
  },
  // Trade-in G11: a draft's figure is counted — 20 a request, 60 an account a day.
  TRADE_IN_PREVIEW_LIMIT: {
    ar: 'بلغت عدد التقديرات المسموح به. أرسل الطلب كما هو ونحسب تقديره عند الإرسال، أو حاول غداً.',
    en: 'You have reached the number of estimates allowed. Send the request as it is and we will work out its estimate when you send it, or try again tomorrow.',
    ckb: 'گەیشتیتە ئەو ژمارە خەمڵاندنەی ڕێگەپێدراوە. داواکارییەکە وەک خۆی بنێرە و لە کاتی ناردندا خەمڵاندنەکەی دەکەین، یان سبەی هەوڵ بدەرەوە.',
  },
  // Price protection on a device handed in for a trade-in (PP-B8): it was valued on what was paid.
  TRADE_IN_UNIT: {
    ar: 'هذا الجهاز ضمن طلب استبدال، فلا تشمله حماية السعر.',
    en: 'This device is part of a trade-in, so price protection does not cover it.',
    ckb: 'ئەم ئامێرە بەشێکە لە داواکارییەکی گۆڕینەوە، بۆیە پاراستنی نرخ نایگرێتەوە.',
  },
  // A return of a device whose trade-in credit is already spent, or whose trade-in is complete.
  TRADE_IN_ACTIVE: {
    ar: 'هذا الجهاز ضمن استبدال استُخدم رصيده أو اكتمل، فلا يمكن إرجاعه من هنا. تواصل مع الدعم.',
    en: 'This device is part of a trade-in whose credit is in use or which is complete, so it cannot be returned here. Contact support.',
    ckb: 'ئەم ئامێرە بەشێکە لە گۆڕینەوەیەک کە باڵانسەکەی بەکارهاتووە یان تەواو بووە، بۆیە لێرەوە ناگەڕێندرێتەوە. پەیوەندی بە پشتگیرییەوە بکە.',
  },
  // Trade-in v2 (S-P2, row 238): «الجهاز أولاً» — the credit is spent only after the shop received the old device.
  TRADE_IN_DEVICE_NOT_RECEIVED: {
    ar: 'يُستخدم الرصيد بعد استلام جهازك القديم.',
    en: 'The credit can be used once we receive your old device.',
    ckb: 'باڵانسەکە دوای وەرگرتنی ئامێرە کۆنەکەت بەکاردێت.',
  },
  TRADE_IN_NO_OFFER: {
    ar: 'لا نستطيع تقديم عرض لهذا الجهاز حالياً.',
    en: 'We can’t make an offer for this device right now.',
    ckb: 'لە ئێستادا ناتوانین پێشنیار بۆ ئەم ئامێرە بکەین.',
  },
  TRADE_IN_TARGET_NOT_LISTED: {
    ar: 'هذا الجهاز غير معروض للبيع الآن، فلا يمكن اختياره. اختر جهازاً آخر.',
    en: 'This device is not on sale right now, so it can’t be chosen. Choose another one.',
    ckb: 'ئەم ئامێرە ئێستا بۆ فرۆشتن نییە، بۆیە هەڵنابژێردرێت. ئامێرێکی تر هەڵبژێرە.',
  },
  TRADE_IN_OFFER_EXPIRED: {
    ar: 'انتهت صلاحية العرض. أنشئ طلباً جديداً لتحصل على عرض بأسعار اليوم.',
    en: 'The offer expired. Open a new request for an offer at today’s prices.',
    ckb: 'ماوەی پێشنیارەکە بەسەرچوو. داواکارییەکی نوێ بکەرەوە بۆ پێشنیارێک بە نرخەکانی ئەمڕۆ.',
  },
  TRADE_IN_SERIAL_MISMATCH: {
    ar: 'الرقم التسلسلي لا يطابق الجهاز المباع.',
    en: 'The serial number does not match the device sold.',
    ckb: 'ژمارەی زنجیرەیی لەگەڵ ئامێرە فرۆشراوەکە ناگونجێت.',
  },
  TRADE_IN_ALREADY_RECEIVED: {
    ar: 'سُجّل استلام هذا الجهاز من قبل.',
    en: 'This device’s receipt was already recorded.',
    ckb: 'وەرگرتنی ئەم ئامێرە پێشتر تۆمار کراوە.',
  },
  TRADE_IN_INTAKE_REQUIRED: {
    ar: 'استلم الجهاز وسجّل رقمه التسلسلي وساعاته أولاً.',
    en: 'Receive the device and record its serial and hours first.',
    ckb: 'سەرەتا ئامێرەکە وەربگرە و ژمارەی زنجیرەیی و کاتژمێرەکانی تۆمار بکە.',
  },
  TRADE_IN_OWN_REQUEST: {
    ar: 'لا يستلم الموظف جهاز طلبه هو؛ يتولاه زميل.',
    en: 'Staff do not receive their own trade-in; a colleague handles it.',
    ckb: 'کارمەند ئامێری داواکاریی خۆی وەرناگرێت؛ هاوکارێکی تر ئەنجامی دەدات.',
  },
  TRADE_IN_ORDER_NOT_DELIVERED: {
    ar: 'يكتمل الاستبدال عند تسليم الجهاز الجديد.',
    en: 'The trade-in completes when the new device is delivered.',
    ckb: 'گۆڕینەوەکە کاتێک تەواو دەبێت کە ئامێرە نوێیەکە گەیەندرا.',
  },
  TRADE_IN_ORDER_DELIVERED: {
    ar: 'لا يُلغى طلب سُلّم واكتمل به استبدال؛ افتح طلب إرجاع بدلاً من ذلك.',
    en: 'A delivered order that completed a trade-in is not cancelled; open a return instead.',
    ckb: 'داواکارییەک کە گەیەندراوە و گۆڕینەوەیەکی پێ تەواو بووە هەڵناوەشێندرێتەوە؛ لە جیاتی ئەوە داواکاریی گەڕاندنەوە بکەرەوە.',
  },
  TRADE_IN_DEVICE_IN_SHOP: {
    ar: 'هذا الجهاز لدينا ضمن طلب استبدال، فلا يمكن فتح طلب آخر عليه.',
    en: 'This device is with us for a trade-in, so no other request can be opened on it.',
    ckb: 'ئەم ئامێرە لای ئێمەیە بۆ گۆڕینەوە، بۆیە ناتوانرێت داواکارییەکی تری لەسەر بکرێتەوە.',
  },
  TRADE_IN_MARGIN_ACK_REQUIRED: {
    ar: 'أكّد أنك تفهم أن الهامش يقل وقد يكون خسارة.',
    en: 'Confirm you understand the margin shrinks and may be a loss.',
    ckb: 'پشتڕاستی بکەرەوە کە تێدەگەیت پەراوێزەکە کەم دەبێتەوە و لەوانەیە زیان بێت.',
  },
  TRADE_IN_HOURS_PHOTO: {
    ar: 'صوّر شاشة ساعات التشغيل.',
    en: 'Photograph the hours screen.',
    ckb: 'وێنەی شاشەی کاتژمێرەکانی کارکردن بگرە.',
  },
  TRADE_IN_DAMAGE_PHOTO: {
    ar: 'أضف صورة لكل ضرر اخترته.',
    en: 'Add a photo for each damage you ticked.',
    ckb: 'بۆ هەر زیانێک کە هەڵتبژاردووە وێنەیەک زیاد بکە.',
  },
  TRADE_IN_VALUE_ABOVE_CEILING: {
    ar: 'هذه القيمة أعلى مما يستطيع المتجر دفعه للجهاز الآن. سيرسل لك المتجر قيمة جديدة.',
    en: 'This value is above what the store can give for the device now. The store will send you a new value.',
    ckb: 'ئەم بەهایە زیاترە لەوەی فرۆشگا ئێستا دەتوانێت بۆ ئامێرەکە بیدات. فرۆشگا بەهایەکی نوێت بۆ دەنێرێت.',
  },
  TRADE_IN_COMPLETION_PENDING: {
    ar: 'الاستبدال الذي دُفع به هذا الطلب لم يكتمل بعد. أكمله أولاً ثم أعد المبلغ.',
    en: 'The trade-in this order paid with is not complete yet. Complete it first, then refund the return.',
    ckb: 'ئەو گۆڕینەوەیەی ئەم داواکارییەی پێ دراوە هێشتا تەواو نەبووە. سەرەتا تەواوی بکە، پاشان پارەکە بگەڕێنەوە.',
  },
  // A Worker ahead of migration 0192: the new trade-in doors answer 503 until it lands.
  TRADE_IN_V2_NOT_INSTALLED: {
    ar: 'خدمة الاستبدال تُحدَّث الآن. حاول بعد قليل.',
    en: 'The trade-in service is being updated. Try again shortly.',
    ckb: 'خزمەتگوزاریی گۆڕینەوە نوێ دەکرێتەوە. کەمێکی تر هەوڵ بدەرەوە.',
  },
  // One door per defect: an open return and an open warranty request do not run side by side.
  RETURN_CASE_OPEN: {
    ar: 'على هذا الجهاز طلب إرجاع مفتوح. تابعه من صفحة الطلب؛ يُعالَج العيب هناك.',
    en: 'This device has an open return case. Follow it from the order page; the fault is handled there.',
    ckb: 'داواکارییەکی گەڕاندنەوەی کراوە لەسەر ئەم ئامێرەیە. لە پەڕەی داواکارییەکەوە بەدوایدا بچۆ؛ کێشەکە لەوێ چارەسەر دەکرێت.',
  },
  WARRANTY_CLAIM_OPEN: {
    ar: 'على هذا الجهاز طلب ضمان مفتوح. تابعه من «الضمان والصيانة»، وفريقنا يحوّله إلى إرجاع إن لزم.',
    en: 'This device has an open warranty request. Follow it from «Warranty & maintenance»; our team turns it into a return if needed.',
    ckb: 'داواکارییەکی گەرەنتیی کراوە لەسەر ئەم ئامێرەیە. لە «گەرەنتی و چاککردنەوە» بەدوایدا بچۆ؛ تیمەکەمان ئەگەر پێویست بوو دەیکاتە گەڕاندنەوە.',
  },
  // The warranty desk (G-3, G-4): a decision says what the stage says, and «replaced» needs the replacement.
  CLAIM_DECISION_MISMATCH: {
    ar: 'القرار لا يطابق المرحلة: «مقبول» يعني إصلاحاً أو استبدالاً، و«مرفوض» يعني رفضاً أو سوء استخدام.',
    en: 'The decision does not match the stage: approved means repair or replace; rejected means reject or misuse.',
    ckb: 'بڕیارەکە لەگەڵ قۆناغەکە ناگونجێت: «پەسەندکراو» واتە چاککردنەوە یان گۆڕین، و «ڕەتکراوە» واتە ڕەتکردنەوە یان خراپ بەکارهێنان.',
  },
  // B1 (row 237): the desk re-opens a cancelled order whose coupon use came back at the
  // cancellation and was then spent again or switched off. The order stays cancelled.
  ORDER_REOPEN_COUPON_SPENT: {
    ar: 'لا يمكن إعادة فتح هذا الطلب: الكود أو رصيد الاستبدال الذي استخدمه عاد لصاحبه عند الإلغاء ثم استُخدم مرة أخرى أو أُوقف. أنشئ طلباً جديداً.',
    en: 'This order cannot be re-opened: the code or trade-in credit it used came back when it was cancelled and has since been used again or switched off. Create a new order.',
    ckb: 'ناتوانرێت ئەم داواکارییە دووبارە بکرێتەوە: ئەو کۆد یان باڵانسی گۆڕینەوەیەی بەکاری هێنابوو لە کاتی هەڵوەشاندنەوەدا گەڕایەوە و دواتر دووبارە بەکارهات یان ناچالاک کرا. داواکارییەکی نوێ دروست بکە.',
  },
  ORDER_REOPEN_TRADE_IN_NOT_RECEIVED: {
    ar: 'لا يمكن إعادة فتح هذا الطلب: رصيد الاستبدال الذي استخدمه لا يُصرف قبل استلام الجهاز القديم. أنشئ طلباً جديداً بعد الاستلام.',
    en: 'This order cannot be re-opened: the trade-in credit it used cannot be spent before the old device is received. Create a new order once it is.',
    ckb: 'ناتوانرێت ئەم داواکارییە دووبارە بکرێتەوە: ئەو باڵانسی گۆڕینەوەیەی بەکاری هێناوە پێش وەرگرتنی ئامێرە کۆنەکە بەکارنایەت. دوای وەرگرتن داواکارییەکی نوێ دروست بکە.',
  },
  // Row 310: a re-opened order takes its stock again, or is refused. The order stays cancelled.
  ORDER_REOPEN_STOCK_RETURNED: {
    ar: 'لا يمكن إعادة فتح هذا الطلب: أُعيدت قطعه إلى المخزون بعد خصمها عند الإلغاء. أنشئ طلباً جديداً.',
    en: 'This order cannot be re-opened: its units went back on the shelf when it was cancelled. Create a new order.',
    ckb: 'ناتوانرێت ئەم داواکارییە دووبارە بکرێتەوە: پارچەکانی لە کاتی هەڵوەشاندنەوەدا گەڕێنرانەوە بۆ کۆگا. داواکارییەکی نوێ دروست بکە.',
  },
  ORDER_REOPEN_STOCK_UNAVAILABLE: {
    ar: 'لا يمكن إعادة فتح هذا الطلب: لم تعد قطعه متوفرة لحجزها من جديد، فيبقى ملغى.',
    en: 'This order cannot be re-opened: its units are no longer free to hold again, so it stays cancelled.',
    ckb: 'ناتوانرێت ئەم داواکارییە دووبارە بکرێتەوە: پارچەکانی ئیتر بەردەست نین بۆ دووبارە گلدانەوە، بۆیە هەڵوەشاوە دەمێنێتەوە.',
  },
  // Row 319 (Q7): an order a refunded return already gave part of back is not cancelled — the status
  // door, the stage panel, the courier sync (its sync error) and the customer's cancel — and a
  // cancelled order's return is not refunded on top of the cancel (the returns desk).
  ORDER_CANCEL_RETURNED: {
    ar: 'أُرجع، لا يُلغى: رُدّ مبلغ مرتجعٍ من هذا الطلب من قبل، فلا يُلغى ولا يُردّ شيء منه مرتين. ما بقي منه يُرجَع بطلب إرجاع، أو تواصل مع الدعم.',
    en: 'Returned, not cancelled: a return on this order was already refunded, so it is not cancelled and nothing is refunded twice. Send back what is left through a return, or contact support.',
    ckb: 'گەڕێندرایەوە، هەڵناوەشێندرێتەوە: پێشتر پارەی گەڕاندنەوەیەکی ئەم داواکارییە دراوەتەوە، بۆیە هەڵناوەشێندرێتەوە و هیچ پارەیەک دوو جار نادرێتەوە. ئەوەی ماوەتەوە بە داواکاریی گەڕاندنەوە بگەڕێنەرەوە، یان پەیوەندی بە پشتگیری بکە.',
  },
  // D39 (DECISIONS row 396): a courier «cancelled» never cancels an order that was delivered once (its sync error).
  COURIER_CANCEL_AFTER_DELIVERY: {
    ar: 'تقول شركة التوصيل إن الطلب ملغى، لكنه سُلِّم من قبل؛ إلغاء طلب بعد تسليمه للمالك وحده، فلم يتغيّر شيء.',
    en: 'The courier says this order is cancelled, but it was delivered before; cancelling an order after delivery is the owner’s alone, so nothing changed.',
    ckb: 'کۆمپانیای گەیاندن دەڵێت داواکارییەکە هەڵوەشاوەتەوە، بەڵام پێشتر گەیەندراوە؛ هەڵوەشاندنەوەی داواکاری دوای گەیاندن تەنها بۆ خاوەنەکەیە، بۆیە هیچ نەگۆڕا.',
  },
  // D39: nobody writes off units of a batch they funded themselves (the owner or another financial admin does).
  STOCK_WRITE_OFF_OWN_FUNDED: {
    ar: 'هذه الدفعة مموَّلة منك؛ لا تُخصم وحداتها بجرد أو تسوية منك. يسجّلها المالك أو مسؤول مالي آخر.',
    en: 'You fund this batch, so you cannot write its units off with a count or an adjustment. The owner or another financial admin records it.',
    ckb: 'ئەم وەجبەیە بە پارەی تۆ کڕاوە؛ ناتوانیت پارچەکانی بە ژماردن یان ڕێکخستن کەم بکەیتەوە. خاوەنەکە یان بەرپرسێکی دارایی تر تۆماری دەکات.',
  },
  RETURN_ORDER_CANCELLED: {
    ar: 'أُلغي، لا يُرجع: أُلغي هذا الطلب ورُدّ ماله وقطعه عند الإلغاء، فلا يُردّ مرتجعه مرة ثانية. ارفض المرتجع مع ذكر السبب.',
    en: 'Cancelled, not returned: this order was cancelled and its money and units were given back then, so its return is not refunded again. Decline the return with a reason.',
    ckb: 'هەڵوەشێندرایەوە، ناگەڕێندرێتەوە: ئەم داواکارییە هەڵوەشێندرایەوە و پارە و پارچەکانی لە کاتی هەڵوەشاندنەوەدا گەڕێندرانەوە، بۆیە پارەی گەڕاندنەوەکەی جارێکی تر نادرێتەوە. گەڕاندنەوەکە بە هۆکارێکەوە ڕەت بکەرەوە.',
  },
  // W-3 (row 237): one open warranty case per device. The customer cannot close a
  // claim, so this sentence never asks them to; the desk has its own (AdminSerials).
  CLAIM_ALREADY_OPEN: {
    ar: 'على هذا الجهاز مطالبة ضمان مفتوحة أخرى، والجهاز يُتابَع في مطالبة مفتوحة واحدة. تابعها من «مطالباتي»، أو انتظر إغلاقها، أو تواصل مع الدعم.',
    en: 'This device already has another open warranty claim, and a device is followed in one open claim at a time. Follow it from «My claims», wait for it to close, or contact support.',
    ckb: 'داواکارییەکی گەرەنتیی کراوەی تر لەسەر ئەم ئامێرە هەیە، و هەر ئامێرێک لە یەک کاتدا تەنها یەک داواکاریی کراوەی هەیە. لە «داواکارییەکانم» بەدوایدا بچۆ، یان چاوەڕوانی داخستنی بکە، یان پەیوەندی بە پشتگیری بکە.',
  },
  // W-4: a rejected, replaced or resolved claim takes no more messages (the desk can reopen a rejected one).
  CLAIM_CLOSED: {
    ar: 'هذه المطالبة مغلقة ولا تُضاف إليها رسائل. إن عادت المشكلة فافتح مطالبة جديدة من بطاقة الجهاز.',
    en: 'This claim is closed and takes no more messages. If the problem comes back, open a new claim from the device card.',
    ckb: 'ئەم داواکارییە داخراوە و نامەی تر وەرناگرێت. ئەگەر کێشەکە گەڕایەوە، لە کارتی ئامێرەکەوە داواکارییەکی نوێ بکەرەوە.',
  },
  CLAIM_REPLACEMENT_REQUIRED: {
    ar: 'سجّل الجهاز البديل أولاً من «استبدال الوحدة»، ثم اختر مرحلة «استُبدل».',
    en: 'Record the replacement unit first (Replace unit), then set the stage to replaced.',
    ckb: 'سەرەتا ئامێرە جێگرەوەکە لە «گۆڕینی یەکە» تۆمار بکە، پاشان قۆناغی «گۆڕدرا» هەڵبژێرە.',
  },
  // The accounting period of the day is closed (worker/lib/operations.ts periodOpen): every money door that writes a day.
  PERIOD_CLOSED: {
    ar: 'الفترة المحاسبية مغلقة؛ سجّل التصحيح في فترة مفتوحة.',
    en: 'The accounting period is closed; record the correction in an open period.',
    ckb: 'ماوەی ژمێریاری داخراوە؛ ڕاستکردنەوەکە لە ماوەیەکی کراوەدا تۆمار بکە.',
  },
  // ---- Printer services phase 3: Levo Care claims and a claim’s money (worker/lib/careClaims.ts; DECISIONS row 347) ----
  CARE_NOT_INSTALLED: {
    ar: 'مطالبات ليفو كير وتكاليفها غير مفعّلة بعد على قاعدة البيانات.',
    en: 'Levo Care claims and claim costs are not set up on the database yet.',
    ckb: 'داواکارییەکانی لیڤۆ کێر و تێچووەکانیان هێشتا لە بنکەدراوەکەدا ئامادە نەکراون.',
  },
  CARE_NOT_ACTIVE: {
    ar: 'هذا الجهاز ليس عليه ليفو كير سارية في تاريخ فتح المطالبة.',
    en: 'This device had no Levo Care in force on the day the claim was opened.',
    ckb: 'ئەم ئامێرە لە ڕۆژی کردنەوەی داواکارییەکەدا لیڤۆ کێری کارای نەبوو.',
  },
  CARE_TERMS_MISSING: {
    ar: 'شروط ليفو كير لهذا الجهاز لم تُنشر بعد — انشر الشروط من قائمة أسعار خدمات الطابعات أولاً.',
    en: 'The Levo Care terms for this device were never published — publish the terms from the printer services price list first.',
    ckb: 'مەرجەکانی لیڤۆ کێر بۆ ئەم ئامێرە هێشتا بڵاونەکراونەتەوە — سەرەتا مەرجەکان لە لیستی نرخی خزمەتگوزارییەکانی چاپکەرەوە بڵاو بکەرەوە.',
  },
  CARE_CLAIM_LIMIT: {
    ar: 'استُخدم عدد مطالبات ليفو كير المسموح لهذا الجهاز خلال فترة ليفو كير.',
    en: 'This device has used all the Levo Care claims its Care period allows.',
    ckb: 'ئەم ئامێرە هەموو ئەو داواکارییانەی لیڤۆ کێری بەکارهێناوە کە ماوەی لیڤۆ کێرەکەی ڕێگەی پێدەدات.',
  },
  CARE_PART_NOT_ELIGIBLE: {
    ar: 'هذه القطعة ليست ضمن قطع ليفو كير — ضع ثمنها في «أعمال أخرى» بسعرها الكامل.',
    en: 'This part is not one Levo Care covers — put its price under «Other work» at full price.',
    ckb: 'ئەم پارچەیە لەناو پارچەکانی لیڤۆ کێردا نییە — نرخەکەی لە «کاری تر» بە نرخی تەواو دابنێ.',
  },
  CARE_NOT_WARRANTY: {
    ar: 'الضمان ساري على هذا الجهاز ويغطي العطل — عالجها كمطالبة ضمان. ليفو كير لا تُجمع مع الضمان إلا عند سوء الاستخدام.',
    en: 'The warranty is in force on this device and covers the fault — handle it as a warranty claim. Levo Care does not stack with the warranty except for misuse.',
    ckb: 'گەرەنتی لەسەر ئەم ئامێرە کارایە و کێشەکە دەگرێتەوە — وەک داواکاریی گەرەنتی چارەسەری بکە. لیڤۆ کێر لەگەڵ گەرەنتیدا کۆ ناکرێتەوە جگە لە خراپ بەکارهێنان.',
  },
  CARE_CLAIM_NOT_OPEN: {
    ar: 'عرض ليفو كير يُعدّ أو يُعتمد فقط لمطالبة ما زالت قيد الاستلام أو الفحص.',
    en: 'A Levo Care quote is written or approved only on a claim still being received or diagnosed.',
    ckb: 'پێشنیاری لیڤۆ کێر تەنها بۆ داواکارییەک دەنووسرێت یان پەسەند دەکرێت کە هێشتا لە وەرگرتن یان پشکنیندایە.',
  },
  CARE_ALREADY_APPROVED: {
    ar: 'اعتُمدت ليفو كير لهذه المطالبة ولا يتغير عرضها. لتغييره يلغي مسؤول مالي اعتماد ليفو كير (ممكن فقط قبل استلام مساهمة الزبون)، فتعود المطالبة إلى الفحص لعرض جديد.',
    en: 'Levo Care was approved on this claim and its quote no longer changes. To change it, a financial admin voids the Levo Care approval (possible only before the customer’s co-pay is collected); the claim then returns to diagnosis for a new quote.',
    ckb: 'لیڤۆ کێر بۆ ئەم داواکارییە پەسەندکراوە و پێشنیارەکەی ناگۆڕێت. بۆ گۆڕینی، بەرپرسێکی دارایی پەسەندکردنی لیڤۆ کێر هەڵدەوەشێنێتەوە (تەنها پێش وەرگرتنی بەشداریی کڕیار دەکرێت)، ئینجا داواکارییەکە دەگەڕێتەوە بۆ پشکنین بۆ پێشنیارێکی نوێ.',
  },
  CARE_REJECT_COPAY_COLLECTED: {
    ar: 'استُلمت مساهمة الزبون في ليفو كير لهذه المطالبة، فلا تُرفض الآن — أكمل الإصلاح ثم أغلقها كمحلولة.',
    en: 'The customer’s Levo Care co-pay on this claim was collected, so it cannot be rejected now — finish the repair, then close it as resolved.',
    ckb: 'بەشداریی کڕیار لە لیڤۆ کێری ئەم داواکارییەدا وەرگیراوە، بۆیە ئێستا ڕەت ناکرێتەوە — چاککردنەوەکە تەواو بکە، پاشان وەک چارەسەرکراو دایبخە.',
  },
  CARE_COPAY_CLAIM_REJECTED: {
    ar: 'رُفضت هذه المطالبة، فلا تُستلم عليها مساهمة ليفو كير.',
    en: 'This claim was rejected, so no Levo Care co-pay is collected on it.',
    ckb: 'ئەم داواکارییە ڕەتکراوەتەوە، بۆیە هیچ بەشدارییەکی لیڤۆ کێر لەسەری وەرناگیرێت.',
  },
  CARE_QUOTE_CHANGED: {
    ar: 'تغيّر عرض ليفو كير منذ فتحته — حدّث الصفحة وراجعه من جديد.',
    en: 'The Levo Care quote changed since you opened it — reload and review it again.',
    ckb: 'پێشنیاری لیڤۆ کێر لەو کاتەوەی کردتەوە گۆڕاوە — لاپەڕەکە نوێ بکەرەوە و دووبارە پێیدا بچۆرەوە.',
  },
  CARE_QUOTE_NOT_ACCEPTED: {
    ar: 'لم يوافق الزبون على عرض ليفو كير بعد — يُعتمد بعد موافقته.',
    en: 'The customer has not accepted the Levo Care quote yet — it is approved after they accept.',
    ckb: 'کڕیار هێشتا پێشنیاری لیڤۆ کێری قبوڵ نەکردووە — دوای قبوڵکردنی پەسەند دەکرێت.',
  },
  CARE_APPROVAL_REQUIRED: {
    ar: 'هذه مطالبة ليفو كير: تُقبل باعتماد عرضها («اعتماد ليفو كير») من المسؤول المالي، لا بتغيير المرحلة.',
    en: 'This is a Levo Care claim: it is accepted by approving its quote («Approve Levo Care») by a financial admin, not by changing the stage.',
    ckb: 'ئەمە داواکاریی لیڤۆ کێرە: بە پەسەندکردنی پێشنیارەکەی («پەسەندکردنی لیڤۆ کێر») لەلایەن بەرپرسی داراییەوە قبوڵ دەکرێت، نەک بە گۆڕینی قۆناغ.',
  },
  CARE_COPAY_COLLECTED: {
    ar: 'استُلمت مساهمة الزبون في ليفو كير لهذه المطالبة، فلا يُلغى اعتمادها ولا تُستلم مرة ثانية.',
    en: 'The customer’s Levo Care co-pay on this claim was collected, so its approval cannot be voided and it is not collected twice.',
    ckb: 'بەشداریی کڕیار لە لیڤۆ کێری ئەم داواکارییەدا وەرگیراوە، بۆیە پەسەندکردنەکەی هەڵناوەشێتەوە و دوو جار وەرناگیرێت.',
  },
  CARE_NO_COPAY: {
    ar: 'لا توجد مساهمة على الزبون لاستلامها: اعتمد عرض ليفو كير أولاً، أو المساهمة صفر.',
    en: 'There is no co-pay to collect: approve the Levo Care quote first, or the co-pay is zero.',
    ckb: 'هیچ بەشدارییەک نییە بۆ وەرگرتن لە کڕیار: سەرەتا پێشنیاری لیڤۆ کێر پەسەند بکە، یان بەشدارییەکە سفرە.',
  },
  CARE_VOID_TOO_LATE: {
    ar: 'أُغلقت المطالبة (حُلّت أو استُبدل الجهاز)، فلا يُلغى عرض ليفو كير الآن.',
    en: 'The claim is closed (resolved or replaced), so its Levo Care quote cannot be voided now.',
    ckb: 'داواکارییەکە داخراوە (چارەسەرکرا یان ئامێرەکە گۆڕدرا)، بۆیە ئێستا پێشنیاری لیڤۆ کێرەکەی هەڵناوەشێتەوە.',
  },
  CARE_POLICY_VERSION_REUSED: {
    ar: 'شروط ليفو كير لهذا الإصدار نُشرت سابقًا ولا تتغير — ارفع رقم إصدار الشروط لتسري على المشترين الجدد.',
    en: 'The Levo Care terms of this version were already published and cannot change — raise the terms version so the new terms apply to new buyers.',
    ckb: 'مەرجەکانی لیڤۆ کێری ئەم وەشانە پێشتر بڵاوکراونەتەوە و ناگۆڕدرێن — ژمارەی وەشانی مەرجەکان بەرز بکەرەوە بۆ ئەوەی بۆ کڕیارە نوێیەکان جێبەجێ بن.',
  },
  CLAIM_COST_OPERATION_REUSED: {
    ar: 'رقم العملية هذا استُخدم لتكلفة أخرى — حدّث الصفحة وأعد الإدخال.',
    en: 'This operation id was used for another cost — reload the page and enter it again.',
    ckb: 'ئەم ژمارەی کردارە بۆ تێچوویەکی تر بەکارهاتووە — لاپەڕەکە نوێ بکەرەوە و دووبارە تۆماری بکە.',
  },
  CLAIM_COST_DAY_FUTURE: {
    ar: 'يوم التكلفة لا يكون في المستقبل.',
    en: 'The cost day cannot be in the future.',
    ckb: 'ڕۆژی تێچوو نابێت لە داهاتوودا بێت.',
  },
  CLAIM_HELD_EXPENSE: {
    ar: 'هذه تكلفة مطالبة ضمان أو ليفو كير؛ تُصحَّح من المطالبة نفسها في مكتب الضمان (ألغِ التكلفة هناك وسجّلها من جديد).',
    en: 'This is a warranty or Levo Care claim cost; correct it from the claim itself on the warranty desk (void the cost there and record it again).',
    ckb: 'ئەمە تێچووی داواکارییەکی گەرەنتی یان لیڤۆ کێرە؛ لە خودی داواکارییەکەوە لە مێزی گەرەنتی ڕاست بکرێتەوە (لەوێ تێچووەکە هەڵبوەشێنەوە و دووبارە تۆماری بکە).',
  },
  CARE_QUOTE_INVALID: {
    ar: 'عرض ليفو كير غير صحيح: الكميات والأسعار أعداد صحيحة، وعشرون قطعة على الأكثر.',
    en: 'The Levo Care quote is not valid: quantities and prices are whole numbers, and at most twenty parts.',
    ckb: 'پێشنیاری لیڤۆ کێر دروست نییە: بڕ و نرخەکان ژمارەی تەواون، و زۆرترین بیست پارچە.',
  },
  CLAIM_COST_INVALID: {
    ar: 'اختر نوع التكلفة: شراء قطعة، أجرة عمل، توصيل، جهاز بديل أو أخرى.',
    en: 'Choose the cost kind: part bought, labour, courier, replacement device or other.',
    ckb: 'جۆری تێچوو هەڵبژێرە: کڕینی پارچە، کرێی کار، گەیاندن، ئامێری جێگرەوە یان هی تر.',
  },
  // ---- Phase 5: the Levo Care part offer (worker/routes/deviceCare.ts; DECISIONS row 358) ----
  CARE_PART_INVALID: {
    ar: 'هذا المنتج لا يُعرض كقطعة ليفو كير: اختر منتجاً منشوراً في المتجر، ليس طابعة ولا باقة ولا اشتراكاً.',
    en: 'This product cannot be offered as a Levo Care part: pick a product on sale in the store that is not a printer, a bundle or a membership.',
    ckb: 'ئەم بەرهەمە وەک پارچەی لیڤۆ کێر پێشکەش ناکرێت: بەرهەمێک هەڵبژێرە کە لە فرۆشگاکەدا بۆ فرۆشتن دانرابێت و چاپکەر، پاکێج یان ئەندامێتی نەبێت.',
  },
  CARE_PART_PCT_INVALID: {
    ar: 'نسبة الخصم يجب أن تكون رقماً صحيحاً من 1 إلى الحد الأقصى المسموح في قائمة أسعار ليفو كير.',
    en: 'The discount must be a whole percent from 1 up to the maximum the Levo Care price list allows.',
    ckb: 'ڕێژەی داشکاندن دەبێت ژمارەیەکی تەواو بێت لە 1 تا ئەو زۆرترین ڕێژەیەی لیستی نرخی لیڤۆ کێر ڕێگەی پێدەدات.',
  },
  CARE_PART_ALREADY_OFFERED: {
    ar: 'لهذه المطالبة عرض سارٍ على هذه القطعة — ألغِه أولاً أو انتظر انتهاءه.',
    en: 'This claim already has a live offer on this part — revoke it first or wait for it to end.',
    ckb: 'ئەم داواکارییە پێشتر پێشنیارێکی کارای لەسەر ئەم پارچەیە هەیە — سەرەتا هەڵیبوەشێنەوە یان چاوەڕێی کۆتاییهاتنی بکە.',
  },
  CARE_PART_LIMIT: {
    ar: 'بلغت هذه المطالبة الحد الأقصى من عروض القطع السارية (5).',
    en: 'This claim has reached the maximum of live part offers (5).',
    ckb: 'ئەم داواکارییە گەیشتووەتە زۆرترین ژمارەی پێشنیاری پارچەی کارا (5).',
  },
  CARE_PART_USED: {
    ar: 'استخدم الزبون هذا العرض في طلب، فلا يُلغى الآن. إذا أُلغي الطلب قبل التسليم يعود العرض ويمكن إلغاؤه.',
    en: 'The customer used this offer on an order, so it cannot be revoked now. If that order is cancelled before delivery the offer comes back and can be revoked.',
    ckb: 'کڕیار ئەم پێشنیارەی لە داواکارییەکدا بەکارهێناوە، بۆیە ئێستا هەڵناوەشێتەوە. ئەگەر ئەو داواکارییە پێش گەیاندن هەڵبوەشێتەوە، پێشنیارەکە دەگەڕێتەوە و دەتوانرێت هەڵبوەشێنرێتەوە.',
  },
  CARE_OFFER_CHANGED: {
    ar: 'تغيّر خصم ليفو كير على هذا الطلب منذ عرض المجموع (انتهى العرض أو أُلغي أو استُخدم). لم يُسجَّل شيء — راجع المجموع الجديد ثم أكّد من جديد.',
    en: 'The Levo Care discount on this order changed since the total was shown (the offer ended, was revoked or was used). Nothing was placed — review the new total and confirm again.',
    ckb: 'داشکاندنی لیڤۆ کێر لەسەر ئەم داواکارییە لەو کاتەوەی کۆی گشتی پیشان درا گۆڕاوە (پێشنیارەکە کۆتایی هاتووە، هەڵوەشێنراوەتەوە یان بەکارهاتووە). هیچ شتێک تۆمار نەکرا — سەیری کۆی نوێ بکە و دووبارە پشتڕاستی بکەرەوە.',
  },
  // ---- phase 5b: the monthly Levo Care draw (DECISIONS row 359; migration 0244; worker/lib/careDraw.ts)
  CARE_DRAW_NOT_INSTALLED: {
    ar: 'سحب ليفو كير غير مفعّل بعد على قاعدة البيانات.',
    en: 'The Levo Care draw is not set up on the database yet.',
    ckb: 'تیروپشکی لیڤۆ کێر هێشتا لە بنکەدراوەکەدا ئامادە نەکراوە.',
  },
  CARE_DRAW_EXISTS: {
    ar: 'لهذا الشهر سحب مسجَّل بالفعل — حدّث الصفحة.',
    en: 'This month already has a draw — reload the page.',
    ckb: 'ئەم مانگە پێشتر تیروپشکێکی تۆمارکراوی هەیە — لاپەڕەکە نوێ بکەرەوە.',
  },
  CARE_DRAW_NOT_PROPOSED: {
    ar: 'هذا السحب لم يعد بانتظار التأكيد (أُكِّد أو تُخطّي) — حدّث الصفحة.',
    en: 'This draw is no longer waiting for confirmation (it was confirmed or skipped) — reload the page.',
    ckb: 'ئەم تیروپشکە چیتر چاوەڕێی پشتڕاستکردنەوە نییە (پشتڕاستکراوەتەوە یان تێپەڕێنراوە) — لاپەڕەکە نوێ بکەرەوە.',
  },
  CARE_DRAW_CHANGED: {
    ar: 'تغيّر الاسم المقترح منذ فتحت الصفحة — حدّثها وراجع الاسم الجديد قبل التأكيد.',
    en: 'The proposed name changed since you opened the page — reload and review the new name before confirming.',
    ckb: 'ناوە پێشنیارکراوەکە لەو کاتەوەی لاپەڕەکەت کردەوە گۆڕاوە — نوێی بکەرەوە و پێش پشتڕاستکردنەوە سەیری ناوە نوێیەکە بکە.',
  },
  CARE_DRAW_WINNER_INELIGIBLE: {
    ar: 'الاسم المقترح لم يعد لديه ليفو كير سارٍ (انتهى أو أُرجع الجهاز أو انتقل) — اسحب اسماً آخر.',
    en: 'The proposed winner no longer holds an active Levo Care (it ended, the device was returned or it changed hands) — draw another name.',
    ckb: 'ناوە پێشنیارکراوەکە چیتر لیڤۆ کێری کارای نییە (کۆتایی هاتووە، ئامێرەکە گەڕێنراوەتەوە یان گواستراوەتەوە) — ناوێکی تر ڕابکێشە.',
  },
  CARE_DRAW_NO_OTHER_CANDIDATE: {
    ar: 'لا يوجد مشترك آخر مؤهل لهذا الشهر — أكّد الاسم الحالي أو تخطَّ الشهر.',
    en: 'No other eligible holder this month — confirm the current name or skip the month.',
    ckb: 'هیچ بەشداربوویەکی تری شیاو بۆ ئەم مانگە نییە — ناوی ئێستا پشتڕاست بکەرەوە یان مانگەکە تێپەڕێنە.',
  },
  CARE_DRAW_REASON_REQUIRED: {
    ar: 'اكتب السبب (5 أحرف على الأقل) — يُحفظ في سجل التدقيق.',
    en: 'Write the reason (at least 5 characters) — it is kept in the audit log.',
    ckb: 'هۆکارەکە بنووسە (لانیکەم 5 پیت) — لە تۆماری وردبینیدا هەڵدەگیرێت.',
  },
  CARE_DRAW_PRIZE_INVALID: {
    ar: 'هذه الجائزة لا تُمنح كهدية: اختر منتجاً منشوراً مع موديله ولونه، والكمية من 1 إلى 10.',
    en: 'This prize cannot be granted as a gift: pick a product on sale with its model and colour, and a quantity from 1 to 10.',
    ckb: 'ئەم خەڵاتە وەک دیاری نادرێت: بەرهەمێکی بڵاوکراوە لەگەڵ مۆدێل و ڕەنگەکەی هەڵبژێرە، و ژمارە لە 1 تا 10.',
  },
  CARE_DRAW_PRIZE_OUT_OF_STOCK: {
    ar: 'الكمية المتوفرة الآن من هذه الجائزة أقل من الكمية المختارة — قلّل الكمية أو اختر منتجاً آخر. لم يُمنح شيء.',
    en: 'Fewer units of this prize are available now than the quantity chosen — lower the quantity or pick another product. Nothing was granted.',
    ckb: 'ئەو ژمارەیەی ئێستا لەم خەڵاتە بەردەستە کەمترە لەو ژمارەیەی هەڵبژێردراوە — ژمارەکە کەم بکەرەوە یان بەرهەمێکی تر هەڵبژێرە. هیچ شتێک نەدرا.',
  },
  CARE_DRAW_MONTH_PASSED: {
    ar: 'انتهى شهر هذا السحب دون تأكيد، فلا يُؤكَّد ولا يُعاد سحبه الآن. سحب الشهر الحالي هو المعروض.',
    en: 'This draw’s month ended without a confirmation, so it can no longer be confirmed or redrawn. The current month’s draw is the one on screen.',
    ckb: 'مانگی ئەم تیروپشکە بەبێ پشتڕاستکردنەوە کۆتایی هات، بۆیە ئێستا نە پشتڕاست دەکرێتەوە و نە دووبارە ڕادەکێشرێت. تیروپشکی مانگی ئێستا ئەوەیە کە پیشان دراوە.',
  },
  CARE_DRAW_NOT_CONFIRMED: {
    ar: 'تُلغى جائزة سحب مؤكَّد فقط — حدّث الصفحة.',
    en: 'Only a confirmed draw’s prize can be cancelled — reload the page.',
    ckb: 'تەنها خەڵاتی تیروپشکێکی پشتڕاستکراو هەڵدەوەشێنرێتەوە — لاپەڕەکە نوێ بکەرەوە.',
  },
  CARE_DRAW_PRIZE_REDEEMED: {
    ar: 'استرد الفائز جائزته أو طلبها، فلا تُلغى من هنا.',
    en: 'The winner already redeemed or ordered the prize, so it cannot be cancelled from here.',
    ckb: 'براوەکە خەڵاتەکەی وەرگرتووەتەوە یان داوای کردووە، بۆیە لێرەوە هەڵناوەشێنرێتەوە.',
  },
  CARE_PART_COUPON_MANAGED: {
    ar: 'هذا الكوبون يحمل عرض قطعة ليفو كير — ألغِ العرض من مطالبته في مكتب الضمان.',
    en: 'This coupon carries a Levo Care part offer — revoke the offer from its claim on the warranty desk.',
    ckb: 'ئەم کۆپۆنە پێشنیاری پارچەیەکی لیڤۆ کێری هەڵگرتووە — پێشنیارەکە لە داواکارییەکەیەوە لە مێزی گەرەنتی هەڵبوەشێنەوە.',
  },
  ORDER_HAS_SERVICE_CLAIMS: {
    ar: 'لأجهزة هذا الطلب مطالبة ضمان أو ليفو كير لها مال مسجّل، فيُحتفظ بالطلب.',
    en: 'A warranty or Levo Care claim on this order’s devices has money recorded, so the order is kept.',
    ckb: 'داواکارییەکی گەرەنتی یان لیڤۆ کێر لەسەر ئامێرەکانی ئەم داواکارییە پارەی تۆمارکراوی هەیە، بۆیە داواکارییەکە دەهێڵدرێتەوە.',
  },
  // ---- Community projects (worker/routes/communityPosts.ts) ----------------
  POST_MEDIA_NOT_OWNED: {
    ar: 'هذه الصورة ليست من صورك. ارفع الصورة من جهازك ثم أضفها.',
    en: 'That picture is not one of yours. Upload it from your device, then add it.',
    ckb: 'ئەم وێنەیە هی تۆ نییە. لە ئامێرەکەتەوە باری بکە و پاشان زیادی بکە.',
  },
  POST_MEDIA_TOO_MANY: {
    ar: 'الحد 12 صورة أو فيديو للمشروع الواحد. احذف واحدة لتضيف أخرى.',
    en: 'A project holds up to 12 pictures or videos. Remove one to add another.',
    ckb: 'پڕۆژەیەک تا ١٢ وێنە یان ڤیدیۆ هەڵدەگرێت. یەکێک بسڕەوە بۆ زیادکردنی یەکێکی تر.',
  },
  POST_MEDIA_KIND: {
    ar: 'هذا الملف ليس صورة ولا فيديو مدعومًا.',
    en: 'That file is not a supported picture or video.',
    ckb: 'ئەم فایلە وێنە یان ڤیدیۆیەکی پشتگیریکراو نییە.',
  },
  POST_LINK_NOT_OWNED: {
    ar: 'يمكنك ربط المشروع بمتجرك ومنتجاتك وطلباتك أنت فقط.',
    en: 'A project can link only to your own store, products and jobs.',
    ckb: 'پڕۆژە تەنها دەتوانرێت بە فرۆشگا و بەرهەم و کارەکانی خۆت ببەسترێتەوە.',
  },
  POST_LINK_NOT_FOUND: {
    ar: 'الطابعة أو الخامة المختارة غير موجودة في الكتالوج. اختر من القائمة أو اكتب الاسم.',
    en: 'That printer or material is not in the catalogue. Pick one from the list or type its name.',
    ckb: 'ئەو چاپکەر یان کەرەستەیە لە کەتەلۆگدا نییە. لە لیستەکە هەڵبژێرە یان ناوەکەی بنووسە.',
  },
  POST_SETTING_INVALID: {
    ar: 'أحد إعدادات الطباعة خارج النطاق المعقول. راجع ارتفاع الطبقة ونسبة الملء وقطر الفوهة.',
    en: 'A print setting is out of range. Check the layer height, infill and nozzle size.',
    ckb: 'یەکێک لە ڕێکخستنەکانی چاپ لە دەرەوەی سنوورە. بەرزی چین و ڕێژەی پڕکردنەوە و قەبارەی نۆزڵ بپشکنە.',
  },
  POST_NEEDS_MEDIA: {
    ar: 'أضف صورة واحدة على الأقل قبل النشر.',
    en: 'Add at least one picture before publishing.',
    ckb: 'پێش بڵاوکردنەوە لانیکەم یەک وێنە زیاد بکە.',
  },
  POST_ARCHIVED: {
    ar: 'هذا المشروع مؤرشف. أعِده أولًا لتعدّله.',
    en: 'This project is archived. Restore it first to edit it.',
    ckb: 'ئەم پڕۆژەیە ئەرشیف کراوە. سەرەتا بیگەڕێنەوە بۆ دەستکاریکردنی.',
  },
  POST_PUBLISHED: {
    ar: 'المشروع منشور، فلا يمكن حذفه مباشرة. أرشِفه أولًا ثم احذفه.',
    en: 'A published project cannot be deleted outright. Archive it first, then delete it.',
    ckb: 'پڕۆژەی بڵاوکراوە ڕاستەوخۆ ناسڕدرێتەوە. سەرەتا ئەرشیفی بکە و پاشان بیسڕەوە.',
  },
  POST_HIDDEN_BY_ADMIN: {
    ar: 'أخفت Levonis هذا المشروع، فلا يمكن نشره الآن. راجع السبب في صفحة المشروع.',
    en: 'Levonis hid this project, so it cannot be published now. See the reason on the project page.',
    ckb: 'Levonis ئەم پڕۆژەیەی شاردووەتەوە، بۆیە ئێستا بڵاو ناکرێتەوە. هۆکارەکە لە پەڕەی پڕۆژەکە ببینە.',
  },
  CONSENT_REQUIRED: {
    ar: 'هذه القطعة طُبعت لزبون. ينشر المشروع بعد موافقته — أُرسل إليه طلب الموافقة.',
    en: 'This part was printed for a customer. The project goes public once they allow it — they have been asked.',
    ckb: 'ئەم پارچەیە بۆ کڕیارێک چاپ کراوە. پڕۆژەکە دوای ڕەزامەندی ئەو بڵاو دەبێتەوە — داوای لێکراوە.',
  },
  CONSENT_DECLINED: {
    ar: 'رفض الزبون عرض قطعته. يمكنك نشر المشروع بدون ربطه بطلبه.',
    en: 'The customer declined to have their part shown. You can publish the project without linking it to their job.',
    ckb: 'کڕیارەکە ڕەزامەند نەبوو پارچەکەی پیشان بدرێت. دەتوانیت پڕۆژەکە بەبێ بەستنەوە بە کارەکەی بڵاو بکەیتەوە.',
  },
  CONSENT_NOT_NEEDED: {
    ar: 'هذا المشروع لا يحتاج موافقتك.',
    en: 'This project does not need your consent.',
    ckb: 'ئەم پڕۆژەیە پێویستی بە ڕەزامەندی تۆ نییە.',
  },
  // ---- The social graph (0154; docs/COMMUNITY_ECOSYSTEM.md Phase 2) ------
  // Written from worker/routes/communitySocial.ts (and BLOCKED from the DM
  // door in worker/routes/chats.ts). Real Sorani, per decision D6.
  BLOCKED: {
    ar: 'لا يمكن التفاعل مع هذا الحساب.',
    en: 'You cannot interact with this account.',
    ckb: 'ناتوانیت لەگەڵ ئەم هەژمارە کارلێک بکەیت.',
  },
  CANNOT_FOLLOW_SELF: {
    ar: 'لا يمكنك متابعة نفسك.',
    en: 'You cannot follow yourself.',
    ckb: 'ناتوانیت شوێن خۆت بکەویت.',
  },
  CANNOT_BLOCK_SELF: {
    ar: 'لا يمكنك حظر نفسك أو كتم صوتك.',
    en: 'You cannot block or mute yourself.',
    ckb: 'ناتوانیت خۆت ئاستەنگ بکەیت یان بێدەنگ بکەیت.',
  },
  COMMENT_INDECENT: {
    ar: 'عدّل صياغة التعليق قبل نشره.',
    en: 'Please reword your comment before posting it.',
    ckb: 'تکایە پێش بڵاوکردنەوە دەربڕینی کۆمێنتەکەت بگۆڕە.',
  },
  COMMENT_TOO_FAST: {
    ar: 'انتظر لحظات قبل إرسال تعليق آخر.',
    en: 'Wait a few seconds before commenting again.',
    ckb: 'چەند چرکەیەک چاوەڕێ بکە پێش ئەوەی کۆمێنتێکی تر بنووسیت.',
  },
  REPORT_TARGET_NOT_FOUND: {
    ar: 'لم نجد ما تريد الإبلاغ عنه.',
    en: 'We could not find what you are reporting.',
    ckb: 'ئەوەی دەتەوێت ڕاپۆرتی بکەیت نەدۆزرایەوە.',
  },
  // ---- Resumable uploads (docs/COMMUNITY_ECOSYSTEM.md §9.4, Phase 4a) -------
  // worker/routes/uploadSessions.ts and worker/routes/uploads.ts. The tile
  // (src/components/upload/UploadTile.tsx) shows these under the file name.
  UPLOAD_SESSION_NOT_FOUND: {
    ar: 'انتهت جلسة الرفع أو لم نجدها — ابدأ الرفع من جديد.',
    en: 'This upload session has expired or could not be found — start the upload again.',
    ckb: 'دانیشتنی بارکردن بەسەرچووە یان نەدۆزرایەوە — بارکردنەکە لە سەرەتاوە دەست پێ بکەرەوە.',
  },
  UPLOAD_PART_TOO_LARGE: {
    ar: 'جزء الملف أكبر من الحجم المسموح — حدّث الصفحة وأعد المحاولة.',
    en: 'A part of the file is larger than allowed — refresh the page and try again.',
    ckb: 'بەشێکی فایلەکە لە قەبارەی ڕێگەپێدراو گەورەترە — پەڕەکە نوێ بکەرەوە و دووبارە هەوڵبدەوە.',
  },
  UPLOAD_INCOMPLETE: {
    ar: 'لم تصل كل أجزاء الملف بعد — أكمل الرفع ثم أعد المحاولة.',
    en: 'Not every part of the file has arrived yet — finish uploading and try again.',
    ckb: 'هێشتا هەموو بەشەکانی فایلەکە نەگەیشتوون — بارکردنەکە تەواو بکە و دووبارە هەوڵبدەوە.',
  },
  CHECKSUM_MISMATCH: {
    ar: 'تغيّر الملف أثناء الرفع ولم يُحفظ — أعد رفعه.',
    en: 'The file changed during the upload and was not saved — upload it again.',
    ckb: 'فایلەکە لە کاتی بارکردندا گۆڕا و پاشەکەوت نەکرا — دووبارە باری بکە.',
  },
  ARCHIVE_TOO_DEEP: {
    ar: 'هذا الملف المضغوط كبير جدًا عند فكّه أو يحوي ملفات كثيرة — صدّر المجسّم بملف أصغر.',
    en: 'This archive expands too far or holds too many files — export the model as a smaller file.',
    ckb: 'ئەم فایلە پەستێنراوە کاتێک دەکرێتەوە زۆر گەورە دەبێت یان فایلی زۆری تێدایە — مۆدێلەکە بە فایلێکی بچووکتر دەربکە.',
  },
  UPLOAD_QUOTA_EXCEEDED: {
    ar: 'بلغت حدّ مساحة التخزين لهذا النوع من الملفات — احذف ملفًا لم تعد تحتاجه ثم أعد المحاولة.',
    en: 'You have reached the storage limit for this kind of file — remove a file you no longer need and try again.',
    ckb: 'گەیشتیتە سنووری بیرگەی ئەم جۆرە فایلانە — فایلێک بسڕەوە کە پێویستت پێی نییە و دووبارە هەوڵبدەوە.',
  },
  UPLOAD_TOO_LARGE: {
    ar: 'الملف أكبر من الحد المسموح لهذا النوع من الملفات.',
    en: 'The file is larger than the limit for this kind of file.',
    ckb: 'فایلەکە لە سنووری ڕێگەپێدراوی ئەم جۆرە فایلانە گەورەترە.',
  },
  UPLOAD_KIND_NOT_ALLOWED: {
    ar: 'هذا النوع من الملفات غير مقبول هنا، أو أن محتواه لا يطابق امتداده.',
    en: 'This kind of file is not accepted here, or its contents do not match its name.',
    ckb: 'ئەم جۆرە فایلە لێرە قبوڵ ناکرێت، یان ناوەڕۆکەکەی لەگەڵ ناوەکەی ناگونجێت.',
  },
  // ---- Files on products and posts (§9.4; worker/routes/productFiles.ts,
  //      worker/routes/communityPosts.ts, worker/routes/printRequests.ts) -----
  PRODUCT_FILE_NOT_FOUND: {
    ar: 'لم نجد هذا الملف. ربما أزاله المتجر.',
    en: 'We could not find this file. The store may have removed it.',
    ckb: 'ئەم فایلە نەدۆزرایەوە. لەوانەیە فرۆشگاکە لایبردبێت.',
  },
  PRODUCT_FILE_NOT_GRANTED: {
    ar: 'هذا الملف متاح بعد شراء المنتج. أكمل الشراء ثم عد لتنزيله.',
    en: 'This file is available after you buy the product. Complete the purchase, then come back to download it.',
    ckb: 'ئەم فایلە دوای کڕینی بەرهەمەکە بەردەست دەبێت. کڕینەکە تەواو بکە و پاشان بگەڕێوە بۆ داگرتنی.',
  },
  PRODUCT_FILE_NOT_OWNED: {
    ar: 'هذا الملف ليس من ملفاتك المرفوعة. ارفعه من جهازك ثم أضفه.',
    en: 'That file is not one of your uploads. Upload it from your device, then add it.',
    ckb: 'ئەم فایلە لە بارکراوەکانی تۆ نییە. لە ئامێرەکەتەوە باری بکە و پاشان زیادی بکە.',
  },
  PRODUCT_FILE_LIMIT: {
    ar: 'الحد 12 ملفًا للمنتج الواحد. احذف ملفًا لتضيف آخر.',
    en: 'A product holds up to 12 files. Remove one to add another.',
    ckb: 'بەرهەمێک تا ١٢ فایل هەڵدەگرێت. یەکێک بسڕەوە بۆ زیادکردنی یەکێکی تر.',
  },
  PRODUCT_FILE_ROLE_INVALID: {
    ar: 'اختر دور الملف: معاينة، تنزيل بعد الشراء، مرجع، تعليمات، أو ملف المصدر.',
    en: 'Choose the file’s role: preview, download after purchase, reference, instructions, or source model.',
    ckb: 'ڕۆڵی فایلەکە هەڵبژێرە: پێشبینین، داگرتن دوای کڕین، سەرچاوە، ڕێنمایی، یان فایلی سەرچاوەی مۆدێل.',
  },
  PRODUCT_FILE_ORDER_INVALID: {
    ar: 'أرسل معرّفات الملفات بترتيبها الجديد.',
    en: 'Send the file ids in their new order.',
    ckb: 'ناسنامەی فایلەکان بە ڕیزبەندی نوێیان بنێرە.',
  },
  POST_FILE_LIMIT: {
    ar: 'الحد 3 ملفات للمشروع الواحد. احذف ملفًا لتضيف آخر.',
    en: 'A project holds up to 3 files. Remove one to add another.',
    ckb: 'پڕۆژەیەک تا ٣ فایل هەڵدەگرێت. یەکێک بسڕەوە بۆ زیادکردنی یەکێکی تر.',
  },
  POST_FILE_NOT_OWNED: {
    ar: 'هذا الملف ليس من ملفاتك المرفوعة. ارفعه من جهازك ثم أضفه.',
    en: 'That file is not one of your uploads. Upload it from your device, then add it.',
    ckb: 'ئەم فایلە لە بارکراوەکانی تۆ نییە. لە ئامێرەکەتەوە باری بکە و پاشان زیادی بکە.',
  },
  POST_FILE_KIND: {
    ar: 'ملف المشروع يكون مجسمًا ثلاثي الأبعاد أو مستندًا. الصور تُضاف مع الوسائط.',
    en: 'A project file is a 3D model or a document. Pictures go with the media.',
    ckb: 'فایلی پڕۆژە مۆدێلی سێ ڕەهەندی یان بەڵگەنامەیە. وێنەکان لەگەڵ میدیا زیاد دەکرێن.',
  },
  POST_FILE_NOT_FOUND: {
    ar: 'لم نجد هذا الملف. ربما أزاله صاحب المشروع.',
    en: 'We could not find this file. The maker may have removed it.',
    ckb: 'ئەم فایلە نەدۆزرایەوە. لەوانەیە دروستکەرەکە لایبردبێت.',
  },
  POST_FILE_NOT_DOWNLOADABLE: {
    ar: 'صاحب المشروع لم يُتح تنزيل هذا الملف. يمكنك عرضه ثلاثي الأبعاد فقط.',
    en: 'The maker did not make this file downloadable. You can view it in 3D only.',
    ckb: 'دروستکەرەکە ڕێگەی بە داگرتنی ئەم فایلە نەداوە. تەنها دەتوانیت بە سێ ڕەهەندی بیبینیت.',
  },
  VIEWER_TOKEN_INVALID: {
    ar: 'انتهت صلاحية رابط العرض أو أُغلق. افتح المعاينة من صفحتها مرة أخرى.',
    en: 'This viewer link has expired or was closed. Open the preview from its page again.',
    ckb: 'ماوەی ئەم لینکی بینینە تەواو بووە یان داخراوە. پێشبینینەکە دووبارە لە پەڕەکەیەوە بکەرەوە.',
  },
  // ---- Link cards (§9.4; worker/lib/linkCards.ts, worker/routes/linkCards.ts,
  //      worker/routes/chats.ts) -------------------------------------------------
  LINK_URL_INVALID: {
    ar: 'هذا ليس رابط صفحة ويب. الصق رابطًا يبدأ بـ http أو https.',
    en: 'That is not a web page link. Paste a link that starts with http or https.',
    ckb: 'ئەمە لینکی پەڕەی وێب نییە. لینکێک بلکێنە کە بە http یان https دەست پێ بکات.',
  },
  LINK_HOST_BLOCKED: {
    ar: 'لا يمكن مشاركة هذا العنوان هنا. جرّب رابط الصفحة العامة بدلًا منه.',
    en: 'This address cannot be shared here. Try the public page’s link instead.',
    ckb: 'ئەم ناونیشانە لێرە هاوبەش ناکرێت. لە جیاتی ئەوە لینکی پەڕە گشتییەکە تاقی بکەرەوە.',
  },
  LINK_FETCH_FAILED: {
    ar: 'تعذّر جلب معاينة الصفحة الآن. سيُرسل الرابط باسم موقعه، وتُعاد المحاولة لاحقًا.',
    en: 'The page preview could not be fetched right now. The link is sent with its site’s name and tried again later.',
    ckb: 'پێشبینینی پەڕەکە ئێستا نەهێنرا. لینکەکە بە ناوی ماڵپەڕەکەی دەنێردرێت و دواتر دووبارە هەوڵ دەدرێتەوە.',
  },
  // ---- The request's discussion and the order's timeline (0160; docs/
  //      COMMUNITY_ECOSYSTEM.md §9.5; worker/routes/requestDiscussion.ts,
  //      worker/routes/communityOrderTimeline.ts). Real Sorani, per D6. --------
  COMMENT_KIND_NOT_ALLOWED: {
    ar: 'لا يمكنك إضافة هذا النوع من التعليقات هنا. الأسئلة للورش المؤهلة، والإجابات لصاحب الطلب، والتعليقات ما دام الطلب على اللوحة.',
    en: 'You cannot post this kind of comment here. Questions are for eligible workshops, answers for the request’s owner, and comments while the request is on the board.',
    ckb: 'ناتوانیت ئەم جۆرە کۆمێنتە لێرە بنووسیت. پرسیارەکان بۆ وۆرکشۆپە شیاوەکانن، وەڵامەکان بۆ خاوەنی داواکارییەکە، و کۆمێنتەکان تا داواکارییەکە لەسەر تابلۆکەیە.',
  },
  COMMENT_TOO_LONG: {
    ar: 'التعليق أطول من المسموح (1000 حرف). اختصره ثم أعد الإرسال.',
    en: 'The comment is longer than allowed (1,000 characters). Shorten it and send again.',
    ckb: 'کۆمێنتەکە لە ڕێگەپێدراو درێژترە (١٠٠٠ پیت). کورتی بکەرەوە و دووبارە بینێرە.',
  },
  COMMENT_PARENT_INVALID: {
    ar: 'التعليق الذي تردّ عليه ليس في هذه المناقشة. حدّث الصفحة ثم حاول مجددًا.',
    en: 'The comment you are replying to is not in this discussion. Refresh the page and try again.',
    ckb: 'ئەو کۆمێنتەی وەڵامی دەدەیتەوە لەم گفتوگۆیەدا نییە. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵبدەوە.',
  },
  COMMENT_NOT_FOUND: {
    ar: 'لم نجد هذا التعليق. ربما حُذف.',
    en: 'We could not find this comment. It may have been removed.',
    ckb: 'ئەم کۆمێنتە نەدۆزرایەوە. لەوانەیە سڕابێتەوە.',
  },
  ORDER_UPDATE_KIND_NOT_ALLOWED: {
    ar: 'لا يمكن إضافة هذا التحديث من طرفك الآن. الورشة تكتب التقدّم والصور و«جاهز»، والزبون يطلب التعديل.',
    en: 'This update cannot be posted from your side right now. The workshop posts progress, photos and “ready”; the customer asks for changes.',
    ckb: 'ئەم نوێکردنەوەیە ئێستا لە لایەن تۆوە زیاد ناکرێت. وۆرکشۆپەکە پێشکەوتن و وێنە و «ئامادەیە» دەنووسێت، کڕیارەکە داوای گۆڕانکاری دەکات.',
  },
  ORDER_UPDATE_TOO_LATE: {
    ar: 'فات وقت هذا التحديث: الطلب سُلِّم أو أُغلق. أكّد الاستلام أو افتح نزاعًا إن كانت هناك مشكلة.',
    en: 'It is too late for this update: the order was delivered or closed. Confirm receipt, or open a dispute if something is wrong.',
    ckb: 'کاتی ئەم نوێکردنەوەیە بەسەرچووە: داواکارییەکە گەیەنراوە یان داخراوە. وەرگرتن پشتڕاست بکەرەوە یان ئەگەر کێشەیەک هەیە ناکۆکییەک بکەرەوە.',
  },
  ORDER_UPDATE_TOO_LONG: {
    ar: 'التحديث أطول من المسموح (1000 حرف). اختصره ثم أعد الإرسال.',
    en: 'The update is longer than allowed (1,000 characters). Shorten it and send again.',
    ckb: 'نوێکردنەوەکە لە ڕێگەپێدراو درێژترە (١٠٠٠ پیت). کورتی بکەرەوە و دووبارە بینێرە.',
  },
  ORDER_UPDATE_FILE_NOT_OWNED: {
    ar: 'هذه الصورة ليست من ملفاتك المرفوعة لهذا الطلب. ارفعها من جهازك ثم أضفها.',
    en: 'That picture is not one of your uploads for this order. Upload it from your device, then add it.',
    ckb: 'ئەم وێنەیە لە بارکراوەکانی تۆ بۆ ئەم داواکارییە نییە. لە ئامێرەکەتەوە باری بکە و پاشان زیادی بکە.',
  },
  // ---- Offers V2 and the workshop profile (0159; docs/COMMUNITY_ECOSYSTEM.md
  // §9.5, Phase 5a). Raised by worker/routes/marketplace.ts (the offer
  // composer: fee, files, drafts, send) and worker/routes/merchantPrinters.ts
  // (the workshop's turnaround and intro). Written Sorani, per D6.
  OFFER_FEE_INVALID: {
    ar: 'رسوم التوصيل يجب أن تكون رقمًا صحيحًا بالدينار، صفرًا أو أكثر.',
    en: 'The delivery fee must be a whole number of dinars, zero or more.',
    ckb: 'کرێی گەیاندن دەبێت ژمارەیەکی تەواو بێت بە دینار، سفر یان زیاتر.',
  },
  // A pickup carries no delivery fee (review 2026-09-30) — the composer's rule, held on the server.
  OFFER_PICKUP_FEE: {
    ar: 'الاستلام من الورشة لا يحمل رسوم توصيل — اجعل الرسوم صفرًا أو اختر طريقة توصيل.',
    en: 'A pickup from the workshop carries no delivery fee — set the fee to zero or choose a delivery method.',
    ckb: 'وەرگرتن لە وۆرکشۆپەکە کرێی گەیاندنی نییە — کرێکە بکە بە سفر یان ڕێگایەکی گەیاندن هەڵبژێرە.',
  },
  OFFER_FILE_LIMIT: {
    ar: 'يمكن إرفاق ستة ملفات على الأكثر بالعرض. احذف ملفًا قبل إضافة آخر.',
    en: 'An offer can carry at most six files. Remove one before adding another.',
    ckb: 'زۆرترین شەش فایل دەکرێت لەگەڵ ئۆفەرەکە بنێردرێت. یەکێک بسڕەوە پێش ئەوەی یەکێکی تر زیاد بکەیت.',
  },
  OFFER_FILE_NOT_OWNED: {
    ar: 'هذا الملف ليس من ملفاتك المرفوعة للعرض. ارفعه من جديد من نموذج العرض.',
    en: 'This file is not one you uploaded for an offer. Upload it again from the offer form.',
    ckb: 'ئەم فایلە لە فایلە بارکراوەکانی تۆ بۆ ئەم ئۆفەرە نییە. لە فۆڕمی ئۆفەرەکەوە دووبارە باری بکە.',
  },
  OFFER_DRAFT_EXISTS: {
    ar: 'لديك مسودة عرض محفوظة على هذا الطلب. افتحها وعدّلها بدل إنشاء مسودة جديدة.',
    en: 'You already have a saved draft offer on this request. Open and edit it instead of starting another.',
    ckb: 'پێشتر ڕەشنووسێکی ئۆفەرت لەسەر ئەم داواکارییە پاشەکەوت کراوە. بیکەرەوە و دەستکاری بکە لە جیاتی دروستکردنی ڕەشنووسێکی نوێ.',
  },
  OFFER_REQUEST_CLOSED: {
    ar: 'لم يعد هذا الطلب يستقبل عروضًا، فبقيت مسودتك محفوظة دون إرسال.',
    en: 'This request no longer takes offers, so your draft was kept but not sent.',
    ckb: 'ئەم داواکارییە چیتر ئۆفەر وەرناگرێت، بۆیە ڕەشنووسەکەت پاشەکەوت کرا بەڵام نەنێردرا.',
  },
  OFFER_NOT_DRAFT: {
    ar: 'هذا العرض مُرسل بالفعل وليس مسودة. عدّله أو اسحبه من قائمة عروضك.',
    en: 'This offer was already sent and is not a draft. Edit or withdraw it from your offers.',
    ckb: 'ئەم ئۆفەرە پێشتر نێردراوە و ڕەشنووس نییە. لە لیستی ئۆفەرەکانتەوە دەستکاری بکە یان بیکشێنەرەوە.',
  },
  PREFS_TURNAROUND_INVALID: {
    ar: 'مدة التنفيذ المعتادة يجب أن تكون بين يوم واحد و٦٠ يومًا.',
    en: 'The usual turnaround must be between 1 and 60 days.',
    ckb: 'ماوەی ئاسایی جێبەجێکردن دەبێت لە نێوان ١ و ٦٠ ڕۆژدا بێت.',
  },
  PREFS_INTRO_TOO_LONG: {
    ar: 'نبذة الورشة طويلة؛ الحد ٣٠٠ حرف.',
    en: 'The workshop intro is too long; the limit is 300 characters.',
    ckb: 'ناساندنی وۆرکشۆپەکە زۆر درێژە؛ سنوورەکە ٣٠٠ پیتە.',
  },
  // ---- Media everywhere in the store page (P5; docs/MERCHANT_PLATFORM_V2.md
  //      storefront §4.7, sentences verbatim). Raised by
  //      worker/routes/storeLayout.ts: a media slot's weight cap, the poster a
  //      hero / background video needs, a library file still in use. The
  //      {size} / {max} / {where} figures arrive as `details` and the builder
  //      (src/components/merchant/storeDesign/refusal.ts) fills them in.
  LAYOUT_MEDIA_TOO_HEAVY: {
    ar: 'الملف {size} يتجاوز حدّ هذا الموضع ({max}). اضغطه أو اختر ملفًا أخف.',
    en: 'The file is {size}, over this slot\'s {max} limit. Compress it or pick a lighter one.',
    ckb: 'فایلەکە {size}ـە و لە سنووری ئەم شوێنە ({max}) زیاترە. بچووکی بکەرەوە یان فایلێکی سووکتر هەڵبژێرە.',
  },
  LAYOUT_POSTER_REQUIRED: {
    ar: 'اختر صورة ملصق للفيديو حتى يظهر شيء قبل التشغيل.',
    en: 'Pick a poster image so something shows before the video plays.',
    ckb: 'وێنەی پۆستەر بۆ ڤیدیۆکە هەڵبژێرە تا پێش لێدان شتێک دەربکەوێت.',
  },
  MEDIA_IN_USE: {
    ar: 'هذا الملف مستخدم في: {where}. أزله من هناك أولًا.',
    en: 'This file is used in: {where}. Remove it there first.',
    ckb: 'ئەم فایلە بەکارهاتووە لە: {where}. سەرەتا لەوێ لایبە.',
  },
  MEDIA_NOT_FOUND: {
    ar: 'هذا الملف لم يعد في مكتبة متجرك.',
    en: 'This file is no longer in your store\'s library.',
    ckb: 'ئەم فایلە چیتر لە کتێبخانەی فرۆشگاکەتدا نییە.',
  },

  // ---- Gifts (0175, docs/GIFTS_QUICK_BUY.md §1) ----------------------------
  // The gift card on «هداياي», the cart's gift line and the checkout. A gift
  // moves «اختر» → «استرداد» → «أضف إلى السلة» → «تم الطلب»; each sentence
  // names the step the customer can take next.
  // The gift code of a review (DECISIONS row 301).
  GIFT_CODE_INVALID: {
    ar: 'هذا الكود غير صحيح. تأكد منه وأعد كتابته.',
    en: 'This code is not valid. Check it and type it again.',
    ckb: 'ئەم کۆدە دروست نییە. دڵنیا بەرەوە و دووبارە بینووسەوە.',
  },
  GIFT_CODE_USED: {
    ar: 'استُخدم هذا الكود من قبل.',
    en: 'This code has already been used.',
    ckb: 'ئەم کۆدە پێشتر بەکارهاتووە.',
  },
  // Row 303 R1: the reviewed printer went back, or its order was cancelled.
  GIFT_CODE_VOID: {
    ar: 'لم يعد هذا الكود يفتح هدية: الطابعة التي قُيّمت لم تعد لدى صاحبها.',
    en: 'This code no longer opens a gift: the reviewed printer is no longer with its owner.',
    ckb: 'ئەم کۆدە چیتر دیاری ناکاتەوە: ئەو چاپکەرەی هەڵسەنگێنرا چیتر لای خاوەنەکەی نییە.',
  },
  GIFT_CODE_NONE: {
    ar: 'لا كود لهذه المراجعة.',
    en: 'This review holds no code.',
    ckb: 'ئەم هەڵسەنگاندنە هیچ کۆدێکی نییە.',
  },
  GIFT_LEVEL_EMPTY: {
    ar: 'كل المستويات التي تفتحها هذه الدرجة فارغة. أضف هدية إلى أحدها أو فعّله أولًا.',
    en: 'Every gift level this score opens is empty. Add a gift to one of them, or switch it on, first.',
    ckb: 'هەموو ئەو ئاستانەی ئەم نمرەیە دەیانکاتەوە بەتاڵن. سەرەتا دیارییەک بۆ یەکێکیان زیاد بکە یان چالاکی بکە.',
  },
  GIFT_NOT_FOUND: {
    ar: 'لم نجد هذه الهدية في حسابك.',
    en: 'We could not find this gift on your account.',
    ckb: 'ئەم دیارییە لە هەژمارەکەتدا نەدۆزرایەوە.',
  },
  GIFT_STATE: {
    ar: 'تغيّرت حالة هذه الهدية. حدّث الصفحة لترى حالتها الآن.',
    en: 'This gift has changed. Refresh the page to see where it stands now.',
    ckb: 'دۆخی ئەم دیارییە گۆڕاوە. پەڕەکە نوێ بکەرەوە بۆ بینینی دۆخی ئێستای.',
  },
  GIFT_CHOICE_REQUIRED: {
    ar: 'اختر هديتك أولًا، ثم استردها.',
    en: 'Choose your gift first, then redeem it.',
    ckb: 'سەرەتا دیارییەکەت هەڵبژێرە، پاشان وەریبگرەوە.',
  },
  GIFT_ITEM_UNAVAILABLE: {
    ar: 'هذه الهدية غير متاحة الآن. اختر هدية أخرى من القائمة.',
    en: 'This gift is not available right now. Pick another one from the list.',
    ckb: 'ئەم دیارییە ئێستا بەردەست نییە. دیارییەکی تر لە لیستەکە هەڵبژێرە.',
  },
  GIFT_NOT_REDEEMED: {
    ar: 'استرد الهدية أولًا، ثم أضفها إلى السلة.',
    en: 'Redeem the gift first, then add it to your cart.',
    ckb: 'سەرەتا دیارییەکە وەربگرەوە، پاشان زیادی بکە بۆ سەبەتەکە.',
  },
  GIFT_ALREADY_ORDERED: {
    ar: 'طُلبت هذه الهدية بالفعل ولا يمكن طلبها مرة أخرى.',
    en: 'This gift has already been ordered and cannot be ordered again.',
    ckb: 'ئەم دیارییە پێشتر داواکراوە و ناتوانرێت دووبارە داوا بکرێتەوە.',
  },
  GIFT_NOT_AVAILABLE: {
    ar: 'هذه الهدية لم تعد متاحة. تواصل مع الدعم إن كان ذلك خطأ.',
    en: 'This gift is no longer available. Contact support if this is a mistake.',
    ckb: 'ئەم دیارییە ئیتر بەردەست نییە. ئەگەر هەڵەیە پەیوەندی بە پشتگیرییەوە بکە.',
  },
  GIFT_NOT_ORDERABLE: {
    ar: 'لا يمكن طلب الهدية الآن. حدّث صفحة الهدايا ثم حاول مرة أخرى.',
    en: 'The gift cannot be ordered right now. Refresh your gifts page and try again.',
    ckb: 'ئێستا ناتوانرێت دیارییەکە داوا بکرێت. پەڕەی دیارییەکان نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  GIFT_LINE_LOCKED: {
    ar: 'سطر الهدية ثابت: لا يمكن تغيير كميته أو خياراته. يمكنك حذفه فقط.',
    en: 'A gift line is fixed: its quantity and options cannot change. You can only remove it.',
    ckb: 'هێڵی دیاری جێگیرە: بڕ و هەڵبژاردنەکانی ناگۆڕدرێن. تەنها دەتوانیت لایببەیت.',
  },
  GIFT_SALE_TYPE_UNAVAILABLE: {
    ar: 'نوع البيع المحدد لهذه الهدية غير متاح حاليًا. تواصل مع الدعم.',
    en: 'The sale type set for this gift is not available right now. Contact support.',
    ckb: 'جۆری فرۆشتنی دیاریکراو بۆ ئەم دیارییە ئێستا بەردەست نییە. پەیوەندی بە پشتگیرییەوە بکە.',
  },
  // ---- the deception layer (DECISIONS row 206) ----------------------------
  // worker/lib/deception/strings.ts sends the same three sentences; the block
  // never says why, for how long, or what kind of block it is.
  ACCESS_BLOCKED: {
    ar: 'تم رصد نشاط مشبوه وحظر هذا الوصول. إن كنت ترى أن هذا خطأ، تواصل معنا واذكر الرقم المرجعي.',
    en: 'Suspicious activity was detected and this access has been blocked. If you believe this is a mistake, contact us and quote the reference.',
    ckb: 'چالاکییەکی گوماناوی دەستنیشان کرا و ئەم دەستگەیشتنە قەدەغە کرا. ئەگەر پێت وایە ئەمە هەڵەیە، پەیوەندیمان پێوە بکە و ژمارەی ئاماژەکە بنێرە.',
  },
  // ---- the product form's «تخفيض السعر» and the special-offers tab (docs/ux/PRODUCT-DISCOUNT.md §5.8):
  // the dollar sale price, the lost update and the two warnings, from the door's own contract ----
  ...OFFER_DISCOUNT_REFUSALS,
  ...OFFER_DISCOUNT_WARNINGS,
  // ---- the sale's occasion (DECISIONS row 294, migration 0224): the same contract, the same sentences ----
  ...OFFER_OCCASION_REFUSALS,
  // ---- the pricing programme's refusal contract (S1, master plan §6.1) -----
  ...COST_REFUSALS,
  // ---- «ملف بيانات المنتج», the product data file's round trip (2026-10-10) --
  ...DATA_FILE_REFUSALS,
  // ---- «ناقص» and «إخفاء المنتجات الناقصة عن الزبائن» (2026-10-10, 0184) ----
  ...COMPLETENESS_REFUSALS,
  // ---- who may move money in the services (owner decision 3, row 223) -----
  // worker/lib/moneyAuthority.ts: an assistant moves no money; a financial
  // admin up to what the server computed; the owner above it, with a reason.
  ...MONEY_AUTHORITY_REFUSALS,
  // ---- Serials at order preparation (0178; owner brief 2026-10-07) ---------
  // Admin screens: the order's «Scan Serial» slots, the camera sheet, the
  // §19 gate and the serial page. The Arabic is the brief's own (§31, §19);
  // worker/lib/serialAssignments.ts sends the code. OWNER_ONLY and
  // IDEMPOTENCY_MISMATCH are the programme contract's codes (COST_REFUSALS,
  // spread above): the serial doors raise them and the client renders the
  // contract's three sentences, so they are not redefined here.
  SERIAL_LINKED: {
    ar: 'تم ربط الرقم التسلسلي بالطلب.',
    en: 'Serial number linked to the order.',
    ckb: 'ژمارە زنجیرەییەکە بە داواکارییەکەوە بەسترا.',
  },
  SERIAL_EXISTING_LINKED: {
    ar: 'الرقم موجود مسبقاً وتم ربطه بهذا الطلب.',
    en: 'This serial was already on record and is now linked to this order.',
    ckb: 'ژمارەکە پێشتر تۆمارکرابوو و ئێستا بەم داواکارییەوە بەسترا.',
  },
  SERIAL_IN_USE: {
    ar: 'هذا الرقم التسلسلي مرتبط بطلب آخر.',
    en: 'This serial number is linked to another order.',
    ckb: 'ئەم ژمارە زنجیرەییە بە داواکارییەکی ترەوە بەستراوە.',
  },
  SERIAL_DELIVERED: {
    ar: 'هذا الجهاز تم تسليمه مسبقاً.',
    en: 'This device has already been delivered.',
    ckb: 'ئەم ئامێرە پێشتر گەیەنراوە.',
  },
  SERIAL_PRODUCT_MISMATCH: {
    ar: 'الرقم التسلسلي لا يطابق هذا المنتج.',
    en: 'This serial number does not match this product.',
    ckb: 'ژمارە زنجیرەییەکە لەگەڵ ئەم بەرهەمە ناگونجێت.',
  },
  // «الفحص قبل الشحن» (migration 0234): the order cannot go to the courier before the inspection task is done.
  INSPECTION_NOT_DONE: {
    ar: 'فحص الطابعة قبل الشحن لم يُكمَل بعد — أكمله من «مهام الخدمات» في تفاصيل الطلب ثم أعد المحاولة.',
    en: 'The pre-dispatch inspection is not done yet — complete it under «Service tasks» in the order details, then try again.',
    ckb: 'پشکنینی پرینتەر پێش ناردن هێشتا تەواو نەکراوە — لە «ئەرکەکانی خزمەتگوزاری» لە وردەکاریی داواکارییەکەدا تەواوی بکە و دووبارە هەوڵ بدەرەوە.',
  },
  // «مهام الخدمات» on the admin order window (0234; DECISIONS row 364): closing a packing / inspection / Academy task.
  ORDER_SERVICE_TASK_CLOSED: {
    ar: 'هذه المهمة أُغلقت من قبل أو تغيّر الطلب أثناء عملك — أعد فتح الطلب لترى حالتها الآن.',
    en: 'This task was already closed, or the order changed while you were working — reopen the order to see where it stands.',
    ckb: 'ئەم ئەرکە پێشتر داخراوە، یان داواکارییەکە لە کاتی کارکردنتدا گۆڕاوە — داواکارییەکە دووبارە بکەرەوە تا دۆخی ئێستای ببینیت.',
  },
  ORDER_SERVICE_TASK_ORDER_ENDED: {
    ar: 'الطلب أُلغي أو أُرجع، فلم تعد مهام خدماته تُنفَّذ.',
    en: 'This order was cancelled or returned, so its service tasks are no longer carried out.',
    ckb: 'ئەم داواکارییە هەڵوەشێنراوەتەوە یان گەڕێنراوەتەوە، بۆیە ئەرکەکانی خزمەتگوزارییەکەی چیتر جێبەجێ ناکرێن.',
  },
  ORDER_SERVICE_TASK_NOTE_REQUIRED: {
    ar: 'اكتب ملاحظة قبل الإغلاق: للفحص ماذا فُحص وماذا وُجد، وللدورة التعليمية الموعد المتفق عليه.',
    en: 'Write a note before closing: for the inspection, what was checked and found; for the training session, the agreed time.',
    ckb: 'پێش داخستن تێبینییەک بنووسە: بۆ پشکنین چی پشکنرا و چی دۆزرایەوە، بۆ خولی فێرکاری کاتی ڕێککەوتوو.',
  },
  SERIALS_REQUIRED: {
    ar: 'تبقى أرقام تسلسلية غير مرتبطة لهذا الطلب.',
    en: 'Some units of this order still have no serial number linked.',
    ckb: 'هێشتا ژمارەی زنجیرەیی بە هەندێک یەکەی ئەم داواکارییەوە نەبەستراون.',
  },
  SERIAL_OPTION_MISMATCH: {
    ar: 'الرقم التسلسلي لا يطابق الخيار المطلوب من هذا المنتج.',
    en: 'This serial belongs to a different option of this product.',
    ckb: 'ئەم ژمارە زنجیرەییە هی جۆرێکی تری ئەم بەرهەمەیە.',
  },
  SERIAL_MODEL_MISMATCH: {
    ar: 'الرقم التسلسلي يعود لطراز آخر غير هذا المنتج.',
    en: 'This serial belongs to a different model than this product.',
    ckb: 'ئەم ژمارە زنجیرەییە هی مۆدێلێکی ترە، نەک ئەم بەرهەمە.',
  },
  SERIAL_BATCH_MISMATCH: {
    ar: 'هذا الجهاز من دفعة غير الدفعة المصروفة لهذا الطلب — خذ القطعة من الدفعة المحددة.',
    en: 'This device is from a different batch than the one issued to this order — take the unit from the batch shown.',
    ckb: 'ئەم ئامێرە لە وەجبەیەکی ترە، نەک ئەو وەجبەیەی بۆ ئەم داواکارییە دەرکراوە — یەکەکە لە وەجبە دیاریکراوەکە هەڵبگرە.',
  },
  SERIAL_IN_USE_THIS_ORDER: {
    ar: 'هذا الرقم مربوط بوحدة أخرى في الطلب نفسه.',
    en: 'This serial is already on another unit of this order.',
    ckb: 'ئەم ژمارەیە پێشتر بە یەکەیەکی تری هەمان داواکارییەوە بەستراوە.',
  },
  UNIT_ALREADY_LINKED: {
    ar: 'هذه الوحدة مربوطة برقم آخر — استخدم «تغيير».',
    en: 'This unit already has a serial — use Change.',
    ckb: 'ئەم یەکەیە پێشتر ژمارەیەکی پێوە بەستراوە — «گۆڕین» بەکاربهێنە.',
  },
  ORDER_NOT_PREPARABLE: {
    ar: 'لا يمكن ربط الأرقام التسلسلية في هذه المرحلة من الطلب.',
    en: "Serials can't be linked at this stage of the order.",
    ckb: 'لەم قۆناغەی داواکارییەکەدا ناتوانرێت ژمارەی زنجیرەیی ببەسترێت.',
  },
  UNIT_NOT_OPEN: {
    ar: 'ضمان هذه الوحدة مغلق (أُعيد الجهاز أو أُلغي الطلب أو استُبدل) — لا يُربط بها رقم تسلسلي.',
    en: 'This unit’s warranty is closed (the device came back, the order was cancelled or it was replaced) — no serial can be linked to it.',
    ckb: 'گەرەنتیی ئەم یەکەیە داخراوە (ئامێرەکە گەڕێندرایەوە، داواکارییەکە هەڵوەشێندرایەوە یان گۆڕدرا) — هیچ ژمارەیەکی زنجیرەیی پێیەوە نابەسترێت.',
  },
  SERIAL_NOT_REQUIRED: {
    ar: 'هذا المنتج لا يحتاج رقمًا تسلسليًا.',
    en: "This product doesn't need a serial number.",
    ckb: 'ئەم بەرهەمە پێویستی بە ژمارەی زنجیرەیی نییە.',
  },
  SERIAL_INVALID: {
    ar: 'هذا ليس رقمًا تسلسليًا صالحًا — امسح «Product SN» أو اكتبه كما هو مطبوع.',
    en: "That isn't a valid serial number — scan the Product SN or type it as printed.",
    ckb: 'ئەمە ژمارەیەکی زنجیرەیی دروست نییە — «Product SN» سکان بکە یان وەک چاپکراوە بینووسە.',
  },
  SERIAL_NOT_AVAILABLE: {
    ar: 'هذا الجهاز غير متاح للبيع (ملغى أو في الحجر أو مستبدل).',
    en: "This device isn't available for sale (voided, quarantined or replaced).",
    ckb: 'ئەم ئامێرە بۆ فرۆشتن بەردەست نییە (هەڵوەشێنراوە، لە کەرەنتینەدایە یان گۆڕدراوەتەوە).',
  },
  SERIAL_UNLINKED: {
    ar: 'أُزيل الرقم التسلسلي من الوحدة.',
    en: 'Serial removed from the unit.',
    ckb: 'ژمارە زنجیرەییەکە لە یەکەکە لابرا.',
  },
  SERIAL_ALREADY_ACTIVATED: {
    ar: 'سُلّم هذا الجهاز وبدأ ضمانه — الطريق الآن مرتجع أو استثناء المالك.',
    en: 'This device was delivered and its warranty has started — use a return or an owner override.',
    ckb: 'ئەم ئامێرە گەیەنراوە و گەرەنتییەکەی دەستی پێکردووە — گەڕاندنەوە یان ڕێگەپێدانی خاوەن بەکاربهێنە.',
  },
  SERIAL_ASSIGNMENT_NOT_FOUND: {
    ar: 'لم يُعثر على هذا الربط في الطلب.',
    en: 'This serial link was not found on the order.',
    ckb: 'ئەم بەستنەوەیە لە داواکارییەکەدا نەدۆزرایەوە.',
  },
  SERIAL_LINK_RELEASED: {
    ar: 'أُزيل هذا الربط بعد المسح — امسح الرقم مجددًا.',
    en: 'This link was removed after the scan — scan the serial again.',
    ckb: 'ئەم بەستنەوەیە دوای سکانەکە لابرا — ژمارەکە دووبارە سکان بکە.',
  },
  OVERRIDE_REASON_REQUIRED: {
    ar: 'اكتب سبب الاستثناء (5 أحرف على الأقل).',
    en: 'Write the reason for the override (at least 5 characters).',
    ckb: 'هۆکاری ئەم ڕێگەپێدانە بنووسە (لانیکەم ٥ پیت).',
  },
  OVERRIDE_UNAVAILABLE: {
    ar: 'هذا الاستثناء غير متاح لهذه الحالة.',
    en: "This override isn't available in this case.",
    ckb: 'ئەم ڕێگەپێدانە بۆ ئەم حاڵەتە بەردەست نییە.',
  },
  SERIAL_RACE: {
    ar: 'تغيّر الطلب أثناء المسح — أعد المحاولة.',
    en: 'The order changed while scanning — try again.',
    ckb: 'داواکارییەکە لە کاتی سکانکردندا گۆڕا — دووبارە هەوڵ بدەوە.',
  },
  SERIALS_NOT_INSTALLED: {
    ar: 'ميزة ربط الأرقام التسلسلية لم تُفعّل على قاعدة البيانات بعد.',
    en: "Serial linking isn't installed on the database yet.",
    ckb: 'تایبەتمەندی بەستنی ژمارەی زنجیرەیی هێشتا لەسەر بنکەدراوەکە دانەمەزراوە.',
  },
  // The serial page could not read this serial's story (a transient read
  // failure). Refused rather than answered without it: the story is what
  // decides the masking, and the page never falls back to the whole serial.
  SERIAL_STORY_UNAVAILABLE: {
    ar: 'تعذّرت قراءة سجل هذا الرقم التسلسلي الآن — أعد المحاولة بعد قليل.',
    en: "This serial's record could not be read right now — try again shortly.",
    ckb: 'تۆماری ئەم ژمارە زنجیرەییە ئێستا نەخوێندرایەوە — کەمێکی تر دووبارە هەوڵ بدەوە.',
  },
  WARRANTY_CLOSED: {
    ar: 'أُغلق ضمان هذه الوحدة (مرتجع) — لا يُصدر لها وصل.',
    en: "This unit's warranty was closed (returned) — no receipt can be issued.",
    ckb: 'گەرەنتی ئەم یەکەیە داخراوە (گەڕێنراوەتەوە) — پسووڵەی بۆ دەرناکرێت.',
  },
  // Phase 8 (DECISIONS row 364): the warranty desk reads what the customer bought with the printer.
  NO_WARRANTY_BOUGHT: {
    ar: 'اشترى الزبون هذه الطابعة بدون ضمان، فلا يصدر لها وصل ضمان. إن أراد المالك منحها ضماناً فليعدّل ضمان الجهاز أولاً (منحة من المالك مع سبب)، ثم يُصدر الوصل.',
    en: 'The customer bought this printer with no warranty, so no warranty receipt is issued for it. If the owner wants to grant one, change the device’s warranty first (an owner’s goodwill grant with a reason), then issue the receipt.',
    ckb: 'کڕیار ئەم چاپکەرەی بەبێ گەرەنتی کڕیوە، بۆیە پسووڵەی گەرەنتی بۆ دەرناچێت. ئەگەر خاوەن بیەوێت گەرەنتی پێ ببەخشێت، با سەرەتا گەرەنتی ئامێرەکە بگۆڕێت (بەخشینی خاوەن لەگەڵ هۆکار)، پاشان پسووڵەکە دەربکرێت.',
  },
  RECEIPT_FOLLOWS_DEVICE: {
    ar: 'ضمان هذه الطابعة هو ما اشتراه الزبون مع خدماتها؛ الوصل يطبع سجل الجهاز كما هو، ولا تُكتب له مدة أو تواريخ أخرى. لتغيير المدة يعدّل المالك ضمان الجهاز.',
    en: 'This printer’s warranty is what the customer bought with its services; the receipt prints the device record as it is and takes no other months or dates. To change the length, the owner changes the device’s warranty.',
    ckb: 'گەرەنتی ئەم چاپکەرە ئەوەیە کە کڕیار لەگەڵ خزمەتگوزارییەکانیدا کڕیویەتی؛ پسووڵەکە تۆماری ئامێرەکە وەک خۆی چاپ دەکات و ماوە یان بەرواری تر وەرناگرێت. بۆ گۆڕینی ماوەکە، خاوەن گەرەنتی ئامێرەکە دەگۆڕێت.',
  },
  SERVICES_WARRANTY_NO_EXTENSION: {
    ar: 'ضمان هذه الطابعة مدة كاملة اشتراها الزبون مع خدماتها، ولا يُضاف فوقها تمديد. المالك وحده يغيّرها منحةً، بالمدة الكاملة الجديدة مع السبب.',
    en: 'This printer’s warranty is one total the customer bought with its services; no extension is stacked on it. Only the owner changes it, as goodwill, with the new total and a reason.',
    ckb: 'گەرەنتی ئەم چاپکەرە یەک ماوەی تەواوە کە کڕیار لەگەڵ خزمەتگوزارییەکانیدا کڕیویەتی، و هیچ درێژکردنەوەیەکی ناخرێتە سەر. تەنها خاوەن وەک بەخشین دەیگۆڕێت، بە ماوە تەواوە نوێیەکە لەگەڵ هۆکار.',
  },
  SERVICES_WARRANTY_BELOW_SOLD: {
    ar: 'لا يُقصَّر الضمان عمّا اشتراه الزبون مع الطابعة.',
    en: 'The warranty cannot go below what the customer bought with the printer.',
    ckb: 'گەرەنتی لەوەی کڕیار لەگەڵ چاپکەرەکە کڕیویەتی کەمتر ناکرێتەوە.',
  },
  CARRIED_END: {
    ar: 'هذه وحدة بديلة تحمل تاريخ نهاية ضمان الجهاز الأصلي، فمدتها لا تُعدَّل هنا — عدّل ضمان الوحدة الأصلية.',
    en: 'This is a replacement unit carrying the original device’s warranty end date, so its months are not changed here — change the original unit’s warranty instead.',
    ckb: 'ئەمە یەکەیەکی جێگرەوەیە کە بەرواری کۆتایی گەرەنتی ئامێرە ڕەسەنەکەی هەڵگرتووە، بۆیە ماوەکەی لێرە ناگۆڕدرێت — گەرەنتی یەکە ڕەسەنەکە بگۆڕە.',
  },
  CONFIRM_SHORTER_REQUIRED: {
    ar: 'هذا التغيير يُنهي التغطية قبل تاريخها الحالي، وقد يكون الزبون أُبلغ بالتاريخ القديم. أكّد أنك تقصد التقصير ثم احفظ من جديد.',
    en: 'This change ends the cover earlier than it ends today, and the customer may already have been told the old date. Confirm that you mean to shorten it, then save again.',
    ckb: 'ئەم گۆڕانکارییە داپۆشینەکە پێش بەرواری ئێستای کۆتایی پێدەهێنێت، و لەوانەیە کڕیار بەرواری کۆنی پێ وترابێت. پشتڕاستی بکەرەوە کە مەبەستت کورتکردنەوەیە، پاشان دووبارە پاشەکەوتی بکە.',
  },
  CLAIM_MISUSE_CARE_ACTIVE: {
    ar: 'على هذا الجهاز ليفو كير سارية، وسوء الاستخدام هو ما تغطيه ليفو كير: اعرض على الزبون خصم ليفو كير من «ليفو كير والتكاليف» بدل الرفض. إن كان الرفض مقصوداً فأكّده، وسيُلغى عرض ليفو كير وعروض القطع غير المستخدمة.',
    en: 'Levo Care is in force on this device, and misuse is what Levo Care covers: offer the customer the Levo Care discount from «Levo Care and costs» instead of rejecting. If the rejection is intended, confirm it — the Levo Care quote and any unused part offers will be cancelled.',
    ckb: 'لیڤۆ کێر لەسەر ئەم ئامێرە کارایە، و خراپ بەکارهێنان ئەوەیە کە لیڤۆ کێر دەیگرێتەوە: لەبری ڕەتکردنەوە، لە «لیڤۆ کێر و تێچووەکان»ەوە داشکاندنی لیڤۆ کێر پێشکەشی کڕیار بکە. ئەگەر ڕەتکردنەوەکە مەبەستە، پشتڕاستی بکەرەوە — پێشنیاری لیڤۆ کێر و پێشنیارە بەکارنەهاتووەکانی پارچە هەڵدەوەشێنرێنەوە.',
  },
  REPLACE_CARE_ONLY: {
    ar: 'هذا الجهاز خارج الضمان وعليه ليفو كير فقط: ليفو كير خصم على القطع وليس استبدالاً مجانياً. إن قرّر المالك الاستبدال رغم ذلك فليؤكّده صراحةً مع السبب.',
    en: 'This device is out of warranty and held by Levo Care only: Levo Care is a discount on parts, not a free replacement. If the owner still decides to replace it, confirm it explicitly with the reason.',
    ckb: 'ئەم ئامێرە لە دەرەوەی گەرەنتییە و تەنها لیڤۆ کێری لەسەرە: لیڤۆ کێر داشکاندنە لەسەر پارچەکان، نەک گۆڕینی بەخۆڕایی. ئەگەر خاوەن هێشتا بڕیاری گۆڕین بدات، با بە ڕوونی لەگەڵ هۆکار پشتڕاستی بکاتەوە.',
  },
  // «No warranty = no free return» (owner, 2026-11-20; DECISIONS row 365; returns policy 4.3).
  NO_WARRANTY_NO_FREE_RETURN: {
    ar: 'بيعت هذه الطابعة بلا ضمان، ولذلك لا يشملها الإرجاع المجاني. تواصل مع الدعم إن وصلتك تالفة. حقوقك القانونية كمستهلك تبقى قائمة.',
    en: 'This printer was sold without a warranty, so the free return does not cover it. Contact support if it arrived damaged. Your statutory consumer rights still apply.',
    ckb: 'ئەم پرینتەرە بەبێ گەرەنتی فرۆشراوە، بۆیە گەڕاندنەوەی بەخۆڕایی نایگرێتەوە. ئەگەر بە زیانلێکەوتوویی گەیشتە دەستت، پەیوەندی بە پشتگیرییەوە بکە. مافە یاساییەکانت وەک بەکاربەر هەر دەمێننەوە.',
  },
  RETURN_EXCEPTION_NOT_NEEDED: {
    ar: 'هذا السطر لا يحتاج استثناءً: يستطيع الزبون طلب الإرجاع من صفحة طلبه وفق المدة والأسباب المعتادة.',
    en: 'This line needs no exception: the customer can request the return from their order page under the usual window and reasons.',
    ckb: 'ئەم دێڕە پێویستی بە ئاوارتە نییە: کڕیار دەتوانێت لە پەڕەی داواکارییەکەیەوە بەپێی ماوە و هۆکارە ئاساییەکان داوای گەڕاندنەوە بکات.',
  },
  RETURN_EXCEPTION_REASON_REQUIRED: {
    ar: 'اكتب سبب الاستثناء (خمسة أحرف على الأقل) — يُحفظ في السجل.',
    en: 'Write the reason for the exception (at least five characters) — it is kept in the record.',
    ckb: 'هۆکاری ئاوارتەکە بنووسە (لانیکەم پێنج پیت) — لە تۆمارەکەدا هەڵدەگیرێت.',
  },
  RETURN_SERIAL_MISMATCH: {
    ar: 'هذا الرقم التسلسلي ليس جهازًا من هذا البند لدى هذا الزبون.',
    en: "This serial isn't a device of this line for this customer.",
    ckb: 'ئەم ژمارە زنجیرەییە ئامێرێکی ئەم بەندەی ئەم کڕیارە نییە.',
  },
  RETURN_UNIT_MISMATCH: {
    ar: 'هذه الوحدة ليست وحدة مفتوحة من هذا البند.',
    en: "This unit isn't an open unit of this line.",
    ckb: 'ئەم یەکەیە یەکەیەکی کراوەی ئەم بەندە نییە.',
  },
  ITEM_NOT_IN_ORDER: {
    ar: 'هذا المنتج ليس ضمن هذا الطلب.',
    en: 'This item is not part of this order.',
    ckb: 'ئەم بەرهەمە بەشێک نییە لەم داواکارییە.',
  },
  // Owner decision 1 (2026-10-09; DECISIONS row 192): adding, changing or
  // removing a serial follows the «الاستلام» operations permission
  // (`requireSerialWrite`, worker/lib/operations.ts). Its own code, so the
  // camera sheet, the inventory panel, «أجهزة الطلبات» and the order's warranty
  // section say why — a retry cannot help — in the admin's language. The
  // permission's name is the one the permissions panel shows.
  SERIAL_WRITE_NOT_ALLOWED: {
    ar: 'إضافة الأرقام التسلسلية وتغييرها وإزالتها تحتاج صلاحية «الاستلام»، وهي موقوفة لحسابك — اطلبها من المالك.',
    en: 'Adding, changing or removing a serial number needs the “Receiving” permission, which is turned off for your account — ask the owner.',
    ckb: 'زیادکردن، گۆڕین یان لابردنی ژمارەی زنجیرەیی پێویستی بە دەسەڵاتی «وەرگرتن» هەیە، کە بۆ هەژمارەکەت ڕاگیراوە — لە خاوەنی فرۆشگا داوای بکە.',
  },
  // ---- Trade-in keeps the original warranty (owner decision 3, 2026-10-09) --
  DEVICE_NOT_WITH_CUSTOMER: {
    ar: 'هذا الجهاز عاد إلى Levonis (باسترجاع أو استبدال)، فلا يمكن ربطه بهذا الحساب أو المطالبة عليه منه.',
    en: 'This device came back to Levonis (a return or a trade-in), so it cannot be linked to this account or claimed from it.',
    ckb: 'ئەم ئامێرە گەڕاوەتەوە بۆ Levonis (بە گەڕاندنەوە یان گۆڕینەوە)، بۆیە ناتوانرێت بەم هەژمارەوە ببەسترێتەوە یان لێیەوە داوای لەسەر بکرێت.',
  },
  WARRANTY_RESTART_RETIRED: {
    ar: 'لا يُعاد بدء الضمان أبدًا: يبقى الضمان الأصلي مع الرقم التسلسلي من تاريخ أول تسليم (قرار المالك).',
    en: 'A warranty is never restarted: the original warranty stays with the serial from the first delivery date (owner decision).',
    ckb: 'گەرەنتی هەرگیز لە سەرەتاوە دەست پێناکاتەوە: گەرەنتییە ڕەسەنەکە لەگەڵ ژمارە زنجیرەییەکە لە ڕێکەوتی یەکەم گەیاندنەوە دەمێنێتەوە (بڕیاری خاوەن).',
  },
  // ---- Serial formats by brand and product (owner decision 2, 2026-10-09) --
  // A rule in `enforce` refuses a serial its format does not match (every
  // other mismatch is a warning); the owner's «صيغ الأرقام التسلسلية» screen
  // answers the rest. `{field}` arrives in `details.field` and the screen
  // names it in the reader's language.
  SERIAL_FORMAT_MISMATCH: {
    ar: 'الرقم التسلسلي لا يطابق صيغة الأرقام التي ضبطها المالك لهذه العلامة التجارية.',
    en: 'This serial does not match the serial format the owner set for this brand.',
    ckb: 'ئەم ژمارە زنجیرەییە لەگەڵ ئەو شێوازەی خاوەن بۆ ئەم براندە دایناوە ناگونجێت.',
  },
  SERIAL_RULE_INVALID: {
    ar: 'قاعدة الصيغة غير صالحة: {field}.',
    en: 'The format rule is not valid: {field}.',
    ckb: 'یاسای شێوازەکە دروست نییە: {field}.',
  },
  SERIAL_RULE_CHANGED: {
    ar: 'غيّر أحدٌ هذه القاعدة قبلك؛ أُعيد تحميلها، فراجعها واحفظ مرة أخرى.',
    en: 'Someone changed this rule before you; it has been reloaded — review it and save again.',
    ckb: 'کەسێک پێش تۆ ئەم یاسایەی گۆڕی؛ دووبارە بارکرایەوە — پێیدا بچۆرەوە و دووبارە پاشەکەوتی بکە.',
  },
  SERIAL_RULE_EXISTS: {
    ar: 'لهذه العلامة التجارية أو لهذا المنتج قاعدة صيغة فعّالة — عدّلها بدل إنشاء قاعدة ثانية.',
    en: 'This brand or product already has an active format rule — edit it instead of creating a second one.',
    ckb: 'ئەم براندە یان ئەم بەرهەمە پێشتر یاسایەکی شێوازی چالاکی هەیە — لە جیاتی دروستکردنی یاسایەکی دووەم، ئەو یاسایە دەستکاری بکە.',
  },
  SERIAL_RULE_NOT_FOUND: {
    ar: 'لم يُعثر على قاعدة الصيغة هذه.',
    en: 'This format rule was not found.',
    ckb: 'ئەم یاسای شێوازە نەدۆزرایەوە.',
  },
  SERIAL_RULE_TARGET_UNKNOWN: {
    ar: 'العلامة التجارية أو المنتج المحدد غير موجود.',
    en: 'The chosen brand or product does not exist.',
    ckb: 'براند یان بەرهەمی هەڵبژێردراو بوونی نییە.',
  },
  SERIAL_RULES_NOT_INSTALLED: {
    ar: 'قواعد صيغ الأرقام التسلسلية لم تُفعّل على قاعدة البيانات بعد.',
    en: 'Serial format rules are not enabled on the database yet.',
    ckb: 'یاساکانی شێوازی ژمارەی زنجیرەیی هێشتا لەسەر بنکەدراوەکە چالاک نەکراون.',
  },
};

export type Lang = 'ar' | 'en' | 'ckb';

/**
 * The customer's sentence for a refusal code, or the server's own message when
 * the code is one this table does not own (every reused code — `OUT_OF_STOCK`,
 * `CART_SHIPPING_CONFLICT`, … — already has a sentence elsewhere). Never the
 * bare identifier: that is the failure this table exists to prevent.
 */
export function refusalText(code: string | null | undefined, lang: Lang, fallback = ''): string {
  if (!code) return fallback;
  const entry = REFUSAL_STRINGS[code];
  if (!entry) return fallback;
  return entry[lang] || entry.en;
}

/**
 * THE SAME ANSWER, FOR ANY DOOR THAT CATCHES AN `ApiError`.
 *
 * `refusalText` was wired to exactly one call site, so every other customer
 * door rendered the server's raw sentence: an Arabic or Sorani customer at the
 * last screen before payment read English prose wrapped around an Arabic
 * product name, with the machine code in parentheses. This is the helper each
 * of those doors calls instead — the checkout, the cancel sheet, the returns
 * and price-protection screens, and the bundle page's add-to-cart.
 *
 * It duck-types the error rather than importing `ApiError`, so this module
 * stays dependency-free and cannot introduce an import cycle with `api.ts`.
 */
/** «{field}» with no name the screen can give: the refusal still reads as a sentence. */
const FIELD_GENERIC: Record<Lang, string> = {
  ar: 'قيمة غير صالحة في أحد الحقول.',
  en: 'One of the fields holds an invalid value.',
  ckb: 'یەکێک لە خانەکان بەهایەکی نادروستی تێدایە.',
};

export function apiRefusal(err: unknown, lang: Lang, fallback = ''): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = e && typeof e.code === 'string' ? e.code : '';
  const message = e && typeof e.message === 'string' && e.message ? e.message : fallback;
  const counted = stockRefusal(err, lang);
  if (counted) return counted;
  // P1-05 review 4: the part can be made as asked; the substitute is what this workshop cannot make.
  const text = code === 'OFFER_PART_NOT_ELIGIBLE' && (err as { details?: { substitute?: unknown } } | null)?.details?.substitute === true
    ? SUBSTITUTE_NOT_ELIGIBLE[lang]
    : refusalText(code, lang, message || fallback);
  // A sentence written for a named field never reaches a screen with «{field}» in it (the FX panel
  // answers PRICING_INPUT_INVALID {field:'rate'} through here): the sentence without a name instead.
  if (text.includes('{field}')) return FIELD_GENERIC[lang];
  // P1-05: a refusal about ONE part names it first — «القطعة 2: …».
  const position = (err as { details?: { position?: unknown } } | null)?.details?.position;
  if (PART_CODES.has(code) && typeof position === 'number' && Number.isInteger(position) && position >= 0) {
    return `${PART_PREFIX[lang].replace('{n}', String(position + 1))} ${text}`;
  }
  return text;
}

/**
 * OFFER_PART_NOT_ELIGIBLE with `details.substitute` (P1-05 review 4): the part
 * could be made as asked, so «remove it from the offer» is the wrong advice —
 * on a one-part job there is nothing to untick. The remedy is the substitute.
 */
const SUBSTITUTE_NOT_ELIGIBLE: Record<Lang, string> = {
  ar: 'طابعات ورشتك لا تصنع البديل المقترح لهذه القطعة — اختر مادة تشغّلها طابعاتك أو أزل البديل.',
  en: 'Your printers cannot make the substitute proposed for this part — choose a material your printers run, or remove the substitute.',
  ckb: 'پرینتەرەکانی وۆرکشۆپەکەت ناتوانن ئەو جێگرەوەیە دروست بکەن کە بۆ ئەم پارچەیە پێشنیارت کردووە — ماددەیەک هەڵبژێرە کە پرینتەرەکانت کاری پێ دەکەن، یان جێگرەوەکە لاببە.',
};

/** The refusals that arrive with `{part_id, position}` (P1-05). */
const PART_CODES = new Set(['PART_PROCESS_MIXED', 'PART_RESIN_MULTI_MATERIAL', 'PART_MATERIAL_UNKNOWN', 'OFFER_PART_NOT_ELIGIBLE']);
const PART_PREFIX: Record<Lang, string> = { ar: 'القطعة {n}:', en: 'Part {n}:', ckb: 'پارچەی {n}:' };

/** The site's language as this table's key — Arabic unless English or Sorani. */
export const refusalLang = (lang: string | null | undefined): Lang => (lang === 'en' || lang === 'ckb' ? lang : 'ar');

/**
 * ADMIN SCREENS: THE PROGRAMME CONTRACT'S REFUSALS, BY CODE (serial landing
 * round 3, F3).
 *
 * A contract code (`OWNER_ONLY`, `IDEMPOTENCY_MISMATCH`, the cost codes —
 * packages/contracts/src/costRefusals.ts) reaches the client with ONE server
 * sentence, «Arabic / English» (`serverMessage`): printed raw, a Sorani admin
 * read no Sorani at all. This renders those codes in the reader's language
 * from the same contract. Any other code keeps the server's own sentence —
 * on these screens the server's message is often the more specific one (a
 * field, a line) — so nothing else a screen shows changes: `shown` is what
 * the screen printed before (default: the error's own message), returned
 * untouched for any other code. Duck-typed like `apiRefusal`: an
 * `ApiError`, or a `{ code, message }` validation object.
 */
export function contractRefusal(err: unknown, lang: Lang, shown?: string, fieldLabel?: (field: string) => string | null): string {
  const e = err as { code?: unknown; message?: unknown; details?: unknown } | null;
  const said = shown ?? (e && typeof e.message === 'string' ? e.message : '');
  if (e && (isCostRefusalCode(e.code) || isMoneyAuthorityCode(e.code) || (typeof e.code === 'string' && (isDataFileRefusalCode(e.code) || isCompletenessRefusalCode(e.code))))) {
    const text = refusalText(e.code as string, lang, said);
    if (!text.includes('{field}')) return text;
    // A sentence with «{field}» is never printed raw (owner report 2026-10-10): the screen's own label for
    // `details.field` (the bare name, `inputs[0].` / `rules[0].` dropped), else the sentence without a name.
    const raw = e.details && typeof e.details === 'object' ? (e.details as { field?: unknown }).field : undefined;
    const label = typeof raw === 'string' && fieldLabel ? fieldLabel(raw.replace(/^(?:inputs|rules)\[\d+\]\./, '')) : null;
    return label ? text.replace('{field}', label) : FIELD_GENERIC[lang];
  }
  return said;
}

/**
 * «حد الفلامنت الشهري» (owner 2026-11-19; migration 0245) — FILAMENT_LIMIT
 * with its numbers: «الحد الأقصى لـ«PLA Matte» 50 قطعة كل 30 يومًا — بقي لك 12.
 * اشترك في PLUS لترفعه إلى 100.» The server sends the numbers as data
 * (`details.products[]`, `details.next_tier`), never baked into a sentence.
 */
const FILAMENT_TIER_NAME: Record<string, string> = { plus: 'PLUS', prime: 'PREMIUM', pro: 'PRO' };
export const FILAMENT_LIMIT_WORDS: Record<Lang, { line: string; left0: string; up: string; upUnlimited: string }> = {
  ar: {
    line: 'الحد الأقصى لـ«{name}» {limit} قطعة كل {days} يومًا — بقي لك {left}.',
    left0: 'الحد الأقصى لـ«{name}» {limit} قطعة كل {days} يومًا — استنفدته لهذه المدة.',
    up: 'اشترك في {tier} لترفعه إلى {next}.',
    upUnlimited: 'اشترك في {tier} لتشتري بلا حد.',
  },
  en: {
    line: '«{name}» is limited to {limit} pieces every {days} days — you have {left} left.',
    left0: '«{name}» is limited to {limit} pieces every {days} days — you have used it all for now.',
    up: 'Join {tier} to raise it to {next}.',
    upUnlimited: 'Join {tier} to buy without a limit.',
  },
  ckb: {
    line: 'زۆرترین بڕی «{name}» {limit} پارچەیە بۆ هەر {days} ڕۆژێک — {left} پارچەت ماوە.',
    left0: 'زۆرترین بڕی «{name}» {limit} پارچەیە بۆ هەر {days} ڕۆژێک — بۆ ئەم ماوەیە هەمووت بەکارهێناوە.',
    up: 'بەشداری {tier} بکە بۆ ئەوەی بیگەیەنیتە {next}.',
    upUnlimited: 'بەشداری {tier} بکە بۆ کڕینی بێسنوور.',
  },
};

/** The FILAMENT_LIMIT sentence with its numbers, or null for any other refusal (or details it cannot read). */
export function filamentLimitRefusal(err: unknown, lang: Lang): string | null {
  const e = err as { code?: unknown; details?: unknown } | null;
  if (!e || e.code !== 'FILAMENT_LIMIT' || typeof e.details !== 'object' || e.details === null) return null;
  const d = e.details as { window_days?: unknown; products?: unknown; next_tier?: unknown };
  const p = Array.isArray(d.products) ? (d.products[0] as Record<string, unknown> | undefined) : undefined;
  if (!p || typeof p.limit !== 'number' || typeof p.remaining !== 'number' || typeof d.window_days !== 'number') return null;
  const names = (p.name && typeof p.name === 'object' ? p.name : {}) as Record<string, unknown>;
  const name = String(names[lang] || names.en || names.ar || '');
  const w = FILAMENT_LIMIT_WORDS[lang];
  const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
  let text = fill(p.remaining > 0 ? w.line : w.left0, { name, limit: p.limit, days: d.window_days, left: p.remaining });
  const next = d.next_tier && typeof d.next_tier === 'object' ? (d.next_tier as { tier?: unknown; limit?: unknown }) : null;
  const tier = next && typeof next.tier === 'string' ? FILAMENT_TIER_NAME[next.tier] : undefined;
  if (tier) text += ' ' + (typeof next!.limit === 'number' ? fill(w.up, { tier, next: next!.limit }) : fill(w.upUnlimited, { tier }));
  return text;
}

/** The codes whose refusal can carry a remainder worth naming. `QTY_UNAVAILABLE`
 *  is the cart door's "not that many" and carries `details.available` for the
 *  same reason the order door's `OUT_OF_STOCK` does — see the table entry. */
const COUNTED_STOCK_CODES = new Set(['OUT_OF_STOCK', 'PREORDER_CAPACITY_EXHAUSTED', 'QTY_UNAVAILABLE']);

/**
 * ONE KIT PER PRINTER UNIT, UP TO THE CART'S CEILING (phase 2 review S14):
 * `KIT_UNAVAILABLE` with `details.reason:'KIT_QTY_LIMIT'` names the most
 * printers this kit can follow (`details.max_printer_qty`). The same words as
 * KIT_QTY_LIMIT_WORDS in src/components/product/printerServicesStrings.ts
 * (tests/printerServicesPhase2.test.ts keeps them identical). `{n}` is the number.
 */
export const KIT_QTY_LIMIT_WORDS: Record<Lang, string> = {
  ar: 'مع باقة الفيلامنت هذه تُطلب {n} طابعة على الأكثر — خفّض الكمية إلى {n} أو أزل الباقة.',
  en: 'With this filament kit at most {n} printers can be ordered — lower the quantity to {n} or remove the kit.',
  ckb: 'لەگەڵ ئەم پاکێجی فیلامێنتە زۆرترین {n} پرینتەر داوا دەکرێت — بڕەکە بۆ {n} کەم بکەرەوە یان پاکێجەکە لاببە.',
};

/** The KIT_QTY_LIMIT sentence with its number, or null for any other refusal (or no usable number). */
export function kitQtyLimitRefusal(err: unknown, lang: Lang): string | null {
  const e = err as { code?: unknown; details?: unknown } | null;
  if (!e || e.code !== 'KIT_UNAVAILABLE' || typeof e.details !== 'object' || e.details === null) return null;
  const d = e.details as { reason?: unknown; max_printer_qty?: unknown };
  if (d.reason !== 'KIT_QTY_LIMIT' || typeof d.max_printer_qty !== 'number' || !Number.isFinite(d.max_printer_qty) || d.max_printer_qty < 1) return null;
  return KIT_QTY_LIMIT_WORDS[lang].replace(/\{n\}/g, String(Math.trunc(d.max_printer_qty)));
}

/**
 * «بقي 2 فقط» — THE NUMBER, IN THE CUSTOMER'S LANGUAGE.
 *
 * The owner's scenario: stock is 3, one customer takes 1, and the second —
 * who put 3 in their basket — presses confirm. The door refuses, and it must
 * say how many are actually left so the customer can lower the quantity
 * rather than guess.
 *
 * The server sends that number as DATA (`details.available`), because a count
 * baked into an English sentence cannot be translated. Returns null whenever
 * there is no number to name — a different code, a `coarse` refusal where
 * naming it would leak a mystery pool's contents, or an older server that
 * sends no details at all — and the caller falls back to the table entry
 * above, which says the same thing without a figure.
 *
 * ZERO IS A REAL ANSWER and reads differently from two: nothing left is an
 * item to remove, some left is a quantity to lower. `available` is checked
 * with `typeof` rather than truthiness for exactly that reason.
 */
export function stockRefusal(err: unknown, lang: Lang): string | null {
  const e = err as { code?: unknown; details?: unknown } | null;
  const code = e && typeof e.code === 'string' ? e.code : '';
  // «حد الفلامنت الشهري» (0245): a counted refusal too — the limit, what is left and the plan that raises it.
  const filament = filamentLimitRefusal(err, lang);
  if (filament) return filament;
  // A counted refusal of another kind: the kit cannot follow this many printers (the product page's add reads it here).
  const kitLimit = kitQtyLimitRefusal(err, lang);
  if (kitLimit) return kitLimit;
  if (!COUNTED_STOCK_CODES.has(code)) return null;
  const details = e && typeof e.details === 'object' && e.details !== null
    ? (e.details as Record<string, unknown>)
    : null;
  if (!details || details.coarse === true) return null;
  const available = details.available;
  if (typeof available !== 'number' || !Number.isFinite(available) || available < 0) return null;
  const n = Math.trunc(available);
  // WHICH COUNTER THE NUMBER CAME OFF, not which code was raised. A pre-order
  // is limited by its IMPORT QUOTA and never by the shelf, so `QTY_UNAVAILABLE`
  // on a pre-order line must not be read out as «لم يبقَ سوى n من هذا المنتج»
  // about a product whose shelf may be full — the same distinction
  // `refuseQty` in worker/routes/cart.ts makes when it picks the counter.
  const preorder = code === 'PREORDER_CAPACITY_EXHAUSTED' || details.preorder === true;
  if (n === 0) {
    if (preorder) {
      return lang === 'en'
        ? 'The pre-order quota for this selection is full — this is not a sold-out shelf.'
        : 'اكتملت حصة الطلب المسبق لهذا الاختيار — وهذا ليس نفادًا للمخزون.';
    }
    return lang === 'en'
      ? 'This item is out of stock. Remove it from the cart to continue.'
      : lang === 'ckb'
        ? 'ئەم بەرهەمە لە کۆگا نەماوە. لە سەبەتەکە لایببە بۆ بەردەوامبوون.'
        : 'نفد مخزون هذا المنتج. أزله من السلة للمتابعة.';
  }
  if (preorder) {
    return lang === 'en'
      ? `Only ${n} pre-order place(s) left — lower the quantity to ${n}.`
      : `بقي ${n} فقط من حصة الطلب المسبق — قلّل الكمية إلى ${n}.`;
  }
  return lang === 'en'
    ? `Only ${n} left in stock — lower the quantity to ${n}.`
    : lang === 'ckb'
      ? `تەنها ${n} لە کۆگا ماوە — بڕەکە بکە بە ${n}.`
      : `لم يبقَ سوى ${n} من هذا المنتج — قلّل الكمية إلى ${n}.`;
}
