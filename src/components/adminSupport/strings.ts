/**
 * The console's OWN words — the tabs, the message inbox and the few labels the
 * ticket queue did not already have. The ticket queue keeps reading
 * `adminMemberships/strings.ts`, where its sentences have lived since it was a
 * membership tab; nothing is copied from there, so the two cannot drift.
 *
 * SORANI. Every line is Sorani, never a copy of the Arabic (DECISIONS row 183).
 * The words follow the ones the product already uses (the order chat's «نامە»,
 * the queue's «تیکێت», the bell's «نەخوێندراوە»); the ones added in row 390
 * were written by Claude and are listed there for a native reader.
 */
export interface ConsoleStrings {
  tabTickets: string;
  tabMessages: string;
  tabComplaints: string;
  consoleLabel: string;
  waiting: string;
  messagesTitle: string;
  unreadOnly: string;
  allThreads: string;
  messagesEmpty: string;
  unreadBadge: (n: number) => string;
  image: string;
  video: string;
  audio: string;
  file: string;
  fromTeam: string;
  order: string;
  back: string;
  openImage: string;
  refresh: string;
  /** Above a queue whose order is held while somebody is choosing. */
  newLines: (n: number) => string;
  /** The keyboard, in one line. */
  keysHint: string;
  /** The second pane before a thread is chosen. */
  pickThread: string;
  pickTicket: string;
  deletedLine: string;
  reconnecting: string;
  /** «من المساعد»: what the support assistant handed over with a ticket (0209). */
  fromAssistant: string;
  hfPrinter: string;
  hfOtherPrinter: string;
  hfProblem: string;
  /** The part a fault was named in, when the customer named no symptom («مشكلة بالنوزل»). */
  hfPart: string;
  hfTried: string;
  hfCode: string;
  hfProducts: string;
  hfAttachments: string;
  // ---- the inbox (admin redesign, 2026-12-14)
  /** The inbox views. */
  viewsLabel: string;
  /** Waiting for the team (needs a reply). */
  viewWaiting: string;
  /** Tickets I hold. */
  viewMine: string;
  /** Every ticket not resolved. */
  viewOpen: string;
  /** Resolved tickets. */
  viewClosed: string;
  /** Ticket search placeholder. */
  searchTickets: string;
  /** Thread search placeholder. */
  searchThreads: string;
  /** Ticket source filter. */
  sourceLabel: string;
  sourceAll: string;
  sourceAssistant: string;
  sourceManual: string;
  /** Before the wait time. */
  waitingFor: string;
  /** Before the last-line time on a row nobody waits on. */
  lastLine: string;
  /** The gold action. */
  resolve: string;
  reopen: string;
  resolvedToast: string;
  reopenedToast: string;
  undo: string;
  /** The ⋯ menu. */
  moreActions: string;
  setState: string;
  assignToMe: string;
  assignTo: (name: string) => string;
  unassign: string;
  assignedTo: (name: string) => string;
  assignedMe: string;
  unassigned: string;
  assignedToast: (name: string) => string;
  unassignedToast: string;
  /** The first staff reply on a free ticket made it the sender's. */
  tookOnReply: string;
  copyTicketId: string;
  copyOrderId: string;
  copied: string;
  /** Opens the order in the orders tab. */
  openOrder: string;
  /** Context panel title. */
  customer: string;
  contextShow: string;
  contextHide: string;
  ctxPhone: string;
  ctxEmail: string;
  ctxSince: string;
  ctxLang: string;
  ctxMembership: string;
  ctxNoMembership: string;
  ctxUntil: (date: string) => string;
  ctxPaused: string;
  ctxOrders: string;
  ctxOrdersSummary: (total: number, open: number) => string;
  ctxNoOrders: string;
  ctxTickets: string;
  ctxNoOtherTickets: string;
  ctxRestrictions: (n: number) => string;
  ctxWallet: string;
  ctxPoints: string;
  ctxTicket: string;
  ctxSource: string;
  ctxUnit: string;
  ctxAssignee: string;
  ctxOpened: string;
  ctxChat: string;
  ctxOrderStatus: string;
  ctxLoadError: string;
  /** Composer button. */
  draftButton: string;
  draftBusy: string;
  draftOff: string;
  draftCkbOff: string;
  draftNothing: string;
  draftLimit: string;
  draftTimeout: string;
  draftUnavailable: string;
  draftOffline: string;
  draftFailed: string;
  /** Under the button: what it does. */
  draftNote: string;
  shortcutsTitle: string;
  keyMove: string;
  keyOpen: string;
  keyBack: string;
  keyNext: string;
  keyReply: string;
  keyResolve: string;
  keyAssign: string;
  keySearch: string;
  keyContext: string;
  keySend: string;
  keyHelp: string;
  shortcutsButton: string;
  /** Visible line when the live socket is down. */
  liveDown: string;
  actionFailed: string;
  notStaff: string;
  emptyWaiting: string;
  emptyMine: string;
  emptySearch: string;
  loadMore: string;
  /** Messages view: unread. */
  waitingOnly: string;
  /** Row: the team wrote last. */
  teamWrote: string;
  /** Name fallback */
  newCustomer: string;
}

export const CONSOLE_STRINGS: Record<'ar' | 'en' | 'ckb', ConsoleStrings> = {
  ar: {
    tabTickets: 'التذاكر',
    tabMessages: 'الرسائل',
    tabComplaints: 'الشكاوى',
    consoleLabel: 'الدعم',
    waiting: 'بانتظار الرد',
    messagesTitle: 'رسائل الزبائن على طلباتهم',
    unreadOnly: 'غير المقروءة',
    allThreads: 'الكل',
    messagesEmpty: 'لا توجد رسائل من الزبائن بعد.',
    unreadBadge: (n: number) => `${n} غير مقروءة`,
    image: 'صورة',
    video: 'فيديو',
    audio: 'رسالة صوتية',
    file: 'ملف',
    fromTeam: 'الفريق',
    order: 'الطلب',
    back: 'رجوع',
    openImage: 'فتح الصورة بالحجم الكامل',
    refresh: 'تحديث',
    newLines: (n: number) => `رسائل جديدة (${n})`,
    keysHint: '↑ ↓ للتنقل · Enter للفتح · Esc للرجوع · \u2066Alt+↓\u2069 للتالية',
    pickThread: 'اختر محادثة من القائمة لقراءتها والرد عليها.',
    pickTicket: 'اختر تذكرة من القائمة لقراءتها والرد عليها.',
    deletedLine: 'حُذفت هذه الرسالة',
    reconnecting: 'جارٍ إعادة الاتصال…',
    fromAssistant: 'من المساعد',
    hfPrinter: 'الطابعة',
    hfOtherPrinter: 'طابعة أخرى',
    hfProblem: 'المشكلة',
    hfPart: 'موضع المشكلة',
    hfTried: 'الخطوات التي جرّبها',
    hfCode: 'رمز الخطأ',
    hfProducts: 'المنتجات التي عُرضت عليه',
    hfAttachments: 'المرفقات',
    viewsLabel: 'عرض',
    viewWaiting: 'بانتظار ردّنا',
    viewMine: 'تذاكري',
    viewOpen: 'كل المفتوحة',
    viewClosed: 'المحلولة',
    searchTickets: 'ابحث بالاسم أو الهاتف أو رقم الطلب أو النص',
    searchThreads: 'ابحث بالاسم أو الهاتف أو رقم الطلب أو النص',
    sourceLabel: 'المصدر',
    sourceAll: 'كل المصادر',
    sourceAssistant: 'من المساعد',
    sourceManual: 'كتبها الزبون',
    waitingFor: 'ينتظر منذ',
    lastLine: 'آخر رسالة',
    resolve: 'حلّ التذكرة',
    reopen: 'إعادة فتح',
    resolvedToast: 'حُلّت التذكرة',
    reopenedToast: 'أُعيد فتح التذكرة',
    undo: 'تراجع',
    moreActions: 'إجراءات أخرى',
    setState: 'نقل الحالة إلى',
    assignToMe: 'خذها أنا',
    assignTo: (name: string) => `أسند إلى ${name}`,
    unassign: 'إلغاء الإسناد',
    assignedTo: (name: string) => `عند ${name}`,
    assignedMe: 'عندي',
    unassigned: 'غير مُسندة',
    assignedToast: (name: string) => `أُسندت إلى ${name}`,
    unassignedToast: 'أُلغي الإسناد',
    tookOnReply: 'رددت أولاً، فصارت التذكرة عندك',
    copyTicketId: 'نسخ رقم التذكرة',
    copyOrderId: 'نسخ رقم الطلب',
    copied: 'نُسخ',
    openOrder: 'فتح الطلب',
    customer: 'الزبون',
    contextShow: 'إظهار معلومات الزبون',
    contextHide: 'إخفاء معلومات الزبون',
    ctxPhone: 'الهاتف',
    ctxEmail: 'البريد',
    ctxSince: 'عضو منذ',
    ctxLang: 'لغة الحساب',
    ctxMembership: 'العضوية',
    ctxNoMembership: 'بلا عضوية',
    ctxUntil: (date: string) => `حتى ${date}`,
    ctxPaused: 'متوقفة مؤقتًا',
    ctxOrders: 'الطلبات',
    ctxOrdersSummary: (total: number, open: number) => `${total} طلب، ${open} مفتوح`,
    ctxNoOrders: 'لا طلبات من المتجر بعد',
    ctxTickets: 'تذاكر الزبون',
    ctxNoOtherTickets: 'لا تذاكر أخرى',
    ctxRestrictions: (n: number) => `${n} قيد فعّال على الحساب`,
    ctxWallet: 'الرصيد',
    ctxPoints: 'النقاط',
    ctxTicket: 'التذكرة',
    ctxSource: 'المصدر',
    ctxUnit: 'الجهاز',
    ctxAssignee: 'المسؤول عنها',
    ctxOpened: 'فُتحت',
    ctxChat: 'المحادثة',
    ctxOrderStatus: 'حالة الطلب',
    ctxLoadError: 'تعذّر تحميل معلومات الزبون.',
    draftButton: 'مسودة Claude',
    draftBusy: 'Claude يكتب مسودة…',
    draftOff: 'مسودات Claude متوقفة. يشغّلها المالك من إعدادات مساعد الدعم.',
    draftCkbOff: 'Claude لا يكتب بالكردية إلا بإذن المالك. اكتب الرد بنفسك.',
    draftNothing: 'لا رسالة من الزبون ليرد عليها.',
    draftLimit: 'وصلت مسودات Claude إلى حدّها. حاول لاحقًا.',
    draftTimeout: 'تأخّر إنشاء المسودة. أعد المحاولة أو اختر ردًا جاهزًا.',
    draftUnavailable: 'خدمة المسودات غير متاحة. راجع إعدادات مساعد الدعم.',
    draftOffline: 'تعذّر الاتصال. الردود الجاهزة متاحة.',
    draftFailed: 'تعذّر إنشاء المسودة. أعد المحاولة أو اختر ردًا جاهزًا.',
    draftNote: 'تملأ المربع فقط، ولا تُرسل شيئًا. راجعها قبل الإرسال.',
    shortcutsTitle: 'اختصارات لوحة المفاتيح',
    keyMove: 'التنقل في القائمة',
    keyOpen: 'فتح المحادثة',
    keyBack: 'الرجوع إلى القائمة',
    keyNext: 'المحادثة التالية / السابقة',
    keyReply: 'الكتابة في الرد',
    keyResolve: 'حلّ التذكرة',
    keyAssign: 'خذ التذكرة',
    keySearch: 'البحث',
    keyContext: 'إظهار أو إخفاء معلومات الزبون',
    keySend: 'إرسال (سطر جديد: Shift+Enter)',
    keyHelp: 'هذه القائمة',
    shortcutsButton: 'الاختصارات',
    liveDown: 'الاتصال المباشر متقطع — نحدّث القائمة كل بضع ثوانٍ.',
    actionFailed: 'تعذّر الحفظ. حاول مرة أخرى.',
    notStaff: 'هذا الشخص ليس من الفريق.',
    emptyWaiting: 'لا أحد ينتظر ردًا الآن.',
    emptyMine: 'لا تذاكر عندك الآن.',
    emptySearch: 'لا نتائج لهذا البحث.',
    loadMore: 'عرض المزيد',
    waitingOnly: 'بانتظار ردّنا',
    teamWrote: 'ردّ الفريق',
    newCustomer: 'زبون',
  },
  en: {
    tabTickets: 'Tickets',
    tabMessages: 'Messages',
    tabComplaints: 'Complaints',
    consoleLabel: 'Support',
    waiting: 'Awaiting a reply',
    messagesTitle: 'Customer messages about their orders',
    unreadOnly: 'Unread',
    allThreads: 'All',
    messagesEmpty: 'No customer messages yet.',
    unreadBadge: (n: number) => `${n} unread`,
    image: 'Image',
    video: 'Video',
    audio: 'Voice message',
    file: 'File',
    fromTeam: 'Staff',
    order: 'Order',
    back: 'Back',
    openImage: 'Open the full-size image',
    refresh: 'Refresh',
    newLines: (n: number) => `New messages (${n})`,
    keysHint: '↑ ↓ to move · Enter to open · Esc to go back · Alt+↓ for the next',
    pickThread: 'Choose a conversation from the list to read and answer it.',
    pickTicket: 'Choose a ticket from the list to read and answer it.',
    deletedLine: 'This message was deleted',
    reconnecting: 'Reconnecting…',
    fromAssistant: 'From the assistant',
    hfPrinter: 'Printer',
    hfOtherPrinter: 'Another printer',
    hfProblem: 'Problem',
    hfPart: 'Problem area',
    hfTried: 'Steps tried',
    hfCode: 'Error code',
    hfProducts: 'Products shown',
    hfAttachments: 'Attachments',
    viewsLabel: 'View',
    viewWaiting: 'Waiting',
    viewMine: 'Mine',
    viewOpen: 'All open',
    viewClosed: 'Closed',
    searchTickets: 'Search name, phone, order id or text',
    searchThreads: 'Search name, phone, order id or text',
    sourceLabel: 'Source',
    sourceAll: 'All sources',
    sourceAssistant: 'From the assistant',
    sourceManual: 'Written by the customer',
    waitingFor: 'Waiting',
    lastLine: 'Last message',
    resolve: 'Resolve',
    reopen: 'Reopen',
    resolvedToast: 'Ticket resolved',
    reopenedToast: 'Ticket reopened',
    undo: 'Undo',
    moreActions: 'More actions',
    setState: 'Move to',
    assignToMe: 'Assign to me',
    assignTo: (name: string) => `Assign to ${name}`,
    unassign: 'Unassign',
    assignedTo: (name: string) => `With ${name}`,
    assignedMe: 'With me',
    unassigned: 'Unassigned',
    assignedToast: (name: string) => `Assigned to ${name}`,
    unassignedToast: 'Unassigned',
    tookOnReply: 'You answered first, so this ticket is now yours',
    copyTicketId: 'Copy ticket id',
    copyOrderId: 'Copy order id',
    copied: 'Copied',
    openOrder: 'Open the order',
    customer: 'Customer',
    contextShow: 'Show customer details',
    contextHide: 'Hide customer details',
    ctxPhone: 'Phone',
    ctxEmail: 'Email',
    ctxSince: 'Member since',
    ctxLang: 'Account language',
    ctxMembership: 'Membership',
    ctxNoMembership: 'No membership',
    ctxUntil: (date: string) => `Until ${date}`,
    ctxPaused: 'Paused',
    ctxOrders: 'Orders',
    ctxOrdersSummary: (total: number, open: number) => `${total} orders, ${open} open`,
    ctxNoOrders: 'No shop orders yet',
    ctxTickets: 'Customer tickets',
    ctxNoOtherTickets: 'No other tickets',
    ctxRestrictions: (n: number) => `${n.toLocaleString('en')} active restriction(s) on the account`,
    ctxWallet: 'Wallet',
    ctxPoints: 'Points',
    ctxTicket: 'Ticket',
    ctxSource: 'Source',
    ctxUnit: 'Device',
    ctxAssignee: 'Assigned to',
    ctxOpened: 'Opened',
    ctxChat: 'Conversation',
    ctxOrderStatus: 'Order status',
    ctxLoadError: 'Could not load the customer details.',
    draftButton: 'Claude draft',
    draftBusy: 'Claude is writing a draft…',
    draftOff: 'Claude drafts are off. The owner turns them on in the support assistant settings.',
    draftCkbOff: 'Claude writes Sorani only when the owner allows it. Write this reply yourself.',
    draftNothing: 'There is no customer message to answer.',
    draftLimit: 'Claude drafts reached their limit. Try again later.',
    draftTimeout: 'The draft timed out. Retry or pick a quick reply.',
    draftUnavailable: 'Drafts are unavailable. Check the support assistant settings.',
    draftOffline: 'Could not connect. Quick replies are available.',
    draftFailed: 'Could not create a draft. Retry or pick a quick reply.',
    draftNote: 'Fills the box only; nothing is sent. Check it before sending.',
    shortcutsTitle: 'Keyboard shortcuts',
    keyMove: 'Move in the list',
    keyOpen: 'Open the conversation',
    keyBack: 'Back to the list',
    keyNext: 'Next / previous conversation',
    keyReply: 'Write the reply',
    keyResolve: 'Resolve the ticket',
    keyAssign: 'Assign the ticket to me',
    keySearch: 'Search',
    keyContext: 'Show or hide customer details',
    keySend: 'Send (new line: Shift+Enter)',
    keyHelp: 'This list',
    shortcutsButton: 'Shortcuts',
    liveDown: 'Live connection lost — the list refreshes every few seconds.',
    actionFailed: 'Could not save. Try again.',
    notStaff: 'That person is not on the team.',
    emptyWaiting: 'Nobody is waiting for a reply right now.',
    emptyMine: 'You hold no tickets right now.',
    emptySearch: 'Nothing matches this search.',
    loadMore: 'Load more',
    waitingOnly: 'Waiting',
    teamWrote: 'Team replied',
    newCustomer: 'Customer',
  },
  ckb: {
    tabTickets: 'تیکێتەکان',
    tabMessages: 'نامەکان',
    tabComplaints: 'سکاڵاکان',
    consoleLabel: 'پشتگیری',
    waiting: 'چاوەڕوانی وەڵام',
    messagesTitle: 'نامەی کڕیاران دەربارەی داواکارییەکانیان',
    unreadOnly: 'نەخوێندراوە',
    allThreads: 'هەموو',
    messagesEmpty: 'هێشتا هیچ نامەیەک لە کڕیارانەوە نییە.',
    unreadBadge: (n: number) => `${n} نەخوێندراوە`,
    image: 'وێنە',
    video: 'ڤیدیۆ',
    audio: 'نامەی دەنگی',
    file: 'فایل',
    fromTeam: 'تیم',
    order: 'داواکاری',
    back: 'گەڕانەوە',
    openImage: 'کردنەوەی وێنەکە بە قەبارەی تەواو',
    refresh: 'نوێکردنەوە',
    newLines: (n: number) => `نامەی نوێ (${n})`,
    keysHint: '↑ ↓ بۆ جووڵان · Enter بۆ کردنەوە · Esc بۆ گەڕانەوە · \u2066Alt+↓\u2069 بۆ دواتر',
    pickThread: 'گفتوگۆیەک لە لیستەکە هەڵبژێرە بۆ خوێندنەوە و وەڵامدانەوە.',
    pickTicket: 'تیکێتێک لە لیستەکە هەڵبژێرە بۆ خوێندنەوە و وەڵامدانەوە.',
    deletedLine: 'ئەم نامەیە سڕایەوە',
    reconnecting: 'دووبارە پەیوەست دەبێتەوە…',
    fromAssistant: 'لە یاریدەدەرەکەوە',
    hfPrinter: 'پرینتەر',
    hfOtherPrinter: 'پرینتەرێکی تر',
    hfProblem: 'کێشە',
    hfPart: 'شوێنی کێشە',
    hfTried: 'هەنگاوە تاقیکراوەکان',
    hfCode: 'کۆدی هەڵە',
    hfProducts: 'ئەو بەرهەمانەی پیشانی دران',
    hfAttachments: 'هاوپێچەکان',
    viewsLabel: 'پیشاندان',
    viewWaiting: 'چاوەڕێی وەڵامە',
    viewMine: 'هی من',
    viewOpen: 'هەموو کراوەکان',
    viewClosed: 'داخراوەکان',
    searchTickets: 'بە ناو، ژمارەی تەلەفۆن، ژمارەی داواکاری یان دەق بگەڕێ',
    searchThreads: 'بە ناو، ژمارەی تەلەفۆن، ژمارەی داواکاری یان دەق بگەڕێ',
    sourceLabel: 'سەرچاوە',
    sourceAll: 'هەموو سەرچاوەکان',
    sourceAssistant: 'لە یاریدەدەرەوە',
    sourceManual: 'کڕیار نووسیویەتی',
    waitingFor: 'چاوەڕێیە بۆ',
    lastLine: 'دوایین نامە',
    resolve: 'چارەسەرکردن',
    reopen: 'دووبارە کردنەوە',
    resolvedToast: 'تیکێتەکە چارەسەر کرا',
    reopenedToast: 'تیکێتەکە دووبارە کرایەوە',
    undo: 'پاشگەزبوونەوە',
    moreActions: 'کرداری تر',
    setState: 'گواستنەوە بۆ',
    assignToMe: 'بیدە بە من',
    assignTo: (name: string) => `بیدە بە ${name}`,
    unassign: 'لابردنی سپاردن',
    assignedTo: (name: string) => `لای ${name}`,
    assignedMe: 'لای منە',
    unassigned: 'نەسپێردراوە',
    assignedToast: (name: string) => `سپێردرا بە ${name}`,
    unassignedToast: 'سپاردنەکە لابرا',
    tookOnReply: 'یەکەم کەس تۆ وەڵامت دایەوە، ئەم تیکێتە ئێستا لای تۆیە',
    copyTicketId: 'کۆپیکردنی ژمارەی تیکێت',
    copyOrderId: 'کۆپیکردنی ژمارەی داواکاری',
    copied: 'کۆپی کرا',
    openOrder: 'کردنەوەی داواکارییەکە',
    customer: 'کڕیار',
    contextShow: 'پیشاندانی زانیاریی کڕیار',
    contextHide: 'شاردنەوەی زانیاریی کڕیار',
    ctxPhone: 'تەلەفۆن',
    ctxEmail: 'ئیمەیڵ',
    ctxSince: 'ئەندامە لە',
    ctxLang: 'زمانی هەژمار',
    ctxMembership: 'ئەندامێتی',
    ctxNoMembership: 'بێ ئەندامێتی',
    ctxUntil: (date: string) => `تا ${date}`,
    ctxPaused: 'ڕاگیراوە',
    ctxOrders: 'داواکارییەکان',
    ctxOrdersSummary: (total: number, open: number) => `${total} داواکاری، ${open} کراوە`,
    ctxNoOrders: 'هێشتا هیچ داواکارییەک لە فرۆشگا نییە',
    ctxTickets: 'تیکێتەکانی کڕیار',
    ctxNoOtherTickets: 'هیچ تیکێتێکی تر نییە',
    ctxRestrictions: (n: number) => `${n} سنووردارکردنی چالاک لەسەر هەژمارەکە`,
    ctxWallet: 'باڵانس',
    ctxPoints: 'خاڵەکان',
    ctxTicket: 'تیکێت',
    ctxSource: 'سەرچاوە',
    ctxUnit: 'ئامێر',
    ctxAssignee: 'بەرپرس',
    ctxOpened: 'کرایەوە',
    ctxChat: 'گفتوگۆ',
    ctxOrderStatus: 'دۆخی داواکاری',
    ctxLoadError: 'زانیاریی کڕیار بار نەکرا.',
    draftButton: 'ڕەشنووسی Claude',
    draftBusy: 'Claude ڕەشنووسێک دەنووسێت…',
    draftOff: 'ڕەشنووسەکانی Claude کوژاونەتەوە. خاوەن لە ڕێکخستنەکانی یاریدەدەری پشتگیری هەڵیان دەکات.',
    draftCkbOff: 'Claude تەنها بە ڕێگەپێدانی خاوەن بە کوردی دەنووسێت. ئەم وەڵامە خۆت بنووسە.',
    draftNothing: 'هیچ نامەیەکی کڕیار نییە بۆ وەڵامدانەوە.',
    draftLimit: 'ڕەشنووسەکانی Claude گەیشتنە سنوور. دواتر هەوڵ بدەرەوە.',
    draftTimeout: 'کاتی ڕەشنووس تەواو بوو. دووبارە هەوڵ بدە یان وەڵامێکی ئامادە هەڵبژێرە.',
    draftUnavailable: 'ڕەشنووس بەردەست نییە. ڕێکخستنەکانی یاریدەدەری پشتگیری بپشکنە.',
    draftOffline: 'پەیوەندی نەکرا. وەڵامە ئامادەکان بەردەستن.',
    draftFailed: 'ڕەشنووس دروست نەکرا. دووبارە هەوڵ بدە یان وەڵامێکی ئامادە هەڵبژێرە.',
    draftNote: 'تەنها خانەکە پڕ دەکاتەوە و هیچ نانێرێت. پێش ناردن بیپشکنە.',
    shortcutsTitle: 'کورتەڕێکانی تەختەکلیل',
    keyMove: 'جووڵان لە لیستەکەدا',
    keyOpen: 'کردنەوەی گفتوگۆ',
    keyBack: 'گەڕانەوە بۆ لیستەکە',
    keyNext: 'گفتوگۆی دواتر / پێشوو',
    keyReply: 'نووسینی وەڵام',
    keyResolve: 'چارەسەرکردنی تیکێت',
    keyAssign: 'تیکێتەکە بیدە بە من',
    keySearch: 'گەڕان',
    keyContext: 'پیشاندان یان شاردنەوەی زانیاریی کڕیار',
    keySend: 'ناردن (هێڵی نوێ: Shift+Enter)',
    keyHelp: 'ئەم لیستە',
    shortcutsButton: 'کورتەڕێکان',
    liveDown: 'پەیوەندیی ڕاستەوخۆ پچڕاوە — لیستەکە هەموو چەند چرکەیەک نوێ دەکرێتەوە.',
    actionFailed: 'پاشەکەوت نەکرا. دووبارە هەوڵ بدەرەوە.',
    notStaff: 'ئەم کەسە لە تیمەکەدا نییە.',
    emptyWaiting: 'ئێستا کەس چاوەڕێی وەڵام نییە.',
    emptyMine: 'ئێستا هیچ تیکێتێک لای تۆ نییە.',
    emptySearch: 'هیچ شتێک لەگەڵ ئەم گەڕانە ناگونجێت.',
    loadMore: 'زیاتر پیشان بدە',
    waitingOnly: 'چاوەڕێی وەڵامە',
    teamWrote: 'تیم وەڵامی دایەوە',
    newCustomer: 'کڕیار',
  },
};

export function consoleStrings(lang: string): ConsoleStrings {
  return (CONSOLE_STRINGS as Record<string, ConsoleStrings>)[lang] ?? CONSOLE_STRINGS.ar;
}

/** An attachment-only last message, in a word — the server sends the
 *  attachment's real kind (worker/routes/adminChats.ts), not the column that
 *  can only say 'text' or 'image'. */
export function previewLabel(kind: string, cs: Pick<ConsoleStrings, 'image' | 'video' | 'audio' | 'file'>): string {
  if (kind === 'image') return cs.image;
  if (kind === 'video') return cs.video;
  if (kind === 'audio') return cs.audio;
  if (kind === 'file') return cs.file;
  return '';
}
