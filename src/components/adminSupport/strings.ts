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
  messagesHint: string;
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
  draft: string;
  typing: string;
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
}

export const CONSOLE_STRINGS: Record<'ar' | 'en' | 'ckb', ConsoleStrings> = {
  ar: {
    tabTickets: 'التذاكر',
    tabMessages: 'الرسائل',
    tabComplaints: 'الشكاوى',
    consoleLabel: 'الدعم',
    waiting: 'بانتظار الرد',
    messagesTitle: 'رسائل الزبائن على طلباتهم',
    messagesHint: 'محادثات «محادثة حول هذا الطلب» — الأحدث غير المقروء أولًا.',
    unreadOnly: 'غير المقروءة',
    allThreads: 'الكل',
    messagesEmpty: 'لا توجد رسائل من الزبائن بعد.',
    unreadBadge: (n: number) => `${n.toLocaleString('ar')} غير مقروءة`,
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
    draft: 'مسودة',
    typing: 'يكتب…',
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
  },
  en: {
    tabTickets: 'Tickets',
    tabMessages: 'Messages',
    tabComplaints: 'Complaints',
    consoleLabel: 'Support',
    waiting: 'Awaiting a reply',
    messagesTitle: 'Customer messages about their orders',
    messagesHint: '«Chat about this order» threads — unread first, newest first.',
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
    draft: 'Draft',
    typing: 'Typing…',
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
  },
  ckb: {
    tabTickets: 'تیکێتەکان',
    tabMessages: 'نامەکان',
    tabComplaints: 'سکاڵاکان',
    consoleLabel: 'پشتگیری',
    waiting: 'چاوەڕوانی وەڵام',
    messagesTitle: 'نامەی کڕیاران دەربارەی داواکارییەکانیان',
    messagesHint: 'گفتوگۆکانی «گفتوگۆ دەربارەی ئەم داواکارییە»: نەخوێندراوەی نوێ لە پێشەوەیە.',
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
    draft: 'ڕەشنووس',
    typing: 'دەنووسێت…',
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
