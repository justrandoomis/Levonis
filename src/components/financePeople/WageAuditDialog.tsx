/**
 * «تدقيق الأجور» — the owner's historical wage audit (owner ruling 3, 2026-12-01; DECISIONS row 379;
 * worker/lib/wageAudit.ts). A dry run first: every difference between what today's rules say and what was recorded
 * is listed; nothing is credited or debited until the owner ticks a finding and approves it (or dismisses it). A cut
 * below what was already paid is netted against future earnings only when its own box is ticked.
 */
import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { api, Button, Dialog, Empty, Feedback, Money, PEOPLE, useLanguage, useMutation } from './shared';

type Finding = { id: string; class: string; order_id: string; cost_id: string | null; expected_iqd: number | null; recorded_iqd: number | null; paid_iqd: number; held_iqd: number; delivered_day: string | null; state: string; evidence: Record<string, unknown>; correction: { delta_iqd: number; overpayment_iqd: number; netted: number } | null };
type Run = { id: string; state: string; orders_seen: number; findings: number; created_at: string };
type Report = { run: Run; findings: Finding[]; totals: Record<string, { count: number; delta_iqd: number }> };
type Choice = { action: 'approve' | 'dismiss'; net: boolean };

export default function WageAuditDialog({ staff, onClose, onChanged }: { staff: { id: string; name: string }; onClose: () => void; onChanged: () => void }) {
  const { loc } = useLanguage();
  const op = useMutation();
  const [report, setReport] = useState<Report | null>(null), [progress, setProgress] = useState<Run | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const applyId = useRef('');
  const names: Record<string, string> = {
    missing: loc('أجر ناقص', 'Missing wage', 'کرێی ونبوو'), wrong: loc('مبلغ غير مطابق', 'Wrong amount', 'بڕی هەڵە'),
    duplicate: loc('أجر مكرر', 'Duplicate', 'دووبارە'), orphan: loc('على طلب غير مُسلَّم', 'On an order not delivered', 'لەسەر داواکاریی نەگەیەندراو'),
    settled: loc('ضمن التسوية', 'Inside the settlement', 'لەناو ڕێککەوتن'), unverifiable: loc('تعذّر التحقق', 'Could not verify', 'پشتڕاست نەکرایەوە'),
  };
  const load = async (id: string) => { const r = await api.get<Report>(`${PEOPLE}/audit/${encodeURIComponent(id)}`); setReport(r); setChoices({}); applyId.current = crypto.randomUUID(); };
  useEffect(() => {
    void op.run(async () => {
      const r = await api.get<{ runs: Run[] }>(`${PEOPLE}/staff/${encodeURIComponent(staff.id)}/audits`);
      if (r.runs[0]?.state === 'complete') await load(r.runs[0].id);
      else if (r.runs[0]) await walk(r.runs[0]);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staff.id]);
  const walk = async (start: Run) => {
    let run = start;
    for (let i = 0; i < 500 && run.state !== 'complete'; i++) { setProgress(run); run = (await api.post<{ run: Run }>(`${PEOPLE}/audit/${encodeURIComponent(run.id)}/continue`, {})).run; }
    setProgress(null); await load(run.id);
  };
  const start = () => op.run(async () => { const r = await api.post<{ run: Run }>(`${PEOPLE}/staff/${encodeURIComponent(staff.id)}/audit`, { operation_id: crypto.randomUUID() }); await walk(r.run); });
  const picked = Object.entries(choices);
  const apply = () => op.run(async () => {
    if (!report) return;
    await api.post(`${PEOPLE}/audit/${encodeURIComponent(report.run.id)}/apply`, { operation_id: applyId.current, items: picked.map(([finding_id, c]) => ({ finding_id, action: c.action, net_overpayment: c.net })) });
    await load(report.run.id); onChanged();
  }, loc('سُجّلت قراراتك؛ كل تصحيح معتمد قيدٌ جديد في الدفتر.', 'Your decisions are recorded; each approved correction is a new ledger entry.', 'بڕیارەکانت تۆمار کران؛ هەر ڕاستکردنەوەیەکی پەسەندکراو تۆمارێکی نوێیە.'));
  const toggle = (f: Finding, action: 'approve' | 'dismiss') => setChoices((c) => { const next = { ...c }; if (next[f.id]?.action === action) delete next[f.id]; else next[f.id] = { action, net: false }; return next; });
  const open = report?.findings.filter((f) => f.state === 'open') ?? [], decided = report?.findings.filter((f) => f.state !== 'open') ?? [];
  return <Dialog open onClose={onClose} busy={op.busy} title={`${loc('تدقيق الأجور', 'Wage audit', 'پشکنینی کرێ')} · ${staff.name}`}>
    <div className="fp-stack" data-wage-audit>
      <p className="fp-muted">{loc('فحص تجريبي: يقارن كل أجر مسجل بما تقوله القواعد اليوم. لا يتغير أي رصيد حتى توافق على كل تصحيح.', 'A dry run: every recorded wage is compared with what the rules say today. No balance changes until you approve each correction.', 'پشکنینی تاقیکاری: هەموو کرێیەکی تۆمارکراو بەراورد دەکرێت بەوەی یاساکان ئەمڕۆ دەڵێن. هیچ باڵانسێک ناگۆڕێت تا هەر ڕاستکردنەوەیەک پەسەند نەکەیت.')}</p>
      <Feedback error={op.error} notice={op.notice} />
      {progress && <p className="fp-note" role="status">{loc('جارٍ الفحص… طلبات مراجَعة: ', 'Checking… orders reviewed: ', 'پشکنین… داواکاریی پشکنراو: ')}{progress.orders_seen}</p>}
      <div className="fp-row-actions"><Button size="sm" variant={report ? 'ghost' : 'primary'} icon={<ClipboardCheck size={15} />} loading={op.busy && !report} disabled={op.busy} onClick={start}>{report ? loc('فحص جديد', 'Run again', 'دووبارە پشکنین') : loc('ابدأ الفحص', 'Start the audit', 'دەستپێکردنی پشکنین')}</Button></div>
      {report && <>
        <div className="fp-stats">{Object.entries(report.totals).map(([k, t]) => <div className="fp-stat" key={k}><span>{names[k] ?? k} · {t.count}</span><Money value={t.delta_iqd} /></div>)}</div>
        <p className="fp-row-meta">{loc('طلبات مراجَعة: ', 'Orders reviewed: ', 'داواکاریی پشکنراو: ')}{report.run.orders_seen}</p>
        {!open.length ? <Empty>{loc('لا تصحيحات تنتظر قرارك.', 'No corrections waiting for you.', 'هیچ ڕاستکردنەوەیەک چاوەڕێی بڕیارت نییە.')}</Empty> : <div className="fp-rows">{open.map((f) => {
          const c = choices[f.id], over = f.expected_iqd !== null && f.expected_iqd < f.paid_iqd;
          return <div className="fp-row" key={f.id} data-finding={f.class}><div className="min-w-0">
            <div className="fp-row-title">{names[f.class] ?? f.class} · <bdi dir="ltr">{f.order_id}</bdi></div>
            <div className="fp-row-meta">{String(f.evidence.rule_name ?? '')}{f.delivered_day ? ` · ${f.delivered_day}` : ''}{f.evidence.assignment_missing ? ` · ${loc('لم يُسنَد العمل لأحد', 'no task assignment recorded', 'ئەرکەکە بە کەس نەسپێردراوە')}` : ''}</div>
            <div className="fp-row-meta">{loc('المسجل', 'Recorded', 'تۆمارکراو')} <Money value={f.recorded_iqd} /> → {loc('الصحيح', 'Expected', 'دروست')} {f.expected_iqd === null ? '—' : <Money value={f.expected_iqd} />}{f.paid_iqd > 0 && <> · {loc('المدفوع', 'Paid', 'دراو')} <Money value={f.paid_iqd} /></>}</div>
            {over && c?.action === 'approve' && <label className="fp-row-meta flex items-center gap-2"><input type="checkbox" checked={c.net} onChange={(e) => setChoices((all) => ({ ...all, [f.id]: { ...c, net: e.target.checked } }))} />{loc('اخصم الزيادة المدفوعة من أرباحه القادمة', 'Net the overpaid part against future earnings', 'زیادە دراوەکە لە قازانجی داهاتوو ببڕە')}</label>}
          </div><div className="fp-row-actions">
            <Button size="sm" variant={c?.action === 'approve' ? 'primary' : 'ghost'} disabled={f.expected_iqd === null} onClick={() => toggle(f, 'approve')}>{loc('اعتماد', 'Approve', 'پەسەندکردن')}</Button>
            <Button size="sm" variant={c?.action === 'dismiss' ? 'primary' : 'ghost'} onClick={() => toggle(f, 'dismiss')}>{loc('تجاهل', 'Dismiss', 'پشتگوێخستن')}</Button>
          </div></div>;
        })}</div>}
        {decided.length > 0 && <details className="fp-detail"><summary>{loc(`قرارات سابقة (${decided.length})`, `Decided (${decided.length})`, `بڕیاردراو (${decided.length})`)}</summary><div className="fp-rows">{decided.map((f) => <div className="fp-row" key={f.id}><span>{names[f.class] ?? f.class} · <bdi dir="ltr">{f.order_id}</bdi></span><span className="fp-status">{f.state === 'approved' ? loc('معتمد', 'Approved', 'پەسەندکراو') : loc('متجاهَل', 'Dismissed', 'پشتگوێخراو')}{f.correction && <> · <Money value={f.correction.delta_iqd} /></>}</span></div>)}</div></details>}
      </>}
    </div>
    <footer className="fp-footer"><Button variant="ghost" disabled={op.busy} onClick={onClose}>{loc('إغلاق', 'Close', 'داخستن')}</Button>
      <Button variant="primary" loading={op.busy && !!report} disabled={!picked.length || op.busy} onClick={apply}>{loc(`اعتماد القرارات (${picked.length})`, `Record decisions (${picked.length})`, `تۆمارکردنی بڕیارەکان (${picked.length})`)}</Button></footer>
  </Dialog>;
}
export { WageAuditDialog };
