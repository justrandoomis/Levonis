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
 *
 * ANY END DAY (owner decision 2026-12-15, round 2): the plan's own term is the
 * prefilled day; the granter may pick any other Baghdad day from tomorrow up to
 * five years ahead (the server's cap, GRANT_END_MAX_MONTHS). Only a day that
 * differs from the plan's is sent (`endsOn`), so an untouched form grants
 * exactly what it did before. Before the launch the term starts with the
 * launch, so no day is offered (the server refuses one: MEMBERSHIP_END_NEEDS_LAUNCH).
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

/**
 * The membership's end, `months` after now — what the server writes on an
 * active grant (worker/lib/membershipOps.ts addMonths: calendar months, the
 * day clamped to a shorter month's last day, so 31 Jan + 1 = 28/29 Feb).
 */
export function grantEndsAt(nowMs: number, months: number): Date {
  const d = new Date(nowMs);
  const day = d.getUTCDate();
  const t = new Date(nowMs);
  t.setUTCDate(1);
  t.setUTCMonth(t.getUTCMonth() + months);
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t;
}

/** The server's ceiling for a chosen end (GRANT_END_MAX_MONTHS). */
export const GRANT_END_MAX_MONTHS = 60;
const BAGHDAD_MS = 3 * 3_600_000;

/** 'YYYY-MM-DD' — the Baghdad calendar day an instant falls on (what a date input holds). */
export function baghdadDayOf(ms: number): string {
  return new Date(ms + BAGHDAD_MS).toISOString().slice(0, 10);
}

/** The last instant of a Baghdad day — where a chosen end runs to on the server. */
export function endOfBaghdadDay(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`) + 86_400_000 - BAGHDAD_MS - 1;
}

/** The days a date input may hold: tomorrow (Baghdad) … five years ahead. */
export function grantEndBounds(nowMs: number): { min: string; max: string } {
  return {
    min: baghdadDayOf(nowMs + 86_400_000),
    max: baghdadDayOf(grantEndsAt(nowMs, GRANT_END_MAX_MONTHS).getTime()),
  };
}

/** Why a typed day cannot be sent, or null when it can. */
export function grantEndProblem(day: string, nowMs: number): 'invalid' | 'past' | 'far' | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00.000Z`))) return 'invalid';
  if (new Date(Date.parse(`${day}T00:00:00.000Z`)).toISOString().slice(0, 10) !== day) return 'invalid';
  const { min, max } = grantEndBounds(nowMs);
  if (day < min) return 'past';
  if (day > max) return 'far';
  return null;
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
  /** The chosen end day ('YYYY-MM-DD', Baghdad); '' = the plan's own term. */
  const [endDay, setEndDay] = useState('');
  // «Now» is taken once per opened form: the bounds and the default day must not
  // drift under the granter while they type.
  const [nowMs] = useState(() => Date.now());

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
  const planEnd = useMemo(() => (plan ? grantEndsAt(nowMs, plan.duration_months) : null), [plan, nowMs]);
  const planDay = planEnd ? baghdadDayOf(planEnd.getTime()) : '';
  const bounds = useMemo(() => grantEndBounds(nowMs), [nowMs]);
  const day = endDay || planDay;
  const custom = activated && !!plan && day !== planDay;
  const problem = custom ? grantEndProblem(day, nowMs) : null;
  const endMs = !plan ? null : custom ? endOfBaghdadDay(day) : planEnd!.getTime();
  const daysLeft = endMs === null ? 0 : Math.max(1, Math.ceil((endMs - nowMs) / 86_400_000));
  const inDays =
    daysLeft === 1
      ? loc('بعد يوم واحد', 'in 1 day', 'دوای 1 ڕۆژ')
      : loc(`بعد ${daysLeft} يوم`, `in ${daysLeft} days`, `دوای ${daysLeft} ڕۆژ`);
  /** The end in words: «Monday 15 March 2027 · in 455 days». */
  const endWords = !plan
    ? ''
    : activated
      ? `${w.longDate(endMs, '')} · ${inDays}`
      : loc('تبدأ مع الإطلاق', 'Starts with the launch', 'لەگەڵ دەستپێکردن دەست پێدەکات');
  const paused = answer?.winter_event?.memberships_paused === true;
  const proPaused = answer?.pro_pause?.paused === true && plan?.tier === 'pro';
  const blocked = live || paused || proPaused;
  const problemWords =
    problem === 'invalid'
      ? loc('اختر يومًا صحيحًا من التقويم.', 'Pick a valid day from the calendar.', 'ڕۆژێکی دروست لە ساڵنامەکە هەڵبژێرە.')
      : problem === 'past'
        ? loc('يجب أن ينتهي المنح بعد اليوم.', 'The grant must end after today.', 'بەخشینەکە دەبێت دوای ئەمڕۆ کۆتایی بێت.')
        : problem === 'far'
          ? loc('أبعد تاريخ خمس سنوات من اليوم.', 'At most five years from today.', 'دوورترین بەروار پێنج ساڵ لە ئەمڕۆوەیە.')
          : null;

  if (failed) {
    return <p className="adm-users-note">{w.loadFailed}</p>;
  }
  if (!answer) return <p className="adm-users-note">{loc('جارٍ تحميل الخطط…', 'Loading plans…', 'پلانەکان باردەکرێن…')}</p>;

  const endInputId = `grant-end-${userId}`;
  return (
    <div className="adm-stack" data-member-grant>
      <FormRow label={loc('الخطة', 'Plan', 'پلان')} htmlFor={`grant-plan-${userId}`}>
        <select
          id={`grant-plan-${userId}`}
          className="lv-input"
          value={planId}
          onChange={(e) => {
            setPlanId(e.target.value);
            // A new plan brings its own term back as the default end.
            setEndDay('');
          }}
        >
          {answer.plans.map((p) => (
            <option key={p.id} value={p.id}>
              {planWords(p)}
            </option>
          ))}
        </select>
      </FormRow>
      {plan && activated && (
        <FormRow
          label={loc('تنتهي في', 'Ends on', 'کۆتایی دێت لە')}
          htmlFor={endInputId}
          error={problemWords}
          hint={
            custom
              ? loc(
                  `تاريخ مختار. مدة الخطة كانت تنتهي ${w.longDate(planEnd!.getTime(), '')}.`,
                  `A chosen day. The plan's term would end ${w.longDate(planEnd!.getTime(), '')}.`,
                  `ڕۆژێکی هەڵبژێردراو. ماوەی پلانەکە ${w.longDate(planEnd!.getTime(), '')} کۆتایی دەهات.`
                )
              : loc(
                  'مدة الخطة. يمكنك اختيار أي يوم من الغد حتى خمس سنوات.',
                  "The plan's term. You can pick any day from tomorrow up to five years ahead.",
                  'ماوەی پلانەکە. دەتوانیت هەر ڕۆژێک لە سبەینێوە تا پێنج ساڵ هەڵبژێریت.'
                )
          }
        >
          <div className="adm-users-end">
            <input
              id={endInputId}
              type="date"
              className="lv-input adm-ltr"
              dir="ltr"
              value={day}
              min={bounds.min}
              max={bounds.max}
              onChange={(e) => setEndDay(e.target.value)}
              data-grant-end
            />
            {custom && (
              <Button variant="ghost" size="sm" onClick={() => setEndDay('')} data-grant-end-reset>
                {loc('مدة الخطة', "Plan's term", 'ماوەی پلان')}
              </Button>
            )}
          </div>
        </FormRow>
      )}
      {plan && (
        <p className="adm-users-note">
          {loc('تنتهي', 'Ends', 'کۆتایی دێت')} <strong>{endWords}</strong> ·{' '}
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
          disabled={!plan || blocked || problem !== null}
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
            {
              label: custom ? loc('تنتهي (يوم مختار)', 'Ends (chosen day)', 'کۆتایی (ڕۆژی هەڵبژێردراو)') : loc('تنتهي', 'Ends', 'کۆتایی'),
              before: '—',
              after: endWords,
            },
          ]}
          consequence={loc(
            'تُكتب عضوية حقيقية بسعر صفر. لا تتحرك أي أموال، والسبب وتاريخ الانتهاء يُحفظان في سجل التدقيق.',
            'A real membership is written at a price of zero. No money moves, and the reason and end date are kept in the audit log.',
            'ئەندامێتییەکی ڕاستەقینە بە نرخی سفر دەنووسرێت. هیچ پارەیەک ناجووڵێت و هۆکار و بەرواری کۆتایی لە تۆماری وردبینیدا دەمێننەوە.'
          )}
          confirmLabel={loc('منح', 'Grant', 'ببەخشە')}
          onConfirm={async (reason) => {
            await api.post('/api/memberships/admin/grant', {
              userId,
              planId: plan.id,
              reason,
              idempotencyKey: key,
              // Only a day the granter changed is sent: an untouched form grants the plan's term.
              ...(custom ? { endsOn: day } : {}),
            });
            toast.success(loc('تم منح العضوية', 'Membership granted', 'ئەندامێتی بەخشرا'));
            onGranted();
          }}
        />
      )}
    </div>
  );
}
