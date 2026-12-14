/**
 * «منح عضوية» — THE REAL GRANT, replacing the old «Plan» dropdown (owner
 * decision 2026-12-14; audit R2).
 *
 * The dropdown wrote `users.membership_tier`, a CACHE that the next read of
 * the memberships ledger overwrites: no end date, no reason, no money check,
 * and open to assistants. This is the memberships route the «Members &
 * support» tab already uses — `POST /api/memberships/admin/grant` — which
 * writes a real membership row with its term, refuses a second live one,
 * keeps the reason in the audit log, and runs `assertMoneyAuthority`
 * (membership_grant): an assistant is refused there, and an admin's own
 * account takes one only from the owner. So it is OFFERED only to a session
 * whose hint says it may move money (`can_move_money === true`) — the hint
 * spares a 403, the server is the gate.
 *
 * Before → after, the end date it will run to and the reason are on the
 * confirm step (ChangeConfirm). The key is made once per opened confirm, so a
 * double tap or a retry grants once.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Gift } from 'lucide-react';
import { api, newIdempotencyKey } from '../../lib/api';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import { FormRow } from '../adminKit';
import { ChangeConfirm } from './ChangeConfirm';
import { useMemberWords } from './words';
import type { MembershipPlan } from './types';

interface PlansAnswer {
  plans: MembershipPlan[];
  launch?: { activated?: boolean };
  pro_pause?: { paused?: boolean };
  winter_event?: { memberships_paused?: boolean };
}

/** The membership's end, `months` after now — what the server writes on an active grant. */
export function grantEndsAt(nowMs: number, months: number): Date {
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

export function MembershipGrant({
  userId,
  who,
  current,
  live,
  onGranted,
}: {
  userId: string;
  who: React.ReactNode;
  /** The words for what the member holds now (before). */
  current: string;
  /** A live membership already exists: the server refuses a second one. */
  live: boolean;
  onGranted: () => void;
}) {
  const w = useMemberWords();
  const { loc } = w;
  const [answer, setAnswer] = useState<PlansAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const [planId, setPlanId] = useState('');
  const [asking, setAsking] = useState(false);
  const [key, setKey] = useState('');

  useEffect(() => {
    let off = false;
    api
      .get<PlansAnswer>('/api/memberships/plans')
      .then((d) => {
        if (off) return;
        setAnswer(d);
        // The smallest thing that solves the problem: the shortest PLUS term.
        const plus = d.plans.filter((p) => p.tier === 'plus').sort((a, b) => a.duration_months - b.duration_months);
        setPlanId(plus[0]?.id ?? d.plans[0]?.id ?? '');
      })
      .catch(() => !off && setFailed(true));
    return () => {
      off = true;
    };
  }, []);

  const plan = answer?.plans.find((p) => p.id === planId) ?? null;
  const months = (n: number) => loc(`${n} شهر`, n === 1 ? '1 month' : `${n} months`, `${n} مانگ`);
  const planWords = (p: MembershipPlan) => `${w.tier(p.tier)} · ${months(p.duration_months)}`;
  const activated = answer?.launch?.activated !== false;
  const ends = useMemo(() => (plan ? grantEndsAt(Date.now(), plan.duration_months) : null), [plan]);
  const endWords = !plan
    ? ''
    : activated
      ? w.date(ends!.getTime(), '')
      : loc('تبدأ مع الإطلاق', 'Starts with the launch', 'لەگەڵ دەستپێکردن دەست پێدەکات');
  const paused = answer?.winter_event?.memberships_paused === true;
  const proPaused = answer?.pro_pause?.paused === true && plan?.tier === 'pro';
  const blocked = live || paused || proPaused;

  if (failed) {
    return <p className="adm-users-note">{w.loadFailed}</p>;
  }
  if (!answer) return <p className="adm-users-note">{loc('جارٍ تحميل الخطط…', 'Loading plans…', 'پلانەکان باردەکرێن…')}</p>;

  return (
    <div className="adm-stack" data-member-grant>
      <FormRow label={loc('الخطة', 'Plan', 'پلان')} htmlFor={`grant-plan-${userId}`}>
        <select
          id={`grant-plan-${userId}`}
          className="lv-input"
          value={planId}
          onChange={(e) => setPlanId(e.target.value)}
        >
          {answer.plans.map((p) => (
            <option key={p.id} value={p.id}>
              {planWords(p)}
            </option>
          ))}
        </select>
      </FormRow>
      {plan && (
        <p className="adm-users-note">
          {loc('تنتهي في', 'Ends on', 'کۆتایی دێت لە')} <strong>{endWords}</strong> ·{' '}
          {loc('بلا دفع — لا تتحرك أي أموال في المحفظة.', 'No payment — no wallet money moves.', 'بێ پارەدان — هیچ پارەیەکی جزدان ناجووڵێت.')}
        </p>
      )}
      {live && (
        <p className="adm-users-note" data-tone="warning">
          {loc(
            'لهذا العضو عضوية قائمة. ألغها أولًا من «الأعضاء والدعم» ثم امنح من جديد.',
            'This member already holds a live membership. Cancel it first in «Members & support», then grant again.',
            'ئەم ئەندامە ئەندامێتییەکی چالاکی هەیە. سەرەتا لە «ئەندامان و پشتگیری» هەڵیبوەشێنەوە، پاشان دووبارە بیبەخشە.'
          )}
        </p>
      )}
      {paused && (
        <p className="adm-users-note" data-tone="warning">
          {loc('العضويات متوقفة الآن، فلا تُمنح.', 'Memberships are paused right now, so none can be granted.', 'ئەندامێتییەکان ئێستا ڕاگیراون، بۆیە نابەخشرێن.')}
        </p>
      )}
      {proPaused && (
        <p className="adm-users-note" data-tone="warning">
          {loc('عضوية PRO متوقفة الآن، فلا تُمنح.', 'PRO is paused right now, so it cannot be granted.', 'PRO ئێستا ڕاگیراوە، بۆیە نابەخشرێت.')}
        </p>
      )}
      <div>
        <Button
          variant="secondary"
          icon={<Gift size={16} aria-hidden="true" />}
          disabled={!plan || blocked}
          onClick={() => {
            setKey(newIdempotencyKey());
            setAsking(true);
          }}
        >
          {loc('منح عضوية…', 'Grant membership…', 'بەخشینی ئەندامێتی…')}
        </Button>
      </div>
      {plan && (
        <ChangeConfirm
          open={asking}
          onClose={() => setAsking(false)}
          testId="admin-user-grant"
          title={loc('منح عضوية بلا دفع؟', 'Grant a membership without payment?', 'ئەندامێتی بێ پارەدان ببەخشرێت؟')}
          who={who}
          rows={[
            { label: loc('العضوية', 'Membership', 'ئەندامێتی'), before: current, after: planWords(plan) },
            { label: loc('تنتهي', 'Ends', 'کۆتایی'), before: '—', after: endWords },
          ]}
          consequence={loc(
            'تُكتب عضوية حقيقية بسعر صفر. لا تتحرك أي أموال، والسبب يُحفظ في سجل التدقيق.',
            'A real membership is written at a price of zero. No money moves, and the reason is kept in the audit log.',
            'ئەندامێتییەکی ڕاستەقینە بە نرخی سفر دەنووسرێت. هیچ پارەیەک ناجووڵێت و هۆکارەکە لە تۆماری وردبینیدا دەمێنێتەوە.'
          )}
          confirmLabel={loc('منح', 'Grant', 'ببەخشە')}
          onConfirm={async (reason) => {
            await api.post('/api/memberships/admin/grant', { userId, planId: plan.id, reason, idempotencyKey: key });
            toast.success(loc('تم منح العضوية', 'Membership granted', 'ئەندامێتی بەخشرا'));
            onGranted();
          }}
        />
      )}
    </div>
  );
}
