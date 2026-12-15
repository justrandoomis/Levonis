/**
 * THE PRICING PROGRAMME'S REFUSAL CONTRACT (master plan §6.1, landed whole in
 * step S1 so no later step invents a code without its three sentences).
 *
 * Owner decision 2 (2026-10-07): cost data reaches the owner only. Every
 * refusal that guards it, and every refusal the engine, batch and profit steps
 * will raise, is listed here once, in Arabic, English and Sorani. The server
 * sends `serverMessage(code)` ("ar / en") as the fallback sentence and the
 * client renders the viewer's language by CODE through `REFUSAL_STRINGS`
 * (`src/lib/refusalStrings.ts` spreads this table in).
 *
 * Rules every entry follows:
 *   - `ckb` is its own Sorani, never the Arabic or the English pasted across
 *     (docs/DECISIONS.md row 183), and it carries Sorani letters.
 *   - Terminology (master plan C32): product «بەرهەم», batch «وەجبە», cost
 *     «تێچوو», shipping «ناردن», main admin «بەڕێوەبەری سەرەکی».
 *   - A refusal carries no number, id or field value: one oracle-free answer
 *     for a real and an invented target alike (brief 1 §38).
 *
 * `PRODUCT_UNAVAILABLE` is NOT here: it keeps its existing cart wording in
 * `REFUSAL_STRINGS` (master plan F19). The add-to-cart and quote refusal with
 * the §38 sentence is `PRODUCT_CURRENTLY_UNAVAILABLE` (critique G-34).
 *
 * Pure data: no imports, so the Worker, the client and the tests share it.
 */

export interface CostRefusal {
  ar: string;
  en: string;
  ckb: string;
}

export const COST_REFUSALS = {
  // ---- who may see or write cost (security spec §6) ------------------------
  COST_ACCESS_DENIED: {
    ar: 'هذه البيانات متاحة للأدمن الرئيسي فقط.',
    en: 'This information is available to the main admin only.',
    ckb: 'ئەم زانیارییانە تەنها بۆ بەڕێوەبەری سەرەکی بەردەستن.',
  },
  // The owner's own address on an admin row that is NOT yet verified (DECISIONS
  // row 185, amendment of 2026-10-08). Only that one session can ever receive
  // it; everyone else keeps COST_ACCESS_DENIED, byte for byte. It names the
  // way out: verify the address with the link in the verification email (the
  // admin screens send it). The first proof of this address is made only after
  // the person accepted what it ends (OWNER_FIRST_PROOF_REQUIRED below: the
  // link, or a code sign-in to this address); a Google sign-in leaves it
  // unproven (worker/lib/emailStamp.ts) — so the sentence offers no Google,
  // and never a "connect Google in your settings" control, which does not
  // exist.
  //
  // The last sentence says, BEFORE the owner verifies, what the first proof
  // ends (worker/lib/emailStamp.ts, review finding C1): every other session,
  // the password, the Telegram link, the phone sign-in and any Google account
  // under another address — whoever took the address while it was free must
  // not keep a way in. Google on this same address is cleared too but links
  // again at its next sign-in (the row is proven by then), so the sentence
  // does not tell the owner Google is lost. Only someone already signed in to
  // this row reads it, so it carries no "ignore it if you did not ask" advice:
  // that belongs to the email and to VERIFY_SIGN_IN_REQUIRED, which a stranger
  // to the row can read.
  OWNER_EMAIL_UNVERIFIED: {
    ar: 'بيانات التكلفة تُفتح للأدمن الرئيسي بعد تأكيد بريد حسابه. أكّد بريدك الإلكتروني برابط رسالة التأكيد لفتحها. أول تأكيد يُنهي جلسات هذا الحساب على الأجهزة الأخرى ويزيل كلمة مروره وربط تيليغرام والدخول بالهاتف وأي حساب Google ببريد آخر؛ بعده تدخل برمز يصل إلى هذا البريد أو بـGoogle على البريد نفسه، ولك أن تعيّن كلمة مرور جديدة.',
    en: "Cost data opens for the main admin once the account's email is verified. Verify your email with the link in the verification email to open it. The first verification ends this account's sessions on other devices and removes its password, Telegram link, phone sign-in and any Google account with a different email; after it you sign in with a code sent to this email or with Google on this same email, and you can set a new password.",
    ckb: 'زانیارییەکانی تێچوو بۆ بەڕێوەبەری سەرەکی دەکرێنەوە دوای پشتڕاستکردنەوەی ئیمەیڵی هەژمارەکە. بۆ کردنەوەیان، بە بەستەری ناو ئیمەیڵی پشتڕاستکردنەوە ئیمەیڵەکەت پشتڕاست بکەرەوە. یەکەم پشتڕاستکردنەوە دانیشتنەکانی ئەم هەژمارە لە ئامێرەکانی تر کۆتایی پێدەهێنێت و وشەی نهێنی و بەستنەوەی تێلێگرام و چوونەژوورەوە بە ژمارەی مۆبایل و هەر هەژمارێکی Google بە ئیمەیڵێکی تر لادەبات؛ دوای ئەوە بە کۆدێک کە بۆ ئەم ئیمەیڵە دەنێردرێت یان بە Google بە هەمان ئیمەیڵ دەچیتە ژوورەوە، و دەتوانیت وشەی نهێنییەکی نوێ دابنێیت.',
  },
  // The FIRST proof of the owner's address — the emailed link, or a sign-in
  // code to that address — is made only by a request that says the person
  // accepted what it ends (`accept_owner_first_proof: true`); without it the
  // route answers this, changes nothing, and keeps the link or the code
  // unspent (worker/lib/emailStamp.ts, rule 3). Decided by the server for any
  // row and any token, so no page state can skip the warning. Read only by the
  // holder of a valid link or code — the mailbox — so it tells nobody anything
  // their mailbox did not. The page shows it with a confirm and a cancel.
  OWNER_FIRST_PROOF_REQUIRED: {
    ar: 'هذا أول تأكيد لبريد الأدمن الرئيسي. يُنهي جلسات هذا الحساب على الأجهزة الأخرى ويزيل كلمة مروره وربط تيليغرام والدخول بالهاتف وأي حساب Google ببريد آخر؛ بعده تدخل برمز يصل إلى هذا البريد أو بـGoogle على البريد نفسه. أكّد للمتابعة، أو ألغِ ليبقى كل شيء كما هو.',
    en: "This is the first verification of the main admin's email. It ends this account's sessions on other devices and removes its password, Telegram link, phone sign-in and any Google account with a different email; after it you sign in with a code sent to this email or with Google on this same email. Confirm to continue, or cancel to leave everything as it is.",
    ckb: 'ئەمە یەکەم پشتڕاستکردنەوەی ئیمەیڵی بەڕێوەبەری سەرەکییە. دانیشتنەکانی ئەم هەژمارە لە ئامێرەکانی تر کۆتایی پێدەهێنێت و وشەی نهێنی و بەستنەوەی تێلێگرام و چوونەژوورەوە بە ژمارەی مۆبایل و هەر هەژمارێکی Google بە ئیمەیڵێکی تر لادەبات؛ دوای ئەوە بە کۆدێک کە بۆ ئەم ئیمەیڵە دەنێردرێت یان بە Google بە هەمان ئیمەیڵ دەچیتە ژوورەوە. بۆ بەردەوامبوون پشتڕاستی بکەرەوە، یان هەڵیبوەشێنەوە تا هەموو شتێک وەک خۆی بمێنێتەوە.',
  },
  // A verification link for the owner's address — the one that opens cost —
  // is confirmed only from a session of the account it belongs to (DECISIONS
  // row 185 amendment). Said only to the holder of a valid, unused link, so it
  // tells nobody anything their mailbox did not; the link stays unused.
  //
  // The last sentence is for the real owner opening a message somebody ELSE
  // asked for (review finding C1): a row that took the address while it was
  // free can send it, and "sign in" would then be a code sign-in into THAT
  // row (which asks, with OWNER_FIRST_PROOF_REQUIRED, before it proves
  // anything). Ignoring it leaves the row unproven.
  VERIFY_SIGN_IN_REQUIRED: {
    ar: 'بريد الأدمن الرئيسي يُؤكَّد من حسابه وهو مسجّل الدخول فقط. سجّل الدخول إلى ذلك الحساب في هذا المتصفح، ثم افتح رابط التأكيد من الرسالة مرة أخرى. إن لم تطلب هذه الرسالة، فتجاهلها ولا تسجّل الدخول.',
    en: "The main admin's email is confirmed only from that account while it is signed in. Sign in to it in this browser, then open the confirmation link from the email again. If you did not ask for this email, ignore it and do not sign in.",
    ckb: 'ئیمەیڵی بەڕێوەبەری سەرەکی تەنها لە هەژمارەکەی خۆیەوە و لە کاتی چوونەژوورەوەدا پشتڕاست دەکرێتەوە. لەم وێبگەڕەدا بچۆ ژوورەوەی ئەو هەژمارە، پاشان دووبارە بەستەری پشتڕاستکردنەوە لە ئیمەیڵەکەوە بکەرەوە. ئەگەر داوای ئەم ئیمەیڵەت نەکردووە، پشتگوێی بخە و مەچۆ ژوورەوە.',
  },
  OWNER_ONLY: {
    ar: 'هذا الإجراء للأدمن الرئيسي فقط.',
    en: 'Only the main admin can do this.',
    ckb: 'تەنها بەڕێوەبەری سەرەکی دەتوانێت ئەم کارە بکات.',
  },
  PRICING_INCOMPLETE: {
    ar: 'بيانات التسعير غير مكتملة. راجع الأدمن الرئيسي.',
    en: 'Pricing data is incomplete. Please check with the main admin.',
    ckb: 'زانیارییەکانی نرخدانان تەواو نین. پەیوەندی بە بەڕێوەبەری سەرەکییەوە بکە.',
  },
  PRODUCT_CURRENTLY_UNAVAILABLE: {
    ar: 'هذا المنتج غير متوفر حالياً.',
    en: 'This product is currently unavailable.',
    ckb: 'ئەم بەرهەمە لە ئێستادا بەردەست نییە.',
  },
  PRIVATE_DELEGATION_DISABLED: {
    ar: 'منح صلاحيات التكلفة متوقف حالياً بقرار المالك.',
    en: "Granting cost access is switched off by the owner's decision.",
    ckb: 'پێدانی دەسەڵاتی بینینی تێچوون لە ئێستادا بە بڕیاری خاوەنی فرۆشگا ڕاگیراوە.',
  },
  SCOPE_ELEVATION_OWNER_ONLY: {
    ar: 'رفع صلاحية المشرف إلى كاملة للأدمن الرئيسي فقط.',
    en: 'Only the main admin can give an admin full access.',
    ckb: 'تەنها بەڕێوەبەری سەرەکی دەتوانێت دەسەڵاتی تەواو بە بەڕێوەبەرێک بدات.',
  },
  PROMOTION_STARTS_ASSISTANT: {
    ar: 'يبدأ كل أدمن جديد مساعداً. امنحه الدور أولاً، ثم يقرر الأدمن الرئيسي أي صلاحية أوسع.',
    en: 'Every new admin starts as an assistant. Grant the role first; the main admin decides any wider access afterwards.',
    ckb: 'هەموو بەڕێوەبەرێکی نوێ وەک یاریدەدەر دەست پێدەکات. سەرەتا ڕۆڵەکە بدە؛ دواتر بەڕێوەبەری سەرەکی بڕیار لەسەر دەسەڵاتی فراوانتر دەدات.',
  },
  INVESTOR_FLAG_OWNER_ONLY: {
    ar: 'تغيير صفة المستثمر للأدمن الرئيسي فقط.',
    en: 'Only the main admin can change investor status.',
    ckb: 'تەنها بەڕێوەبەری سەرەکی دەتوانێت دۆخی وەبەرهێنەر بگۆڕێت.',
  },
  ROLE_CHANGE_DENIED: {
    ar: 'منح دور الأدمن أو سحبه يحتاج صلاحية كاملة.',
    en: 'Granting or removing the admin role needs full access.',
    ckb: 'پێدان یان لابردنی ڕۆڵی بەڕێوەبەر پێویستی بە دەسەڵاتی تەواو هەیە.',
  },
  // Owner decision 2026-12-14: customer ↔ merchant from the users screen is the owner's or a full admin's.
  MERCHANT_ROLE_DENIED: {
    ar: 'جعل الحساب تاجرًا أو سحب صفة التاجر يحتاج صلاحية كاملة. المساعد يرسل الطلب عبر مكتب طلبات التجار.',
    en: 'Making an account a merchant, or taking it away, needs full access. An assistant sends it through the merchant-applications desk.',
    ckb: 'کردنی هەژمار بە بازرگان یان لابردنی پێویستی بە دەسەڵاتی تەواو هەیە. یاریدەدەر لە ڕێگەی مێزی داواکاریی بازرگانانەوە دەینێرێت.',
  },
  // Owner decision 2026-12-15 (admin redesign round 2): a staff membership grant may end on any day.
  MEMBERSHIP_END_INVALID: {
    ar: 'تاريخ انتهاء العضوية غير صالح. اختر يومًا من التقويم.',
    en: 'The membership end date is not a valid date. Pick a day from the calendar.',
    ckb: 'بەرواری کۆتایی ئەندامێتی دروست نییە. ڕۆژێک لە ساڵنامەکە هەڵبژێرە.',
  },
  MEMBERSHIP_END_PAST: {
    ar: 'يجب أن ينتهي المنح بعد اليوم. اختر يوم الغد أو ما بعده.',
    en: 'The grant must end after today. Pick tomorrow or a later day.',
    ckb: 'بەخشینەکە دەبێت دوای ئەمڕۆ کۆتایی بێت. سبەینێ یان ڕۆژێکی دواتر هەڵبژێرە.',
  },
  MEMBERSHIP_END_TOO_FAR: {
    ar: 'أبعد تاريخ انتهاء للمنح خمس سنوات من اليوم.',
    en: 'A grant can end at most five years from today.',
    ckb: 'دوورترین بەرواری کۆتایی بەخشین پێنج ساڵ لە ئەمڕۆوەیە.',
  },
  MEMBERSHIP_END_NEEDS_LAUNCH: {
    ar: 'قبل الإطلاق تبدأ العضوية مع الإطلاق، فلا يُختار لها تاريخ انتهاء. امنحها بمدة الخطة.',
    en: 'Before the launch a membership starts with the launch, so no end date can be chosen. Grant it with the plan’s term.',
    ckb: 'پێش دەستپێکردن ئەندامێتی لەگەڵ دەستپێکردن دەست پێدەکات، بۆیە ناتوانرێت بەرواری کۆتایی هەڵبژێردرێت. بە ماوەی پلانەکە بیبەخشە.',
  },
  SELF_DEMOTE: {
    ar: 'لا يمكنك سحب دور الأدمن من حسابك أنت.',
    en: 'You cannot remove the admin role from your own account.',
    ckb: 'ناتوانیت ڕۆڵی بەڕێوەبەر لە هەژماری خۆت لاببەیت.',
  },
  OWNER_LOCKED: {
    ar: 'لا يمكن سحب صلاحيات حساب المالك أو تقييدها.',
    en: "The owner account's access cannot be removed or restricted.",
    ckb: 'ناتوانرێت دەسەڵاتەکانی هەژماری خاوەن لاببرێن یان سنووردار بکرێن.',
  },
  OWNER_EMAIL_LOCKED: {
    ar: 'لا يمكن تغيير بريد حساب المالك من هنا.',
    en: "The owner account's email cannot be changed here.",
    ckb: 'ناتوانرێت ئیمەیڵی هەژماری خاوەن لێرەوە بگۆڕدرێت.',
  },
  REAUTH_REQUIRED: {
    ar: 'سجّل الدخول مجدداً ثم أعد المحاولة.',
    en: 'Sign in again, then try once more.',
    ckb: 'دووبارە بچۆ ژوورەوە، پاشان هەوڵ بدەرەوە.',
  },
  GRANT_TARGET_INVALID: {
    ar: 'لا يمكن منح هذه الصلاحية لهذا الحساب.',
    en: 'This access cannot be granted to this account.',
    ckb: 'ناتوانرێت ئەم دەسەڵاتە بەم هەژمارە بدرێت.',
  },
  GRANT_EXISTS: {
    ar: 'هذه الصلاحية ممنوحة لهذا الحساب مسبقاً.',
    en: 'This account already has this access.',
    ckb: 'ئەم هەژمارە پێشتر ئەم دەسەڵاتەی هەیە.',
  },

  // ---- the engine model (ENG §6.3; «کاڵا» replaced by «بەرهەم», C32) -------
  ENGINE_MANAGED: {
    ar: 'أسعار هذا المنتج يديرها محرك التسعير ولا تُعدَّل من هنا.',
    en: "This product's prices are managed by the pricing engine and cannot be changed here.",
    ckb: 'نرخەکانی ئەم بەرهەمە بزوێنەری نرخدانان بەڕێوەیان دەبات و لێرەوە ناگۆڕدرێن.',
  },
  ENGINE_MANAGED_PRICES_KEPT: {
    ar: 'حُفظت تعديلاتك الأخرى وبقيت الأسعار كما هي لأن محرك التسعير يديرها.',
    en: 'Your other changes were saved; prices were kept because the pricing engine manages them.',
    ckb: 'گۆڕانکارییەکانی ترت پاشەکەوت کران؛ نرخەکان وەک خۆیان مانەوە چونکە بزوێنەری نرخدانان بەڕێوەیان دەبات.',
  },
  DIRECT_SALE_EXTRA_NOT_ON_STEP: {
    ar: 'يجب أن تكون زيادة البيع المباشر من مضاعفات 1,000 د.ع.',
    en: 'The Direct Sale Extra must be a multiple of 1,000 IQD.',
    ckb: 'زیادەی فرۆشتنی ڕاستەوخۆ دەبێت چەندجارەی 1,000 دینار بێت.',
  },

  // ---- engine runs (RUN §6) ------------------------------------------------
  PRICING_INCOMPLETE_KEPT_HIDDEN: {
    ar: 'بقي المنتج مخفياً لأن بيانات تسعيره غير مكتملة.',
    en: 'The product stayed hidden because its pricing data is incomplete.',
    ckb: 'بەرهەمەکە شاردراوە مایەوە چونکە زانیاری نرخدانانی ناتەواوە.',
  },
  PRICING_PREVIEW_STALE: {
    ar: 'تغيّرت البيانات منذ المعاينة. أعد المعاينة.',
    en: 'The data changed since this preview. Preview again.',
    ckb: 'زانیارییەکان لە دوای پێشبینینەکە گۆڕاون. دووبارە پێشبینی بکەرەوە.',
  },
  PRICING_PREVIEW_EXPIRED: {
    ar: 'انتهت صلاحية المعاينة. أعد المعاينة.',
    en: 'This preview has expired. Preview again.',
    ckb: 'ماوەی ئەم پێشبینینە بەسەرچووە. دووبارە پێشبینی بکەرەوە.',
  },
  PRICING_ENGINE_PAUSED: {
    ar: 'التسعير التلقائي متوقف مؤقتاً.',
    en: 'Automatic pricing is paused.',
    ckb: 'نرخدانانی خۆکار بە کاتی وەستێنراوە.',
  },
  COMPOSITION_NOT_PRICEABLE: {
    ar: 'الحزم والعروض العشوائية لا تُسعَّر تلقائياً.',
    en: 'Bundles and mystery offers are not priced automatically.',
    ckb: 'پاکێج و ئۆفەرە نهێنییەکان بە خۆکاری نرخیان بۆ دانانرێت.',
  },

  // ---- import and template (IMP §6.3) ---------------------------------------
  IMPORT_PREVIEW_EXPIRED: {
    ar: 'انتهت صلاحية هذه المعاينة — افحص الملف مرة أخرى.',
    en: 'This preview has expired — check the file again.',
    ckb: 'ماوەی ئەم پێشبینینە بەسەرچووە — دووبارە فایلەکە بپشکنە.',
  },
  AUDIT_UNAVAILABLE: {
    ar: 'تعذّر تسجيل التصدير في سجل التدقيق — لم يُنزَّل الملف. أعد المحاولة.',
    en: 'The export could not be written to the audit log — the file was not served. Try again.',
    ckb: 'هەناردەکردنەکە لە تۆماری چاودێریدا تۆمار نەکرا — فایلەکە نەنێردرا. دووبارە هەوڵ بدەرەوە.',
  },

  // ---- inventory and batches (INV §6.6) -------------------------------------
  FIFO_OVERRIDE_TOO_LATE: {
    ar: 'تم صرف هذا البند من المخزون بنظام FIFO؛ لا يمكن تغيير دفعته الآن.',
    en: 'This line has already been issued from stock by FIFO; its batch can no longer be changed.',
    ckb: 'ئەم هێڵە بە FIFO لە کۆگا دەرکراوە؛ ئێستا ناتوانرێت وەجبەکەی بگۆڕدرێت.',
  },
  FIFO_OVERRIDE_REASON_REQUIRED: {
    ar: 'اكتب سبب الاستثناء (10 أحرف على الأقل).',
    en: 'Write the reason for the exception (at least 10 characters).',
    ckb: 'هۆکاری ئەم ڕێگەپێدانە تایبەتە بنووسە (لانیکەم ١٠ پیت).',
  },
  FIFO_OVERRIDE_LOT_MISMATCH: {
    ar: 'الدفعة لا تخص هذا المنتج أو الخيار أو اللون في هذا الطلب.',
    en: 'That batch does not belong to this product, option or colour in this order.',
    ckb: 'ئەو وەجبەیە سەر بەم بەرهەم یان هەڵبژاردە یان ڕەنگەی ئەم داواکارییە نییە.',
  },
  FIFO_OVERRIDE_QTY: {
    ar: 'الكمية أكبر من المحجوز لهذا البند أو من المتبقي في الدفعة.',
    en: 'The quantity is more than this line has reserved or than the batch has left.',
    ckb: 'بڕەکە لەوە زیاترە کە بۆ ئەم هێڵە حیجزکراوە یان لە وەجبەکەدا ماوە.',
  },
  FIFO_OVERRIDE_NOT_NEEDED: {
    ar: 'هذه القطعة من الدفعة التي خصصها FIFO أصلًا؛ لا حاجة لاستثناء.',
    en: 'This unit is already from the batch FIFO assigned; no exception is needed.',
    ckb: 'ئەم پارچەیە لە هەمان ئەو وەجبەیەیە کە FIFO دیاریکردووە؛ پێویست بە ڕێگەپێدانی تایبەت ناکات.',
  },
  FIFO_OVERRIDE_NOT_DEDUCTED: {
    ar: 'لم يُصرف هذا البند من المخزون بعد؛ استخدم التثبيت قبل التأكيد.',
    en: 'This line has not been issued from stock yet; pin a batch before confirmation instead.',
    ckb: 'ئەم هێڵە هێشتا لە کۆگا دەرنەکراوە؛ لە جیاتی ئەوە پێش پشتڕاستکردنەوە وەجبەیەک جێگیر بکە.',
  },
  FIFO_OVERRIDE_REVOKE_REFUSED: {
    ar: 'لا يمكن إلغاء هذا التثبيت بعد صرف البند.',
    en: 'This pin cannot be removed after the line has been issued.',
    ckb: 'ئەم جێگیرکردنە دوای دەرکردنی هێڵەکە لاناچێت.',
  },
  FIFO_OVERRIDES_NOT_INSTALLED: {
    ar: 'استثناءات FIFO لم تُفعَّل بعد.',
    en: 'FIFO exceptions are not set up yet.',
    ckb: 'ڕێگەپێدانە تایبەتەکانی FIFO هێشتا ڕێکنەخراون.',
  },
  SERIAL_LOT_NOT_FIFO: {
    ar: 'هذا الرقم التسلسلي من دفعة غير التي خصصها FIFO لهذا الطلب. لا يُربط إلا باستثناء يعتمده الأدمن الرئيسي.',
    en: 'This serial belongs to a different batch from the one FIFO assigned to this order. It can only be linked through an exception the main admin approves.',
    ckb: 'ئەم ژمارە زنجیرەییە سەر بە وەجبەیەکی ترە جگە لەوەی FIFO بۆ ئەم داواکارییە دیاریکردووە. تەنها بە ڕێگەپێدانی بەڕێوەبەری سەرەکی دەبەسترێتەوە.',
  },
  SCAN_ORDER_MISMATCH: {
    ar: 'الدفعة ليست من أصل هذا الطلب.',
    en: 'This batch is not one this order was issued from.',
    ckb: 'ئەم وەجبەیە لەو وەجبانە نییە کە ئەم داواکارییەی لێ دەرکراوە.',
  },
  SNAPSHOT_MISMATCH: {
    ar: 'تعذّر تثبيت لقطة تكلفة الدفعة؛ لم يُستلم شيء. أعد المحاولة أو راجع بنود الشراء.',
    en: 'The batch cost snapshot could not be fixed; nothing was received. Retry or review the purchase lines.',
    ckb: 'تۆماری جێگیری تێچووی وەجبە دانەمەزرا؛ هیچ شتێک وەرنەگیرا. دووبارە هەوڵ بدەرەوە یان هێڵەکانی کڕین بپشکنە.',
  },
  COST_CORRECTIONS_NOT_INSTALLED: {
    ar: 'تصحيحات تكلفة المخزون لم تُفعَّل بعد.',
    en: 'Inventory cost corrections are not set up yet.',
    ckb: 'ڕاستکردنەوەکانی تێچووی کۆگا هێشتا ڕێکنەخراون.',
  },

  // ---- orders and profit (ORD §6; «کاڵا» replaced by «بەرهەم», C32) --------
  REOPEN_STOCK_UNAVAILABLE: {
    ar: 'لا يمكن إعادة فتح الطلب: المخزون الحالي لا يغطي قطعه. حدّث المخزون أو أنشئ طلبًا جديدًا.',
    en: 'This order cannot be re-opened: current stock does not cover its items. Update the stock or create a new order.',
    ckb: 'ناتوانرێت داواکارییەکە دووبارە بکرێتەوە: کۆگای ئێستا بەشی بەرهەمەکانی ناکات. کۆگا نوێ بکەرەوە یان داواکارییەکی نوێ دروست بکە.',
  },
  PRICE_PROTECTION_REVIEW_REQUIRED: {
    ar: 'يحتاج تعويض حماية السعر إلى مراجعة مالية قبل صرفه. لم يُصرف أي تعويض جديد.',
    en: 'This price-protection credit needs financial review before payment. No new credit was paid.',
    ckb: 'پێش پارەدان، قەرەبووی پاراستنی نرخ پێویستی بە پشکنینی دارایی هەیە. هیچ قەرەبوویەکی نوێ نەدراوە.',
  },
  PRICE_PROTECTION_RETRY: {
    ar: 'تغيّرت تسوية هذه القطعة أثناء التنفيذ. حدّث الصفحة وأعد المحاولة؛ لم يُصرف أي تعويض جديد.',
    en: 'This item’s settlement changed during the operation. Refresh and retry; no new credit was paid.',
    ckb: 'لە کاتی جێبەجێکردندا یەکلاییکردنەوەی ئەم دانەیە گۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدە؛ هیچ قەرەبوویەکی نوێ نەدراوە.',
  },
  PRICE_PROTECTION_RETURN_REVIEW: {
    ar: 'توجد تسوية إرجاع أو حماية سعر لهذه القطعة. راجع التعويض السابق والكميات مع الإدارة قبل صرف مبلغ جديد.',
    en: 'This item already has a return or price-protection settlement. Ask an administrator to review the previous compensation and quantities before another payment.',
    ckb: 'ئەم دانەیە یەکلاییکردنەوەی گەڕاندنەوە یان پاراستنی نرخی هەیە. پێش پارەدانێکی نوێ، داوا لە بەڕێوەبەر بکە قەرەبووی پێشوو و ژمارەی دانەکان بپشکنێت.',
  },
  RETURN_REFUND_REVIEW_REQUIRED: {
    ar: 'يحتاج مبلغ الاسترداد إلى مراجعة مالية قبل تنفيذه. لم يُنفّذ أي استرداد جديد.',
    en: 'This refund amount needs financial review before it can be applied. No new refund was made.',
    ckb: 'ئەم بڕەی گەڕاندنەوەی پارە پێویستی بە پشکنینی دارایی هەیە پێش جێبەجێکردن. هیچ پارەیەکی نوێ نەگەڕێنرایەوە.',
  },
  NET_PROFIT_PENDING: {
    ar: 'الأرباح معلقة حتى تثبيت تكاليف الطلب.',
    en: 'Earnings are pending verification of the order costs.',
    ckb: 'قازانجەکان چاوەڕێی پشتڕاستکردنەوەی تێچووی داواکارییەکەن.',
  },
  NET_PROFIT_UPDATE_REQUIRED: {
    ar: 'أكمل تحديث نظام الحساب ثم أعد معاينة الأجور.',
    en: 'Complete the accounting update, then preview wages again.',
    ckb: 'نوێکردنەوەی سیستەمی ژمێریاری تەواو بکە، پاشان دووبارە پێشبینینی کرێکان ببینە.',
  },
  NET_PROFIT_ALLOCATION_LIMIT: {
    ar: 'عدد بنود الشهر تجاوز حد توزيع المصاريف؛ يلزم مراجعة الحساب.',
    en: 'This month exceeds the expense allocation limit; the calculation needs review.',
    ckb: 'ژمارەی بڕگەکانی ئەم مانگە لە سنووری دابەشکردنی خەرجی تێپەڕیوە؛ پێویستە هەژمارەکە پێداچوونەوەی بۆ بکرێت.',
  },
  MEMBERSHIP_SALE_REVIEW_REQUIRED: {
    ar: 'قيد البيع القديم لا يطابق لقطة الطلب. راجعه قبل تسوية خصم العضوية.',
    en: 'The original sale journal does not match the order snapshot. Review it before reconciling the membership discount.',
    ckb: 'تۆماری فرۆشتنی کۆن لەگەڵ زانیارییە پاشەکەوتکراوەکانی داواکارییەکە ناگونجێت. پێش یەکلاکردنەوەی داشکاندنی ئەندامێتی بیپشکنە.',
  },
  WAGE_SCOPE_REVIEW_REQUIRED: {
    ar: 'نطاق أجر منتج محذوف غير مثبت في السجل. راجعه قبل إعادة احتساب الأجر؛ لم تتغير الاستحقاقات أو الدفعات.',
    en: 'The wage scope of a deleted product is not recorded. Review it before recalculating wages; earnings and payments have not changed.',
    ckb: 'مەودای کرێی بەرهەمێکی سڕاوە لە تۆماردا دیاری نییە. پێش دووبارە ژماردنەوەی کرێ بیپشکنە؛ مافە داراییەکان و پارەدانەکان نەگۆڕاون.',
  },
  RETURN_RESOLUTION_RETRY: {
    ar: 'لم يُنفّذ أي جزء من الاسترداد. أعد المحاولة.',
    en: 'No part of the refund was applied. Try again.',
    ckb: 'هیچ بەشێکی گەڕاندنەوەی پارە جێبەجێ نەکرا. دووبارە هەوڵ بدەرەوە.',
  },
  LOT_OVER_ATTRIBUTED: {
    ar: 'هذه الدفعة لا تحتوي قطعًا كافية لهذا الربط.',
    en: 'This batch does not have enough units for this link.',
    ckb: 'ئەم وەجبەیە دانەی پێویستی بۆ ئەم بەستنەوەیە تێدا نییە.',
  },
  PREORDER_LINK_NOT_ELIGIBLE: {
    ar: 'هذا البند ليس طلبًا مسبقًا منتظرًا.',
    en: 'This line is not a waiting pre-order.',
    ckb: 'ئەم دێڕە پێش-داواکارییەکی چاوەڕوان نییە.',
  },
  PREORDER_LEGACY_CAPACITY_HOLD: {
    ar: 'هذا الطلب القديم ما زال يحجز حصة استيراد؛ لا يُربط يدويًا.',
    en: 'This legacy order still holds an import quota; it cannot be linked by hand.',
    ckb: 'ئەم داواکارییە کۆنە هێشتا بەشێکی هاوردەکردن دەگرێت؛ بە دەست نابەسترێتەوە.',
  },
  HISTORICAL_RECONCILIATION_NOT_ELIGIBLE: {
    ar: 'هذا البند ليس طلبًا مسبقًا قديمًا سُلّم بلا دفعة.',
    en: 'This line is not a legacy pre-order delivered without a batch.',
    ckb: 'ئەم دێڕە پێش-داواکارییەکی کۆن نییە کە بێ وەجبە گەیەندرابێت.',
  },
  RECONCILIATION_QTY_MISMATCH: {
    ar: 'مجموع القطع يجب أن يساوي كمية البند.',
    en: 'The units must add up to the line quantity.',
    ckb: 'کۆی دانەکان دەبێت یەکسان بێت بە بڕی دێڕەکە.',
  },
  PREORDER_AWAITING_BATCH: {
    ar: 'تكلفة الطلب المسبق تقديرية حتى يُربط بدفعة مستلمة؛ يُرحّل القيد تلقائيًا بعد الربط.',
    en: 'The pre-order cost is an estimate until it is linked to a received batch; the journal posts automatically after linking.',
    ckb: 'تێچووی پێش-داواکاری خەمڵێنراوە تا بە وەجبەیەکی وەرگیراو دەبەسترێتەوە؛ تۆمارەکە دوای بەستنەوە خۆکارانە دەنێردرێت.',
  },

  // ---- new, merged or corrected codes (master plan §6.1 table) ------------
  UNKNOWN_FIELD: {
    ar: 'الطلب يحتوي حقلاً غير مسموح.',
    en: 'The request contains a field that is not allowed.',
    ckb: 'داواکارییەکە خانەیەکی ڕێگەپێنەدراوی تێدایە.',
  },
  IDEMPOTENCY_MISMATCH: {
    ar: 'رقم العملية مستخدم لطلب مختلف.',
    en: 'This operation id was already used for a different request.',
    ckb: 'ئەم ژمارەی کردارە پێشتر بۆ داواکارییەکی جیاواز بەکارهاتووە.',
  },
  PRICING_CHANGED: {
    ar: 'تغيّرت بيانات التسعير منذ فتحتها أو صدّرتها. حدّث الصفحة أو صدّر الملف من جديد ثم أعد المحاولة.',
    en: 'Pricing data changed since you opened or exported it. Refresh the page or export the file again, then retry.',
    ckb: 'داتای نرخدانان لەو کاتەوەی کردتەوە یان هەناردەت کرد گۆڕاوە. پەڕەکە نوێ بکەرەوە یان فایلەکە دووبارە هەناردە بکە، پاشان دووبارە هەوڵ بدەرەوە.',
  },
  PRICING_NOT_INSTALLED: {
    ar: 'نظام التسعير قيد التحديث؛ حاول بعد قليل.',
    en: 'The pricing system is being updated; try again shortly.',
    ckb: 'سیستەمی نرخدانان نوێ دەکرێتەوە؛ کەمێکی تر هەوڵ بدەرەوە.',
  },
  // Owner decision 8: a save that writes prices shows them first — the answer carries the preview.
  PRICING_PREVIEW_REQUIRED: {
    ar: 'هذا الحفظ يغيّر الأسعار؛ راجع الأسعار الجديدة أولاً ثم احفظ.',
    en: 'This save changes prices; review the new prices first, then save.',
    ckb: 'ئەم پاشەکەوتکردنە نرخەکان دەگۆڕێت؛ سەرەتا نرخە نوێیەکان ببینە، پاشان پاشەکەوت بکە.',
  },
  // An engine-priced product never loses its price: a change that would leave it incomplete is refused.
  PRICING_ENGINE_INCOMPLETE: {
    ar: 'هذا التغيير يترك منتجًا مسعَّرًا تلقائيًا بلا بيانات تسعير كاملة؛ أكمل البيانات أو أرجعه إلى التسعير اليدوي.',
    en: 'This change would leave an automatically priced product without complete pricing data; complete the data or return it to manual pricing.',
    ckb: 'ئەم گۆڕانکارییە بەرهەمێکی نرخدانراوی خۆکار بەبێ زانیاریی تەواوی نرخدانان بەجێدەهێڵێت؛ زانیارییەکان تەواو بکە یان بیگەڕێنەوە بۆ نرخدانانی دەستی.',
  },
  // FX-7 gaps (DECISIONS row 202): the product's colour and variant prices (0183) could not be read —
  // a temporary database error, never "the table is not there". A write that would act on "no SKU
  // row" (back to manual, a save priced per model) refuses rather than leave rows that override it.
  PRICING_READ_FAILED: {
    ar: 'تعذّرت قراءة أسعار ألوان هذا المنتج ونسخه الآن؛ لم يتغيّر شيء. أعد المحاولة بعد لحظة.',
    en: "This product's colour and variant prices could not be read just now; nothing was changed. Try again in a moment.",
    ckb: 'نرخەکانی ڕەنگ و جۆرەکانی ئەم بەرهەمە ئێستا نەخوێندرانەوە؛ هیچ شتێک نەگۆڕا. کەمێکی تر دووبارە هەوڵ بدەرەوە.',
  },
  PRICING_PREVIEW_BUSY: {
    ar: 'المعاينة قيد الحساب في نافذة أخرى؛ انتظر لحظة.',
    en: 'This preview is being calculated in another window; wait a moment.',
    ckb: 'ئەم پێشبینینە لە پەنجەرەیەکی تردا هەژمار دەکرێت؛ کەمێک چاوەڕێ بکە.',
  },
  PRICING_PREVIEW_INCOMPLETE: {
    ar: 'لم تكتمل المعاينة بعد.',
    en: 'The preview has not finished yet.',
    ckb: 'پێشبینینەکە هێشتا تەواو نەبووە.',
  },
  PRICING_RUN_REVISION_CHANGED: {
    ar: 'بدأت عملية تسعير أحدث؛ حدّث الصفحة.',
    en: 'A newer pricing run has started; refresh the page.',
    ckb: 'کارێکی نوێتری نرخدانان دەستی پێکردووە؛ پەڕەکە نوێ بکەرەوە.',
  },
  PRICING_NOT_MANAGED: {
    ar: 'هذا المنتج لا يستخدم التسعير التلقائي.',
    en: 'This product does not use automatic pricing.',
    ckb: 'ئەم بەرهەمە نرخدانانی خۆکار بەکارناهێنێت.',
  },
  PRICING_SET_TOO_LARGE: {
    ar: 'التغيير يشمل منتجات أكثر من المسموح في عملية واحدة؛ قسّمه حسب القسم.',
    en: 'This change covers more products than one run allows; split it by category.',
    ckb: 'ئەم گۆڕانکارییە بەرهەمی زیاتر لەوە دەگرێتەوە کە یەک کار ڕێگەی پێدەدات؛ بەپێی بەش دابەشی بکە.',
  },
  LOT_PRODUCT_MISMATCH: {
    ar: 'هذه الدفعة لمنتج آخر.',
    en: 'That batch belongs to another product.',
    ckb: 'ئەو وەجبەیە هی بەرهەمێکی ترە.',
  },
  // MVP plan V14: the one §6.1 code S1 did not land, added by the first route
  // that validates a pricing input (P1's what-if). `{field}` is the field's
  // NAME, filled from `details.field` — never its value.
  PRICING_INPUT_INVALID: {
    ar: 'قيمة غير صالحة في الحقل «{field}».',
    en: 'Invalid value in “{field}”.',
    ckb: 'بەهایەکی نادروست لە خانەی «{field}».',
  },
  CENTRAL_RATES_MOVED: {
    ar: 'أسعار الصرف والشحن المركزية تُعدّل من شاشة «التسعير والشحن» فقط.',
    en: 'Central exchange and shipping rates are edited only on the Pricing & Shipping screen.',
    ckb: 'نرخە ناوەندییەکانی ئاڵوگۆڕ و ناردن تەنها لە شاشەی «نرخدانان و ناردنی بەرهەم» دەستکاری دەکرێن.',
  },

  // ---- adversarial review amendments (critique-2 §6) ----------------------
  PRICING_LARGE_CHANGE_CONFIRM: {
    ar: 'هذا التغيير كبير (أكثر من ١٥٪ عن القيمة الحالية). راجع المعاينة ثم أكّد التغيير الكبير صراحةً.',
    en: 'This is a large change (more than 15% from the current value). Review the preview, then confirm the large change explicitly.',
    ckb: 'ئەم گۆڕانکارییە گەورەیە (زیاتر لە ١٥٪ لە بەهای ئێستا). پێشبینینەکە بپشکنە، پاشان بە ڕوونی گۆڕانکارییە گەورەکە پشتڕاست بکەرەوە.',
  },
  PRICING_PINS_BELOW_TARGET_ACK: {
    ar: 'بعد هذا التغيير ستصبح أسعار مثبتة يدوياً أقل من ربحك المستهدف. راجع القائمة وأكّد أنك تبقيها كما هي.',
    en: 'After this change, some manually pinned prices will fall below your target profit. Review the list and confirm you are keeping them as they are.',
    ckb: 'دوای ئەم گۆڕانکارییە هەندێک نرخی جێگیرکراوی دەستی لە قازانجی ئامانجت کەمتر دەبن. لیستەکە بپشکنە و پشتڕاستی بکەرەوە کە وەک خۆیان دەیانهێڵیتەوە.',
  },
  PRICING_RUN_MARK_ERRONEOUS_REFUSED: {
    ar: 'لا يمكن تعليم هذه العملية كخاطئة: يجب أن تكون انتهت خلال آخر ٢٤ ساعة وأن تعقبها عملية تسعير أحدث.',
    en: "This run can't be marked as erroneous: it must have finished within the last 24 hours and be followed by a newer pricing run.",
    ckb: 'ناتوانرێت ئەم کارە وەک هەڵە دیاری بکرێت: دەبێت لە ٢٤ کاتژمێری ڕابردوودا تەواو بووبێت و کارێکی نرخدانانی نوێتر دوای کەوتبێت.',
  },
  PRICE_PROTECTION_MANUAL_REVIEW: {
    ar: 'لا يمكن مقارنة سعر هذا المنتج تلقائياً. سيراجع فريق الدعم طلبك يدوياً.',
    en: "This product's price can't be compared automatically. Support will review your claim manually.",
    ckb: 'نرخی ئەم بەرهەمە ناتوانرێت بە شێوەی خۆکار بەراورد بکرێت. تیمی پشتگیری داواکەت بە دەستی دەپشکنێت.',
  },
  PREORDER_LINK_SKIP_OWNER_ONLY: {
    ar: 'تخطّي ربط الطلبات المسبقة بهذه الدفعة للأدمن الرئيسي فقط.',
    en: 'Only the main admin can skip linking pre-orders to this batch.',
    ckb: 'تەنها بەڕێوەبەری سەرەکی دەتوانێت بەستنەوەی پێشداواکارییەکان بەم وەجبەیە بپەڕێنێت.',
  },
  OFFER_FIXED_NOT_FOR_ENGINE: {
    ar: 'السعر الثابت للعرض لا يصلح لمنتج يُسعَّر تلقائياً؛ استخدم خصماً بالنسبة أو بالمبلغ.',
    en: "A fixed offer price can't be used on an automatically priced product; use a percentage or amount discount.",
    ckb: 'نرخی جێگیری ئۆفەر بۆ بەرهەمێکی نرخدانانی خۆکار ناگونجێت؛ داشکاندنی ڕێژەیی یان بڕێکی دیاریکراو بەکاربهێنە.',
  },

  // ---- master plan v2 check §3.9: codes later steps raise ------------------
  PRICING_CLEAR_INCOMPLETE_CONFIRM: {
    ar: 'مسح هذه القيمة يترك تسعير المنتج غير مكتمل، فلا يستطيع النظام حساب سعره بعد الآن. أكّد ذلك صراحةً إن كنت تقصده.',
    en: "Clearing this value leaves the product's pricing incomplete, and the system can no longer calculate its price. Confirm explicitly if you mean it.",
    ckb: 'سڕینەوەی ئەم بەهایە نرخدانانی بەرهەمەکە ناتەواو دەهێڵێتەوە و ئیتر سیستەمەکە ناتوانێت نرخەکەی هەژمار بکات. ئەگەر مەبەستتە، بە ڕوونی پشتڕاستی بکەرەوە.',
  },
  PRICING_MEASURES_UNCONFIRMED: {
    ar: 'وزن هذا المنتج أو أبعاده مأخوذة من المواصفات العامة ولم تؤكَّد بعد. راجعها وأكّدها قبل حفظ أسعار المنتج الجديدة.',
    en: "This product's weight or dimensions come from its public specifications and are not confirmed yet. Review and confirm them before saving the product's new prices.",
    ckb: 'کێش یان ئەندازەکانی ئەم بەرهەمە لە تایبەتمەندییە گشتییەکانەوە وەرگیراون و هێشتا پشتڕاست نەکراونەتەوە. پێش پاشەکەوتکردنی نرخە نوێیەکانی بەرهەمەکە بیانپشکنە و پشتڕاستیان بکەرەوە.',
  },
  // Retired by owner decision 8 (2026-10-09): never raised. There is no gate
  // and no switch — the save that completes a product's data adopts the
  // engine (DECISIONS row 191). Both codes stay because the contract only
  // grows; tests/programmeRefusals.test.ts holds that nothing raises them.
  PRICING_GATE_ITEMS_MISSING: {
    ar: 'لم تُقبل كل بنود التفعيل الأول للتسعير التلقائي. راجع كل بند وأشّر عليه، ثم أكّد من جديد.',
    en: 'Not every item for the first activation of automatic pricing was accepted. Review and tick each item, then confirm again.',
    ckb: 'هەموو بڕگەکانی یەکەم چالاککردنی نرخدانانی خۆکار قبوڵ نەکراون. هەر بڕگەیەک بپشکنە و نیشانەی لێ بدە، پاشان دووبارە پشتڕاستی بکەرەوە.',
  },
  PRICING_GATE_NOT_CONFIRMED: {
    ar: 'لم يؤكّد الأدمن الرئيسي بعد بنود التفعيل الأول للتسعير التلقائي، فلا يمكن تفعيله لأي منتج قبل ذلك.',
    en: 'The main admin has not yet confirmed the first-activation items for automatic pricing, so it cannot be turned on for any product before that.',
    ckb: 'بەڕێوەبەری سەرەکی هێشتا بڕگەکانی یەکەم چالاککردنی نرخدانانی خۆکاری پشتڕاست نەکردووەتەوە، بۆیە پێش ئەوە بۆ هیچ بەرهەمێک چالاک ناکرێت.',
  },

  // ---- serial scan at preparation (landing round 4, R2) --------------------
  // A non-owner's catalog edit or product save re-checks, inside its own
  // batch, that no product's need for a serial changed under it
  // (`serialAnswerFence`, worker/lib/serialPolicy.ts). When something else
  // changed the sections or the products filed under them between its reads
  // and its write, nothing is written and the admin is asked to reload.
  SERIAL_FILING_CHANGED: {
    ar: 'تغيّرت الأقسام أو المنتجات المصنّفة فيها أثناء الحفظ، فلم يُحفظ شيء. أعد تحميل الصفحة ثم حاول مرة أخرى.',
    en: 'The sections, or the products filed under them, changed while saving, so nothing was saved. Reload the page and try again.',
    ckb: 'بەشەکان، یان ئەو بەرهەمانەی لەژێریاندا دانراون، لە کاتی پاشەکەوتکردندا گۆڕان، بۆیە هیچ پاشەکەوت نەکرا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },

  // ---- FX programme plan §8: the exchange rates (FX-1) and the codes the
  // ---- later FX pushes raise (FX-2, FX-3), landed with their sentences now
  // ---- so no push ships a refusal in one language.
  FX_REFRESH_IN_PROGRESS: {
    ar: 'يجري تحديث الأسعار الآن — أعد المحاولة بعد لحظات',
    en: 'Rates are being refreshed right now — try again in a moment',
    ckb: 'نرخەکان ئێستا نوێ دەکرێنەوە — دوای چەند چرکەیەک دووبارە هەوڵ بدەرەوە',
  },
  FX_REVIEW_NOT_PENDING: {
    ar: 'لا يوجد سعر بانتظار المراجعة',
    en: 'No rate is waiting for review',
    ckb: 'هیچ نرخێک چاوەڕێی پێداچوونەوە نییە',
  },
  FX_PAIR_MANUAL: {
    ar: 'هذا السعر يدوي؛ التحديث التلقائي لا يغيّره',
    en: 'This rate is manual; automatic updates never change it',
    ckb: 'ئەم نرخە دەستییە؛ نوێکردنەوەی خۆکار نایگۆڕێت',
  },
  FX_RATE_OUT_OF_BOUNDS: {
    ar: 'السعر خارج الحدود المعقولة المضبوطة لهذا الزوج',
    en: 'The rate is outside the plausible range set for this pair',
    ckb: 'نرخەکە لە دەرەوەی ئەو مەودا گونجاوەیە کە بۆ ئەم جووتە دانراوە',
  },
  FX_RATE_NOT_SET: {
    ar: 'لا يوجد سعر معتمد لهذا الزوج بعد — اعتمد سعرًا أو أدخل سعرًا يدويًا أولًا',
    en: 'This pair has no effective rate yet — approve one or set a manual rate first',
    ckb: 'هێشتا هیچ نرخێکی کارپێکراو بۆ ئەم جووتە نییە — سەرەتا نرخێک پەسەند بکە یان نرخێکی دەستی دابنێ',
  },
  // A pricing refusal, read on «التسعير والشحن»: the Arabic says «الحساب»,
  // never «تحويل» — that is the word decision 8 retired (a product is saved,
  // never switched; DECISIONS row 191), and the tab must not carry it in any
  // sense (tests/pricingMigrationLabels.test.ts).
  PRICING_FX_RATE_MISSING: {
    ar: 'لا يوجد سعر دولار معتمد بعد، فلا يمكن الحساب بين الدينار والدولار',
    en: 'There is no effective USD rate yet, so amounts cannot be worked out between dinars and dollars',
    ckb: 'هێشتا نرخی کارپێکراوی دۆلار نییە، بۆیە بڕەکان لە نێوان دینار و دۆلاردا هەژمار ناکرێن',
  },
  FX_SNAPSHOT_IMMUTABLE: {
    ar: 'لقطة التحويل من الدينار لا تتغير إلا بتعديل جديد منك',
    en: 'The dinar conversion snapshot changes only with a new edit by you',
    ckb: 'وێنەی گۆڕینی دینار تەنها بە دەستکارییەکی نوێی تۆ دەگۆڕێت',
  },
  FX_REVIEW_STALE: {
    ar: 'هذا السعر المعلّق قديم — سيُعاد فحصه في التحديث القادم',
    en: 'This pending rate is too old — it will be checked again at the next update',
    ckb: 'ئەم نرخە چاوەڕوانکراوە کۆنە — لە نوێکردنەوەی داهاتوودا دووبارە دەپشکنرێتەوە',
  },
  FX_BOUNDS_EXCLUDE_EFFECTIVE: {
    ar: 'الحدود الجديدة تستبعد السعر المعتمد أو المعلّق حاليًا',
    en: 'The new bounds exclude the current effective or pending rate',
    ckb: 'سنوورە نوێیەکان نرخی کارپێکراو یان چاوەڕوانکراوی ئێستا دەردەکەن',
  },
  FX_DERIVED_STALE: {
    ar: 'تغيّر سعر صرف أثناء الحفظ — أعد المحاولة',
    en: 'An exchange rate changed while saving — try again',
    ckb: 'نرخێکی ئاڵوگۆڕ لە کاتی پاشەکەوتکردندا گۆڕا — دووبارە هەوڵ بدەرەوە',
  },
  PRICING_DELTA_CURRENCY_MISMATCH: {
    ar: 'لا يمكن تغيير عملة التكلفة الأساسية وفروق الخيارات بعملة أخرى — عدّلها أولًا',
    en: 'The base cost currency cannot change while option differences are in another currency — edit them first',
    ckb: 'ناتوانرێت دراوی تێچووی بنەڕەتی بگۆڕدرێت لە کاتێکدا جیاوازیی هەڵبژاردنەکان بە دراوێکی ترن — سەرەتا ئەوان دەستکاری بکە',
  },
  PRICING_INPUT_REINSERT: {
    ar: 'هذا الإدخال موجود؛ يُعدَّل ولا يُستبدل',
    en: 'This input already exists; it is edited, never replaced',
    ckb: 'ئەم داخڵکردنە هەیە؛ دەستکاری دەکرێت، نەک جێگۆڕکێ',
  },
  // ---- P-A (owner brief 2026-10-09, "Accounting Currency"): accounting stays
  // ---- in the dinars actually paid. A promotion in another currency names the
  // ---- rate it was paid at; the wallet's rate never fills the gap (fix F3).
  // ---- money-fix F3 (DECISIONS row 400): a whole-period finance read (the summary, the missing costs, the
  // ---- exports) over a range of more than 5,000 delivered orders is refused, never cut.
  RANGE_TOO_WIDE: {
    ar: 'الفترة تضم طلبات كثيرة جدًا. اختر فترة أضيق',
    en: 'This period holds too many orders. Choose a shorter period',
    ckb: 'ئەم ماوەیە داواکاریی زۆر زۆری تێدایە. ماوەیەکی کورتتر هەڵبژێرە',
  },
  PROMOTION_RATE_REQUIRED: {
    ar: 'أدخل سعر التحويل الذي دفعته فعلًا لهذا الترويج',
    en: 'Enter the exchange rate you actually paid for this promotion',
    ckb: 'ئەو نرخی گۆڕینەوەیە بنووسە کە بەڕاستی بۆ ئەم بانگەشەیە داتە',
  },
  BATCH_COST_IMMUTABLE: {
    ar: 'تكلفة الدفعة ثابتة ولا تتغير',
    en: 'A batch cost is fixed and never changes',
    ckb: 'تێچووی وەجبە جێگیرە و هەرگیز ناگۆڕێت',
  },
  // ---- migration 0181: the engine core's database refusals (USD design §10) ----
  // A product moves onto the engine (or back) only inside the owner's pricing
  // save, which carries the mode token; any other write of the mode is refused.
  PRICING_MODE_ENGINE_ONLY: {
    ar: 'طريقة تسعير المنتج لا تتغير إلا بحفظ تسعيره من شاشة «التسعير والشحن».',
    en: "A product's pricing mode changes only when its pricing is saved on the Pricing & Shipping screen.",
    ckb: 'شێوازی نرخدانانی بەرهەم تەنها کاتێک دەگۆڕێت کە نرخدانانەکەی لە شاشەی «نرخدانان و ناردنی بەرهەم» پاشەکەوت بکرێت.',
  },
  // The engine price and exchange rate an order line was bought at (owner
  // decision 6) are written once, with the line, and never changed.
  ORDER_SNAPSHOT_IMMUTABLE: {
    ar: 'السعر وسعر الصرف المسجَّلان على الطلب وقت الشراء ثابتان ولا يتغيران.',
    en: 'The price and exchange rate recorded on an order at purchase are fixed and never change.',
    ckb: 'ئەو نرخ و نرخی ئاڵوگۆڕەی لە کاتی کڕیندا لەسەر داواکارییەکە تۆمار کراون جێگیرن و هەرگیز ناگۆڕێن.',
  },
  // ---- the procurement card's pricing (USD design §3.1, §5.4) ----
  // A purchase feeds the product's current costs only once it is confirmed
  // (ordered, partly or fully received) with a FINAL cost; details carry the
  // reason code only ('status' | 'estimated' | 'no_lines'), never a value.
  PRICING_PURCHASE_NOT_ELIGIBLE: {
    ar: 'لا يمكن اعتماد هذا الشراء في التسعير: يجب أن يكون مؤكدًا وتكلفته نهائية.',
    en: 'This purchase cannot be applied to pricing: it must be confirmed and its cost final.',
    ckb: 'ناتوانرێت ئەم کڕینە لە نرخداناندا جێبەجێ بکرێت: دەبێت پشتڕاستکرابێتەوە و تێچووەکەی کۆتایی بێت.',
  },
  // ---- «تغيير الاسم»: a purchase's name at any status (owner request 2026-10-10) ----
  // `PATCH /api/admin/procurement/documents/:id/name`. The name is
  // `purchase_orders.invoice_no` («اسم الشراء أو رقم الفاتورة»); neither
  // sentence repeats the name typed.
  PURCHASE_NAME_TOO_LONG: {
    ar: 'اسم الشراء أطول من 120 حرفًا.',
    en: 'The purchase name is longer than 120 characters.',
    ckb: 'ناوی کڕینەکە لە 120 پیت درێژترە.',
  },
  // ---- the purchase document's exchange rate (Pricing V2 V2-0 F4, DECISIONS row 224) ----
  // `POST|PUT /api/admin/procurement/documents` in USD, EUR or CNY. The rate
  // is checked against the approved central rate the engine prices at
  // (worker/lib/pricingEngine/procurementRate.ts); neither sentence names a rate.
  PURCHASE_RATE_NOT_APPROVED: {
    ar: 'لا يوجد سعر صرف مركزي معتمد لعملة هذا الشراء؛ اعتمده أولًا من شاشة «التسعير والشحن» ثم احفظ الشراء.',
    en: 'There is no approved central exchange rate for this purchase’s currency; approve one on the Pricing & Shipping screen first, then save the purchase.',
    ckb: 'هیچ نرخێکی ناوەندیی پەسەندکراوی ئاڵوگۆڕ بۆ دراوی ئەم کڕینە نییە؛ سەرەتا لە شاشەی «نرخدانان و ناردنی بەرهەم» پەسەندی بکە، پاشان کڕینەکە پاشەکەوت بکە.',
  },
  PURCHASE_RATE_CONFIRM_REQUIRED: {
    ar: 'سعر الصرف المكتوب يبتعد أكثر من 6٪ عن السعر المركزي المعتمد. راجعه، أو أكّد أنه السعر المدفوع فعلًا ثم احفظ مرة أخرى.',
    en: 'The exchange rate entered is more than 6% away from the approved central rate. Check it, or confirm it is the rate actually paid and save again.',
    ckb: 'ئەو نرخی ئاڵوگۆڕەی نووسراوە زیاتر لە 6٪ لە نرخی ناوەندیی پەسەندکراو دوورە. بیپشکنەرەوە، یان پشتڕاستی بکەرەوە کە ئەمە ئەو نرخەیە کە بە ڕاستی دراوە و دووبارە پاشەکەوتی بکە.',
  },
  INCOMING_CHANGED: {
    ar: 'تغيّر سجل الشراء أو الاستلام؛ حدّث الصفحة وراجع البيانات قبل إعادة المحاولة.',
    en: 'The purchase or receipt changed; refresh the page and review it before trying again.',
    ckb: 'تۆماری کڕین یان وەرگرتن گۆڕا؛ پەڕەکە نوێ بکەرەوە و پێش هەوڵدانەوە زانیارییەکان بپشکنە.',
  },
  PURCHASE_NAME_CHANGED: {
    ar: 'تغيّر اسم الشراء في مكان آخر؛ حدّث الصفحة وأعد المحاولة.',
    en: 'The purchase name changed elsewhere; refresh the page and try again.',
    ckb: 'ناوی کڕینەکە لە شوێنێکی ترەوە گۆڕا؛ پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.',
  },
  // ---- the investment remainder (owner request 2026-10-10) ----
  // Confirming an investor-funded purchase fixes its funding: the remainder
  // that returns to the investor's «أرباحي» is computed from the cost at that
  // moment and never changes, and a funded purchase cannot be received with an
  // estimated cost. So the confirm asks for the final cost first; a draft
  // still saves with an estimated cost.
  INVESTMENT_NEEDS_FINAL_COST: {
    ar: 'ثبّت التكلفة النهائية قبل تأكيد شراء ممول من مستثمر؛ يُحسب منها فائض التمويل ولا يتغير بعدها.',
    en: 'Set the final cost before confirming an investor-funded purchase; the funding surplus is computed from it and does not change afterwards.',
    ckb: 'پێش پشتڕاستکردنەوەی کڕینێکی پارەدارکراو لەلایەن وەبەرهێنەرەوە تێچووی کۆتایی جێگیر بکە؛ زیادەی پارەدارکردن لێیەوە هەژمار دەکرێت و دواتر ناگۆڕێت.',
  },
  // A purchase keeps the one funding agreement it was confirmed with (the
  // agreement is immutable); saving it again with investor funding is refused
  // here instead of failing on the database's own key.
  INVESTMENT_AGREEMENT_EXISTS: {
    ar: 'لهذا الشراء اتفاق تمويل محفوظ؛ أنشئ شراءً جديدًا لتغيير التمويل.',
    en: 'This purchase already has a saved funding agreement; create a new purchase to change the funding.',
    ckb: 'ئەم کڕینە ڕێککەوتنی پارەدارکردنی پاشەکەوتکراوی هەیە؛ بۆ گۆڕینی پارەدارکردن کڕینێکی نوێ دروست بکە.',
  },
  // ---- «حذف نهائي» of a purchase (owner request 2026-11-17) ----
  // POST /api/admin/procurement/documents/:id/delete removes a cancelled
  // purchase or an unconfirmed draft and its own rows, owner only. Anything
  // real that hangs on it keeps it in the register: a receipt, money, investor
  // funding, a registered serial. A stale screen hears INCOMING_CHANGED.
  PURCHASE_DELETE_STATUS: {
    ar: 'يُحذف نهائيًا الشراء الملغى أو المسودة غير المؤكدة فقط. إن لم يُستلم منه شيء فأغلق المتبقي أولًا.',
    en: 'Only a cancelled purchase or an unconfirmed draft can be deleted permanently. If nothing of it was received, close the remainder first.',
    ckb: 'تەنها کڕینێکی هەڵوەشاوە یان ڕەشنووسێکی پشتڕاستنەکراوە بە یەکجاری دەسڕدرێتەوە. ئەگەر هیچی لێ وەرنەگیراوە، سەرەتا ماوەکەی دابخە.',
  },
  PURCHASE_DELETE_RECEIVED: {
    ar: 'استُلمت بضاعة من هذا الشراء أو سُجّل له استلام؛ يبقى في السجل ولا يُحذف.',
    en: 'Goods from this purchase were received or a receipt was recorded for it; it stays in the register and cannot be deleted.',
    ckb: 'بەرهەم لەم کڕینە وەرگیراوە یان وەرگرتنێکی بۆ تۆمار کراوە؛ لە تۆمارەکەدا دەمێنێتەوە و ناسڕدرێتەوە.',
  },
  PURCHASE_DELETE_PAID: {
    ar: 'لهذا الشراء دفعة للمورد أو قيد محاسبي؛ يبقى في السجل ولا يُحذف.',
    en: 'This purchase has a supplier payment or an accounting entry; it stays in the register and cannot be deleted.',
    ckb: 'ئەم کڕینە پارەدانێکی دابینکەر یان تۆمارێکی ژمێریاری هەیە؛ لە تۆمارەکەدا دەمێنێتەوە و ناسڕدرێتەوە.',
  },
  PURCHASE_DELETE_FUNDED: {
    ar: 'لهذا الشراء تمويل أو اتفاق مستثمر؛ يبقى في السجل ولا يُحذف.',
    en: 'This purchase has investor funding or an investment agreement; it stays in the register and cannot be deleted.',
    ckb: 'ئەم کڕینە پارەدارکردن یان ڕێککەوتنی وەبەرهێنەری هەیە؛ لە تۆمارەکەدا دەمێنێتەوە و ناسڕدرێتەوە.',
  },
  PURCHASE_DELETE_SERIALS: {
    ar: 'سُجّلت أرقام تسلسلية لقطع هذا الشراء؛ يبقى في السجل ولا يُحذف.',
    en: 'Serial numbers were registered for this purchase’s units; it stays in the register and cannot be deleted.',
    ckb: 'ژمارەی زنجیرەیی بۆ پارچەکانی ئەم کڕینە تۆمار کراوە؛ لە تۆمارەکەدا دەمێنێتەوە و ناسڕدرێتەوە.',
  },
  PURCHASE_DELETE_LINKED: {
    ar: 'ما زال سجل آخر مرتبطًا بهذا الشراء؛ لم يُحذف شيء.',
    en: 'Another record is still linked to this purchase; nothing was deleted.',
    ckb: 'هێشتا تۆمارێکی تر بەم کڕینەوە بەستراوە؛ هیچ شتێک نەسڕایەوە.',
  },
  // A purchase cannot be received until its freight costs are stated (a
  // receipt freezes the lot's cost). WHICH cost is missing — or that it is a
  // cost at all — is the owner's to read (DECISIONS row 220: the receive
  // preview named the blank boxes to every admin); anyone else who would
  // receive it is told only that it waits for the owner.
  RECEIVE_AWAITS_OWNER: {
    ar: 'هذا الشراء بانتظار الأدمن الرئيسي قبل استلامه؛ اطلب منه إكماله.',
    en: 'This purchase is waiting for the main admin before it can be received; ask them to complete it.',
    ckb: 'ئەم کڕینە چاوەڕێی بەڕێوەبەری سەرەکییە پێش ئەوەی وەربگیرێت؛ داوای لێبکە تەواوی بکات.',
  },
  // A lot count that FINDS units (goes up) moves the inventory journal and,
  // on an investor-funded purchase, the investor's capital — a correction the
  // owner alone can judge, and one the server refuses outright when it exceeds
  // the documented loss. Refusing that only for an investor-funded lot told a
  // staff counter the lot was investor-funded and costed (DECISIONS row 220);
  // posting it for them instead let a staff counter book what the owner is
  // refused. So every upward lot count by anyone but the owner hears this one
  // answer, whatever the lot's cost or funding; a count that finds fewer
  // units posts as before.
  LOT_COUNT_UP_OWNER_ONLY: {
    ar: 'جرد دفعة يجد وحدات أكثر مما تسجّله الدفعة يثبّته الأدمن الرئيسي فقط؛ اطلب منه تثبيته.',
    en: 'A lot count that finds more units than the lot records is posted by the main admin only; ask them to post it.',
    ckb: 'ژماردنی وەجبەیەک کە یەکەی زیاتر لە تۆمارەکەی وەجبەکە دەدۆزێتەوە تەنها بەڕێوەبەری سەرەکی تۆماری دەکات؛ داوای لێبکە تۆماری بکات.',
  },
  // «تصحيح الفرق» (POST /api/admin/stock-operations/reconcile) never writes off
  // units of an investor-funded batch: the investor's capital loss is posted
  // only by the lot count on that batch, so the row is refused and sent there.
  RECONCILE_INVESTOR_LOT: {
    ar: 'التصحيح يُخرج وحدات من دفعة ممولة من مستثمر؛ صحّح هذا البند بـ«جرد الدفعة» على تلك الدفعة ليُسجَّل أثره على رأس مال المستثمر.',
    en: 'This fix would write off units from an investor-funded batch; correct this row with a lot count on that batch so the investor’s capital loss is recorded.',
    ckb: 'ئەم چاککردنە یەکە لە وەجبەیەک دەردەکات کە وەبەرهێنەر پارەی داوە؛ ئەم ڕیزە بە «ژماردنی وەجبە» لەسەر ئەو وەجبەیە چاک بکە تا کاریگەرییەکەی لەسەر سەرمایەی وەبەرهێنەر تۆمار بکرێت.',
  },
  // ---- Pricing V2 (docs/PRICING-V2.md; DECISIONS rows 221, 233; spec §2.8, §3.10) ----
  // Landed whole with migration 0189 so no later V2 stage ships a refusal in one
  // language. Every one carries `details.section` (3 or 5) and, where there is
  // one, the scope and id it names — never a value. The three database codes
  // (fees, the reserved option id, the legacy snapshot) cross as a 409 through
  // worker/lib/pricingDbRefusals.ts.
  PRICING_V2_MANAGED: {
    ar: 'هذا المنتج يُسعَّر بالدولار — عدّل من قسم الأسعار',
    en: 'This product is priced in US dollars — edit it in the Prices section',
    ckb: 'ئەم بەرهەمە بە دۆلار نرخ دەدرێت — لە بەشی نرخەکانەوە دەستکاری بکە',
  },
  PRICING_V2_OWNER_ONLY: {
    ar: 'أسعار هذا المنتج تُحسب من التكلفة؛ يعدّلها المالك فقط',
    en: 'This product is priced from cost; only the owner can change it',
    ckb: 'نرخی ئەم بەرهەمە لە تێچووەوە دەژمێردرێت؛ تەنها خاوەن دەستکاری دەکات',
  },
  PRICING_V2_FEES_RETIRED: {
    ar: 'لا توجد زيادات أو عمولات على منتج مسعّر بالدولار',
    en: 'Dollar-priced products carry no surcharge or commission',
    ckb: 'هیچ زیادە و کۆمیسیۆنێک لەسەر بەرهەمی نرخدراو بە دۆلار نییە',
  },
  PRICING_V2_NO_MANUAL: {
    ar: 'لا يعود منتج مسعّر بالدولار إلى التسعير اليدوي',
    en: 'A dollar-priced product cannot return to manual pricing',
    ckb: 'بەرهەمی نرخدراو بە دۆلار ناگەڕێتەوە بۆ نرخدانانی دەستی',
  },
  PRICING_V2_DISCOUNT_TOO_LARGE: {
    ar: 'خصم الطلب المسبق أكبر من سعر البيع المباشر',
    en: 'The pre-order discount is larger than the direct-sale price',
    ckb: 'داشکاندنی پێشداواکردن لە نرخی فرۆشتنی ڕاستەوخۆ زیاترە',
  },
  PRICING_V2_PRICE_MISSING: {
    ar: 'لا يوجد سعر بعد — أكمل قسم الأسعار',
    en: 'No price yet — complete the Prices section',
    ckb: 'هێشتا نرخ نییە — بەشی نرخەکان تەواو بکە',
  },
  PRICING_V2_SCOPE_INVALID: {
    ar: 'هذا الاستثناء لا يخص هذا المنتج',
    en: 'This exception does not belong to this product',
    ckb: 'ئەم حاڵەتە تایبەتە هی ئەم بەرهەمە نییە',
  },
  // The clean start (DECISIONS row 222, spec addendum A.13): a product with no complete V2 price yet —
  // hidden from every customer until it is priced in section ٣ and published.
  PRICING_V2_NEEDS_PRICING: {
    ar: 'هذا المنتج يحتاج تسعيرًا جديدًا بالدولار — أكمل قسم الأسعار',
    en: 'This product needs new dollar pricing — complete the Prices section',
    ckb: 'ئەم بەرهەمە پێویستی بە نرخدانانی نوێ بە دۆلار هەیە — بەشی نرخەکان تەواو بکە',
  },
  // Migration 0189's reserved option id: '*' is the option-less product's
  // stored SKU key ('o:*'), so no option value may take it.
  OPTION_ID_RESERVED: {
    ar: 'هذا المعرّف محجوز للنظام؛ اختر معرّفًا آخر للخيار',
    en: 'This id is reserved by the system; choose another id for the option',
    ckb: 'ئەم ناسنامەیە بۆ سیستەم پارێزراوە؛ ناسنامەیەکی تر بۆ هەڵبژاردنەکە هەڵبژێرە',
  },
  // Migration 0189's legacy snapshot: the old prices kept at the move to dollar
  // pricing are append-only (never edited, replaced or deleted while the product exists).
  PRICING_SNAPSHOT_IMMUTABLE: {
    ar: 'الأسعار القديمة المحفوظة عند النقل إلى الدولار ثابتة ولا تتغير.',
    en: 'The old prices saved at the move to dollar pricing are fixed and never change.',
    ckb: 'ئەو نرخە کۆنانەی لە کاتی گواستنەوە بۆ دۆلار پاشەکەوت کران جێگیرن و هەرگیز ناگۆڕێن.',
  },
  // Migration 0190 (the clean start, D1): a confirmed purchase's price review is decided once.
  PRICING_REVIEW_DECIDED: {
    ar: 'تمت مراجعة هذه التكلفة من قبل',
    en: 'This cost was already reviewed',
    ckb: 'ئەم تێچووە پێشتر پێداچوونەوەی بۆ کراوە',
  },
  // DECISIONS row 249: the review of a purchase that was cancelled is never applied.
  PRICING_REVIEW_PURCHASE_CANCELLED: {
    ar: 'أُلغي هذا الشراء؛ لا تُعتمد تكلفته.',
    en: 'This purchase was cancelled; its cost cannot be applied.',
    ckb: 'ئەم کڕینە هەڵوەشێنرایەوە؛ تێچووەکەی پەسەند ناکرێت.',
  },
  // DECISIONS row 249: a product's stock level never changes under batches on the shelf or open purchases.
  INVENTORY_MODE_HAS_STOCK: {
    ar: 'لا يمكن تغيير مستوى المخزون: توجد قطع على الرف أو شحنات مفتوحة تحت المستوى الحالي. بِع القطع أو سوِّها وأغلق الشحنات المفتوحة أولًا.',
    en: 'The stock level cannot change: units are on the shelf or purchases are open under the current level. Sell or adjust those units and close the open purchases first.',
    ckb: 'ئاستی کۆگا ناگۆڕدرێت: پارچە لەسەر ڕەفەن یان کڕینی کراوە هەن لەژێر ئاستی ئێستادا. سەرەتا ئەو پارچانە بفرۆشە یان ڕێکیان بخە و کڕینە کراوەکان دابخە.',
  },
  // Catalog-only products and price requests (DECISIONS rows 239 (3)-(4) and 240, migration 0193): a
  // product a customer can see but not buy yet (no V2 price, or a commercial completeness gap), and the
  // signed-in «طلب السعر» door's own answers.
  PRICE_NOT_AVAILABLE: {
    ar: 'سعر هذا المنتج غير متوفر حالياً، فلا يمكن شراؤه الآن. اطلب السعر ونخبرك عند توفره.',
    en: "This product's price is not available yet, so it cannot be bought now. Request the price and we will tell you when it is ready.",
    ckb: 'نرخی ئەم بەرهەمە هێشتا بەردەست نییە، بۆیە ئێستا ناتوانرێت بکڕدرێت. داوای نرخ بکە و کاتێک ئامادە بوو ئاگادارت دەکەینەوە.',
  },
  PRICE_REQUEST_SELECTION_REQUIRED: {
    ar: 'اختر الخيارات المطلوبة أولاً.',
    en: 'Choose the required options first.',
    ckb: 'سەرەتا هەڵبژاردنە پێویستەکان دیاری بکە.',
  },
  PRICE_REQUEST_SELECTION_INVALID: {
    ar: 'هذا الاختيار غير موجود في هذا المنتج.',
    en: 'That choice is not part of this product.',
    ckb: 'ئەم هەڵبژاردنە بەشێک نییە لەم بەرهەمە.',
  },
  PRICE_REQUEST_ALREADY_PRICED: {
    ar: 'هذا الاختيار صار له سعر، ويمكنك شراؤه الآن.',
    en: 'This choice has a price now; you can buy it.',
    ckb: 'ئەم هەڵبژاردنە ئێستا نرخی هەیە و دەتوانیت بیکڕیت.',
  },
  PRICE_REQUEST_LIMIT: {
    ar: 'لديك طلبات سعر مفتوحة كثيرة. اسحب بعضها ثم حاول مجدداً.',
    en: 'You have too many open price requests. Withdraw some and try again.',
    ckb: 'داواکارییە کراوەکانی نرخت زۆرن. هەندێکیان بکشێنەوە و دووبارە هەوڵ بدەرەوە.',
  },
  PRICE_REQUESTS_UNAVAILABLE: {
    ar: 'طلب السعر غير متاح الآن، حاول لاحقاً.',
    en: 'Price requests are not available right now; please try later.',
    ckb: 'داواکردنی نرخ لە ئێستادا بەردەست نییە؛ تکایە دواتر هەوڵ بدەرەوە.',
  },
  // The import stock gate (Bambu import spec §B.10, §C.11; DECISIONS row 241; owner decision L-16): a product
  // the catalogue import created carries no stock decision until the owner chooses «تتبّع الكمية» or «بلا تتبّع
  // (حسب الطلب)», and the Pricing V2 write refuses to publish it until then (worker/lib/importStock.ts).
  IMPORT_STOCK_NOT_CONFIGURED: {
    ar: 'حدّد طريقة المخزون لهذا المنتج المستورد قبل نشر سعره.',
    en: "Set this imported product's stock mode before publishing its price.",
    ckb: 'پێش بڵاوکردنەوەی نرخ، شێوازی کۆگای ئەم بەرهەمە هاوردەکراوە دیاری بکە.',
  },
  IMPORT_STOCK_TRACKED_EMPTY: {
    ar: 'لتتبّع الكمية أدخل كمية المخزون أولاً.',
    en: 'To track quantity, enter the stock quantity first.',
    ckb: 'بۆ بەدواداچوونی بڕ، سەرەتا بڕی کۆگا بنووسە.',
  },
  STOCK_RECOUNT_REQUIRED: {
    ar: 'يلزم مطابقة مخزون النسخة مع دفعاتها وحجوزاتها السابقة قبل الاستلام.',
    en: 'Reconcile this selection’s stock with its existing lots and reservations before receiving.',
    ckb: 'پێش وەرگرتن، کۆگای ئەم هەڵبژاردەیە لەگەڵ پارت و بڕە گیراوەکانی پێشووی بەراورد و ڕێک بخە.',
  },
  // «بلا تتبّع (حسب الطلب)» sells by pre-order only: a direct sale needs a recorded stock (worker/routes/products.ts
  // `directUsable`), so the choice is refused while the product offers no pre-order — it would publish a price no
  // customer can order.
  IMPORT_STOCK_UNTRACKED_NEEDS_PREORDER: {
    ar: '«بلا تتبّع» يعني البيع بالطلب المسبق: فعّل الطلب المسبق لهذا المنتج أولاً، أو اختر «تتبّع الكمية».',
    en: '"Untracked" sells by pre-order: enable pre-order for this product first, or choose "Track quantity".',
    ckb: '«بێ بەدواداچوون» واتە فرۆشتن بە پێشداواکردن: سەرەتا پێشداواکردن بۆ ئەم بەرهەمە چالاک بکە، یان «بەدواداچوونی بڕ» هەڵبژێرە.',
  },
} as const satisfies Record<string, CostRefusal>;

export type CostRefusalCode = keyof typeof COST_REFUSALS;

/** True for a code this contract owns. */
export function isCostRefusalCode(code: unknown): code is CostRefusalCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(COST_REFUSALS, code);
}

/** The sentence a server refusal carries: the Arabic, then the English. The client renders by code. */
export function serverMessage(code: CostRefusalCode): string {
  const entry: CostRefusal = COST_REFUSALS[code];
  return `${entry.ar} / ${entry.en}`;
}

/**
 * The server sentence for the EXISTING `PRODUCT_UNAVAILABLE` (a customer, guest
 * or merchant asking about a product whose price is not ready). The client
 * keeps rendering that code through its own cart wording (master plan F19);
 * this is only the fallback the response carries.
 */
export const PRODUCT_UNAVAILABLE_SERVER_MESSAGE = 'هذا المنتج غير متوفر حالياً. / This product is currently unavailable.';
