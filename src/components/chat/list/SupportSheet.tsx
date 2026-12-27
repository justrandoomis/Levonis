/**
 * A MESSAGE TO THE SUPPORT TEAM (DECISIONS row 390): one box, no form. The
 * subject the API wants is the message's own first line, and sending lands in
 * that conversation on the support page, where the reply will arrive.
 *
 * Sending again never files a second ticket: the sheet first reads the
 * viewer's tickets and, while one is open (state ≠ resolved), adds to it. When
 * they cannot be read it says so and offers to try again, because sending
 * blind could open a duplicate. A same-tick guard stops a double tap, and the
 * same words sent again after a lost answer are the same send (lib/sendNames.ts).
 * What was typed stays when the sheet is closed or the send fails.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2, Send, X } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import { api, ApiError } from '../../../lib/api';
import { chatApi } from '../../../lib/chatAccount';
import { subjectOf } from '../../../lib/chatList';
import { supportMessages } from '../../../lib/sendNames';
import { ErrorState } from '../../ui/AsyncStates';
import { IconButton } from '../../ui/Button';
import { Sheet } from '../../ui/Sheet';

const STRINGS = {
  ar: {
    failed: 'لم تُرسل. حاول مجددًا.',
    sheetTitle: 'تواصل مع الدعم',
    close: 'إغلاق',
    checking: 'نبحث عن محادثتك المفتوحة…',
    openTicket: 'لديك محادثة مفتوحة مع الدعم',
    reuseNote: 'ستُضاف رسالتك إليها.',
    message: 'رسالتك',
    messagePh: 'ما الذي تحتاجه؟ اذكر رقم الطلب إن وُجد.',
    messageShort: 'اكتب 5 أحرف على الأقل.',
    send: 'إرسال الرسالة',
    sending: 'جارٍ الإرسال…',
    viewTickets: 'محادثاتك السابقة مع الدعم',
    honesty: 'رسالتك محفوظة بوقتها ويراها فريق الدعم. لا نعرض من هو متصل الآن، وسيصلك الرد في المحادثة نفسها.',
    noMoney: 'الدعم عبر المحادثة لا يعتمد إضافة رصيد أو سحبًا أو استرجاعًا ماليًا — تلك تمر بمسارها المصرّح في المحفظة.',
  },
  en: {
    failed: 'Not sent. Try again.',
    sheetTitle: 'Contact support',
    close: 'Close',
    checking: 'Looking for your open conversation…',
    openTicket: 'You already have an open conversation with support',
    reuseNote: 'Your message is added to it.',
    message: 'Your message',
    messagePh: 'What do you need? Add the order number if there is one.',
    messageShort: 'Write at least 5 characters.',
    send: 'Send message',
    sending: 'Sending…',
    viewTickets: 'Your earlier support conversations',
    honesty: 'Your message is kept with its time and the support team sees it. We do not show who is online; the reply arrives in the same conversation.',
    noMoney: 'Chat support never approves a top-up, withdrawal or refund — those go through the authorised wallet path.',
  },
  ckb: {
    failed: 'نەنێردرا. دووبارە هەوڵ بدەوە.',
    sheetTitle: 'پەیوەندی بە پشتگیری',
    close: 'داخستن',
    checking: 'گفتوگۆ کراوەکەت دەگەڕێین…',
    openTicket: 'گفتوگۆیەکی کراوەت لەگەڵ پشتگیری هەیە',
    reuseNote: 'نامەکەت بۆ ئەوێ زیاد دەکرێت.',
    message: 'نامەکەت',
    messagePh: 'پێویستت بە چییە؟ ئەگەر ژمارەی داواکاریت هەیە بینووسە.',
    messageShort: 'لانیکەم 5 پیت بنووسە.',
    send: 'ناردنی نامە',
    sending: 'دەنێردرێت…',
    viewTickets: 'گفتوگۆکانی پێشووت لەگەڵ پشتگیری',
    honesty: 'نامەکەت بە کاتەکەیەوە هەڵدەگیرێت و تیمی پشتگیری دەیبینێت. پیشانی نادەین کێ ئێستا ئۆنلاینە؛ وەڵام لە هەمان گفتوگۆدا دەگات.',
    noMoney: 'پشتگیری گفتوگۆ هەرگیز زیادکردنی باڵانس، دەرکردن یان گەڕاندنەوەی پارە پەسەند ناکات — ئەوانە ڕێگای ڕێپێدراوی جزدان دەگرن.',
  },
} as const;

interface Ticket {
  id: string;
  subject: string;
  state: 'open' | 'waiting_customer' | 'waiting_staff' | 'resolved' | string;
}

export default function SupportSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang, dir } = useLanguage();
  const navigate = useNavigate();
  const s = STRINGS[lang];
  const ids = useId();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const lock = useRef(false);
  const [deliver] = useState(() => supportMessages((path, data) => chatApi.post(path, data), subjectOf));

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.get<{ tickets: Ticket[] }>('/api/support/tickets');
      setTicket((data.tickets || []).find((t) => t.state !== 'resolved') ?? null);
    } catch (err) {
      setTicket(null);
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFormError('');
    void load();
  }, [open, load]);

  const submit = async () => {
    if (lock.current) return;
    const body = message.trim();
    if (body.length < 5) return setFormError(s.messageShort);
    lock.current = true;
    setSubmitting(true);
    setFormError('');
    try {
      const id = await deliver(body, ticket?.id ?? null);
      setMessage('');
      onClose();
      navigate(`/support?tab=tickets&ticket=${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return navigate(`/auth?next=${encodeURIComponent('/support?tab=team')}`);
      setFormError(err instanceof Error ? err.message : s.failed);
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  };

  const ready = !loading && !loadError;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      label={s.sheetTitle}
      z={150}
      testId="chats-support-sheet"
      dragHandle
      panelClassName="w-full sm:max-w-lg"
      header={
        <div className="flex items-center justify-between gap-3 px-4 pb-2" dir={dir}>
          <h2 className="text-text-primary font-bold text-[16px]">{s.sheetTitle}</h2>
          <IconButton variant="secondary" onClick={onClose} label={s.close} icon={<X aria-hidden="true" className="w-5 h-5" />} />
        </div>
      }
      footer={
        ready ? (
          <div className="px-4 py-3" dir={dir}>
            <button type="button" onClick={() => void submit()} disabled={submitting} className="lv-button lv-button-primary w-full min-h-12 text-[15px]">
              {submitting ? <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin" /> : <Send aria-hidden="true" className="w-5 h-5" />}
              {submitting ? s.sending : s.send}
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="p-4" dir={dir}>
        {loading ? (
          <p role="status" className="text-text-secondary text-sm flex items-center gap-2 py-6">
            <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />
            {s.checking}
          </p>
        ) : loadError ? (
          <ErrorState error={loadError} onRetry={() => void load()} next="/chats" compact />
        ) : (
          <>
            {ticket ? (
              <div className="lv-alert lv-alert-info mb-3">
                <p className="text-text-primary text-[14px] font-bold">{s.openTicket}</p>
                <p className="text-text-secondary text-[13px] mt-1"><bdi>{ticket.subject}</bdi></p>
                <p className="text-text-secondary text-[12px] mt-1">{s.reuseNote}</p>
              </div>
            ) : null}
            <label htmlFor={`${ids}m`} className="block text-text-secondary text-[13px] font-semibold mb-1.5">{s.message}</label>
            <textarea
              id={`${ids}m`}
              dir={message ? 'auto' : dir}
              className="lv-input py-3 text-base leading-relaxed resize-y"
              value={message}
              onChange={(e) => { setMessage(e.target.value); if (formError) setFormError(''); }}
              placeholder={s.messagePh}
              rows={4}
              maxLength={4000}
              aria-invalid={!!formError}
              aria-describedby={formError ? `${ids}e` : undefined}
            />
            {formError ? (
              <p id={`${ids}e`} role="alert" className="mt-2 lv-alert lv-alert-danger text-[13px] text-text-primary">{formError}</p>
            ) : null}
            <p className="mt-3 text-[12px] text-text-muted leading-relaxed">{s.honesty}</p>
            <p className="mt-1 text-[12px] text-text-muted leading-relaxed">{s.noMoney}</p>
            <Link
              to="/support?tab=tickets"
              className="block text-center text-text-secondary text-[13px] font-bold underline underline-offset-4 min-h-[44px] leading-[44px]"
            >
              {s.viewTickets}
            </Link>
          </>
        )}
      </div>
    </Sheet>
  );
}
