/**
 * THE AI LOOK AT THE DESK (owner, 2026-11-26; DECISIONS row 369; redesigned 2026-12-14).
 *
 *   AiAssessmentPanel  on a request: EVERY look, newest first — the grade, the confidence and whether
 *                      the photos show the registered model in words (never the model's codes), the
 *                      hours it read, the issues by name in the reader's language, what it asked for
 *                      and what the server applied (bounded −25% … +10%), its note for the intake
 *                      desk. A look that failed or was skipped says so in a sentence.
 *   AiSettingsCard     in the trade-in settings: the owner's switch and the shop's checks per day
 *                      (GET/PUT /api/admin/trade-in/ai; the key and model are the store settings').
 */
import React, { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '../../lib/api';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';
import { toast } from '../ui/Toast';
import { FormRow, Panel, StatusPill, type PillTone } from '../adminKit';
import { aiReasonText, dateText } from '../tradeIn/model';
import { useA } from './useA';
import type { AiAssessment } from './types';
import type { AdminKey } from './copy';

const pct = (bp: number) => `${bp > 0 ? '+' : bp < 0 ? '−' : ''}${(Math.abs(bp) / 100).toFixed(bp % 100 === 0 ? 0 : 1)}%`;
const GRADES = new Set(['like_new', 'good', 'fair', 'poor']);
const CONFIDENCE = new Set(['high', 'medium', 'low']);
const MATCH = new Set(['yes', 'no', 'unsure']);
const GRADE_TONE: Record<string, PillTone> = { like_new: 'success', good: 'success', fair: 'warning', poor: 'danger' };

export function AiAssessmentPanel({ list }: { list: AiAssessment[] | undefined }) {
  const { a, lang, loc } = useA();
  const word = (set: Set<string>, prefix: string, v: string) => (set.has(v) ? a(`${prefix}.${v}` as AdminKey) : '—');
  return (
    <Panel
      title={
        <span className="adm-row adm-ti-tight">
          <Sparkles aria-hidden="true" className="adm-ti-ico" />
          {a('ai.title')}
        </span>
      }
      subtitle={list && list.length > 1 ? a('ai.looks', { n: list.length }) : undefined}
      as="h3"
    >
      <div data-ai-assessment>
        {!list?.length ? (
          <p className="adm-muted">{a('ai.none')}</p>
        ) : (
          <ol className="adm-ti-looks">
            {list.map((x, i) => {
              const v = x.status === 'ok' ? x.verdict : undefined;
              const issues = v ? (v.issue_labels?.length ? v.issue_labels.map((l) => loc(l.ar, l.en, l.ckb)) : v.issues.length ? [a('ai.issuesN', { n: v.issues.length })] : []) : [];
              return (
                <li key={`${x.at}-${i}`} data-ai-look={i === 0 ? 'latest' : 'older'} data-ai-status={x.status}>
                  <p className="adm-muted adm-small">
                    {i === 0 ? a('ai.latest') : a('ai.older')} · {dateText(x.at, lang)}
                    {typeof x.photos === 'number' ? ` · ${a('ai.photos', { n: x.photos })}` : ''}
                  </p>
                  {!v ? (
                    <p className="adm-muted">{x.status === 'pending' ? a('ai.pending') : x.status === 'skipped' ? a('ai.skipped') : a('ai.failedPlain')}</p>
                  ) : (
                    <>
                      <div className="adm-ti-flags">
                        <StatusPill tone={GRADE_TONE[v.grade] ?? 'neutral'}>{word(GRADES, 'ai.g', v.grade)}</StatusPill>
                        <StatusPill tone="neutral" dot={false}>
                          {a('ai.confidence', { x: word(CONFIDENCE, 'ai.c', v.confidence) })}
                        </StatusPill>
                        <StatusPill tone={v.model_match === 'no' ? 'danger' : v.model_match === 'unsure' ? 'warning' : 'success'} dot={false}>
                          {word(MATCH, 'ai.m', v.model_match)}
                        </StatusPill>
                      </div>
                      <p className="adm-small">
                        {a('ai.adjust2', { asked: pct(v.asked_bp), applied: pct(v.adjust_bp) })}
                        {v.hours_seen !== null ? ` · ${a('ai.hours', { n: v.hours_seen })}` : ''}
                      </p>
                      {issues.length ? <p className="adm-small">{a('ai.issues', { x: issues.join(lang === 'en' ? ', ' : '، ') })}</p> : null}
                      {/* Sorani since 2026-12-15; an older look has none and a Sorani reader gets its Arabic. */}
                      <p className="adm-muted adm-small" data-ai-reason>
                        {aiReasonText(v, lang, 'arabic')}
                      </p>
                      {v.staff_note ? (
                        <p className="adm-ti-note" dir="auto">
                          <strong>{a('ai.staff')}: </strong>
                          {v.staff_note}
                        </p>
                      ) : null}
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Panel>
  );
}

interface AiSettings {
  enabled: boolean;
  daily: number;
  today: number;
  daily_max: number;
}

export function AiSettingsCard() {
  const { a, fail } = useA();
  const [s, setS] = useState<AiSettings | null>(null);
  const [daily, setDaily] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ ai: AiSettings }>('/api/admin/trade-in/ai')
      .then((d) => {
        setS(d.ai);
        setDaily(String(d.ai.daily));
      })
      .catch((e) => setError(fail(e, 'loadError')));
  }, [fail]);

  const save = async (patch: Partial<Pick<AiSettings, 'enabled' | 'daily'>>) => {
    setBusy(true);
    setError('');
    try {
      const d = await api.put<{ ai: AiSettings }>('/api/admin/trade-in/ai', patch);
      setS(d.ai);
      setDaily(String(d.ai.daily));
      toast.success(a('saved'));
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  const over = !!s && Number(daily) > s.daily_max;
  return (
    <Panel title={a('ai.settings')} subtitle={a('ai.settingsHint')} as="h2">
      <div className="adm-stack" data-trade-in-ai-settings>
        {s ? (
          <>
            <div data-ai-enabled>
              <Switch checked={s.enabled} busy={busy} onChange={(v) => void save({ enabled: v })} label={a('ai.enabled')} description={a('ai.enabledHint')} />
            </div>
            <FormRow label={a('ai.daily')} htmlFor="ti-ai-daily" hint={a('ai.dailyHint', { n: s.daily_max, today: s.today })} error={over ? a('ai.dailyOver', { n: s.daily_max }) : undefined}>
              <span className="adm-row">
                <input
                  id="ti-ai-daily"
                  className="lv-input adm-num adm-ti-short"
                  dir="ltr"
                  inputMode="numeric"
                  value={daily}
                  onChange={(e) => setDaily(e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[^0-9]/g, ''))}
                  data-ai-daily
                />
                <Button variant="secondary" disabled={busy || daily === '' || Number(daily) === s.daily || over} onClick={() => save({ daily: Number(daily) })}>
                  {a('save')}
                </Button>
              </span>
            </FormRow>
          </>
        ) : !error ? (
          <p className="adm-muted">{a('loading')}</p>
        ) : null}
        {error ? (
          <p className="adm-ti-err" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
