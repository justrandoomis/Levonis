/** THE CHAT SCREENS' WORDS, one name for one thing in all three languages (DECISIONS row 390). */
import { useLanguage } from '../../../LanguageContext';

const ar = {
  chat: 'محادثة', back: 'رجوع', backToChats: 'العودة إلى المحادثات',
  loading: 'جارٍ تحميل المحادثة…',
  failedLoad: 'تعذّر تحميل المحادثة. تحقق من الاتصال ثم حاول مجددًا.',
  gone: 'هذه المحادثة غير موجودة، أو لا يمكنك الوصول إليها.',
  empty: 'لا رسائل بعد. اكتب سؤالك وسيصل مباشرة.',
  older: 'عرض الرسائل الأقدم', olderLoading: 'جارٍ تحميل الرسائل الأقدم…', olderFailed: 'تعذّر التحميل. حاول مجددًا',
  newMessages: 'رسائل جديدة', toBottom: 'إلى آخر رسالة',
  messages: 'رسائل المحادثة', lineHint: 'اضغط Enter لخيارات الرسالة، والأسهم للتنقل بين الرسائل.',
  you: 'أنت', sending: 'جارٍ الإرسال', sent: 'أُرسلت', seen: 'شوهدت', failed: 'لم تُرسل', retry: 'إعادة المحاولة', remove: 'حذف', cancel: 'إلغاء',
  waiting: 'بانتظار الاتصال… ستُرسل رسائلك تلقائيًا', reconnecting: 'جارٍ إعادة الاتصال…',
  options: 'خيارات الرسالة', reply: 'رد', copy: 'نسخ', edit: 'تعديل', unsend: 'حذف لدى الجميع', react: 'تفاعل', unreact: 'إزالة التفاعل',
  copied: 'نُسخت الرسالة', copyFailed: 'تعذّر النسخ', edited: 'معدّلة', beforeEdit: 'قبل التعديل', customer: 'الزبون', noText: 'بلا نص',
  deletedMine: 'حذفتَ هذه الرسالة', deletedTheirs: 'حُذفت هذه الرسالة',
  unsendTitle: 'حذف هذه الرسالة لدى الجميع؟', unsendBody: 'لن يراها الطرف الآخر بعد الآن.', unsendYes: 'حذف الرسالة', unsendNo: 'إبقاء',
  editClosed: 'انتهى وقت التعديل (دقيقة واحدة). أرسل رسالة جديدة بالتصحيح.', unsendClosed: 'انتهى وقت الحذف (دقيقة واحدة).',
  changeFailed: 'لم يتم التغيير. حاول مجددًا.',
  photo: 'صورة', video: 'فيديو', voice: 'رسالة صوتية', file: 'ملف', card: 'بطاقة', location: 'الموقع',
  openPhoto: 'عرض الصورة', photoBroken: 'تعذّر عرض الصورة',
  play: 'تشغيل', pause: 'إيقاف مؤقت', position: 'موضع التشغيل', speed: 'سرعة التشغيل', playFailed: 'تعذّر تشغيل الرسالة الصوتية',
  next: 'التالية', previous: 'السابقة', download: 'تنزيل', close: 'إغلاق', photos: 'صور المحادثة',
  placeholder: 'اكتب رسالة', caption: 'أضف تعليقًا', text: 'نص الرسالة', send: 'إرسال الرسالة', save: 'حفظ التعديل',
  emoji: 'الرموز التعبيرية', attach: 'إرفاق', quick: 'ردود سريعة', picked: 'ملفات ستُرسل', drop: 'أفلت الملفات هنا لإرفاقها',
  replyTo: 'رد على', cancelReply: 'إلغاء الرد', editing: 'تعديل الرسالة', cancelEdit: 'إلغاء التعديل',
  tooLong: 'الرسالة أطول من 4000 حرف. قسّمها إلى رسالتين.',
  record: 'تسجيل رسالة صوتية', recording: 'جارٍ التسجيل', discard: 'إلغاء التسجيل', sendVoice: 'إرسال الرسالة الصوتية',
  micDenied: 'الميكروفون غير مسموح. فعّله من إعدادات المتصفح ثم حاول مجددًا.', micFailed: 'تعذّر بدء التسجيل. حاول مجددًا.',
  productAsk: 'أرسل المنتج', productClose: 'إخفاء المنتج',
  sendFailed: 'تعذّر إرسال المرفق', cardFailed: 'تعذّر إرسال البطاقة',
  typing: 'يكتب…', draft: 'مسودة', noMessages: 'لا رسائل بعد', unread: (n: number) => `غير مقروءة: ${n}`,
  album: 'الألبوم', camera: 'تصوير', store: 'المتجر', profileCard: 'بطاقة شخصية', orders: 'الطلبات', quote: 'عرض سعر',
  customProduct: 'منتج خاص', printRequest: 'طلب طباعة', product: 'منتج', storeCard: 'بطاقة المتجر',
  quoteGone: 'لم نجد الرسالة الأصلية.',
  geoNone: 'المتصفح لا يدعم تحديد الموقع', geoFinding: 'جارٍ تحديد الموقع…',
  geoDenied: 'إذن الموقع مرفوض. فعّله من إعدادات المتصفح.', geoFailed: 'تعذّر تحديد الموقع. حاول مجددًا.',
  myCard: 'بطاقتي',
  communityStore: 'متجر في مجتمع ليفو', storeClosed: 'المتجر لا يستقبل طلبات الآن',
  readOnly: 'للقراءة فقط: هذه محادثة بين الزبون والمتجر، وكل اطلاع عليها يُسجَّل.',
  quickStore: ['أهلًا بك 👋', 'متوفر ✅', 'يجهز خلال يومين', 'شكرًا لطلبك 🙏'],
  quickCustomer: ['شكرًا 🙏', 'تمام 👍', 'كم السعر؟', 'متى يكون جاهزًا؟'],
};
export type ChatWords = typeof ar;

const en: ChatWords = {
  chat: 'Chat', back: 'Back', backToChats: 'Back to chats',
  loading: 'Loading the conversation…',
  failedLoad: 'The conversation could not be loaded. Check your connection, then try again.',
  gone: 'This conversation does not exist, or you do not have access to it.',
  empty: 'No messages yet. Write your question and it goes straight to them.',
  older: 'Show earlier messages', olderLoading: 'Loading earlier messages…', olderFailed: 'Could not load. Try again',
  newMessages: 'New messages', toBottom: 'Go to the latest message',
  messages: 'Messages', lineHint: 'Press Enter for the message options and the arrow keys to move between messages.',
  you: 'You', sending: 'Sending', sent: 'Sent', seen: 'Seen', failed: 'Not sent', retry: 'Try again', remove: 'Delete', cancel: 'Cancel',
  waiting: 'Waiting for a connection… your messages will send by themselves', reconnecting: 'Reconnecting…',
  options: 'Message options', reply: 'Reply', copy: 'Copy', edit: 'Edit', unsend: 'Delete for everyone', react: 'React', unreact: 'Remove reaction',
  copied: 'Message copied', copyFailed: 'Could not copy', edited: 'Edited', beforeEdit: 'Before the edit', customer: 'Customer', noText: 'No text',
  deletedMine: 'You deleted this message', deletedTheirs: 'This message was deleted',
  unsendTitle: 'Delete this message for everyone?', unsendBody: 'The other side will no longer see it.', unsendYes: 'Delete message', unsendNo: 'Keep',
  editClosed: 'The one-minute edit time has passed. Send a new message with the correction.', unsendClosed: 'The one-minute delete time has passed.',
  changeFailed: 'That did not go through. Try again.',
  photo: 'Photo', video: 'Video', voice: 'Voice message', file: 'File', card: 'Card', location: 'Location',
  openPhoto: 'View the photo', photoBroken: 'The photo could not be shown',
  play: 'Play', pause: 'Pause', position: 'Playback position', speed: 'Playback speed', playFailed: 'The voice message could not be played',
  next: 'Next', previous: 'Previous', download: 'Download', close: 'Close', photos: 'Photos in this conversation',
  placeholder: 'Write a message', caption: 'Add a caption', text: 'Message text', send: 'Send message', save: 'Save the edit',
  emoji: 'Emoji', attach: 'Attach', quick: 'Quick replies', picked: 'Files to send', drop: 'Drop files here to attach them',
  replyTo: 'Reply to', cancelReply: 'Cancel the reply', editing: 'Edit message', cancelEdit: 'Cancel the edit',
  tooLong: 'The message is longer than 4000 characters. Split it into two.',
  record: 'Record a voice message', recording: 'Recording', discard: 'Discard the recording', sendVoice: 'Send the voice message',
  micDenied: 'The microphone is blocked. Allow it in your browser settings, then try again.', micFailed: 'The recording could not start. Try again.',
  productAsk: 'Send this product', productClose: 'Hide the product',
  sendFailed: 'The attachment could not be sent', cardFailed: 'The card could not be sent',
  typing: 'Typing…', draft: 'Draft', noMessages: 'No messages yet', unread: (n: number) => `${n} unread`,
  album: 'Album', camera: 'Camera', store: 'Store', profileCard: 'Profile card', orders: 'Orders', quote: 'Quote',
  customProduct: 'Private product', printRequest: 'Print request', product: 'Product', storeCard: 'Store card',
  quoteGone: 'The original message could not be found.',
  geoNone: 'This browser cannot share a location', geoFinding: 'Finding your location…',
  geoDenied: 'Location is blocked. Allow it in your browser settings.', geoFailed: 'Your location could not be found. Try again.',
  myCard: 'My card',
  communityStore: 'A Levo Community store', storeClosed: 'The store is not taking orders now',
  readOnly: 'Read-only: this conversation is between the customer and the store, and every view of it is recorded.',
  quickStore: ['Welcome 👋', 'In stock ✅', 'Ready in two days', 'Thanks for your order 🙏'],
  quickCustomer: ['Thanks 🙏', 'Sounds good 👍', 'How much is it?', 'When will it be ready?'],
};

/** Written by Claude, 2026-12-08; listed for a native reader in the round's report. */
const ckb: ChatWords = {
  chat: 'گفتوگۆ', back: 'گەڕانەوە', backToChats: 'گەڕانەوە بۆ گفتوگۆکان',
  loading: 'گفتوگۆکە بار دەکرێت…',
  failedLoad: 'گفتوگۆکە بار نەبوو. هێڵەکەت بپشکنە و دووبارە هەوڵ بدەوە.',
  gone: 'ئەم گفتوگۆیە نییە، یان ناتوانیت بیبینیت.',
  empty: 'هێشتا نامە نییە. پرسیارەکەت بنووسە، ڕاستەوخۆ دەگات.',
  older: 'نامە کۆنترەکان پیشان بدە', olderLoading: 'نامە کۆنترەکان بار دەکرێن…', olderFailed: 'بار نەبوو. دووبارە هەوڵ بدەوە',
  newMessages: 'نامەی نوێ', toBottom: 'بڕۆ بۆ دوایین نامە',
  messages: 'نامەکانی گفتوگۆ', lineHint: 'بۆ هەڵبژاردەکانی نامە Enter دابگرە، بۆ گەڕان لە نێوان نامەکاندا تیرەکان بەکاربهێنە.',
  you: 'تۆ', sending: 'دەنێردرێت', sent: 'نێردرا', seen: 'بینرا', failed: 'نەنێردرا', retry: 'دووبارە هەوڵ بدەوە', remove: 'سڕینەوە', cancel: 'هەڵوەشاندنەوە',
  waiting: 'چاوەڕوانی هێڵ… نامەکانت خۆیان دەنێردرێن', reconnecting: 'دووبارە پەیوەست دەبێتەوە…',
  options: 'هەڵبژاردەکانی نامە', reply: 'وەڵام', copy: 'کۆپی', edit: 'دەستکاری', unsend: 'سڕینەوە بۆ هەمووان', react: 'کاردانەوە', unreact: 'لابردنی کاردانەوە',
  copied: 'نامەکە کۆپی کرا', copyFailed: 'کۆپی نەکرا', edited: 'دەستکاریکراو', beforeEdit: 'پێش دەستکاری', customer: 'کڕیار', noText: 'بێ دەق',
  deletedMine: 'تۆ ئەم نامەیەت سڕییەوە', deletedTheirs: 'ئەم نامەیە سڕایەوە',
  unsendTitle: 'ئەم نامەیە بۆ هەمووان بسڕدرێتەوە؟', unsendBody: 'لایەنی بەرامبەر چیتر نایبینێت.', unsendYes: 'سڕینەوەی نامە', unsendNo: 'هێشتنەوە',
  editClosed: 'کاتی دەستکاری (یەک خولەک) تەواو بوو. نامەیەکی نوێ بە ڕاستکردنەوەکە بنێرە.', unsendClosed: 'کاتی سڕینەوە (یەک خولەک) تەواو بوو.',
  changeFailed: 'گۆڕانکارییەکە نەکرا. دووبارە هەوڵ بدەوە.',
  photo: 'وێنە', video: 'ڤیدیۆ', voice: 'نامەی دەنگی', file: 'فایل', card: 'کارت', location: 'شوێن',
  openPhoto: 'بینینی وێنەکە', photoBroken: 'وێنەکە پیشان نەدرا',
  play: 'لێدان', pause: 'وەستاندن', position: 'شوێنی لێدان', speed: 'خێرایی لێدان', playFailed: 'نامە دەنگییەکە لێ نەدرا',
  next: 'دواتر', previous: 'پێشتر', download: 'داگرتن', close: 'داخستن', photos: 'وێنەکانی گفتوگۆ',
  placeholder: 'نامەیەک بنووسە', caption: 'سەردێڕێک زیاد بکە', text: 'دەقی نامە', send: 'ناردنی نامە', save: 'پاشەکەوتکردنی دەستکاری',
  emoji: 'ئیمۆجی', attach: 'هاوپێچکردن', quick: 'وەڵامی خێرا', picked: 'ئەو فایلانەی دەنێردرێن', drop: 'فایلەکان لێرە دابنێ بۆ هاوپێچکردن',
  replyTo: 'وەڵام بۆ', cancelReply: 'هەڵوەشاندنەوەی وەڵام', editing: 'دەستکاریی نامە', cancelEdit: 'هەڵوەشاندنەوەی دەستکاری',
  tooLong: 'نامەکە لە 4000 پیت درێژترە. بیکە بە دوو نامە.',
  record: 'تۆمارکردنی نامەی دەنگی', recording: 'تۆمار دەکرێت', discard: 'هەڵوەشاندنەوەی تۆمار', sendVoice: 'ناردنی نامەی دەنگی',
  micDenied: 'مایکرۆفۆن ڕێگەپێدراو نییە. لە ڕێکخستنەکانی وێبگەڕ چالاکی بکە و دووبارە هەوڵ بدەوە.', micFailed: 'تۆمارکردن دەستی پێ نەکرد. دووبارە هەوڵ بدەوە.',
  productAsk: 'ئەم بەرهەمە بنێرە', productClose: 'شاردنەوەی بەرهەم',
  sendFailed: 'هاوپێچەکە نەنێردرا', cardFailed: 'کارتەکە نەنێردرا',
  typing: 'دەنووسێت…', draft: 'ڕەشنووس', noMessages: 'هێشتا نامە نییە', unread: (n: number) => `نەخوێندراوە: ${n}`,
  album: 'ئەلبووم', camera: 'وێنەگرتن', store: 'فرۆشگا', profileCard: 'کارتی کەسی', orders: 'داواکارییەکان', quote: 'پێشنیاری نرخ',
  customProduct: 'بەرهەمی تایبەت', printRequest: 'داواکاری چاپکردن', product: 'بەرهەم', storeCard: 'کارتی فرۆشگا',
  quoteGone: 'نامە سەرەتاییەکە نەدۆزرایەوە.',
  geoNone: 'ئەم وێبگەڕە ناتوانێت شوێن دیاری بکات', geoFinding: 'شوێنەکەت دیاری دەکرێت…',
  geoDenied: 'شوێن ڕێگەپێدراو نییە. لە ڕێکخستنەکانی وێبگەڕ چالاکی بکە.', geoFailed: 'شوێنەکەت دیاری نەکرا. دووبارە هەوڵ بدەوە.',
  myCard: 'کارتەکەم',
  communityStore: 'فرۆشگایەک لە کۆمەڵگەی لێڤۆ', storeClosed: 'فرۆشگاکە ئێستا داواکاری وەرناگرێت',
  readOnly: 'تەنها بۆ خوێندنەوە: ئەم گفتوگۆیە لە نێوان کڕیار و فرۆشگادایە، و هەر بینینێکی تۆمار دەکرێت.',
  quickStore: ['بەخێربێیت 👋', 'بەردەستە ✅', 'لە دوو ڕۆژدا ئامادە دەبێت', 'سوپاس بۆ داواکارییەکەت 🙏'],
  quickCustomer: ['سوپاس 🙏', 'باشە 👍', 'نرخی چەندە؟', 'کەی ئامادە دەبێت؟'],
};

export const CHAT_WORDS = { ar, en, ckb };

export function useChatWords(): ChatWords {
  return CHAT_WORDS[useLanguage().lang as keyof typeof CHAT_WORDS] ?? ar;
}

/** What an attachment or a card is called where its content cannot be shown: a quote, a list row, an announcement. */
export function kindWord(kind: string, w: ChatWords): string {
  switch (kind) {
    case 'image': return w.photo;
    case 'video': return w.video;
    case 'audio': return w.voice;
    case 'file': return w.file;
    case 'text': return '';
    default: return w.card;
  }
}
