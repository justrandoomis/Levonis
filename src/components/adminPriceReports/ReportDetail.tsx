/**
 * «شكاوى الأسعار» — one report's detail (inside the kit's DetailPane) and the reject / bulk sheet.
 * The requests and the decisions live in ./PriceReportsPanel.tsx; this file only shows and asks.
 */
import VariantImg from '../ui/VariantImg';
import React, { useEffect, useId, useState } from 'react';
import { ExternalLink, PencilLine } from 'lucide-react';
import { api } from '../../lib/api';
import { formatSignedMoney } from '../../lib/money';
import type { Language } from '../../translations';
import { Button } from '../ui/Button';
import { Sheet } from '../ui/Overlay';
import { FilterChips, KeyValueList, Section, StaffNotes, Stat, StatusPill, Timeline, type PillTone, type TimelineEvent } from '../adminKit';
import {
  REJECT_REASONS,
  ageText,
  dateText,
  gapNow,
  gapTone,
  linkHost,
  parseNote,
  priceMoved,
  signedPercent,
  type AdminPriceReport,
  type RejectReason,
  type ReportState,
  type StateFilter,
} from './model';
import { fill, type WordKey } from './words';

export type BulkKind = 'reviewed' | 'rejected';

/** Readable in both themes: the kit's tones, never a white-on-white chip. */
export const STATE_TONE: Record<ReportState, PillTone> = { new: 'info', reviewed: 'neutral', actioned: 'success', rejected: 'danger' };

export interface DetailContext {
  w: (k: WordKey) => string;
  loc: (ar: string, en: string, ckb?: string) => string;
  lang: Language;
  money: (n: number | null | undefined) => string;
  productName: (p: { name_ar: string; name_en: string }) => string;
  reporterName: (r: AdminPriceReport) => string;
  stateLabel: (s: StateFilter) => string;
  draftOf: (r: AdminPriceReport) => string;
  setDraft: (id: string, v: string) => void;
  saveNote: (r: AdminPriceReport) => Promise<void>;
  openReport: (r: AdminPriceReport) => void;
  showProduct: (p: { id: string | null; name_ar: string; name_en: string }) => void;
  searchReporter: (r: AdminPriceReport) => void;
  /** The competitor's link (PriceReportsPanel's CompetitorLink: rel="noreferrer noopener", never fetched). */
  competitorLink: (url: string, label: React.ReactNode) => React.ReactNode;
}

const lang3 = (l: Language): 'ar' | 'en' | 'ckb' => (l === 'en' ? 'en' : l === 'ckb' ? 'ckb' : 'ar');

export function ReportDetail({ report, ctx }: { report: AdminPriceReport; ctx: DetailContext }) {
  const { w, loc, money, stateLabel } = ctx;
  const lang = lang3(ctx.lang);
  const p = report.product;
  const now = gapNow(report);
  const moved = priceMoved(report);
  const saved = parseNote(report.admin_note);
  const draft = ctx.draftOf(report);
  const dirty = draft !== saved.text;
  const noteId = useId();
  const [others, setOthers] = useState<AdminPriceReport[] | null>(null);

  // Other reports on the same product (the server's `?product=`), newest first.
  useEffect(() => {
    if (!p.id) {
      setOthers([]);
      return;
    }
    let live = true;
    api
      .get<{ reports: AdminPriceReport[] }>(`/api/admin/price-reports?state=all&limit=20&product=${encodeURIComponent(p.id)}`, { mascot: 'silent' })
      .then((d) => live && setOthers(d.reports.filter((r) => r.id !== report.id)))
      .catch(() => live && setOthers([]));
    return () => {
      live = false;
    };
  }, [p.id, report.id]);

  const stock = p.stock === undefined ? null : p.stock === null ? w('notTracked') : p.stock > 0 ? fill(w('inStock'), { n: p.stock }) : w('outOfStock');
  const gapText = (g: { iqd: number; percent: number | null }) => (
    <span className="adm-pr-gap" data-tone={gapTone(g.iqd)}>
      <bdi dir="ltr">{signedPercent(g.percent)}</bdi> · <bdi dir="ltr">{formatSignedMoney(g.iqd, ctx.lang)}</bdi>
    </span>
  );

  const events: TimelineEvent[] = [
    {
      id: 'filed',
      title: w('filed'),
      meta: (
        <>
          {fill(w('by'), { name: ctx.reporterName(report) })} · <time dateTime={report.created_at}>{dateText(report.created_at, lang)}</time>
        </>
      ),
      tone: 'info',
    },
  ];
  if (report.state !== 'new' && report.reviewed_at) {
    events.push({
      id: 'decided',
      title: fill(w('decidedAs'), { state: stateLabel(report.state) }),
      meta: (
        <>
          {fill(w('by'), { name: report.reviewed_by_name || w('someone') })} · <time dateTime={report.reviewed_at}>{dateText(report.reviewed_at, lang)}</time>
        </>
      ),
      body: saved.reason ? `${w('reason')}: ${w(`r_${saved.reason}` as WordKey)}` : saved.text || undefined,
      tone: STATE_TONE[report.state],
    });
  }

  return (
    <div className="adm-stack" data-price-report={report.id}>
      <div className="adm-pr-hero">
        {p.image ? <VariantImg className="adm-pr-hero-img" sizes="56px" src={p.image} alt="" width={56} height={56} decoding="async" /> : <span className="adm-pr-hero-img" aria-hidden="true" />}
        <div className="adm-grow adm-pr-tight">
          <div className="adm-row" data-wrap>
            <StatusPill tone={STATE_TONE[report.state]}>{stateLabel(report.state)}</StatusPill>
            {stock && <span className="adm-small adm-muted">{stock}</span>}
            {p.id && p.status && p.status !== 'active' && <span className="adm-small adm-pr-warn">{w('productHidden')}</span>}
            {!p.id && <span className="adm-small adm-pr-warn">{w('productGone')}</span>}
          </div>
          {p.id && (
            <div className="adm-row" data-wrap>
              {p.slug && (
                <a className="lv-button lv-button-secondary lv-button-sm" href={`/product/${encodeURIComponent(p.slug)}`} target="_blank" rel="noopener">
                  <ExternalLink aria-hidden="true" className="adm-pr-ico" />
                  {w('viewProduct')}
                </a>
              )}
              <a className="lv-button lv-button-secondary lv-button-sm" href={`/admin?tab=products&edit=${encodeURIComponent(p.id)}&section=3`} target="_blank" rel="noopener">
                <PencilLine aria-hidden="true" className="adm-pr-ico" />
                {w('priceEditor')}
              </a>
            </div>
          )}
        </div>
      </div>

      <Section title={w('prices')} as="h3">
        <div className="adm-pr-stats">
          <Stat label={w('theirs')} value={<bdi dir="ltr">{money(report.their_price_iqd)}</bdi>} />
          <Stat label={w('oursThen')} value={<bdi dir="ltr">{money(report.our_price_iqd)}</bdi>} />
          <Stat label={w('oursNow')} value={p.price_now_iqd === null ? w('needsPricing') : <bdi dir="ltr">{money(p.price_now_iqd)}</bdi>} />
        </div>
        <KeyValueList
          items={[
            { id: 'then', label: w('gapThen'), value: gapText({ iqd: report.gap_iqd, percent: report.gap_percent }) },
            { id: 'now', label: w('gapNow'), value: now ? gapText(now) : '—' },
          ]}
        />
        {moved && (
          <p className="adm-pr-callout" role="note">
            {w('moved')}
          </p>
        )}
        {!moved && report.gap_iqd < 0 && <p className="adm-small adm-muted">{w('theyDearer')}</p>}
      </Section>

      <Section title={w('evidence')} as="h3">
        <KeyValueList
          items={[
            { id: 'seller', label: w('seller'), value: report.seller_name || w('noSeller') },
            {
              id: 'link',
              label: w('link'),
              value: report.url ? (
                <span className="adm-pr-tight">
                  {ctx.competitorLink(
                    report.url,
                    <>
                      <ExternalLink aria-hidden="true" className="adm-pr-ico" />
                      <bdi dir="ltr">{linkHost(report.url)}</bdi>
                    </>
                  )}
                  <span className="adm-small adm-muted">{w('linkHint')}</span>
                </span>
              ) : (
                w('noLink')
              ),
            },
            ...(report.note ? [{ id: 'note', label: w('customerNote'), value: <span className="adm-pr-pre">{report.note}</span> }] : []),
            {
              id: 'reporter',
              label: w('reporter'),
              value: (
                <span className="adm-pr-tight">
                  <span>{ctx.reporterName(report)}</span>
                  {!!report.reported_by.reports && <span className="adm-small adm-muted">{fill(w('reporterReports'), { n: report.reported_by.reports })}</span>}
                  {(report.reported_by.reports ?? 0) > 1 && (
                    <Button variant="ghost" size="sm" className="adm-pr-inline" onClick={() => ctx.searchReporter(report)}>
                      {w('theirReports')}
                    </Button>
                  )}
                </span>
              ),
            },
          ]}
        />
      </Section>

      <Section title={w('decision')} as="h3">
        <div className="adm-pr-tight">
          {saved.reason && (
            <div className="adm-row adm-small">
              {w('reason')}: <StatusPill tone="danger">{w(`r_${saved.reason}` as WordKey)}</StatusPill>
            </div>
          )}
          <label htmlFor={noteId} className="adm-small adm-muted">
            {w('note')}
          </label>
          <textarea
            id={noteId}
            className="lv-input adm-pr-textarea"
            value={draft}
            maxLength={460}
            rows={3}
            dir="auto"
            placeholder={w('notePlaceholder')}
            onChange={(e) => ctx.setDraft(report.id, e.currentTarget.value)}
          />
          <div className="adm-row">
            <span className="adm-grow adm-small adm-muted" aria-live="polite">
              {dirty ? w('unsaved') : w('noteNeverShown')}
            </span>
            <Button variant="secondary" size="sm" disabled={!dirty} onClick={() => ctx.saveNote(report)} data-save-note>
              {w('saveNote')}
            </Button>
          </div>
        </div>
      </Section>

      <Section
        title={w('others')}
        as="h3"
        actions={
          others && others.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => ctx.showProduct(p)}>
              {w('showAllProduct')}
            </Button>
          ) : undefined
        }
      >
        {others === null ? (
          <span className="adm-sk" style={{ inlineSize: '60%' }} />
        ) : others.length === 0 ? (
          <p className="adm-small adm-muted">{w('noOthers')}</p>
        ) : (
          <ul className="adm-pr-others">
            {others.slice(0, 6).map((o) => (
              <li key={o.id}>
                <button type="button" onClick={() => ctx.openReport(o)}>
                  <span className="adm-pr-gap" data-tone={gapTone(o.gap_iqd)}>
                    <bdi dir="ltr">{signedPercent(o.gap_percent)}</bdi>
                  </span>
                  <span className="adm-grow adm-trunc">
                    <bdi dir="ltr">{money(o.their_price_iqd)}</bdi> · {o.seller_name || w('noSeller')}
                  </span>
                  <span className="adm-small adm-muted">{ageText(o.created_at, loc)}</span>
                  <StatusPill tone={STATE_TONE[o.state]}>{stateLabel(o.state)}</StatusPill>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={w('history')} as="h3">
        <Timeline label={w('history')} events={events} />
      </Section>
      <StaffNotes subjectType="price_report" subjectId={report.id} />
    </div>
  );
}

/**
 * The confirm step of a reject (one report or several) and of a bulk «روجعت»: what will happen, the
 * reason chips (reject only, required), one note for all, a progress count, and the ids that failed —
 * which stay selected for another try.
 */
export function BulkSheet({
  request,
  onClose,
  run,
  w,
}: {
  request: { kind: BulkKind; reports: AdminPriceReport[] } | null;
  onClose: () => void;
  run: (kind: BulkKind, reports: AdminPriceReport[], reason: RejectReason | null, text: string, onProgress: (n: number) => void) => Promise<string[]>;
  w: (k: WordKey) => string;
}) {
  const titleId = useId();
  const noteId = useId();
  const [reason, setReason] = useState<RejectReason | ''>('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!request) return;
    const single = request.reports.length === 1 ? parseNote(request.reports[0].admin_note) : null;
    setReason(single?.reason ?? '');
    setText(single?.text ?? '');
    setBusy(false);
    setDone(0);
    setError('');
  }, [request]);

  const n = request?.reports.length ?? 0;
  const rejecting = request?.kind === 'rejected';
  const title = rejecting ? (n === 1 ? w('rejectTitle') : fill(w('bulkTitleReject'), { n })) : fill(w('bulkTitleReviewed'), { n });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!request || busy) return;
    if (rejecting && !reason) {
      setError(w('pickReason'));
      return;
    }
    setBusy(true);
    setError('');
    const failed = await run(request.kind, request.reports, rejecting ? (reason as RejectReason) : null, text, setDone);
    setBusy(false);
    if (failed.length === 0) onClose();
    else setError(fill(w('bulkFailed'), { n: failed.length, ids: failed.join(', ') }));
  }

  return (
    <Sheet open={!!request} onClose={() => !busy && onClose()} labelledBy={titleId} panelClassName="w-full sm:max-w-md">
      {request && (
        <form className="adm-pr-sheet" onSubmit={submit} data-price-report-sheet={request.kind}>
          <h2 id={titleId}>{title}</h2>
          <p className="adm-small adm-muted">
            {rejecting && n === 1 ? w('rejectWhy') : w('bulkWhy')} {rejecting ? w('customerToldReason') : w('customerTold')}
            {n > 1 && ` ${w('customerToldOnce')}`}
          </p>
          {rejecting && (
            <FilterChips
              label={w('reason')}
              value={reason}
              onChange={(v) => {
                setReason(v as RejectReason | '');
                setError('');
              }}
              options={REJECT_REASONS.map((r) => ({ id: r, label: w(`r_${r}` as WordKey) }))}
            />
          )}
          <label htmlFor={noteId} className="adm-small adm-muted">
            {w('note')}
          </label>
          <textarea id={noteId} className="lv-input adm-pr-textarea" value={text} maxLength={460} rows={3} dir="auto" placeholder={w('notePlaceholder')} onChange={(e) => setText(e.currentTarget.value)} />
          {busy && n > 1 && (
            <p className="adm-small" aria-live="polite">
              {fill(w('bulkProgress'), { done, n })}
            </p>
          )}
          {error && (
            <p className="adm-pr-err" role="alert">
              {error}
            </p>
          )}
          <div className="adm-pr-sheet-actions">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {w('cancel')}
            </Button>
            <Button type="submit" variant={rejecting ? 'danger' : 'primary'} loading={busy}>
              {rejecting ? w('rejectShort') : w('bulkReviewed')}
            </Button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
