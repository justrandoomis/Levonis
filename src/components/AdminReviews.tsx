import React, { useCallback, useEffect, useMemo, useState } from 'react';
import VariantImg from './ui/VariantImg';
import { Boxes, Check, AlertTriangle, ExternalLink, Gift, Image as ImageIcon, Instagram, Lock, Play, RefreshCw, Star } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../AuthContext';
import { useLanguage } from '../LanguageContext';
import { formatFigure } from '../lib/localeNumber';
import { useMediaQuery } from '../lib/useMediaQuery';
import { usePrompt } from './ui/PromptDialog';
import { Button, IconButton } from './ui/Button';
import { toast } from './ui/Toast';
import { formatDate, formatDateTime } from './orders/format';
import {
  Avatar,
  ConfirmAction,
  DataView,
  DetailPane,
  FilterChips,
  KeyValueList,
  PageHeader,
  Panel,
  SearchInput,
  SortSelect,
  SplitView,
  StaffNotes,
  StatusPill,
  StatusTabs,
  Toolbar,
  type DataColumn,
  type PillTone,
} from './adminKit';
import { CodePanel, ScoreField, canApproveScore, draftScore, initialDraft, type LevelOffer } from './adminReviews/ReviewGiftDecision';
import { reviewGiftText, reviewFactWord } from './adminReviews/reviewGiftStrings';
import { MediaLightbox } from './adminReviews/MediaLightbox';
import { ageWords, reviewRefusal, rw, type RWKey } from './adminReviews/reviewsWords';
import { primeReviewsBadge } from './adminReviews/reviewsBadge';
import type { ListAnswer, ListRow, PublicState, QueueAnswer, QueueRow, ReviewBase, RewardKind, RewardState } from './adminReviews/types';
import { giftLevelsForScore } from '../../packages/contracts/src/giftScore';

/**
 * ADMIN → المراجعات (admin redesign 2026-12-14, DECISIONS row 403). Two views:
 *
 *   طابور الهدايا   the reward queue (GET /api/reviews/admin/queue): a review of a
 *                   delivered printer, its eligibility facts, private evidence and
 *                   rubric quality score (independent from stars/sentiment).
 *                   Approving a printer gift confirms its 1..100 score and issues a
 *                   CODE the admin hands to the customer; the gift is born when the
 *                   customer writes it (DECISIONS row 301).
 *   كل المراجعات    every review (GET /api/reviews/admin/list) — complaints, one-star
 *                   reviews and the automatic «Levonis» ones included, which the
 *                   queue never showed and so could not be unpublished. Bulk publish
 *                   or reject publication only: a reward is never decided in bulk
 *                   (it pays out, needs its own score, and cannot be undone).
 *
 * Public moderation and reward approval are SEPARATE decisions, drawn as two
 * groups in the detail. A money decision is shown only to who the server lets
 * make it (`can_move_money`; one's own review is the owner's, with a reason).
 * The gift levels and the granted gifts are managed in src/components/adminGifts.
 */

const STRINGS = {
  ar: {
    tabs: { queue: 'قائمة المراجعات', pools: 'مستويات الهدايا', gifts: 'الهدايا الممنوحة' },
    refresh: 'تحديث',
    states: {
      submitted: 'بانتظار القرار', revision_needed: 'بحاجة تعديل', approved: 'مقبولة', rejected: 'مرفوضة', all: 'الكل',
    } as Record<string, string>,
    reviewStatus: { pending: 'مخفية', published: 'منشورة', rejected: 'رُفض نشرها' } as Record<string, string>,
    kinds: { printer_gift: 'هدية طابعة', points: 'نقاط' } as Record<string, string>,
    facts: 'حقائق الأهلية (لا تُقرِّر تلقائيًا)',
    factLabels: {
      delivered: 'طلب مُسلَّم', is_printer: 'منتج طابعة', photos: 'صور', has_video: 'فيديو',
      has_instagram: 'دليل إنستغرام', written_detail: 'تفصيل مكتوب كافٍ',
    } as Record<string, string>,
    evidence: 'دليل إنستغرام',
    evidenceFile: 'الملف المرفوع',
    noEvidence: 'لا يوجد',
    publish: 'نشر',
    unpublishReject: 'رفض النشر',
    requestChanges: 'طلب تعديل',
    reasonPrompt: 'السبب (يُعرض للعميل):',
    rewardPanel: 'قرار المكافأة',
    rubricLabel: 'سبب التقييم وفق المعايير (إلزامي)',
    rubricPlaceholder: 'فائدة الكتابة، الوضوح، ملاءمة الصور/الفيديو، الاكتمال...',
    approvePoints: (n: number) => `اعتماد ومنح ${n.toLocaleString()} نقطة`,
    pointsUnconfigured: 'قيمة نقاط المراجعة غير مُعدّة في الإعدادات — لا يمكن اعتماد مكافأة نقاط حتى إعدادها. لا أرقام مُختلقة.',
    rejectReward: 'رفض المكافأة',
    rejectRewardPoints: 'يُعرض السبب للزبون. ومراجعة الطابعة تأخذ عند الرفض نقاط المراجعة المعتادة، مرة واحدة (المادة 7.8).',
    decided: 'القرار',
    score: 'الدرجة',
    cancel: 'إلغاء',
  },
  en: {
    tabs: { queue: 'Review queue', pools: 'Gift levels', gifts: 'Granted gifts' },
    refresh: 'Refresh',
    states: {
      submitted: 'Waiting', revision_needed: 'Needs changes', approved: 'Approved', rejected: 'Rejected', all: 'All',
    } as Record<string, string>,
    reviewStatus: { pending: 'Hidden', published: 'Published', rejected: 'Publication rejected' } as Record<string, string>,
    kinds: { printer_gift: 'Printer gift', points: 'Points' } as Record<string, string>,
    facts: 'Eligibility facts (never auto-decide)',
    factLabels: {
      delivered: 'Delivered order', is_printer: 'Printer product', photos: 'Photos', has_video: 'Video',
      has_instagram: 'Instagram evidence', written_detail: 'Enough written detail',
    } as Record<string, string>,
    evidence: 'Instagram evidence',
    evidenceFile: 'Uploaded file',
    noEvidence: 'None',
    publish: 'Publish',
    unpublishReject: 'Reject publication',
    requestChanges: 'Request changes',
    reasonPrompt: 'Reason (shown to the customer):',
    rewardPanel: 'Reward decision',
    rubricLabel: 'Rubric reason (required)',
    rubricPlaceholder: 'Useful writing, clarity, relevant images/video, completeness...',
    approvePoints: (n: number) => `Approve & award ${n.toLocaleString()} points`,
    pointsUnconfigured: 'The review-points value is not set in the settings — points rewards cannot be approved until it is. No invented numbers.',
    rejectReward: 'Reject reward',
    rejectRewardPoints: 'The customer sees the reason. A printer review then earns the usual review points, once (article 7.8).',
    decided: 'Decision',
    score: 'Score',
    cancel: 'Cancel',
  },
  ckb: {
    tabs: { queue: 'ڕیزی پێداچوونەوەکان', pools: 'ئاستەکانی دیاری', gifts: 'دیارییە بەخشراوەکان' },
    refresh: 'نوێکردنەوە',
    states: {
      submitted: 'چاوەڕێی بڕیار', revision_needed: 'گۆڕانکاری پێویستە', approved: 'پەسەندکراو', rejected: 'ڕەتکراوە', all: 'هەموو',
    } as Record<string, string>,
    reviewStatus: { pending: 'شاردراوە', published: 'بڵاوکراوەتەوە', rejected: 'بڵاوکردنەوە ڕەتکرایەوە' } as Record<string, string>,
    kinds: { printer_gift: 'دیاری پرینتەر', points: 'خاڵ' } as Record<string, string>,
    facts: 'ڕاستییەکانی شایستەیی (خۆکارانە بڕیار نادەن)',
    factLabels: {
      delivered: 'داواکاری گەیشتوو', is_printer: 'بەرهەمی پرینتەر', photos: 'وێنە', has_video: 'ڤیدیۆ',
      has_instagram: 'بەڵگەی ئینستاگرام', written_detail: 'وردەکاری نووسراوی پێویست',
    } as Record<string, string>,
    evidence: 'بەڵگەی ئینستاگرام',
    evidenceFile: 'فایلی بارکراو',
    noEvidence: 'نییە',
    publish: 'بڵاوکردنەوە',
    unpublishReject: 'ڕەتکردنەوەی بڵاوکردنەوە',
    requestChanges: 'داواکردنی گۆڕانکاری',
    reasonPrompt: 'هۆکار (بۆ کڕیار پیشان دەدرێت):',
    rewardPanel: 'بڕیاری خەڵات',
    rubricLabel: 'هۆکاری نمرەدان بەپێی پێوەرەکان (پێویستە)',
    rubricPlaceholder: 'سوودی نووسین، ڕوونی، گونجانی وێنە/ڤیدیۆ، تەواوی...',
    approvePoints: (n: number) => `پەسەندکردن و بەخشینی ${n.toLocaleString()} خاڵ`,
    pointsUnconfigured: 'بەهای خاڵی پێداچوونەوە لە ڕێکخستنەکاندا دیاری نەکراوە — ناتوانرێت خەڵاتی خاڵ پەسەند بکرێت هەتا دیاری دەکرێت.',
    rejectReward: 'ڕەتکردنەوەی خەڵات',
    rejectRewardPoints: 'کڕیار هۆکارەکە دەبینێت. پێداچوونەوەی چاپکەر لە کاتی ڕەتکردنەوەدا خاڵی ئاسایی پێداچوونەوە وەردەگرێت، یەک جار (ماددەی 7.8).',
    decided: 'بڕیار',
    score: 'نمرە',
    cancel: 'هەڵوەشاندنەوە',
  },
};

type GiftFilter = RewardState | 'all';
type PubFilter = PublicState | 'all';
type View = 'gifts' | 'all';
type AnyRow = QueueRow | ListRow;

const GIFT_FILTERS: readonly GiftFilter[] = ['submitted', 'revision_needed', 'approved', 'rejected', 'all'];
const PUB_FILTERS: readonly PubFilter[] = ['all', 'published', 'pending', 'rejected'];
const RUBRIC_MIN = { printer_gift: 10, points: 3 } as const;
const OWNER_REASON_MIN = 5;

const isQueueRow = (r: AnyRow): r is QueueRow => 'reward_state' in r;
const rewardOf = (r: AnyRow): { kind: RewardKind; state: RewardState } | null =>
  isQueueRow(r) ? { kind: r.kind, state: r.reward_state } : r.reward;
const REWARD_TONE: Record<RewardState, PillTone> = { submitted: 'warning', revision_needed: 'info', approved: 'success', rejected: 'danger' };
const PUBLIC_TONE: Record<PublicState, PillTone> = { published: 'success', pending: 'warning', rejected: 'danger' };

/** The page's own refresh of a failure: the shared ErrorState shows its message, so it gets ours, never the server's. */
const sayable = (e: unknown, lang: 'ar' | 'en' | 'ckb') =>
  e instanceof ApiError ? new ApiError(e.status, reviewRefusal(e, lang, 'loadFailed'), e.code) : e;

/**
 * The review queue. The gift levels and the granted gifts moved to their own
 * admin screen (src/components/adminGifts, 0175); the two entry points in the
 * header open it on the matching view.
 */
export default function AdminReviews({ onOpenGifts }: { onOpenGifts?: (view: 'levels' | 'grants') => void } = {}) {
  const { lang, dir, loc } = useLanguage();
  const S = STRINGS[lang] ?? STRINGS.ar;
  const w = useCallback((key: RWKey, vars?: Record<string, string | number>) => rw(loc, key, vars), [loc]);
  const [prompt, promptDialog] = usePrompt();
  const { user } = useAuth();
  // Hints, never the gate: the server refuses regardless (read only as `=== true`).
  const mayMoveMoney = user?.can_move_money === true;
  const isOwner = user?.is_owner === true;
  const fig = (n: number) => formatFigure(n, lang);
  // A phone reads the breakdown; the star chips under it filter (five 44 px bars would fill the screen).
  const wide = useMediaQuery('(min-width: 768px)');

  const [view, setView] = useState<View>('gifts');

  // ---------------- gift queue
  const [stateFilter, setStateFilter] = useState<GiftFilter>('submitted');
  const [queue, setQueue] = useState<QueueRow[] | null>(null);
  const [queueCounts, setQueueCounts] = useState<QueueAnswer['counts']>(undefined);
  const [pointsConfigured, setPointsConfigured] = useState<number | null>(null);
  const [giftLevels, setGiftLevels] = useState<LevelOffer[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState<unknown>(null);

  // ---------------- all reviews
  const [pub, setPub] = useState<PubFilter>('all');
  const [stars, setStars] = useState<string[]>([]);
  const [product, setProduct] = useState('');
  const [source, setSource] = useState('');
  const [withMedia, setWithMedia] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('new');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<ListAnswer | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // ---------------- detail
  const [openId, setOpenId] = useState<string | null>(null);
  const [giftRow, setGiftRow] = useState<QueueRow | null>(null);
  const [giftLoading, setGiftLoading] = useState(false);
  const [scoreDraft, setScoreDraft] = useState<Record<string, string>>({});
  const [rubricDraft, setRubricDraft] = useState<Record<string, string>>({});
  const [ownerDraft, setOwnerDraft] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);

  const loadQueue = useCallback(async () => {
    setQueueLoading(true);
    setQueueError(null);
    try {
      const res = await api.get<QueueAnswer>(`/api/reviews/admin/queue?state=${stateFilter}`);
      setQueue(res.queue);
      setQueueCounts(res.counts);
      // The sidebar's «waiting» badge is this very count: a decision here moves it at once.
      primeReviewsBadge(res.counts?.submitted);
      setPointsConfigured(res.review_points_configured);
      setGiftLevels(res.gift_levels ?? []);
    } catch (e) {
      setQueueError(sayable(e, lang));
    } finally {
      setQueueLoading(false);
    }
  }, [stateFilter, lang]);

  const listQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (pub !== 'all') p.set('status', pub);
    if (stars.length) p.set('stars', [...stars].sort().join(','));
    if (product) p.set('product', product);
    if (source) p.set('source', source);
    if (withMedia) p.set('media', '1');
    if (query) p.set('q', query);
    if (sort !== 'new') p.set('sort', sort);
    if (page > 1) p.set('page', String(page));
    return p.toString();
  }, [pub, stars, product, source, withMedia, query, sort, page]);

  const loadList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      setList(await api.get<ListAnswer>(`/api/reviews/admin/list${listQuery ? `?${listQuery}` : ''}`));
    } catch (e) {
      setListError(sayable(e, lang));
    } finally {
      setListLoading(false);
    }
  }, [listQuery, lang]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);
  useEffect(() => {
    if (view === 'all') void loadList();
  }, [view, loadList]);
  // A filter change starts again at page one, with nothing picked.
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [pub, stars, product, source, withMedia, query, sort]);

  // ---------------- the open review
  const base: AnyRow | null = useMemo(() => {
    if (!openId) return null;
    return view === 'gifts' ? queue?.find((r) => r.review_id === openId) ?? null : list?.rows.find((r) => r.review_id === openId) ?? null;
  }, [openId, view, queue, list]);

  const loadGiftRow = useCallback(async (id: string) => {
    setGiftLoading(true);
    try {
      const res = await api.get<QueueAnswer>(`/api/reviews/admin/queue?review=${encodeURIComponent(id)}`);
      setGiftRow(res.queue.find((r) => r.review_id === id) ?? null);
      setPointsConfigured(res.review_points_configured);
      setGiftLevels(res.gift_levels ?? []);
    } catch (e) {
      setGiftRow(null);
      setRowError({ id, message: reviewRefusal(e, lang, 'loadFailed') });
    } finally {
      setGiftLoading(false);
    }
  }, [lang]);

  // In «all reviews», a review with a reward row brings its gift decision along.
  const listRewardKey = view === 'all' && base && !isQueueRow(base) && base.reward ? `${base.review_id}:${base.reward.state}` : '';
  useEffect(() => {
    if (!listRewardKey) {
      setGiftRow(null);
      return;
    }
    void loadGiftRow(listRewardKey.split(':')[0]);
  }, [listRewardKey, loadGiftRow]);

  const open = (id: string | null) => {
    setOpenId(id);
    setRowError(null);
    setLightbox(null);
  };

  const reloadAll = async () => {
    await Promise.all([loadQueue(), view === 'all' ? loadList() : Promise.resolve()]);
    if (view === 'all' && openId && giftRow) await loadGiftRow(openId);
  };

  // ---------------- public moderation (separate from the reward)

  const moderate = async (row: ReviewBase, action: 'approve' | 'reject' | 'request_changes') => {
    let reason = '';
    if (action !== 'approve') {
      const verb = action === 'reject' ? S.unpublishReject : w('hideAsk');
      const description = action === 'reject' ? w('rejectPubWhy') : w('requestChangesHint');
      const input = await prompt({ title: verb, description, label: S.reasonPrompt, required: true, multiline: true, maxLength: 1000, validate: (v) => (v.trim().length < 3 ? w('eShort') : null), destructive: action === 'reject', confirmLabel: verb, cancelLabel: S.cancel });
      if (input === null) return;
      reason = input;
    }
    setBusyId(row.review_id);
    setRowError(null);
    try {
      await api.post(`/api/reviews/admin/${encodeURIComponent(row.review_id)}/moderate`, { action, reason });
      toast.success(w(action === 'approve' ? 'tPublished' : action === 'reject' ? 'tHidden' : 'tChanges'));
      await reloadAll();
    } catch (e) {
      if (action === 'approve') throw e;
      setRowError({ id: row.review_id, message: reviewRefusal(e, lang) });
    } finally {
      setBusyId(null);
    }
  };

  // ---------------- reward decision

  const decideReward = async (row: QueueRow, action: 'approve' | 'reject' | 'request_changes') => {
    let reason = rubricDraft[row.review_id]?.trim() ?? '';
    if (action !== 'approve') {
      const verb = action === 'reject' ? S.rejectReward : S.requestChanges;
      // Row 303 R4: refusing a printer review's gift pays the review its usual points; the dialog says so before the press.
      const description = action === 'reject' && row.kind === 'printer_gift' ? S.rejectRewardPoints : undefined;
      const input = await prompt({ title: verb, description, label: S.reasonPrompt, initialValue: reason, required: true, multiline: true, maxLength: 1000, validate: (v) => (v.trim().length < 3 ? w('eShort') : null), destructive: action === 'reject', confirmLabel: verb, cancelLabel: S.cancel });
      if (input === null) return;
      reason = input;
    }
    const payload: Record<string, unknown> = { action, reason };
    if (action === 'approve' && row.kind === 'printer_gift') {
      payload.finalScore = draftScore(scoreDraft[row.review_id] ?? initialDraft(row.quality?.score));
    }
    // The owner's own review: the server asks the owner for a reason it records (four eyes).
    const pays = action === 'approve' || (action === 'reject' && row.kind === 'printer_gift');
    if (pays && ownReview(row) && isOwner) payload.ownerReason = (ownerDraft[row.review_id] ?? '').trim();
    setBusyId(row.review_id);
    setRowError(null);
    try {
      const res = await api.post<{ code?: string }>(`/api/reviews/admin/${encodeURIComponent(row.review_id)}/reward`, payload);
      toast.success(w(action === 'approve' ? 'tApproved' : action === 'reject' ? 'tRejected' : 'tSentBack'));
      // The code is what the admin came for: it opens on the approved list, this row first.
      if (res?.code && view === 'gifts' && stateFilter !== 'approved' && stateFilter !== 'all') {
        setOpenId(row.review_id);
        setStateFilter('approved');
      } else {
        await reloadAll();
      }
    } catch (e) {
      // An approval runs inside its confirmation, which shows the refusal and stays open.
      if (action === 'approve') throw e;
      setRowError({ id: row.review_id, message: reviewRefusal(e, lang) });
    } finally {
      setBusyId(null);
    }
  };

  const ownReview = (row: ReviewBase) => !!user?.id && !!row.customer.id && row.customer.id === user.id;

  // ---------------- bulk (publication only — a reward is never decided in bulk)

  const bulkModerate = async (action: 'approve' | 'reject', reason: string) => {
    const ids = [...selected];
    setBulkBusy(true);
    const failed = new Set<string>();
    for (const id of ids) {
      try {
        await api.post(`/api/reviews/admin/${encodeURIComponent(id)}/moderate`, { action, reason });
      } catch {
        failed.add(id);
      }
    }
    setBulkBusy(false);
    setSelected(failed);
    const ok = ids.length - failed.size;
    if (ok > 0) toast.success(w('bulkDone', { ok: fig(ok), n: fig(ids.length) }));
    if (failed.size > 0) toast.error(w('bulkSomeFailed', { bad: fig(failed.size) }));
    await reloadAll();
  };

  const bulkHide = async () => {
    const n = selected.size;
    const input = await prompt({ title: w('bulkHideQ', { n: fig(n) }), description: w('bulkHideWhy'), label: S.reasonPrompt, required: true, multiline: true, maxLength: 1000, validate: (v) => (v.trim().length < 3 ? w('eShort') : null), destructive: true, confirmLabel: w('bulkHide'), cancelLabel: S.cancel });
    if (input === null) return;
    await bulkModerate('reject', input);
  };

  // ---------------- render helpers

  // The product's own name, English on every surface (§3/§7), and so on Sorani too, where this fell back to the Arabic.
  const productName = (p: { name: string | null; name_ar: string | null }) => p.name || p.name_ar || '—';
  const customerName = (c: ReviewBase['customer']) => c.name || c.username || c.email || '—';
  const isSystem = (r: ReviewBase) => (r.source ?? 'user') === 'system';

  const FactBadge = ({ ok, label }: { ok: boolean; label: string }) => (
    <StatusPill tone={ok ? 'success' : 'warning'} dot={false} icon={ok ? <Check aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}>
      {label}
    </StatusPill>
  );

  const rewardPill = (r: AnyRow) => {
    const rw0 = rewardOf(r);
    if (!rw0) return <span className="adm-muted adm-small">{isSystem(r) ? w('automaticTag') : w('noReward')}</span>;
    return <StatusPill tone={REWARD_TONE[rw0.state]}>{S.states[rw0.state]}</StatusPill>;
  };
  const publicPill = (r: AnyRow) => <StatusPill tone={PUBLIC_TONE[r.review_status]}>{S.reviewStatus[r.review_status]}</StatusPill>;
  const starsCell = (r: AnyRow) => (
    <span className="adm-rv-stars" data-low={r.stars <= 2 || undefined} aria-label={`${r.stars}/5`}>
      <Star aria-hidden="true" />
      <bdi dir="ltr">{r.stars}</bdi>
    </span>
  );
  const scoreOf = (r: AnyRow): number | null => (isQueueRow(r) ? r.final_score ?? r.quality?.score ?? null : r.quality_score);

  const columns: DataColumn<AnyRow>[] = [
    { id: 'stars', header: w('stars'), card: 'badge', width: '4.5rem', cell: starsCell },
    {
      id: 'product',
      header: w('product'),
      card: 'title',
      width: openId ? '34%' : '16%',
      // Its own direction, so a long English name in an Arabic or Sorani row is cut at its end, not its start; aligned with the row.
      cell: (row) => <span dir="auto" className="adm-rv-name" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>{productName(row.product)}</span>,
    },
    {
      id: 'customer',
      header: w('customer'),
      card: 'meta',
      width: openId ? '26%' : '15%',
      cell: (row) => (
        <span className="adm-rv-who">
          <bdi className="adm-trunc">{customerName(row.customer)}</bdi>
          {row.customer.email && row.customer.email !== customerName(row.customer) && (
            <bdi dir="ltr" className="adm-trunc adm-muted adm-small">{row.customer.email}</bdi>
          )}
        </span>
      ),
    },
    {
      id: 'excerpt',
      header: w('review'),
      card: 'meta',
      width: '28%',
      tableHidden: !!openId,
      cell: (row) => (
        <span dir="auto" className="adm-rv-excerpt adm-clamp2">
          {row.body || (isSystem(row) ? w('noTextAuto') : w('noText'))}
        </span>
      ),
    },
    {
      id: 'media',
      header: w('media'),
      card: 'hidden',
      numeric: true,
      width: '4.5rem',
      tableHidden: !!openId,
      cell: (row) =>
        row.media.length > 0 ? (
          <span className="adm-rv-media-n">
            <ImageIcon aria-hidden="true" />
            <bdi dir="ltr">{row.media.length}</bdi>
          </span>
        ) : (
          <span className="adm-muted">—</span>
        ),
    },
    {
      id: 'score',
      header: w('score'),
      card: 'hidden',
      numeric: true,
      width: '4.5rem',
      tableHidden: !!openId,
      cell: (row) => {
        const s = scoreOf(row);
        return s === null ? <span className="adm-muted">—</span> : <bdi dir="ltr" className="adm-num">{s}</bdi>;
      },
    },
    {
      id: 'reward',
      header: w('reward'),
      width: '9rem',
      // All reviews is about publication: with the pane open the reward reads in the pane.
      tableHidden: view === 'all' && !!openId,
      cell: (row) => {
        const r = rewardOf(row);
        return (
          <span className="adm-rv-chipcell">
            {rewardPill(row)}
            {r && <span className="adm-muted adm-small">{S.kinds[r.kind]}</span>}
          </span>
        );
      },
    },
    { id: 'public', header: w('public'), width: '9rem', cell: publicPill },
    {
      id: 'age',
      header: w('age'),
      card: 'meta',
      width: '5.5rem',
      tableHidden: !!openId,
      cell: (row) => (
        <time dateTime={row.created_at} title={formatDate(row.created_at, lang)} className="adm-muted adm-rv-nowrap">
          {ageWords(row.created_at, lang)}
        </time>
      ),
    },
  ];

  // ---------------- the detail

  const mediaOf = base?.media ?? [];
  const decidedLine = (row: QueueRow) => {
    if (!row.decided_at) return null;
    const date = formatDateTime(row.decided_at, lang);
    const by = row.decided_by;
    const text = by?.id === 'system' ? w('decidedBySystem', { date }) : by?.name ? w('decidedBy', { name: by.name, date }) : w('decidedOn', { date });
    return <p className="adm-muted adm-small" data-review-decided>{text}</p>;
  };

  const renderPublic = (r: AnyRow) => {
    const busy = busyId === r.review_id;
    const canAsk = r.customer_can_edit === true;
    return (
      <Panel as="h3" title={w('publicTitle')} subtitle={w('publicHint')} actions={publicPill(r)} className="adm-rv-group adm-rv-public">
        <div className="adm-stack">
          {r.moderation_note && (
            <p className="adm-rv-note">
              <b>{w('moderationNote')}:</b> <bdi dir="auto">{r.moderation_note}</bdi>
            </p>
          )}
          <div className="adm-row adm-rv-actions">
            {r.review_status !== 'published' && (
              <ConfirmAction title={w('publishQ')} consequence={w('publishWhy')} confirmLabel={S.publish} cancelLabel={S.cancel} errorText={(e) => reviewRefusal(e, lang)} onConfirm={() => moderate(r, 'approve')}>
                {(ask) => (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={ask} data-review-publish>
                    {S.publish}
                  </Button>
                )}
              </ConfirmAction>
            )}
            {canAsk && r.review_status === 'published' && (
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => moderate(r, 'request_changes')} data-review-ask-changes>
                {w('hideAsk')}
              </Button>
            )}
            {r.review_status !== 'rejected' && (
              <Button variant="danger" size="sm" disabled={busy} onClick={() => moderate(r, 'reject')} data-review-reject-publication>
                {S.unpublishReject}
              </Button>
            )}
          </div>
          {!canAsk && r.review_status === 'published' && <p className="adm-muted adm-small">{w('cantRequestChanges')}</p>}
        </div>
      </Panel>
    );
  };

  /** The reward group: the score field, the rubric, the decision buttons — or the code once approved. */
  const renderReward = (row: QueueRow) => {
    const busy = busyId === row.review_id;
    const undecided = row.reward_state === 'submitted' || row.reward_state === 'revision_needed';
    const own = ownReview(row);
    const ownBlocked = own && !isOwner;
    const mayPay = mayMoveMoney && !ownBlocked;
    const draft = scoreDraft[row.review_id] ?? initialDraft(row.quality?.score);
    const rubric = rubricDraft[row.review_id] ?? '';
    const owner = ownerDraft[row.review_id] ?? '';
    const rubricMin = RUBRIC_MIN[row.kind];
    const needsOwnerReason = own && isOwner;
    const mayReject = row.kind === 'points' || mayPay;
    return (
      <Panel
        as="h3"
        title={S.rewardPanel}
        subtitle={S.kinds[row.kind]}
        actions={<StatusPill tone={REWARD_TONE[row.reward_state]}>{S.states[row.reward_state]}</StatusPill>}
        className="adm-rv-group adm-rv-reward"
      >
        <div className="adm-stack">
          {row.reward_state === 'approved' ? (
            <div className="adm-stack">
              {row.kind === 'printer_gift' ? (
                row.code ? (
                  // A new code is a money act: hidden for whoever the server refuses it to (the panel itself is unchanged).
                  <div className={mayPay && !own ? undefined : 'adm-rv-noregen'}>
                    <CodePanel lang={lang} row={row} onChanged={() => void reloadAll()} />
                  </div>
                ) : (
                  <p>
                    {S.score}: <b className="adm-num">{row.quality_score}/5</b>
                    {row.entitlement_id && <bdi dir="ltr" className="adm-muted adm-small"> · {row.entitlement_id}</bdi>}
                  </p>
                )
              ) : (
                <p>
                  {S.kinds.points}: <b className="adm-num">{fig(row.points_awarded)}</b>
                </p>
              )}
              {row.reason && (
                <p className="adm-muted adm-small">
                  {S.decided}: <bdi dir="auto">{row.reason}</bdi>
                </p>
              )}
            </div>
          ) : row.reward_state === 'rejected' ? (
            <p className="adm-small">
              {S.states.rejected}
              {row.reason ? <> — <bdi dir="auto">{row.reason}</bdi></> : null}
            </p>
          ) : null}

          {undecided && (
            <>
              {!mayPay && <p className="adm-rv-note" data-review-readonly>{ownBlocked ? w('ownReviewOther') : w('financialOnly')}</p>}
              {mayPay && row.kind === 'printer_gift' && (
                <ScoreField
                  lang={lang}
                  value={draft}
                  onChange={(v) => setScoreDraft((m) => ({ ...m, [row.review_id]: v }))}
                  quality={row.quality}
                  offer={giftLevels}
                  onOpenLevels={onOpenGifts ? () => onOpenGifts('levels') : undefined}
                />
              )}
              {mayPay && row.kind === 'points' && pointsConfigured === null && <p className="adm-rv-note">{S.pointsUnconfigured}</p>}
              {mayPay && (
                <div className="adm-rv-field">
                  <label htmlFor={`rubric-${row.review_id}`}>{S.rubricLabel}</label>
                  <textarea
                    id={`rubric-${row.review_id}`}
                    className="lv-input adm-rv-textarea"
                    value={rubric}
                    onChange={(e) => setRubricDraft((m) => ({ ...m, [row.review_id]: e.target.value }))}
                    rows={2}
                    maxLength={1000}
                    placeholder={S.rubricPlaceholder}
                    aria-describedby={`rubric-n-${row.review_id}`}
                  />
                  <p id={`rubric-n-${row.review_id}`} className="adm-small" data-ok={rubric.trim().length >= rubricMin || undefined} data-review-rubric-count>
                    {w('chars', { n: fig(rubric.trim().length), min: fig(rubricMin) })}
                  </p>
                </div>
              )}
              {mayPay && needsOwnerReason && (
                <div className="adm-rv-field">
                  <label htmlFor={`owner-${row.review_id}`}>{w('ownerReason')}</label>
                  <p className="adm-muted adm-small">{w('ownReviewOwner')}</p>
                  <textarea
                    id={`owner-${row.review_id}`}
                    className="lv-input adm-rv-textarea"
                    value={owner}
                    onChange={(e) => setOwnerDraft((m) => ({ ...m, [row.review_id]: e.target.value }))}
                    rows={2}
                    maxLength={500}
                    data-review-owner-reason
                  />
                </div>
              )}
              <div className="adm-row adm-rv-actions">
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => decideReward(row, 'request_changes')}>
                  {S.requestChanges}
                </Button>
                {mayReject && (
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={busy || (row.kind === 'printer_gift' && needsOwnerReason && owner.trim().length < OWNER_REASON_MIN)}
                    onClick={() => decideReward(row, 'reject')}
                  >
                    {S.rejectReward}
                  </Button>
                )}
              </div>
            </>
          )}
          {decidedLine(row)}
        </div>
      </Panel>
    );
  };

  /** What blocks the gold «approve», in words; empty when it may be pressed. */
  const approveBlockers = (row: QueueRow): string[] => {
    const why: string[] = [];
    if (row.kind === 'printer_gift') {
      const score = draftScore(scoreDraft[row.review_id] ?? initialDraft(row.quality?.score));
      if (score === null || !canApproveScore(score, giftLevels)) why.push(w('needScore'));
    }
    const n = (rubricDraft[row.review_id] ?? '').trim().length;
    const min = RUBRIC_MIN[row.kind];
    if (n < min) why.push(w('needRubric', { n: fig(n), min: fig(min) }));
    const o = (ownerDraft[row.review_id] ?? '').trim().length;
    if (ownReview(row) && isOwner && o < OWNER_REASON_MIN) why.push(w('needOwnerReason', { n: fig(o), min: fig(OWNER_REASON_MIN) }));
    return why;
  };

  const approveFooter = (row: QueueRow | null) => {
    if (!row || !(row.reward_state === 'submitted' || row.reward_state === 'revision_needed')) return null;
    if (!mayMoveMoney || (ownReview(row) && !isOwner)) return null;
    if (row.kind === 'points' && pointsConfigured === null) return null;
    const blockers = approveBlockers(row);
    const busy = busyId === row.review_id;
    const score = draftScore(scoreDraft[row.review_id] ?? initialDraft(row.quality?.score));
    const label = row.kind === 'printer_gift' ? reviewGiftText(lang, 'approve') : S.approvePoints(pointsConfigured ?? 0);
    const sep = lang === 'en' ? ', ' : '، ';
    return (
      <div className="adm-rv-foot">
        {blockers.length > 0 && <p className="adm-muted adm-small" data-review-approve-why>{w('approveNeeds', { what: blockers.join(sep) })}</p>}
        <ConfirmAction
          title={row.kind === 'printer_gift' ? w('approveGiftQ') : w('approvePointsQ', { n: fig(pointsConfigured ?? 0) })}
          consequence={
            row.kind === 'printer_gift' && score !== null
              ? w('approveGiftWhy', { score: fig(score), list: giftLevelsForScore(score).map(fig).join(sep) })
              : w('approvePointsWhy')
          }
          confirmLabel={label}
          cancelLabel={S.cancel}
          errorText={(e) => reviewRefusal(e, lang)}
          onConfirm={() => decideReward(row, 'approve')}
        >
          {(ask) => (
            <Button variant="primary" className="adm-primary" disabled={busy || blockers.length > 0} loading={busy} onClick={ask} data-review-approve>
              {label}
            </Button>
          )}
        </ConfirmAction>
      </div>
    );
  };

  const detailGift: QueueRow | null = base ? (isQueueRow(base) ? base : giftRow) : null;

  const renderDetail = (r: AnyRow) => {
    const row = detailGift;
    const system = isSystem(r);
    return (
      <div className="adm-stack adm-rv-detail" data-review-detail={r.review_id}>
        {/* 1. What the customer wrote, and what they showed. */}
        <section className="adm-rv-sec" aria-label={w('reviewText')}>
          <p dir="auto" className="adm-rv-body">{r.body || (system ? w('noTextAuto') : w('noText'))}</p>
          {mediaOf.length > 0 && (
            <ul className="adm-rv-thumbs" aria-label={S.factLabels.photos}>
              {mediaOf.map((m, i) => (
                <li key={m.url}>
                  <button type="button" className="adm-rv-thumb" onClick={() => setLightbox(i)} aria-label={w(m.kind === 'video' ? 'videoOf' : 'photoOf', { i: i + 1, n: mediaOf.length })}>
                    {m.kind === 'video' ? <span className="adm-rv-play"><Play aria-hidden="true" /></span> : <VariantImg sizes="96px" src={m.url} alt="" loading="lazy" decoding="async" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 2–4. The gift's facts, quality and private evidence. */}
        {row && (
          <>
            <section className="adm-rv-sec" aria-label={S.facts}>
              <h3 className="adm-rv-h">{S.facts}</h3>
              <div className="adm-rv-facts">
                <FactBadge ok={row.facts.delivered} label={S.factLabels.delivered} />
                <FactBadge ok={row.facts.is_printer} label={S.factLabels.is_printer} />
                <FactBadge ok={row.facts.photos > 0} label={`${S.factLabels.photos} (${fig(row.facts.photos)})`} />
                <FactBadge ok={row.facts.has_video} label={S.factLabels.has_video} />
                <FactBadge ok={row.facts.has_instagram} label={S.factLabels.has_instagram} />
                <FactBadge ok={row.facts.written_detail} label={`${S.factLabels.written_detail} (${fig(row.facts.text_chars)})`} />
              </div>
            </section>

            {row.quality && (
              <details className="adm-rv-quality" open={row.reward_state === 'submitted' || row.reward_state === 'revision_needed'}>
                <summary>
                  {w('quality')}: <b className="adm-num">{fig(row.quality.score)}/100</b>
                </summary>
                <div className="adm-rv-qgrid">
                  <span>{loc('جودة النص', 'Text quality', 'کوالیتی دەق')}: <bdi dir="ltr">{row.quality.textQuality}/42</bdi></span>
                  <span>{loc('الصور الفريدة', 'Unique images', 'وێنە ڕەسەنەکان')}: <bdi dir="ltr">{row.quality.imageCount}</bdi></span>
                  <span>{loc('جودة الفيديو', 'Video quality', 'کوالیتی ڤیدیۆ')}: <bdi dir="ltr">{row.quality.videoQuality}/18</bdi></span>
                </div>
                {row.quality.reasons.length > 0 && (
                  <p className="adm-small" data-review-reasons>{loc('الأسباب', 'Reasons', 'هۆکارەکان')}: {row.quality.reasons.map((r) => reviewFactWord(lang, r)).join(' · ')}</p>
                )}
                {row.quality.suspiciousSignals.length > 0 && (
                  <p className="adm-small adm-rv-warn">
                    {loc('إشارات تحتاج فحصًا', 'Signals to inspect', 'نیشانە پێویستە بپشکنرێت')}: {row.quality.suspiciousSignals.map((r) => reviewFactWord(lang, r)).join(' · ')}
                  </p>
                )}
              </details>
            )}

            <section className="adm-rv-sec adm-rv-private" aria-label={S.evidence}>
              <h3 className="adm-rv-h">
                <Lock aria-hidden="true" /> {S.evidence} <span className="adm-muted adm-small">· {w('privateOnly')}</span>
              </h3>
              {row.instagram ? (
                <div className="adm-row adm-rv-links">
                  {row.instagram.link && (
                    <a href={row.instagram.link} target="_blank" rel="noreferrer" className="adm-rv-link" dir="ltr">
                      <Instagram aria-hidden="true" /> <span className="adm-trunc">{row.instagram.link}</span> <ExternalLink aria-hidden="true" />
                    </a>
                  )}
                  {row.instagram.file_url && (
                    <a href={row.instagram.file_url} target="_blank" rel="noreferrer" className="adm-rv-link">
                      {S.evidenceFile} <ExternalLink aria-hidden="true" />
                    </a>
                  )}
                </div>
              ) : (
                <p className="adm-muted adm-small">{S.noEvidence}</p>
              )}
            </section>
          </>
        )}

        {/* 5–6. Who wrote it, and what it is about. */}
        <section className="adm-rv-sec" aria-label={w('customer')}>
          <div className="adm-row adm-rv-person">
            <Avatar name={customerName(r.customer)} size={36} />
            <div className="adm-grow">
              <div className="adm-rv-strong"><bdi>{customerName(r.customer)}</bdi></div>
              {r.customer.email && <bdi dir="ltr" className="adm-muted adm-small">{r.customer.email}</bdi>}
            </div>
          </div>
          <KeyValueList
            items={[
              {
                id: 'order',
                label: w('order'),
                value: r.order_id ? (
                  <a className="adm-rv-link" href={`/admin?tab=orders&order=${encodeURIComponent(r.order_id)}`} target="_blank" rel="noreferrer">
                    <bdi dir="ltr" className="adm-num">{r.order_id}</bdi> <ExternalLink aria-hidden="true" />
                  </a>
                ) : (
                  '—'
                ),
              },
              {
                id: 'product',
                label: w('product'),
                value: r.product.slug ? (
                  <a className="adm-rv-link" href={`/product/${encodeURIComponent(r.product.slug)}`} target="_blank" rel="noreferrer">
                    <span dir="auto">{productName(r.product)}</span> <ExternalLink aria-hidden="true" />
                  </a>
                ) : (
                  <span dir="auto">{productName(r.product)}</span>
                ),
              },
              { id: 'source', label: w('source'), value: system ? w('sourceSystem') : w('sourceUser') },
              { id: 'written', label: w('written'), value: <bdi>{formatDate(r.created_at, lang)}</bdi> },
              { id: 'id', label: w('reviewId'), value: r.review_id, ltr: true },
            ]}
          />
        </section>

        {/* Two decisions, kept apart on purpose. */}
        {renderPublic(r)}
        {row ? (
          renderReward(row)
        ) : giftLoading ? (
          <p className="adm-muted adm-small">{w('loadingGift')}</p>
        ) : (
          <Panel as="h3" title={S.rewardPanel} className="adm-rv-group adm-rv-reward">
            <p className="adm-muted adm-small">{system ? w('systemNoReward') : w('noRewardRow')}</p>
          </Panel>
        )}

        {rowError?.id === r.review_id && (
          <p role="alert" className="adm-rv-error">
            {rowError.message}
          </p>
        )}

        {/* Framed like the two decision cards above it (round 2: it sat unframed under them). */}
        <Panel className="adm-rv-group adm-rv-notes">
          <StaffNotes subjectType="review" subjectId={r.review_id} />
        </Panel>
      </div>
    );
  };

  // ---------------- the header

  const giftWaiting = queueCounts?.submitted;
  const viewTabs = [
    { id: 'gifts', label: w('giftQueue'), count: giftWaiting },
    { id: 'all', label: w('allReviews'), count: list?.counts.all },
  ];

  const starOptions = [5, 4, 3, 2, 1].map((n) => ({ id: String(n), label: <bdi dir="ltr">{n}★</bdi> }));
  const lowOn = stars.length === 2 && stars.includes('1') && stars.includes('2');
  const anyFilter = pub !== 'all' || stars.length > 0 || !!product || !!source || withMedia || !!query;

  const clearFilters = () => {
    setPub('all');
    setStars([]);
    setProduct('');
    setSource('');
    setWithMedia(false);
    setQuery('');
  };

  const breakdown = list && list.stars.total > 0 && (
    <div className="adm-rv-dist" aria-label={w('breakdown')} role="group">
      <div className="adm-rv-avg">
        <span className="adm-muted adm-small">{w('average')}</span>
        <b className="adm-num" dir="ltr">{list.stars.avg !== null ? formatFigure(list.stars.avg, lang, 1) : '—'}★</b>
        <span className="adm-muted adm-small">{w('nReviews', { n: fig(list.stars.total) })}</span>
      </div>
      <ul className="adm-rv-bars">
        {[5, 4, 3, 2, 1].map((n) => {
          const c = list.stars.counts[String(n)] ?? 0;
          const pct = list.stars.total ? Math.round((c / list.stars.total) * 100) : 0;
          const on = stars.length === 1 && stars[0] === String(n);
          const inner = (
            <>
              <span className="adm-num" dir="ltr">{n}★</span>
              <span className="adm-rv-track"><span style={{ inlineSize: `${pct}%` }} /></span>
              <span className="adm-num adm-muted" dir="ltr">{c}</span>
            </>
          );
          return (
            <li key={n}>
              {wide ? (
                <button
                  type="button"
                  className="adm-rv-bar"
                  aria-pressed={on}
                  aria-label={w('filterStar', { n })}
                  data-low={n <= 2 || undefined}
                  onClick={() => setStars(on ? [] : [String(n)])}
                >
                  {inner}
                </button>
              ) : (
                <div className="adm-rv-bar" data-low={n <= 2 || undefined}>
                  {inner}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );

  const rows: AnyRow[] | null = view === 'gifts' ? queue : list?.rows ?? null;

  const listView = (
    <DataView<AnyRow>
      label={view === 'gifts' ? w('giftQueue') : w('allReviews')}
      columns={columns}
      rows={rows}
      rowKey={(r) => r.review_id}
      rowLabel={(r) => `${productName(r.product)} — ${customerName(r.customer)}`}
      loading={view === 'gifts' ? queueLoading : listLoading}
      error={view === 'gifts' ? queueError : listError}
      onRetry={() => void (view === 'gifts' ? loadQueue() : loadList())}
      onRowClick={(r) => open(r.review_id)}
      activeKey={openId}
      wideAt={680}
      empty={{
        title: view === 'gifts' ? w('giftEmpty') : w('listEmpty'),
        action: view === 'all' && anyFilter ? <Button variant="secondary" size="sm" onClick={clearFilters}>{w('clearFilters')}</Button> : undefined,
      }}
      selection={
        view === 'all'
          ? {
              selected,
              onChange: setSelected,
              actions: (
                <>
                  <ConfirmAction
                    title={w('bulkPublishQ', { n: fig(selected.size) })}
                    consequence={w('bulkPublishWhy')}
                    confirmLabel={w('bulkPublish')}
                    cancelLabel={S.cancel}
                    onConfirm={() => bulkModerate('approve', '')}
                  >
                    {(ask) => (
                      <Button size="sm" variant="secondary" disabled={bulkBusy} loading={bulkBusy} onClick={ask} data-bulk="publish">
                        {w('bulkPublish')}
                      </Button>
                    )}
                  </ConfirmAction>
                  <Button size="sm" variant="danger" disabled={bulkBusy} onClick={bulkHide} data-bulk="reject">
                    {w('bulkHide')}
                  </Button>
                </>
              ),
            }
          : undefined
      }
      pagination={view === 'all' && list ? { page: list.page, pageCount: list.page_count, onPage: setPage, summary: `${fig(list.page)} / ${fig(list.page_count)}` } : undefined}
    />
  );

  return (
    <div dir={dir} className="adm-reviews" data-review-view={view}>
      <PageHeader
        title={w('title')}
        subtitle={w('subtitle')}
        actions={
          <>
            <IconButton label={S.refresh} icon={<RefreshCw aria-hidden="true" />} onClick={() => void reloadAll()} />
            {onOpenGifts &&
              (
                [
                  { view: 'levels', icon: Boxes, label: S.tabs.pools },
                  { view: 'grants', icon: Gift, label: S.tabs.gifts },
                ] as const
              ).map((t) => (
                <Button key={t.view} variant="secondary" size="sm" icon={<t.icon aria-hidden="true" />} onClick={() => onOpenGifts(t.view)} data-open-gifts={t.view}>
                  {t.label}
                </Button>
              ))}
          </>
        }
      >
        <StatusTabs label={w('views')} value={view} onChange={(v) => { setView(v as View); open(null); }} options={viewTabs} className="adm-rv-views" />
      </PageHeader>

      {view === 'gifts' ? (
        <>
          {/* The state filter: the kit's status tabs — one pressed and announced, 44 px on touch, with counts. */}
          <Toolbar label={w('status')}>
            <StatusTabs
              label={S.tabs.queue}
              value={stateFilter}
              onChange={(f) => { setStateFilter(f as GiftFilter); open(null); }}
              options={GIFT_FILTERS.map((f) => ({ id: f, label: S.states[f], count: queueCounts?.[f] }))}
            />
          </Toolbar>
          {pointsConfigured === null && queue !== null && <p className="adm-rv-note adm-rv-banner">{S.pointsUnconfigured}</p>}
        </>
      ) : (
        <>
          {breakdown}
          <Toolbar label={w('status')}>
            <StatusTabs
              label={w('public')}
              value={pub}
              onChange={(v) => setPub(v as PubFilter)}
              options={PUB_FILTERS.map((f) => ({ id: f, label: f === 'all' ? w('all') : S.reviewStatus[f], count: list?.counts[f] }))}
            />
            <SearchInput value={query} onChange={setQuery} placeholder={w('search')} label={w('searchShort')} />
            <SortSelect
              value={sort}
              onChange={setSort}
              options={[
                { id: 'new', label: w('sortNew') },
                { id: 'old', label: w('sortOld') },
                { id: 'low', label: w('sortLow') },
                { id: 'high', label: w('sortHigh') },
              ]}
            />
          </Toolbar>
          <div className="adm-rv-filters">
            <FilterChips
              label={w('stars')}
              multiple
              value={lowOn ? ['low', ...stars] : stars}
              onChange={(v) => {
                const next = v as string[];
                // «2★ or less» is the pair 1 and 2: on, it picks them; off, it clears them.
                if (next.includes('low') && !lowOn) setStars(['1', '2']);
                else if (!next.includes('low') && lowOn) setStars([]);
                else setStars(next.filter((x) => x !== 'low'));
              }}
              options={[{ id: 'low', label: w('lowStars') }, ...starOptions]}
              className="adm-rv-starchips"
            />
            <FilterChips
              label={w('source')}
              value={source}
              onChange={(v) => setSource(v as string)}
              options={[
                { id: 'user', label: w('fromCustomers') },
                { id: 'system', label: w('automatic') },
              ]}
            />
            <FilterChips label={w('media')} multiple value={withMedia ? ['media'] : []} onChange={(v) => setWithMedia((v as string[]).includes('media'))} options={[{ id: 'media', label: w('withMedia') }]} />
            <select className="adm-sort adm-rv-product" aria-label={w('product')} value={product} onChange={(e) => setProduct(e.currentTarget.value)}>
              <option value="">{w('allProducts')}</option>
              {(list?.products ?? []).map((p) => (
                <option key={String(p.id)} value={String(p.id ?? '')}>
                  {productName(p)} ({p.count})
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      <SplitView
        open={!!base}
        list={listView}
        detail={
          <DetailPane
            open={!!base}
            onClose={() => open(null)}
            label={base ? productName(base.product) : undefined}
            title={base ? <span dir="auto">{productName(base.product)}</span> : ''}
            subtitle={
              base ? (
                <span className="adm-rv-sub">
                  {starsCell(base)} · <bdi>{customerName(base.customer)}</bdi> · <bdi>{formatDate(base.created_at, lang)}</bdi>
                </span>
              ) : undefined
            }
            footer={approveFooter(detailGift)}
          >
            {base && renderDetail(base)}
          </DetailPane>
        }
      />

      <MediaLightbox items={mediaOf} index={lightbox} onIndex={setLightbox} onClose={() => setLightbox(null)} />
      {promptDialog}
    </div>
  );
}
