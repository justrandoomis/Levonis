import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../LanguageContext';
import { useAuth } from '../AuthContext';
import { useSignInPrompt } from '../lib/guest';
import { api, ApiError, newIdempotencyKey } from '../lib/api';
import { chatApi, useScreenAccount } from '../lib/chatAccount';
import { ticketSubject } from '../lib/ticketSubject';
import {
  ArrowLeft,
  ArrowRight,
  Send,
  LifeBuoy,
  RefreshCw,
  ChevronDown,
  CheckCircle2,
  AlertTriangle,
  Plus,
  X,
} from 'lucide-react';
/**
 * A TICKET IS A PROMISE OF A REPLY, and a reply that only reaches the in-app
 * inbox is a reply the customer has to come back and hunt for. The window is
 * offered once the ticket EXISTS — never while the form is open, where it
 * would compete with the thing they are trying to send.
 */
import ChannelNudge from '../components/notify/ChannelNudge';
import { IconButton } from '../components/ui/Button';
import { MotionCharacterHome } from '../components/bloub/MotionCharacterAnchor';
import VariantImg from '../components/ui/VariantImg';
import { ASSIST_CLEARED_EVENT, loadAssistContext, loadAssistState, saveAssistContext, saveAssistState } from '../lib/assistSession';
import ChunkBoundary from '../components/ChunkBoundary';
import type { AssistAttachment } from '../components/support/AssistAttach';
import AttachmentThumb from '../components/support/AttachmentThumb';
import type { ThreadTarget } from '../components/support/TicketsTab';
import { AssistWaiting, FadeBox, RevealText } from '../components/support/AssistWaiting';
import { takeAssistPhoto } from '../lib/assistOwner';
import { likelyLookup } from '../lib/assistWait';
import { questionToSend, shoppingShortcuts, supportTeamRequested } from '../components/support/assistantActions';

/**
 * The + sheet (gallery, camera, voice note) is its own chunk, fetched the
 * first time the + is pressed: a customer who only asks questions never
 * downloads the recorder.
 */
import { readPrintFields } from '../components/support/printBrief';

const PrintDraftCard = lazy(() => import('../components/support/PrintDraftCard'));
const CommunityResults = lazy(() => import('../components/support/CommunityResults'));
const AssistAttach = lazy(() => import('../components/support/AssistAttach'));

/**
 * «تذاكري» is its own chunk too (row 390): the live thread, its outbox and its
 * composer are for somebody who has a ticket, and most visitors only ask.
 */
const TicketsTab = lazy(() => import('../components/support/TicketsTab'));
const SupportSheet = lazy(() => import('../components/chat/list/SupportSheet'));

/**
 * The words of an estimated price (packages/contracts/src/priceEstimates.ts),
 * fetched only when «تواصل معنا» under one opened this page — a lazy chunk the
 * product page's notice shares; the Support page itself never carries them.
 */
const loadEstimateWords = () => import('../../packages/contracts/src/priceEstimates');

/** A ticket takes at most this many assistant attachments (worker/lib/assist/attachments.ts). */
const ATTACH_MAX = 6;
/**
 * How long a chat turn may take (owner, 2026-11-18: «the reply does not reach
 * the server, try again»). A Claude reply that reads a maker's wiki or a photo
 * runs up to 75 s on the server (LOOKUP_TURN_BUDGET_MS); the page's usual 20 s
 * gave up first and blamed the connection for an answer that was coming.
 */
const ASSIST_CLIENT_TIMEOUT_MS = 90_000;
/** How much of the transcript survives a reload in this tab. */
const TRANSCRIPT_KEEP = 40;

/**
 * Guided, deterministic (non-AI) support assistant + real support tickets.
 * Button-first navigation; free text goes through the server's keyword
 * dictionaries and comes back as an answer or clarifying choices — never a
 * guess. Conversation state lives client-side only. Escalation to a human
 * creates a REAL ticket after an explicit confirmation step; nothing shows
 * success before the server confirms.
 */

// ------------------------------------------------------------------- types

interface AsstLink {
  label: string;
  to: string;
  /** Another origin — LEVO Studio. `navigate()` would produce a blank route. */
  external?: boolean;
}
interface AsstChoice {
  label: string;
  intent: string;
  params?: Record<string, unknown>;
}
interface AsstCard {
  title: string;
  subtitle?: string;
  image?: string;
  badge?: string;
  fields?: Array<{ label: string; value: string }>;
  link?: AsstLink;
}
/** The assistant's compact comparison. `winners` may be empty — a tie is a
 *  tie, and marking a winner on every row would invent a verdict. */
interface AsstTable {
  columns: string[];
  rows: Array<{ label: string; values: string[]; winners: number[] }>;
}
interface AsstReply {
  intent: string;
  printKey?: string;
  /** A fresh response can request an authenticated community lookup. Never restored from chat history. */
  discovery?: import('../components/support/CommunityResults').CommunityQuery;
  text: string;
  cards?: AsstCard[];
  choices?: AsstChoice[];
  links?: AsstLink[];
  table?: AsstTable;
  auth_required?: boolean;
  handoff?: boolean;
  /**
   * WHAT THE ASSISTANT IS WAITING FOR, to be handed straight back with the
   * next free-text message. The server's own comment explains the mechanism;
   * on this side the rule is simply that it is OPAQUE — the page never reads
   * it, never edits it, and never acts on it, it only returns it. Treating it
   * as a token rather than as data is what keeps one turn of memory from
   * becoming a second, client-side idea of what the conversation is about.
   */
  expects?: { intent: string; slot: string; params?: Record<string, string> };
  /** The curated steps of the printer-problem triage, in order. `hot` marks a burn risk. */
  steps?: Array<{ key: string; text: string; safety?: 'hot' }>;
  /** What the ticket form opens with after «تحدث مع الفريق», all of it editable. */
  ticket_draft?: { subject: string; body: string; unit_id?: string; handoff?: unknown };
  /** The conversation context: opaque here, stored and returned unchanged (src/lib/assistSession.ts). */
  context?: unknown;
  /** Present only on a reply Claude wrote (DECISIONS row 348): the bubble says so. */
  mode?: 'ai';
}

/** The chat as the server's Claude consult reads it: the last 10 lines, each capped (worker/lib/assist/ai/claude.ts readHistory). */
function chatHistory(messages: ChatMsg[]): Array<{ role: 'user' | 'assistant'; text: string }> {
  return messages
    .filter((m) => !m.error && m.text.trim() && (m.role === 'assistant' || m.typed))
    .slice(-10)
    .map((m) => ({ role: m.role, text: m.text.trim().slice(0, 600) }));
}

interface ChatMsg {
  role: 'user' | 'assistant';
  text: string;
  reply?: AsstReply;
  error?: boolean;
  /** Typed by the customer (not a tapped chip): what «من المحادثة» quotes in the ticket. */
  typed?: boolean;
  /** Photos, clips and voice notes the customer attached in this bubble. */
  attachments?: AssistAttachment[];
  /** Arrived in this visit: typed out once (src/components/support/AssistWaiting.tsx). Never stored. */
  fresh?: boolean;
  /** A failed turn: what «إعادة المحاولة» sends again. Never stored. */
  retry?: { payload: AssistPayload; label: string };
}

type AssistPayload = { photo_key?: string; intent?: string; params?: Record<string, unknown>; text?: string };

export interface Ticket {
  id: string;
  subject: string;
  order_id: string | null;
  unit_id: string | null;
  priority: number;
  state: 'open' | 'waiting_customer' | 'waiting_staff' | 'resolved';
  created_at: string;
  updated_at: string;
  message_count?: number;
}
interface OrderOption {
  id: string;
  status: string;
  total_iqd: number;
  created_at: string;
}
interface DeviceOption {
  unit_id: string;
  product: { name: string; name_ar: string; name_ckb?: string };
  serial: string | null;
}

// ----------------------------------------------------------------- strings

const STRINGS = {
  ar: {
    title: 'الدعم والمساعدة',
    tabAssistant: 'المساعد الآلي',
    tabTickets: 'تذاكري',
    greeting:
      'هلا بيك! وياك Levo General Support، مساعد ليفو الآلي. شنو تحتاج من المجتمع؟ جرّب «منو يطبع ريزن ببغداد؟» أو «أريد أنشر مشروعي». أقدر أساعدك هم بالمنتجات ومتابعة الطلبات.',
    inputPlaceholder: 'اكتب سؤالك...',
    send: 'إرسال',
    waitThinking: 'يفكر…',
    waitLookup: 'يبحث في دليل الشركة المصنعة…',
    waitWriting: 'يكتب الرد…',
    thinkingLong: 'ما زال يشتغل على الرد — قد يستغرق ذلك حتى دقيقة.',
    typingLabel: 'المساعد يكتب ردًا',
    netError: 'تعذر الاتصال بالخادم — حاول مرة أخرى.',
    aiNote: 'رد آلي ذكي — قد يخطئ أحيانًا. للتأكد تحدث مع الفريق.',
    openTicketCta: 'إنشاء تذكرة دعم',
    bestCell: 'الأفضل في هذا الصف:',
    ticketFormTitle: 'تذكرة دعم جديدة',
    subject: 'الموضوع (اختياري)',
    message: 'الرسالة',
    linkOrder: 'ربط بطلب (اختياري)',
    linkDevice: 'ربط بجهاز (اختياري)',
    noLink: 'بدون ربط',
    next: 'متابعة',
    cancel: 'إلغاء',
    confirmTitle: 'تأكيد إرسال التذكرة',
    confirmBody: 'ستُرسل هذه التذكرة إلى فريق Levonis. راجع التفاصيل ثم أكّد.',
    confirmSend: 'تأكيد وإرسال',
    back: 'رجوع',
    creating: 'جارٍ الإنشاء...',
    created: 'تم إنشاء التذكرة بنجاح. سيرد الفريق هنا.',
    proPriority: 'أولوية PRO',
    stateOpen: 'مفتوحة',
    stateWaitingCustomer: 'بانتظار ردك',
    stateWaitingStaff: 'بانتظار الفريق',
    stateResolved: 'محلولة',
    ticketsEmpty: 'لا توجد تذاكر بعد. اختر «الدعم» لمراسلة الفريق.',
    ticketsSignIn: 'سجّل الدخول لعرض تذاكرك وفتح تذاكر جديدة.',
    signIn: 'تسجيل الدخول',
    replyPlaceholder: 'اكتب ردك...',
    you: 'أنت',
    staff: 'فريق Levonis',
    loading: 'جارٍ التحميل...',
    loadError: 'تعذر التحميل — حاول مجددًا.',
    retry: 'إعادة المحاولة',
    subjectRequired: 'اكتب 3 أحرف على الأقل، أو اترك الموضوع فارغًا',
    messageRequired: 'الرسالة مطلوبة (5 أحرف على الأقل)',
    complaintsTitle: 'شكاواي',
    complaintLabel: 'شكوى',
    complaintOn: 'على',
    attachAdd: 'إرفاق صورة أو فيديو أو رسالة صوتية',
    attachSignIn: 'سجّل الدخول لإرفاق صور أو فيديو أو رسائل صوتية.',
    photoQuestion: 'عند الإرسال يقارن Levonis نسخة مصغّرة بمنتجات المتجر من دون حفظها.',
    photoUnavailable: 'تعذّر تحليل الصورة الآن. أرسل اسم المنتج أو رقم الموديل أو رابط صفحته لأبحث عنه في المتجر.',
    attachAck: 'استلمت المرفق. سيصل إلى الفريق مع التذكرة عندما تختار «تحدث مع الفريق».',
    fromChat: 'من المحادثة:',
    attachmentsLabel: 'المرفقات',
    removeAttachment: 'إزالة المرفق',
    voiceNote: 'رسالة صوتية',
    attachGone: 'أحد المرفقات لم يعد متاحاً. أزله ثم أرفقه من جديد.',
    attachUnavailable: 'لا يمكن إرسال المرفقات مع التذكرة حالياً. أزلها ثم أرسل التذكرة.',
    complaintStatus: {
      submitted: 'جديدة',
      under_review: 'قيد المراجعة',
      waiting_customer: 'بانتظار ردك',
      waiting_merchant: 'بانتظار التاجر',
      resolved: 'محلولة',
      rejected: 'مرفوضة',
      closed: 'مغلقة',
    } as Record<string, string>,
    /* THE OPENING MENU IS CLIENT-SIDE, SO IT HAS TO MIRROR THE SERVER'S.
       The first screen is seeded locally (button-first: no round trip before
       the customer has said anything), so these rows — not
       worker/routes/support.ts MENU_ITEMS — are the chips a cold /support
       actually shows. The server list only reaches the screen LATER, on a
       greeting/thanks/clarify reply, so the two drifted silently once
       `choose_printer`, `compare_products`, `power_usage` and `open_ticket`
       were promoted server-side: «ساعدني باختيار طابعة» — the owner's own
       sentence, and the one thing a first-time buyer wants — was reachable
       only by typing it.
       RULE: intent for intent, in the same order as MENU_ITEMS
       (worker/routes/support.ts), in all three dictionaries, with the
       server's own labels rather than fresh translations. */
    menu: [
      { intent: 'order_status', label: 'حالة طلبي' },
      { intent: 'delivery_estimate', label: 'موعد التوصيل' },
      { intent: 'my_devices', label: 'أجهزتي' },
      { intent: 'warranty_status', label: 'الضمان' },
      { intent: 'points_balance', label: 'نقاطي' },
      { intent: 'membership_status', label: 'عضويتي' },
      { intent: 'return_help', label: 'الإرجاع' },
      { intent: 'password_help', label: 'كلمة المرور' },
      { intent: 'product_search', label: 'بحث عن منتج' },
      { intent: 'choose_printer', label: 'ساعدني باختيار طابعة' },
      { intent: 'compare_products', label: 'مقارنة منتجين' },
      { intent: 'power_usage', label: 'استهلاك الكهرباء وحجم الـ UPS' },
      { intent: 'policy_question', label: 'السياسات' },
      { intent: 'printer_problem', label: 'مشكلة بالطابعة' },
      { intent: 'open_ticket', label: 'فتح تذكرة دعم' },
      { intent: 'human_handoff', label: 'التحدث مع الفريق' },
    ],
  },
  en: {
    title: 'Support & Help',
    tabAssistant: 'Assistant',
    tabTickets: 'My tickets',
    greeting:
      'Hi! I’m Levo General Support, your automated assistant. Ask me about the community, products or orders. Try “Who prints resin in Baghdad?” or “How do I share my project?”',
    inputPlaceholder: 'Type your question...',
    send: 'Send',
    waitThinking: 'Thinking…',
    waitLookup: 'Checking the printer maker’s guide…',
    waitWriting: 'Writing the reply…',
    thinkingLong: 'Still working on the reply — this can take up to a minute.',
    typingLabel: 'The assistant is writing a reply',
    netError: 'Could not reach the server — please try again.',
    aiNote: 'Automatic smart reply — it can make mistakes. Talk to the team to be sure.',
    openTicketCta: 'Create a support ticket',
    bestCell: 'Best on this row:',
    ticketFormTitle: 'New support ticket',
    subject: 'Subject (optional)',
    message: 'Message',
    linkOrder: 'Link an order (optional)',
    linkDevice: 'Link a device (optional)',
    noLink: 'No link',
    next: 'Continue',
    cancel: 'Cancel',
    confirmTitle: 'Confirm sending the ticket',
    confirmBody: 'This ticket will be sent to the LEVONIS team. Review the details, then confirm.',
    confirmSend: 'Confirm & send',
    back: 'Back',
    creating: 'Creating...',
    created: 'Ticket created successfully. The team will reply here.',
    proPriority: 'PRO priority',
    stateOpen: 'Open',
    stateWaitingCustomer: 'Waiting for you',
    stateWaitingStaff: 'Waiting for staff',
    stateResolved: 'Resolved',
    ticketsEmpty: 'No tickets yet. Choose Support to message the team.',
    ticketsSignIn: 'Sign in to view your tickets and open new ones.',
    signIn: 'Sign in',
    replyPlaceholder: 'Write your reply...',
    you: 'You',
    staff: 'LEVONIS team',
    loading: 'Loading...',
    loadError: 'Failed to load — try again.',
    retry: 'Retry',
    subjectRequired: 'Write at least 3 characters, or leave the subject empty',
    messageRequired: 'Message is required (at least 5 characters)',
    complaintsTitle: 'My complaints',
    complaintLabel: 'Complaint',
    complaintOn: 'about',
    attachAdd: 'Attach a photo, video or voice note',
    attachSignIn: 'Sign in to attach photos, videos or voice notes.',
    photoQuestion: 'Send a small copy to LEVONIS for product matching. It won’t be saved.',
    photoUnavailable: 'I could not read this photo. Send the product name, model number or page link so I can search the shop.',
    attachAck: 'Got it. It goes to the team with the ticket when you choose «Talk to the team».',
    fromChat: 'From the conversation:',
    attachmentsLabel: 'Attachments',
    removeAttachment: 'Remove attachment',
    voiceNote: 'Voice note',
    attachGone: 'One of the attachments is no longer available. Remove it and attach it again.',
    attachUnavailable: 'Attachments cannot be sent with a ticket right now. Remove them and send the ticket.',
    complaintStatus: {
      submitted: 'New',
      under_review: 'Under review',
      waiting_customer: 'Waiting for you',
      waiting_merchant: 'Waiting for the merchant',
      resolved: 'Resolved',
      rejected: 'Rejected',
      closed: 'Closed',
    } as Record<string, string>,
    menu: [
      { intent: 'order_status', label: 'My order status' },
      { intent: 'delivery_estimate', label: 'Delivery estimate' },
      { intent: 'my_devices', label: 'My devices' },
      { intent: 'warranty_status', label: 'Warranty' },
      { intent: 'points_balance', label: 'My points' },
      { intent: 'membership_status', label: 'My membership' },
      { intent: 'return_help', label: 'Returns' },
      { intent: 'password_help', label: 'Password' },
      { intent: 'product_search', label: 'Search products' },
      { intent: 'choose_printer', label: 'Help me choose a printer' },
      { intent: 'compare_products', label: 'Compare two products' },
      { intent: 'power_usage', label: 'Power draw and UPS size' },
      { intent: 'policy_question', label: 'Policies' },
      { intent: 'printer_problem', label: 'Printer problem' },
      { intent: 'open_ticket', label: 'Open a support ticket' },
      { intent: 'human_handoff', label: 'Talk to the team' },
    ],
  },
  ckb: {
    title: 'پشتگیری و یارمەتی',
    tabAssistant: 'یاریدەدەر',
    tabTickets: 'تیکێتەکانم',
    greeting:
      'سڵاو! من Levo General Support، یاریدەدەری خۆکاری لیڤۆم. دەتوانیت لەبارەی کۆمەڵگا، بەرهەم و داواکارییەکانت بپرسیت. بۆ نموونە «فرۆشگا لە هەولێر».',
    inputPlaceholder: 'پرسیارەکەت بنووسە...',
    send: 'ناردن',
    waitThinking: 'بیر دەکاتەوە…',
    waitLookup: 'لە ڕێبەری کۆمپانیای دروستکەر دەگەڕێت…',
    waitWriting: 'وەڵام دەنووسێت…',
    thinkingLong: 'هێشتا خەریکی وەڵامەکەیە — لەوانەیە تا خولەکێک بخایەنێت.',
    typingLabel: 'یاریدەدەر وەڵامێک دەنووسێت',
    netError: 'پەیوەندی بە ڕاژەکار نەکرا — دووبارە هەوڵ بدەرەوە.',
    aiNote: 'وەڵامی خۆکاری زیرەک — لەوانەیە هەڵە بکات. بۆ دڵنیابوون لەگەڵ تیمەکە قسە بکە.',
    openTicketCta: 'دروستکردنی تیکێتی پشتگیری',
    bestCell: 'باشترین لەم ڕیزەدا:',
    ticketFormTitle: 'تیکێتی پشتگیری نوێ',
    subject: 'بابەت (ئارەزوومەندانە)',
    message: 'پەیام',
    linkOrder: 'بەستنەوە بە داواکارییەک (ئارەزوومەندانە)',
    linkDevice: 'بەستنەوە بە ئامێرێک (ئارەزوومەندانە)',
    noLink: 'بەبێ بەستنەوە',
    next: 'بەردەوامبوون',
    cancel: 'هەڵوەشاندنەوە',
    confirmTitle: 'پشتڕاستکردنەوەی ناردنی تیکێت',
    confirmBody: 'ئەم تیکێتە بۆ تیمی Levonis دەنێردرێت. وردەکارییەکان بپشکنە و پاشان پشتڕاست بکەرەوە.',
    confirmSend: 'پشتڕاستکردنەوە و ناردن',
    back: 'گەڕانەوە',
    creating: 'دروستکردن بەردەوامە...',
    created: 'تیکێتەکە بە سەرکەوتوویی دروستکرا. تیمەکە لێرە وەڵام دەداتەوە.',
    proPriority: 'پێشینەیی PRO',
    stateOpen: 'کراوەیە',
    stateWaitingCustomer: 'چاوەڕوانی وەڵامی تۆیە',
    stateWaitingStaff: 'چاوەڕوانی تیمەکەیە',
    stateResolved: 'چارەسەرکراوە',
    ticketsEmpty: 'هێشتا تیکێتت نییە. بۆ ناردنی پەیام بۆ تیمەکە «پشتگیری» هەڵبژێرە.',
    ticketsSignIn: 'بچۆ ژوورەوە بۆ بینینی تیکێتەکانت و کردنەوەی تیکێتی نوێ.',
    signIn: 'چوونەژوورەوە',
    replyPlaceholder: 'وەڵامەکەت بنووسە...',
    you: 'تۆ',
    staff: 'تیمی Levonis',
    loading: 'بارکردن...',
    loadError: 'بارکردن سەرکەوتوو نەبوو — دووبارە هەوڵ بدەرەوە.',
    retry: 'هەوڵدانەوە',
    subjectRequired: 'لانیکەم 3 پیت بنووسە، یان بابەتەکە بە بەتاڵی بهێڵەرەوە',
    messageRequired: 'پەیام پێویستە (لانیکەم 5 پیت)',
    complaintsTitle: 'سکاڵاکانم',
    complaintLabel: 'سکاڵا',
    complaintOn: 'لەسەر',
    attachAdd: 'وێنە، ڤیدیۆ یان نامەی دەنگی هاوپێچ بکە',
    attachSignIn: 'بچۆ ژوورەوە بۆ هاوپێچکردنی وێنە، ڤیدیۆ یان نامەی دەنگی.',
    photoQuestion: 'لە کاتی ناردن، Levonis وێنەیەکی بچووک بە بەرهەمەکان بەراورد دەکات و هەڵیناگرێت.',
    photoUnavailable: 'نەمتوانی وێنەکە بخوێنمەوە. ناوی بەرهەمەکە یان ژمارەی مۆدێل یان بەستەری لاپەڕەکەی بنێرە تا لە فرۆشگاکەدا بۆی بگەڕێم.',
    attachAck: 'وەرمگرت. کاتێک «قسە لەگەڵ تیمەکە بکە» هەڵدەبژێریت، لەگەڵ تیکێتەکە دەگاتە تیمەکە.',
    fromChat: 'لە گفتوگۆکەوە:',
    attachmentsLabel: 'هاوپێچەکان',
    removeAttachment: 'لابردنی هاوپێچ',
    voiceNote: 'نامەی دەنگی',
    attachGone: 'یەکێک لە هاوپێچەکان ئیتر بەردەست نییە. لایببە و دووبارە هاوپێچی بکەرەوە.',
    attachUnavailable: 'لە ئێستادا ناتوانرێت هاوپێچ لەگەڵ تیکێت بنێردرێت. لایانببە و تیکێتەکە بنێرە.',
    complaintStatus: {
      submitted: 'نوێ',
      under_review: 'لە ژێر پێداچوونەوەدایە',
      waiting_customer: 'چاوەڕوانی وەڵامی تۆیە',
      waiting_merchant: 'چاوەڕوانی فرۆشیارە',
      resolved: 'چارەسەرکراوە',
      rejected: 'ڕەتکراوەتەوە',
      closed: 'داخراوە',
    } as Record<string, string>,
    menu: [
      { intent: 'order_status', label: 'دۆخی داواکاریم' },
      { intent: 'delivery_estimate', label: 'کاتی گەیاندن' },
      { intent: 'my_devices', label: 'ئامێرەکانم' },
      { intent: 'warranty_status', label: 'گەرەنتی' },
      { intent: 'points_balance', label: 'خاڵەکانم' },
      { intent: 'membership_status', label: 'ئەندامێتیم' },
      { intent: 'return_help', label: 'گەڕاندنەوە' },
      { intent: 'password_help', label: 'وشەی نهێنی' },
      { intent: 'product_search', label: 'گەڕان بۆ بەرهەم' },
      { intent: 'choose_printer', label: 'یارمەتیم بدە پرینتەر هەڵبژێرم' },
      { intent: 'compare_products', label: 'بەراوردی دوو بەرهەم' },
      { intent: 'power_usage', label: 'ڕاکێشانی کارەبا و قەبارەی UPS' },
      { intent: 'policy_question', label: 'سیاسەتەکان' },
      { intent: 'printer_problem', label: 'کێشەی پرینتەر' },
      { intent: 'open_ticket', label: 'کردنەوەی تیکێتی پشتگیری' },
      { intent: 'human_handoff', label: 'قسە لەگەڵ تیمەکە' },
    ],
  },
};

export type SupportStrings = (typeof STRINGS)['en'];

/** The assistant / tickets switch: a raised thumb in a well track (the Segmented recipe). */
const TAB_ON = 'bg-surface-raised border-border-subtle shadow-1 text-text-primary';
const TAB_OFF = 'border-transparent text-text-secondary hover:text-text-primary';

function fmtDate(iso: string, lang: string): string {
  try {
    return new Date(iso).toLocaleDateString(lang === 'en' ? 'en-GB' : 'ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return iso;
  }
}

// ------------------------------------------------------------- card render

/**
 * THE COMPACT COMPARISON, INSIDE THE CONVERSATION.
 *
 * A real table rather than one card per machine: putting two numbers beside
 * each other is the whole job of a comparison, and stacked cards make the
 * reader scroll between them. It stays small on purpose — the server sends at
 * most six rows and the full page is one tap away underneath.
 *
 * `text-start` and the logical border properties, never `text-left`: this
 * table is read right-to-left by almost everyone who will see it.
 *
 * The winning cell is marked in gold AND carries a screen-reader sentence,
 * because colour alone is not an answer for a reader who cannot see it.
 */
function ReplyTable({ table, bestLabel }: { table: AsstTable; bestLabel: string }) {
  return (
    <div className="lv-surface overflow-x-auto">
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr className="border-b border-border-subtle">
            <th scope="col" className="p-2 text-start font-bold text-text-muted" />
            {table.columns.map((c, i) => (
              <th key={i} scope="col" className="p-2 text-start font-bold text-text-primary">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i} className="border-b border-border-subtle last:border-b-0">
              <th scope="row" className="p-2 text-start align-top font-normal text-text-muted">
                {r.label}
              </th>
              {r.values.map((v, j) => (
                <td
                  key={j}
                  className={`p-2 align-top ${
                    r.winners.includes(j) ? 'font-bold text-gold' : 'text-text-secondary'
                  }`}
                >
                  {r.winners.includes(j) && <span className="sr-only">{bestLabel} </span>}
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReplyCard({ card, onNavigate }: { card: AsstCard; onNavigate: (to: string) => void }) {
  return (
    <div className="lv-surface flex items-start gap-3 p-3">
      {card.image && (
        <VariantImg
          sizes="48px"
          referrerPolicy="no-referrer"
          src={card.image}
          alt=""
          className="w-12 h-12 rounded-sm object-cover bg-surface-selected shrink-0"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-bold text-text-primary break-words">{card.title}</span>
          {card.badge && <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-text-secondary font-bold">{card.badge}</span>}
        </div>
        {card.subtitle && <div className="text-xs text-text-secondary mt-0.5 break-words">{card.subtitle}</div>}
        {card.fields && card.fields.length > 0 && (
          <div className="mt-1.5 space-y-0.5">
            {card.fields.map((f, i) => (
              <div key={i} className="text-xs text-text-secondary">
                <span className="text-text-muted">{f.label}: </span>
                <span className="text-text-primary">{f.value}</span>
              </div>
            ))}
          </div>
        )}
        {card.link && (
          <button
            onClick={() => onNavigate(card.link!.to)}
            className="mt-2 text-xs font-bold text-gold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded"
          >
            {card.link.label} ←
          </button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------- ticket form

/** Values another page may hand over through router state (e.g. the warranty
 *  center's "Contact support" on a printer card). */
export interface TicketPrefill {
  unitId?: string;
  orderId?: string;
  subject?: string;
  /** The handoff draft from the assistant: printer, symptom and the steps tried. Editable. */
  body?: string;
  /**
   * The same facts as closed-set values, from the draft the server wrote. Sent back
   * untouched; the server reads it again and keeps it for the team only.
   */
  handoff?: unknown;
}

function TicketForm({
  s,
  lang,
  loc,
  initial,
  attachments = [],
  onRemoveAttachment,
  onClose,
  onCreated,
}: {
  s: SupportStrings;
  lang: string;
  loc: (ar: string, en: string, ckb?: string) => string;
  initial?: TicketPrefill;
  /** What the customer attached in the assistant chat; it goes with the ticket. */
  attachments?: AssistAttachment[];
  onRemoveAttachment?: (key: string) => void;
  onClose: () => void;
  onCreated: (t: Ticket) => void;
}) {
  const [subject, setSubject] = useState(initial?.subject ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [orderId, setOrderId] = useState(initial?.orderId ?? '');
  const [unitId, setUnitId] = useState(initial?.unitId ?? '');
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [devices, setDevices] = useState<DeviceOption[]>([]);
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ subject?: string; body?: string }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Selectors are fed ONLY from the signed-in user's own data.
    api
      .get<{ orders: Array<{ id: string; status: string; total_iqd: number; created_at: string }> }>('/api/orders')
      .then((d) => setOrders((d.orders || []).slice(0, 20).map((o) => ({ id: o.id, status: o.status, total_iqd: o.total_iqd, created_at: o.created_at }))))
      .catch(() => {});
    api
      .get<{ devices: DeviceOption[] }>('/api/devices/mine')
      .then((d) => setDevices(d.devices || []))
      .catch(() => {});
  }, []);

  // A prefilled id that is not among the loaded rows — the order list is
  // capped at 20, a device may no longer be linked — gets an option of its
  // own, labelled with the id, so what the select shows is what the form
  // sends. Without it the browser displays the first option while the form
  // still posts the handed-over id.
  const prefillOrderId = initial?.orderId;
  const prefillUnitId = initial?.unitId;
  const orderOptions: OrderOption[] =
    prefillOrderId && !orders.some((o) => o.id === prefillOrderId)
      ? [{ id: prefillOrderId, status: '', total_iqd: 0, created_at: '' }, ...orders]
      : orders;
  const deviceOptions: DeviceOption[] =
    prefillUnitId && !devices.some((d) => d.unit_id === prefillUnitId)
      ? [{ unit_id: prefillUnitId, product: { name: prefillUnitId, name_ar: prefillUnitId }, serial: null }, ...devices]
      : devices;

  /**
   * ONE CONFIRM STEP, ONE TICKET. The key is minted when the customer reaches
   * «تأكيد وإرسال» and reused by every press of it, so a POST that committed
   * but came back as «خطأ في الشبكة» is recognised on the retry and answered
   * with the ticket that already exists — not a second one in the Warranty
   * topic. Going back to edit mints a new key, because what is confirmed next
   * is a different ticket.
   */
  const idemKey = useRef('');
  const title = ticketSubject(subject, body);
  const goConfirm = () => {
    if (body.trim().length < 5) {
      setFieldErrors({ body: s.messageRequired });
      return;
    }
    // Empty is fine (the message names the ticket); one or two letters is a slip the server refuses.
    if (title.length < 3) {
      setFieldErrors({ subject: s.subjectRequired });
      return;
    }
    setFieldErrors({});
    setError('');
    idemKey.current = newIdempotencyKey();
    setStep('confirm');
  };

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await chatApi.post<{ ticket: Ticket }>('/api/support/tickets', {
        confirm: true,
        subject: title,
        body: body.trim(),
        order_id: orderId || undefined,
        unit_id: unitId || undefined,
        source: 'assistant',
        idempotencyKey: idemKey.current || undefined,
        attachments: attachments.length ? attachments.map((a) => a.key) : undefined,
        handoff: initial?.handoff ?? undefined,
      });
      onCreated(data.ticket);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      setError(
        code === 'ATTACHMENT_NOT_FOUND' || code === 'ATTACHMENT_NOT_YOURS' || code === 'ATTACHMENT_INVALID'
          ? s.attachGone
          : code === 'ATTACHMENTS_UNAVAILABLE'
            ? s.attachUnavailable
            : e instanceof ApiError
              ? e.message
              : s.netError
      );
      setBusy(false);
    }
  };

  const attachmentList = (removable: boolean) =>
    attachments.length > 0 && (
      <div data-support-ticket-attachments>
        <div className="mb-1.5 text-xs font-bold text-text-secondary">{s.attachmentsLabel}</div>
        <div className="flex flex-wrap gap-2">
          {attachments.map((a) => (
            <div key={a.key} className="relative">
              <AttachmentThumb a={a} label={s.voiceNote} compact />
              {removable && onRemoveAttachment && (
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(a.key)}
                  aria-label={s.removeAttachment}
                  title={s.removeAttachment}
                  className="lv-button lv-button-secondary absolute -top-2 -end-2 min-h-7 w-7 rounded-full px-0"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    );

  return (
    <div className="lv-surface p-4 space-y-4" data-support-ticket-form>
      <div className="flex items-center justify-between">
        <h3 className="text-text-primary font-bold text-sm">{step === 'form' ? s.ticketFormTitle : s.confirmTitle}</h3>
        <button onClick={onClose} className="text-xs text-text-muted hover:text-text-secondary">
          {s.cancel}
        </button>
      </div>

      {step === 'form' ? (
        <>
          <div>
            <label htmlFor="support-ticket-message" className="mb-1.5 block text-xs font-bold text-text-secondary">{s.message}</label>
            <textarea
              className="lv-input min-h-28 resize-y py-2.5 text-sm"
              id="support-ticket-message"
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                if (fieldErrors.body) setFieldErrors((current) => ({ ...current, body: undefined }));
              }}
              maxLength={4000}
              rows={4}
              aria-invalid={!!fieldErrors.body}
              aria-describedby={fieldErrors.body ? 'support-ticket-message-error' : undefined}
            />
            {fieldErrors.body && <p id="support-ticket-message-error" role="alert" className="lv-field-error">{fieldErrors.body}</p>}
          </div>
          <div>
            <label htmlFor="support-ticket-subject" className="mb-1.5 block text-xs font-bold text-text-secondary">{s.subject}</label>
            <input
              className="lv-input text-sm"
              id="support-ticket-subject"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                if (fieldErrors.subject) setFieldErrors((current) => ({ ...current, subject: undefined }));
              }}
              maxLength={200}
              aria-invalid={!!fieldErrors.subject}
              aria-describedby={fieldErrors.subject ? 'support-ticket-subject-error' : undefined}
            />
            {fieldErrors.subject && <p id="support-ticket-subject-error" role="alert" className="lv-field-error">{fieldErrors.subject}</p>}
          </div>
          <div>
            <label className="text-xs font-bold text-text-secondary block mb-1.5">{s.linkOrder}</label>
            <div className="relative">
              <select
                className="lv-input w-full appearance-none pe-9 text-sm"
                value={orderId}
                onChange={(e) => setOrderId(e.target.value)}
              >
                <option value="">{s.noLink}</option>
                {orderOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.id}
                    {o.created_at ? ` · ${fmtDate(o.created_at, lang)}` : ''}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-text-muted absolute top-3 end-3 pointer-events-none" />
            </div>
          </div>
          <div>
            <label className="text-xs font-bold text-text-secondary block mb-1.5">{s.linkDevice}</label>
            <div className="relative">
              <select
                className="lv-input w-full appearance-none pe-9 text-sm"
                value={unitId}
                onChange={(e) => setUnitId(e.target.value)}
              >
                <option value="">{s.noLink}</option>
                {deviceOptions.map((d) => (
                  <option key={d.unit_id} value={d.unit_id}>
                    {loc(d.product.name_ar, d.product.name, d.product.name_ckb)} {d.serial ? `(${d.serial})` : ''}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-text-muted absolute top-3 end-3 pointer-events-none" />
            </div>
          </div>
          {attachmentList(true)}
          {error && <div className="text-xs text-danger">{error}</div>}
          <button onClick={goConfirm} className="lv-button lv-button-primary w-full">
            {s.next}
          </button>
        </>
      ) : (
        <>
          <p className="text-xs text-text-secondary">{s.confirmBody}</p>
          <div className="lv-well rounded-md p-3 space-y-1">
            <div className="text-sm text-text-primary font-bold break-words">{title}</div>
            <div className="text-xs text-text-secondary whitespace-pre-wrap break-words">{body}</div>
            {orderId && <div className="text-xs text-text-muted font-mono">{orderId}</div>}
          </div>
          {attachmentList(false)}
          {error && <div className="text-xs text-danger">{error}</div>}
          <div className="flex gap-2">
            <button
              onClick={() => setStep('form')}
              disabled={busy}
              className="lv-button lv-button-secondary flex-1"
            >
              {s.back}
            </button>
            <button
              onClick={create}
              disabled={busy}
              className="lv-button lv-button-primary flex-1"
            >
              {busy ? s.creating : s.confirmSend}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- page

// --------------------------------------------- the conversation, kept for the tab

interface StoredAssist {
  messages: ChatMsg[];
  attachments: AssistAttachment[];
  draft?: TicketPrefill;
}

const ATTACH_KINDS: ReadonlySet<string> = new Set(['image', 'video', 'audio']);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown, max = 4000): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

/** An attachment exactly as the upload answered it, or nothing. */
function storedAttachment(v: unknown): AssistAttachment | null {
  if (!isRecord(v) || typeof v.key !== 'string' || !v.key.startsWith('assist/') || v.url !== `/files/${v.key}` || !ATTACH_KINDS.has(String(v.kind))) return null;
  return { key: v.key, url: v.url, kind: v.kind as AssistAttachment['kind'], ...(typeof v.mime === 'string' ? { mime: v.mime.slice(0, 100) } : {}) };
}

/**
 * A REPLY AS IT MAY BE SHOWN AGAIN AFTER A RELOAD: its words, steps, chips
 * and links, and each card as a name and a link only. No price, stock line or
 * table survives: those are only ever shown fresh from the server.
 */
function storedReply(v: unknown): AsstReply | undefined {
  if (!isRecord(v)) return undefined;
  const intent = text(v.intent, 64);
  const said = text(v.text);
  if (intent === null || said === null) return undefined;
  const out: AsstReply = { intent, text: said };
  // Only the validated print brief survives a reload or a trip to sign in.
  // The key identifies an attempt to save, never a request or an approval.
  const wait = v.expects;
  if (intent === 'community_help' && typeof v.printKey === 'string' && /^[a-zA-Z0-9_-]{12,100}$/.test(v.printKey)
      && isRecord(wait) && wait.intent === intent && wait.slot === 'q' && isRecord(wait.params) && wait.params.topic === 'print') {
    out.printKey = v.printKey;
    out.expects = { intent, slot: 'q', params: { topic: 'print', ...readPrintFields(wait.params) } };
  }
  const link = (l: unknown): AsstLink | null => {
    if (!isRecord(l)) return null;
    const label = text(l.label, 200);
    const to = text(l.to, 500);
    if (label === null || to === null) return null;
    if (l.external === true) return to.startsWith('https://') ? { label, to, external: true } : null;
    return to.startsWith('/') && !to.startsWith('//') ? { label, to } : null;
  };
  const steps = list(v.steps).flatMap((st) =>
    isRecord(st) && typeof st.key === 'string' && typeof st.text === 'string'
      ? [{ key: st.key.slice(0, 64), text: st.text.slice(0, 1000), ...(st.safety === 'hot' ? { safety: 'hot' as const } : {}) }]
      : []
  );
  if (steps.length) out.steps = steps;
  const cards = list(v.cards).flatMap((c) => {
    if (!isRecord(c)) return [];
    const title = text(c.title, 300);
    if (title === null) return [];
    const to = link(c.link);
    return [{ title, ...(typeof c.image === 'string' && c.image.startsWith('/') ? { image: c.image } : {}), ...(to ? { link: to } : {}) }];
  });
  if (cards.length) out.cards = cards;
  const links = list(v.links).map(link).filter((l): l is AsstLink => !!l);
  if (links.length) out.links = links;
  const choices = list(v.choices).flatMap((ch) => {
    if (!isRecord(ch)) return [];
    const label = text(ch.label, 200);
    const chIntent = text(ch.intent, 64);
    if (label === null || chIntent === null) return [];
    const params = isRecord(ch.params)
      ? Object.fromEntries(Object.entries(ch.params).filter(([, pv]) => typeof pv === 'string').map(([k, pv]) => [k.slice(0, 32), String(pv).slice(0, 200)]))
      : undefined;
    return [{ label, intent: chIntent, ...(params ? { params } : {}) }];
  });
  if (choices.length) out.choices = choices;
  if (v.handoff === true) out.handoff = true;
  if (v.auth_required === true) out.auth_required = true;
  return out;
}

function readStoredAssist(raw: unknown): StoredAssist {
  const out: StoredAssist = { messages: [], attachments: [] };
  if (!isRecord(raw)) return out;
  for (const m of list(raw.messages).slice(-TRANSCRIPT_KEEP)) {
    if (!isRecord(m) || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const said = text(m.text);
    if (said === null) continue;
    const msg: ChatMsg = { role: m.role, text: said };
    if (m.typed === true) msg.typed = true;
    if (m.error === true) msg.error = true;
    const reply = storedReply(m.reply);
    if (reply) msg.reply = reply;
    const files = list(m.attachments).map(storedAttachment).filter((a): a is AssistAttachment => !!a);
    if (files.length) msg.attachments = files;
    out.messages.push(msg);
  }
  out.attachments = list(raw.attachments).map(storedAttachment).filter((a): a is AssistAttachment => !!a).slice(0, ATTACH_MAX);
  if (isRecord(raw.draft)) {
    const subject = text(raw.draft.subject, 200);
    const body = text(raw.draft.body, 4000);
    if (subject !== null && body !== null) {
      out.draft = {
        subject,
        body,
        ...(typeof raw.draft.unitId === 'string' ? { unitId: raw.draft.unitId.slice(0, 64) } : {}),
        // The order an estimated price's «تواصل معنا» named (§5.4): an id the server checks again on the ticket.
        ...(typeof raw.draft.orderId === 'string' ? { orderId: raw.draft.orderId.slice(0, 64) } : {}),
        // Closed-set values the server reads again; never shown, never trusted here.
        ...(isRecord(raw.draft.handoff) ? { handoff: raw.draft.handoff } : {}),
      };
    }
  }
  return out;
}

export default function Support() {
  useScreenAccount();
  const navigate = useNavigate();
  const { state, key: locationKey } = useLocation();
  const { lang, dir, loc } = useLanguage();
  const { isAuthenticated, isLoaded, user } = useAuth();
  const { signIn } = useSignInPrompt();
  const s: SupportStrings = STRINGS[lang] ?? STRINGS.ar;

  // Router state from another page (the warranty center's "Contact support")
  // preselects the ticket form: unit, order and subject.
  const routeState = (state ?? null) as TicketPrefill | null;
  const prefill: TicketPrefill | undefined =
    routeState && (routeState.unitId || routeState.orderId || routeState.subject)
      ? {
          unitId: typeof routeState.unitId === 'string' ? routeState.unitId : undefined,
          orderId: typeof routeState.orderId === 'string' ? routeState.orderId : undefined,
          subject: typeof routeState.subject === 'string' ? routeState.subject : undefined,
        }
      : undefined;

  /**
   * `?tab=tickets&ticket=<id>` (or `&complaint=<id>`) — the address a support
   * reply's notification carries. The page used to open on the assistant
   * whatever the link said, so «افتح «تذاكري»» landed a customer in the bot.
   * Read on mount AND on every later navigation to this page, because a tap
   * in the bell while /support is already open does not remount it.
   */
  const [searchParams] = useSearchParams();
  const qTab = searchParams.get('tab');
  const qTicket = searchParams.get('ticket') ?? '';
  const qComplaint = searchParams.get('complaint') ?? '';
  const team = supportTeamRequested(qTab, qTicket, qComplaint);
  const [tab, setTab] = useState<'assistant' | 'tickets'>(qTab === 'tickets' || qTicket || qComplaint ? 'tickets' : 'assistant');
  const [threadTarget, setThreadTarget] = useState<ThreadTarget | null>(null);
  useEffect(() => {
    setTab(qTab === 'tickets' || qTicket || qComplaint ? 'tickets' : 'assistant');
    if (qTicket) setThreadTarget((prev) => ({ kind: 'ticket', id: qTicket, nonce: (prev?.nonce ?? 0) + 1 }));
    else if (qComplaint) setThreadTarget((prev) => ({ kind: 'complaint', id: qComplaint, nonce: (prev?.nonce ?? 0) + 1 }));
    else setThreadTarget(null);
    // `locationKey` and not only the values: every reply on one ticket carries
    // the SAME link, so a second tap in the bell (after the thread was closed,
    // or from the assistant tab) changes no search param — only the key of
    // the navigation it made. Without it that tap did nothing at all.
  }, [qTab, qTicket, qComplaint, locationKey]);
  /**
   * THE CONVERSATION AS THIS TAB LEFT IT (src/lib/assistSession.ts), read
   * once: a reload, a language change or the trip to the sign-in page keeps
   * the steps already tried, the draft and the attached photos.
   */
  const [restored] = useState<StoredAssist>(() => readStoredAssist(loadAssistState()));
  const [messages, setMessages] = useState<ChatMsg[]>(restored.messages);
  const messagesRef = useRef<ChatMsg[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  /** Photos, clips and voice notes waiting for the ticket «تحدث مع الفريق» opens. */
  const [attachments, setAttachments] = useState<AssistAttachment[]>(restored.attachments);
  const [attachOpen, setAttachOpen] = useState(false);
  // An order or warranty form never inherits another question's photos.
  const [linkedFiles, setLinkedFiles] = useState<AssistAttachment[]>([]);
  const [queuedPhotos, setQueuedPhotos] = useState<AssistAttachment[]>([]);
  // Only unsubmitted chat photos. Never put a File or its local read in a
  // transcript, ticket attachment, retry payload or session storage.
  const photoFiles = useRef(new Map<string, File>());
  const [capture, setCapture] = useState<File>();
  const attachedSinceOpen = useRef(0);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [savingPrint, setSavingPrint] = useState(false);
  const waiting = busy || savingPrint;
  /** The turn being waited for names an error code: the waiting line includes the wiki lookup (src/lib/assistWait.ts). */
  const [lookupWait, setLookupWait] = useState(false);
  /** A new waiting bubble per turn, so its phases start again. */
  const [waitTurn, setWaitTurn] = useState(0);
  const [showTicketForm, setShowTicketForm] = useState(false);
  const [ticketsRefresh, setTicketsRefresh] = useState(0);
  /**
   * A TICKET NOW EXISTS. Latched rather than derived from the ticket list: the
   * offer belongs to the moment they opened one, not to the state of a list
   * that reloads on every tab switch, and a person who merely browses their
   * old tickets is not asked anything.
   */
  const [ticketJustOpened, setTicketJustOpened] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // A preselected ticket is only useful if the form is on screen: open it as
  // soon as the visitor is known to be signed in. A QUESTION asked by link
  // (`?ask=price_estimate`, below) is answered first: its subject waits in the
  // draft until the customer chooses to talk to the team.
  const hasPrefill = !!prefill;
  const askedByLink = searchParams.get('ask') === 'price_estimate';
  useEffect(() => {
    if (hasPrefill && isAuthenticated && !askedByLink) setShowTicketForm(true);
    else setShowTicketForm(false);
    setLinkedFiles([]);
    setAttachOpen(false);
  }, [hasPrefill, isAuthenticated, askedByLink, locationKey]);
  const linked = hasPrefill && isAuthenticated && !askedByLink && showTicketForm;
  const formFiles = linked ? linkedFiles : attachments;

  // Greeting + main menu are client-side (button-first); every answer after
  // that comes from the server. A conversation already under way is kept on
  // a language change: only a screen that is still just the greeting is
  // greeted again, in the new language.
  const greeting = (): ChatMsg[] => [
    {
      role: 'assistant',
      text: s.greeting,
      reply: {
        intent: 'menu',
        text: s.greeting,
        choices: s.menu.map((m) => ({ label: m.label, intent: m.intent })),
      },
    },
  ];
  const greetingRef = useRef(greeting);
  greetingRef.current = greeting;
  useEffect(() => {
    setMessages((prev) => (prev.some((m) => m.role === 'user') ? prev : greetingRef.current()));
  }, [lang]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, showTicketForm, team, tab]);

  /**
   * ONE TURN OF MEMORY, HELD IN A REF.
   *
   * A ref and not state: nothing renders from it, and putting it in state
   * would re-run the conversation effect on every reply for no visible
   * change. It is overwritten by each answer — including with `undefined`,
   * which is the important half. An answer that asks nothing CLEARS the
   * question, so a stale «اكتب اسم الطابعة» cannot capture a message three
   * turns later.
   */
  const pendingRef = useRef<AsstReply['expects']>(restored.messages.at(-1)?.reply?.expects);
  /**
   * THE CONVERSATION CONTEXT (which printer, where the triage is), kept for
   * the tab. Replaced only by a reply that carries one: an answer from an
   * older handler says nothing about the printer and must not forget it.
   */
  const contextRef = useRef<unknown>(loadAssistContext());
  /** The latest handoff draft, so the ticket form opens filled in. */
  const [assistantDraft, setDraft] = useState<TicketPrefill | undefined>(restored.draft);
  const draft = linked ? undefined : assistantDraft;

  /**
   * ANOTHER IDENTITY, A NEW CONVERSATION. The auth layer drops the stored
   * conversation when the signed-in user leaves (src/lib/assistSession.ts
   * `adoptAssistOwner`); a Support page already open resets with it, so the
   * next account never sees the transcript, draft, files or context of the last one.
   */
  const accountEpoch = useRef(0);
  useEffect(() => {
    const files = photoFiles.current;
    const reset = () => {
      accountEpoch.current += 1;
      for (const url of files.keys()) URL.revokeObjectURL(url);
      files.clear();
      pendingRef.current = undefined;
      contextRef.current = undefined;
      setDraft(undefined);
      setAttachments([]);
      setLinkedFiles([]);
      setQueuedPhotos([]);
      setCapture(undefined);
      setBusy(false);
      attachedSinceOpen.current = 0;
      setShowTicketForm(false);
      setTicketJustOpened(false);
      setInput('');
      setAttachOpen(false);
      setThreadTarget(null);
      setSavingPrint(false);
      setMessages(greetingRef.current());
    };
    window.addEventListener(ASSIST_CLEARED_EVENT, reset);
    return () => {
      // Stop a batch while its next photo is still being read locally.
      if (files.size) accountEpoch.current += 1;
      for (const url of files.keys()) URL.revokeObjectURL(url);
      files.clear();
      window.removeEventListener(ASSIST_CLEARED_EVENT, reset);
    };
  }, []);

  // Kept for the tab, prices stripped (`storedReply`), every write guarded.
  useEffect(() => {
    saveAssistState({
      messages: messages.slice(-TRANSCRIPT_KEEP).map((m) => ({ ...m, reply: m.reply ? storedReply(m.reply) : undefined })),
      attachments,
      draft: assistantDraft,
    });
  }, [messages, attachments, assistantDraft]);

  const openPrintDraft = (key: string, id: string) => {
    // Replace this turn with a link, including in the tab copy before navigation.
    // Going back must reopen the same job, never reapply AI fields over edits.
    const label = loc('عرض طلبي', 'View request', 'داواکارییەکەم ببینە');
    const next = messages.map(m => m.reply?.printKey === key
      ? { ...m, reply: { ...m.reply, printKey: undefined, expects: undefined, links: [{ label, to: '/requests/' + encodeURIComponent(id) }] } }
      : m);
    pendingRef.current = undefined;
    saveAssistState({ messages: next.slice(-TRANSCRIPT_KEEP).map(m => ({ ...m, reply: m.reply && storedReply(m.reply) })), attachments, draft: assistantDraft });
    setMessages(next);
    navigate('/requests/new/' + encodeURIComponent(id) + '?step=4');
  };

  const send = useCallback(
    async (payload: AssistPayload, label: string, again = false, photo?: AssistAttachment) => {
      if (waiting) return;
      const account = accountEpoch.current;
      const sent: ChatMsg = {
        role: 'user', text: label,
        ...(payload.text ? { typed: true } : {}),
        ...(photo && !photo.key.startsWith('blob:') ? { attachments: [photo] } : {}),
      };
      // «إعادة المحاولة»: the question is already on screen; only the failed bubble goes.
      setMessages((prev) => (again ? prev.filter((m) => !m.retry) : [...prev, sent]));
      setLookupWait(!!payload.photo_key || likelyLookup(payload.text));
      setWaitTurn((n) => n + 1);
      setBusy(true);
      // A tapped chip names its own intent, so the pending question is moot —
      // and sending it anyway would let a stale slot override a clear answer.
      const expects = payload.intent ? undefined : pendingRef.current;
      try {
        let crop: string | undefined;
        let photoCode: string | null = null;
        if (payload.photo_key) {
          const key = payload.photo_key;
          const file = photoFiles.current.get(key);
          if (!key.startsWith('blob:') || !file) return;
          const { scaledPhoto } = await import('../components/search/searchPhoto');
          crop = await scaledPhoto(file);
          photoCode = await import('../components/search/localProductCode')
            .then(({ localProductCode }) => localProductCode(crop!)).catch(() => null);
          if (account !== accountEpoch.current || photoFiles.current.get(key) !== file) return;
        }
        const d = await chatApi.post<{ reply: AsstReply | null }>('/api/support/assistant', {
          ...payload,
          photo_key: undefined,
          photo: crop,
          ...(photoCode ? { photoCode } : {}),
          expects,
          context: contextRef.current,
          locale: lang,
          /**
           * The last lines of this chat, for the Claude reply the server may
           * write when its rules do not understand (DECISIONS row 348). Only
           * what is on the screen: typed lines and the assistant's own words,
           * never an error bubble. Nothing is stored server-side.
           */
          ...(payload.text && !payload.photo_key ? { history: chatHistory(messagesRef.current) } : {}),
        }, { timeoutMs: ASSIST_CLIENT_TIMEOUT_MS });
        if (account !== accountEpoch.current) return;
        if (!d.reply) {
          setMessages((prev) => [...prev, { role: 'assistant', text: s.photoUnavailable, fresh: true }]);
          return;
        }
        if (d.reply.intent === 'community_help' && d.reply.expects?.params?.topic === 'print') {
          d.reply.printKey = newIdempotencyKey();
          d.reply.links = d.reply.links?.filter(link => link.to !== '/requests/new');
        }
        pendingRef.current = d.reply.expects;
        if (d.reply.context !== undefined) {
          contextRef.current = d.reply.context;
          saveAssistContext(d.reply.context);
        }
        if (d.reply.ticket_draft) {
          /**
           * «من المحادثة»: the last few lines the customer typed, appended in
           * the open where they can read and edit them before sending. Nothing
           * from the conversation travels that the form does not show.
           */
          const quoted = [...messagesRef.current, ...(again ? [] : [sent])]
            .filter((m) => m.role === 'user' && m.typed && m.text.trim())
            .slice(-5)
            .map((m) => `- ${m.text.trim().slice(0, 200)}`);
          // A draft asked for before the printer or the fault was given carries no body of its own.
          const body = [d.reply.ticket_draft.body, quoted.length ? `${s.fromChat}\n${quoted.join('\n')}` : ''].filter(Boolean).join('\n\n');
          setDraft({
            subject: d.reply.ticket_draft.subject,
            body: body.slice(0, 4000),
            unitId: d.reply.ticket_draft.unit_id,
            ...(d.reply.ticket_draft.handoff ? { handoff: d.reply.ticket_draft.handoff } : {}),
          });
        }
        const reply = d.reply;
        setMessages((prev) => [...prev, { role: 'assistant', text: reply.text, reply, fresh: true }]);
        if (d.reply.handoff) {
          if (isAuthenticated) setShowTicketForm(true);
        }
      } catch (e) {
        if (account !== accountEpoch.current) return;
        // The turn failed, so the question was never answered: KEEP it, and a
        // retry after a dropped connection still lands where it was going.
        setMessages((prev) => [
          ...prev,
          { role: 'assistant', text: e instanceof ApiError ? e.message : s.netError, error: true, ...(payload.photo_key ? {} : { retry: { payload, label } }), fresh: true },
        ]);
      } finally {
        if (payload.photo_key) {
          photoFiles.current.delete(payload.photo_key);
          URL.revokeObjectURL(payload.photo_key);
        }
        if (account === accountEpoch.current) setBusy(false);
      }
    },
    [waiting, lang, isAuthenticated, s.netError, s.fromChat, s.photoUnavailable]
  );

  // The camera transfers a File once, only to the account which took it. Use
  // the same upload controls, ownership checks and preview as a gallery image.
  useEffect(() => {
    if (!user || !isRecord(state)) return;
    const file = takeAssistPhoto(state.assistPhoto, user.id);
    if (!file) return;
    setTab('assistant');
    setShowTicketForm(false);
    setCapture(file);
    setAttachOpen(true);
  }, [locationKey, state, user]);

  const onAttached = (a: AssistAttachment, image?: File) => {
    if (linked) {
      setLinkedFiles(prev => prev.some(file => file.key === a.key) ? prev : [...prev, a].slice(0, ATTACH_MAX));
      return;
    }
    if (a.kind === 'image' && !showTicketForm) {
      if (image) photoFiles.current.set(a.key, image);
      setQueuedPhotos((prev) => [...prev, a]);
      return;
    }
    attachedSinceOpen.current += 1;
    setAttachments((prev) => (prev.some((x) => x.key === a.key) ? prev : [...prev, a].slice(0, ATTACH_MAX)));
    setMessages((prev) => [...prev, { role: 'user', text: '', attachments: [a] }]);
  };
  const closeAttach = () => {
    setAttachOpen(false);
    setCapture(undefined);
    if (attachedSinceOpen.current === 0) return;
    attachedSinceOpen.current = 0;
    setMessages((prev) => {
      const last = [...prev].reverse().find((m) => m.role === 'assistant' && m.reply?.intent !== 'attach_ack');
      const choices = last?.reply?.choices;
      return [...prev, { role: 'assistant', text: s.attachAck, reply: { intent: 'attach_ack', text: s.attachAck, ...(choices ? { choices } : {}) } }];
    });
  };
  const removeAttachment = (key: string) => (linked ? setLinkedFiles : setAttachments)((prev) => prev.filter((a) => a.key !== key));

  /**
   * `/support?ask=choose_printer` — «ساعدني أختار» on the home page opens the
   * assistant already asking the printer question, exactly as if the chip had
   * been tapped. ALLOW-LISTED: a link can start only a question that needs no
   * account and changes nothing, never an arbitrary intent from a URL.
   * Keyed on the navigation, so the same link tapped again asks again.
   */
  const qAsk = searchParams.get('ask');
  const askedRef = useRef<string | null>(null);
  useEffect(() => {
    if (qAsk !== 'choose_printer') return;
    if (team || qTicket || qComplaint || qTab === 'tickets') return;
    const key = `${qAsk}:${locationKey}`;
    if (askedRef.current === key) return;
    askedRef.current = key;
    setTab('assistant');
    const item = s.menu.find((m) => m.intent === qAsk);
    if (item) void send({ intent: item.intent }, item.label);
    // `send` and the strings are read at the moment of the navigation only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qAsk, locationKey]);

  /**
   * `/support?ask=price_estimate` — «تواصل معنا لمزيد من المعلومات» under an
   * estimated price (docs/SMART_PRICING.md §5.4, src/components/product/
   * EstimateNotice.tsx). ALLOW-LISTED as the printer question is, and like it a
   * question that needs no account and changes nothing: the assistant asks
   * «ما معنى السعر التقديري؟» and answers, a guest included. The link's ticket
   * subject (and order) becomes the DRAFT, so the form opens with it only when
   * the customer chooses the team — after a trip to sign in, too — and the
   * link itself never sends anything. The chip's words are the contract's,
   * loaded with the question; the answer is the server's.
   */
  useEffect(() => {
    if (qAsk !== 'price_estimate') return;
    if (team || qTicket || qComplaint || qTab === 'tickets') return;
    const key = `${qAsk}:${locationKey}`;
    if (askedRef.current === key) return;
    askedRef.current = key;
    setTab('assistant');
    if (prefill?.subject) {
      setDraft({ subject: prefill.subject, body: '', ...(prefill.orderId ? { orderId: prefill.orderId } : {}) });
    }
    void loadEstimateWords()
      .then(({ ESTIMATE_STRINGS }) => send({ intent: 'price_estimate' }, ESTIMATE_STRINGS.support.chip[lang]))
      .catch(() => {
        /* The words could not load (offline): the page stays as it was, and nothing was sent. */
      });
    // `send`, the language and the prefill are read at the moment of the navigation only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qAsk, locationKey]);

  const sendText = async (composing = false) => {
    if (waiting || composing || attachOpen) return;
    const q = questionToSend(input, waiting, composing);
    if (!q && !queuedPhotos.length) return;
    setInput('');
    if (!queuedPhotos.length) {
      await send({ text: q }, q);
      return;
    }
    // Keep the question and the image in one turn. Each later photo waits for
    // the previous reply so older responses cannot overwrite newer context.
    const account = accountEpoch.current;
    setQueuedPhotos([]);
    for (const photo of queuedPhotos) {
      if (account !== accountEpoch.current) break;
      await send({ text: q, photo_key: photo.key }, q, false, photo);
    }
  };

  const onTicketCreated = (t: Ticket) => {
    setShowTicketForm(false);
    if (linked) {
      setTicketJustOpened(true);
      navigate('/support?tab=tickets&ticket=' + encodeURIComponent(t.id), { replace: true });
      return;
    }
    setDraft(undefined);
    // The files went with the ticket; the next ticket starts empty.
    setAttachments([]);
    setTicketsRefresh((n) => n + 1);
    setMessages((prev) => [
      ...prev,
      {
        role: 'assistant',
        text: `${s.created} (${t.id})`,
        reply: { intent: 'ticket_created', text: `${s.created} (${t.id})` },
      },
    ]);
    // Where the answer will come, with what they wrote already in it: not the list, where it must be found again.
    setThreadTarget((prev) => ({ kind: 'ticket', id: t.id, nonce: (prev?.nonce ?? 0) + 1 }));
    setTab('tickets');
    setTicketJustOpened(true);
  };

  // Suggestions belong to the current turn, not to every historical message.
  // Keeping only the latest assistant reply avoids a wall of duplicate chips
  // and gives the server room to return context-specific next actions.
  const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
  const reply = latestAssistant?.reply;
  const { promoted, remaining: activeChoices } = shoppingShortcuts(
    reply?.choices ?? [], messages.length === 1 && reply?.intent === 'menu',
  );
  const communityActions = [
    ['print', loc('طلب طباعة', 'Print request', 'داوای چاپ')],
    ['menu', loc('استكشف المجتمع', 'Explore community', 'گەڕان لە کۆمەڵگا')],
    ['offers', loc('عروض طلباتي', 'My quotes', 'پێشنیارەکانم')],
  ];
  const contactSeller = loc('تواصل مع بائع', 'Message a seller', 'پەیام بۆ فرۆشیار');
  const view = team || linked ? 'team' : tab;
  // At the ticket limit expose existing files too, so a customer can make
  // space for a new camera shot without opening or sending a ticket.
  const atLimit = attachments.length + queuedPhotos.length >= ATTACH_MAX;
  const previews = linked ? [] : attachOpen && !showTicketForm && atLimit ? [...attachments, ...queuedPhotos] : queuedPhotos;

  return (
    <div className="flex h-full min-h-0 w-full flex-col text-text-secondary" data-support-layout>
      {/* header */}
      <div className="z-40 flex shrink-0 items-center gap-3 border-b border-border-subtle bg-canvas px-4 py-3">
        <IconButton
          variant="secondary"
          onClick={() => {
            navigate(-1);
          }}
          label={s.back}
          icon={dir === 'rtl' ? <ArrowRight className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
        />
        <LifeBuoy className="w-5 h-5 shrink-0 text-gold" aria-hidden="true" />
        {/* ONE BAR STAYS ONE BAR AT 320px.
            Fixed chrome in this row is 188px (32 padding + 44 back button +
            20 icon + 44 character slot + 4x12 gaps), leaving 132px for an
            18px-bold title. «الدعم والمساعدة» and «پشتگیری و یارمەتی» are
            both wider than that, so without a guard the h1 wrapped, the bar
            grew to two rows, and the character sat beside a two-line title —
            the stacked shape this header exists to remove. Everything else in
            the row is `shrink-0`, so the title is the only thing that gives;
            `min-w-0` must ride along with `truncate`, because the
            `whitespace-nowrap` inside `truncate` otherwise raises the flex
            item's automatic minimum to its full max-content width and pushes
            the title out of the bar instead of ellipsizing it. */}
        <h1 className="min-w-0 truncate text-text-primary font-bold text-lg">{s.title}</h1>
        {/* ONE BAR, NOT TWO.
            The shell reserves `lv-character-fallback-header` — a full 60-72px
            strip of its own — for any route that registers no character
            anchor, and this page registered none. So the character arrived in
            a bar ABOVE this one and the whole conversation started a header
            lower on a phone, which is what the owner photographed.
            `characterLayout.hasPageAnchor()` goes true the moment a page owns
            a slot and the shell's strip returns null, so claiming the slot
            HERE is what removes the second bar. It sits immediately after the
            title rather than at the trailing edge because it was asked for
            «بجانب كلمه المساعده والدعم» — beside the words, not across the
            bar from them. */}
        <div className="shrink-0">
          <MotionCharacterHome kind="top-header" compact busy={busy} />
        </div>
        <span className="flex-1" aria-hidden="true" />
      </div>

      {/* tabs */}
      <div className="shrink-0 px-4 pt-3">
        <div className="mx-auto flex max-w-3xl rounded-full lv-well border border-border-subtle p-1" role="group" aria-label={s.title}>
          {(['assistant', 'team', 'tickets'] as const).map((tabId) => (
            <button
              key={tabId}
              type="button"
              data-support-view={tabId}
              aria-pressed={view === tabId}
              aria-haspopup={tabId === 'team' && isAuthenticated ? 'dialog' : undefined}
              onClick={() => {
                if (view !== tabId) navigate(tabId === 'assistant' ? '/support' : '/support?tab=' + tabId, { replace: true });
              }}
              className={`min-h-11 min-w-0 flex-1 rounded-full border px-1 py-2 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                view === tabId ? TAB_ON : TAB_OFF
              }`}
            >
              {tabId === 'assistant' ? s.tabAssistant : tabId === 'tickets' ? s.tabTickets : loc('الدعم', 'Support', 'پشتگیری')}
            </button>
          ))}
        </div>
      </div>

      {team ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4" data-support-team>
          {!isLoaded ? (
            <p role="status" className="py-8 text-center text-text-muted">{s.loading}</p>
          ) : !isAuthenticated ? (
            <div className="lv-surface mx-auto max-w-3xl space-y-3 px-4 py-12 text-center text-sm">
              <p>{loc('سجّل الدخول حتى تراسل فريق ليفو وتشوف الرد هنا.', 'Sign in to message the Levo team and see their reply here.', 'بچۆ ژوورەوە بۆ ناردنی پەیام بۆ تیمی لیڤۆ و بینینی وەڵامەکەیان لێرە.')}</p>
              <button type="button" onClick={() => signIn()} className="lv-button lv-button-primary px-4">{s.signIn}</button>
            </div>
          ) : (
            <ChunkBoundary>
              <Suspense fallback={<p role="status" className="py-8 text-center text-text-muted">{s.loading}</p>}>
                <SupportSheet key={user?.id} open onClose={() => navigate('/support?tab=tickets', { replace: true })} />
              </Suspense>
            </ChunkBoundary>
          )}
        </div>
      ) : tab === 'tickets' ? (
        /* THE TAB IS A COLUMN, NOT A SCROLLER. `TicketsTab` owns its own
           scrolling now, because an open thread has to put a scrolling message
           list and a `shrink-0` composer side by side inside this height —
           which is impossible while the parent is the thing that scrolls. */
        <div className="flex min-h-0 flex-1 flex-col">
          <ChunkBoundary>
            <Suspense fallback={<div className="py-8 text-center text-text-muted">{s.loading}</div>}>
              <TicketsTab s={s} lang={lang} refreshKey={ticketsRefresh} target={threadTarget} onTargetOpened={() => setThreadTarget(null)} />
            </Suspense>
          </ChunkBoundary>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* conversation */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-support-conversation>
            <div className="mx-auto max-w-3xl space-y-3 p-4 pb-5">
            {/* A chat log: a screen reader hears each new line once (a fresh reply whole, never letter by letter). */}
            <div hidden={linked} className="space-y-3" role="log" aria-live="polite" aria-relevant="additions">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <FadeBox fade={!!m.fresh && m.role === 'assistant'} className="min-w-0 max-w-xl space-y-2">
                  {m.attachments && m.attachments.length > 0 && (
                    <div className="flex flex-wrap justify-end gap-2" data-assist-attachment>
                      {m.attachments.map((a) => (
                        <AttachmentThumb key={a.key} a={a} label={s.voiceNote} />
                      ))}
                    </div>
                  )}
                  {(m.text || !m.attachments?.length) && (
                  <div
                    className={`inline-block rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                      m.role === 'user'
                        ? 'bg-surface-selected border border-border-subtle text-text-primary'
                        : m.error
                          ? 'lv-alert lv-alert-danger text-text-primary'
                          : 'bg-surface text-text-secondary'
                    }`}
                  >
                    {m.error && <AlertTriangle className="w-3.5 h-3.5 inline-block me-1 -mt-0.5" />}
                    {m.fresh && m.role === 'assistant' && !m.error ? <RevealText text={m.text} /> : m.text}
                  </div>
                  )}
                  {m.retry && (
                    <button
                      type="button"
                      onClick={() => void send(m.retry!.payload, m.retry!.label, true)}
                      disabled={busy}
                      className="lv-button lv-button-secondary min-h-9 rounded-full px-3 py-1.5 text-xs"
                      data-assist-retry
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      {s.retry}
                    </button>
                  )}
                  {m.reply?.mode === 'ai' && (
                    <p className="mt-1 text-xs text-text-muted" data-assist-ai-note>
                      {s.aiNote}
                    </p>
                  )}

                  {m.reply?.steps && m.reply.steps.length > 0 && (
                    <ol className="list-decimal space-y-1.5 rounded-xl bg-surface px-3.5 py-2.5 ps-8 text-sm leading-relaxed text-text-secondary" data-assist-steps>
                      {m.reply.steps.map((step) => (
                        <li key={step.key}>
                          {step.safety === 'hot' && <AlertTriangle className="me-1 -mt-0.5 inline-block h-3.5 w-3.5 text-gold" aria-hidden="true" />}
                          {step.text}
                        </li>
                      ))}
                    </ol>
                  )}

                  {m.reply?.cards && m.reply.cards.length > 0 && (
                    <div className="space-y-2">
                      {m.reply.cards.map((card, j) => (
                        <ReplyCard key={j} card={card} onNavigate={(to) => navigate(to)} />
                      ))}
                    </div>
                  )}

                  {m.reply?.table && m.reply.table.rows.length > 0 && (
                    <ReplyTable table={m.reply.table} bestLabel={s.bestCell} />
                  )}

                  {i === messages.length - 1 && m.reply?.printKey && m.reply.expects?.params && !linked && (
                    <ChunkBoundary compact>
                      <Suspense fallback={null}>
                        <PrintDraftCard
                          key={m.reply.printKey}
                          fields={m.reply.expects.params}
                          clientId={m.reply.printKey}
                          onReady={() => bottomRef.current?.scrollIntoView({ block: 'nearest' })}
                          onBusy={setSavingPrint}
                          onSaved={id => openPrintDraft(m.reply!.printKey!, id)}
                        />
                      </Suspense>
                    </ChunkBoundary>
                  )}
                  {i === messages.length - 1 && m.reply?.discovery && (
                    <ChunkBoundary compact>
                      <Suspense fallback={null}>
                        <CommunityResults query={m.reply.discovery} onReady={() => bottomRef.current?.scrollIntoView({ block: 'nearest' })} />
                      </Suspense>
                    </ChunkBoundary>
                  )}
                  {(!m.reply?.printKey || i === messages.length - 1) && m.reply?.links && m.reply.links.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {/* AN EXTERNAL LINK IS AN ANCHOR, NOT A ROUTE.
                          LEVO Studio is served from its own subdomain, and
                          `navigate('https://…')` inside a SPA produces a route
                          that does not exist and a blank screen — which is how
                          a working answer turns into a bug report. It opens in
                          a new tab so the conversation is still there to come
                          back to, with the rel the target demands.

                          The origin itself is never written here: it arrives
                          on the reply, from the one constant the Worker owns.
                          tests/store-isolation.test.ts forbids the literal
                          anywhere in src/ outside translations.ts, and that
                          rule is right — a second copy of a URL is a URL that
                          gets moved once. */}
                      {m.reply.links.map((l, j) =>
                        l.external ? (
                          <a
                            key={j}
                            href={l.to}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="lv-button lv-button-ghost min-h-9 rounded-full px-3 py-1.5 text-xs text-gold"
                          >
                            {l.label}
                          </a>
                        ) : (
                          <button
                            key={j}
                            // A sign-in answer («تسجيل الدخول») goes through the shared prompt, so the customer
                            // comes back to this conversation and its draft (docs/SMART_PRICING.md §5.4).
                            onClick={() => (l.to === '/auth' ? signIn() : navigate(l.to))}
                            className="lv-button lv-button-ghost min-h-9 rounded-full px-3 py-1.5 text-xs text-gold"
                          >
                            {l.label}
                          </button>
                        )
                      )}
                    </div>
                  )}

                  {m.reply?.handoff && !showTicketForm && (
                    <button
                      onClick={() => (isAuthenticated ? setShowTicketForm(true) : signIn())}
                      className="lv-button lv-button-primary min-h-10 px-3 text-xs"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {isAuthenticated ? s.openTicketCta : s.signIn}
                    </button>
                  )}
                </FadeBox>
              </div>
            ))}
            </div>

            {promoted.length > 0 && !showTicketForm && (
              <div data-support-commerce className="grid grid-cols-2 gap-2">
                {communityActions.map(([topic, label]) => (
                  <button key={topic} type="button" data-support-community={topic} disabled={waiting}
                    onClick={() => void send({ intent: 'community_help', params: { topic } }, label)}
                    className="lv-button lv-button-secondary min-h-11 min-w-0 px-2 py-2 text-xs">
                    {label}
                  </button>
                ))}
                <button type="button" data-support-seller onClick={() => navigate('/chats?start=seller')}
                  className="lv-button lv-button-secondary min-h-11 min-w-0 px-2 py-2 text-xs">
                  {contactSeller}
                </button>
                {promoted.map(choice => (
                  <button
                    key={choice.intent}
                    data-support-intent={choice.intent}
                    type="button"
                    onClick={() => void send({ intent: choice.intent, params: choice.params }, choice.label)}
                    disabled={waiting}
                    className="lv-button lv-button-secondary min-h-11 min-w-0 px-2 py-2 text-xs"
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            )}

            {!linked && waiting && !savingPrint && (
              <AssistWaiting
                key={waitTurn}
                lookup={lookupWait}
                label={s.typingLabel}
                words={{ thinking: s.waitThinking, lookup: s.waitLookup, writing: s.waitWriting, slow: s.thinkingLong }}
              />
            )}

            {showTicketForm && (
              <TicketForm
                key={locationKey}
                s={s}
                lang={lang}
                loc={loc}
                initial={draft ?? prefill}
                attachments={formFiles}
                onRemoveAttachment={removeAttachment}
                onClose={() => {
                  setShowTicketForm(false);
                  if (linked) navigate('/support', { replace: true });
                }}
                onCreated={onTicketCreated}
              />
            )}
            <div ref={bottomRef} />
            </div>
          </div>

          {/* Suggestions and composer form one persistent control. They stay in
              flex flow, so the keyboard resizes the conversation instead of
              covering its final message. */}
          <div className="z-40 shrink-0 border-t border-border-subtle bg-surface-raised/98 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-support-composer>
            {!showTicketForm && !queuedPhotos.length && !attachOpen && activeChoices.length > 0 && (
              <div className="mx-auto mb-2 flex max-w-3xl gap-2 overflow-x-auto pb-0.5 hide-scrollbar" data-support-suggestions>
                {activeChoices.map((choice, index) => (
                  <button
                    key={`${choice.intent}:${index}`}
                    type="button"
                    onClick={() => send({ intent: choice.intent, params: choice.params }, choice.label)}
                    disabled={waiting}
                    className="min-h-11 shrink-0 rounded-full border border-border-subtle bg-surface px-3 py-1.5 text-xs font-bold text-text-secondary transition-colors hover:bg-surface-selected hover:text-text-primary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            )}
            {previews.length > 0 && (
              <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 overflow-x-auto" data-assist-photos>
                {previews.map((file) => (
                  <div key={file.key} className="relative shrink-0">
                    <AttachmentThumb a={file} label={s.voiceNote} compact />
                    <button
                      type="button"
                      aria-label={s.removeAttachment}
                      onClick={() => {
                        removeAttachment(file.key);
                        if (photoFiles.current.delete(file.key)) URL.revokeObjectURL(file.key);
                        setQueuedPhotos((prev) => prev.filter((item) => item.key !== file.key));
                      }}
                      className="absolute end-0 top-0 grid size-9 place-items-center rounded-full bg-black/75 text-white"
                    >
                      <X className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
                {queuedPhotos.length > 0 && <span className="shrink-0 text-xs text-text-secondary">{s.photoQuestion}</span>}
              </div>
            )}
            {attachOpen && isAuthenticated && (
              <ChunkBoundary compact>
                <Suspense fallback={null}>
                  <AssistAttach
                    lang={lang}
                    remaining={ATTACH_MAX - formFiles.length - (linked ? 0 : queuedPhotos.length)}
                    capture={capture}
                    localPhotos={!linked && !showTicketForm}
                    onAttached={onAttached}
                    onClose={closeAttach}
                  />
                </Suspense>
              </ChunkBoundary>
            )}
            <div className="max-w-3xl mx-auto flex gap-2">
              {/* THE +: a photo, a clip or a voice note for the team. A guest is
                  asked to sign in first (the files are kept under an account);
                  the conversation survives the trip in this tab. */}
              <button
                type="button"
                onClick={() => (isAuthenticated ? (attachOpen ? closeAttach() : setAttachOpen(true)) : signIn())}
                disabled={busy || savingPrint}
                className={linked ? 'lv-button lv-button-secondary w-full px-3 text-xs' : 'lv-button lv-button-secondary w-12 shrink-0 px-0'}
                aria-label={isAuthenticated ? s.attachAdd : s.attachSignIn}
                title={isAuthenticated ? s.attachAdd : s.attachSignIn}
                aria-expanded={isAuthenticated ? attachOpen : undefined}
                data-assist-attach-button
              >
                <Plus className="w-4 h-4" />
                {linked && s.attachAdd}
              </button>
              {!linked && (
                <>
                  <input
                    className="lv-input flex-1 min-w-0 text-sm"
                    value={input}
                    onChange={(e) => {
                      const text = e.target.value;
                      setInput(text.slice(0, /https?:\/\/|\.[a-z]{2,24}\//i.test(text) ? 2200 : 500));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void sendText(e.nativeEvent.isComposing);
                    }}
                    maxLength={2200}
                    placeholder={queuedPhotos.length ? s.photoQuestion : s.inputPlaceholder}
                    aria-label={queuedPhotos.length ? s.photoQuestion : s.inputPlaceholder}
                  />
                  <button
                    type="button"
                    onClick={() => void sendText()}
                    disabled={waiting || attachOpen || (!queuedPhotos.length && input.trim().length === 0)}
                    className="lv-button lv-button-primary w-12 shrink-0 px-0"
                    aria-label={s.send}
                  >
                    <Send className={`w-4 h-4 ${dir === 'rtl' ? 'rotate-180' : ''}`} />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rendered at the page root, not inside the form: the form unmounts the
          instant the ticket is created, and a window mounted inside it would
          be destroyed before it could ever say anything. It portals out of
          this tree anyway and blocks nothing — the new ticket is already
          visible in the list behind it. */}
      <ChannelNudge context="ticket" active={ticketJustOpened} />
    </div>
  );
}
