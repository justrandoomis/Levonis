/**
 * THE AI LOOK AT THE DESK (owner, 2026-11-26; DECISIONS row 369).
 *
 *   AiAssessmentPanel  on a request: the newest look — grade, confidence, whether the photos show the
 *                      registered model, the hours it read, the issues, what it asked for and what
 *                      the server applied (bounded −25% … +10%), its note for the intake desk.
 *   AiSettingsCard     in «إعدادات الاستبدال»: the owner's switch and the shop's checks per day
 *                      (GET/PUT /api/admin/trade-in/ai; the key and model are the store settings').
 */
import React, { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import * as T from '../adminProducts/theme';
import { api } from '../../lib/api';
import { apiRefusal, refusalLang } from '../../lib/refusalStrings';
import { useA } from './useA';
import type { AiAssessment } from './types';

const pct = (bp: number) => `${bp > 0 ? '+' : ''}${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 1)}`;

export function AiAssessmentPanel({ list }: { list: AiAssessment[] | undefined }) {
  const { a, lang } = useA();
  const last = list?.[0];
  return (
    <section className={`${T.surface} space-y-2 p-4 text-[13px]`} data-ai-assessment>
      <h3 className="flex items-center gap-1.5 text-[14px] font-bold">
        <Sparkles className="h-4 w-4" aria-hidden />
        {a('ai.title')}
      </h3>
      {!last ? (
        <p className={T.text3}>{a('ai.none')}</p>
      ) : last.status !== 'ok' || !last.verdict ? (
        <p className={T.text3}>{a('ai.failed', { code: last.code ?? '—' })}</p>
      ) : (
        <>
          <p>{a('ai.grade', { grade: last.verdict.grade, confidence: last.verdict.confidence, match: last.verdict.model_match })}</p>
          <p className="tabular-nums">{a('ai.adjust', { asked: pct(last.verdict.asked_bp), applied: pct(last.verdict.adjust_bp) })}</p>
          {last.verdict.hours_seen !== null ? <p className="tabular-nums">{a('ai.hours', { n: last.verdict.hours_seen })}</p> : null}
          {last.verdict.issues.length ? <p className={T.text2}>{last.verdict.issues.join(' · ')}</p> : null}
          <p className={T.text2}>{lang === 'en' ? last.verdict.reason_en : last.verdict.reason_ar || last.verdict.reason_en}</p>
          {last.verdict.staff_note ? (
            <p className="rounded-[var(--ap-radius-md)] bg-[var(--ap-surface-2)] p-2" dir="ltr">
              <span className="font-bold">{a('ai.staff')}: </span>
              {last.verdict.staff_note}
            </p>
          ) : null}
        </>
      )}
      {last ? <p className={`text-[11.5px] ${T.text3}`}>{new Date(last.at).toLocaleString(lang === 'en' ? 'en-GB' : 'ar-IQ')}</p> : null}
    </section>
  );
}

interface AiSettings {
  enabled: boolean;
  daily: number;
  today: number;
  daily_max: number;
}

export function AiSettingsCard() {
  const { a, lang } = useA();
  const [s, setS] = useState<AiSettings | null>(null);
  const [daily, setDaily] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ ai: AiSettings }>('/api/admin/trade-in/ai')
      .then((d) => {
        setS(d.ai);
        setDaily(String(d.ai.daily));
      })
      .catch((e) => setError(apiRefusal(e, refusalLang(lang), a('loadError'))));
  }, [lang, a]);

  const save = async (patch: Partial<Pick<AiSettings, 'enabled' | 'daily'>>) => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const d = await api.put<{ ai: AiSettings }>('/api/admin/trade-in/ai', patch);
      setS(d.ai);
      setDaily(String(d.ai.daily));
      setSaved(true);
    } catch (e) {
      setError(apiRefusal(e, refusalLang(lang), a('failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`${T.surface} space-y-3 p-4`} data-trade-in-ai-settings>
      <h3 className="flex items-center gap-1.5 text-[15px] font-bold">
        <Sparkles className="h-4 w-4" aria-hidden />
        {a('ai.settings')}
      </h3>
      <p className={`text-[12.5px] ${T.text3}`}>{a('ai.settingsHint')}</p>
      {s ? (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" className="h-4 w-4 accent-[var(--ap-accent)]" checked={s.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked })} data-ai-enabled />
            {a('ai.enabled')}
          </label>
          <label className="block min-w-0">
            <span className={`mb-1 block text-[11.5px] ${T.text3}`}>{a('ai.daily')}</span>
            <input
              className={`${T.input} w-28 tabular-nums`}
              dir="ltr"
              inputMode="numeric"
              value={daily}
              onChange={(e) => setDaily(e.target.value.replace(/[^0-9]/g, ''))}
              data-ai-daily
            />
          </label>
          <button type="button" className={T.btnPrimary} disabled={busy || daily === '' || Number(daily) === s.daily || Number(daily) > s.daily_max} onClick={() => void save({ daily: Number(daily) })}>
            {a('save')}
          </button>
          <span className={`text-[12px] tabular-nums ${T.text3}`}>{a('ai.today', { n: s.today })}</span>
          {saved ? <span className="text-[12.5px] text-[var(--ap-success)]">{a('saved')}</span> : null}
        </div>
      ) : !error ? (
        <p className={`text-[12.5px] ${T.text3}`}>{a('loading')}</p>
      ) : null}
      {error ? (
        <p className="text-[12.5px] text-[var(--ap-danger)]" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
