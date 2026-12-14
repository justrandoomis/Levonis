/**
 * ROLE AND INVESTOR — the old «تعديل» window, rebuilt (owner decision
 * 2026-12-14): every change goes through ChangeConfirm (before → after, what
 * happens, a required reason that lands in the audit row), and the «Plan»
 * dropdown is gone — the membership is granted for real on the Membership tab.
 *
 * WHO IS OFFERED WHAT — hints only; `userPatchRefusal` (worker/lib/adminScope.ts)
 * refuses whatever this renders:
 *   role        the owner or a full admin (`can_move_money === true`). Admin
 *               in/out was already theirs; customer ↔ merchant is now too
 *               (MERCHANT_ROLE_DENIED) — an assistant sends a merchant
 *               through the merchant-applications desk.
 *   investor    the owner alone (INVESTOR_FLAG_OWNER_ONLY): the switch is
 *               offered — and the field sent — by the owner only.
 *   the owner   never demoted (OWNER_LOCKED); nobody demotes themselves
 *               (SELF_DEMOTE). Said here instead of collecting a 403.
 * The scope (assistant / full) is changed in «صلاحية المساعد», which this
 * links to with the email filled in.
 */
import React, { useState } from 'react';
import { KeyRound, Lock, Shield, Store, TrendingUp, User } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../AuthContext';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import { Segmented } from '../ui/Segmented';
import { Section, StatusPill } from '../adminKit';
import { ChangeConfirm } from './ChangeConfirm';
import { useUsersStrings } from './strings';
import { useMemberWords } from './words';
import type { AdminScope } from './types';

type Role = 'customer' | 'merchant' | 'admin';

export interface RoleTarget {
  id: string;
  role: Role;
  admin_scope: AdminScope;
  is_owner: boolean;
  is_self: boolean;
  is_investor: boolean;
}

export function RoleEditor({
  target,
  who,
  onSaved,
  onManageAccess,
}: {
  target: RoleTarget;
  who: React.ReactNode;
  /** What the SERVER stored (the scope it read back), for the list row and the pane. */
  onSaved: (next: { role: Role; admin_scope: AdminScope; is_investor: boolean }) => void;
  /** Open «صلاحية المساعد» for this account. */
  onManageAccess: () => void;
}) {
  const s = useUsersStrings();
  const w = useMemberWords();
  const { loc } = w;
  const { user: viewer } = useAuth();
  const mayChangeRole = viewer?.can_move_money === true;
  // Investor status is the owner's to change (INVESTOR_FLAG_OWNER_ONLY, owner
  // decision 2): the switch is offered — and the field sent — by the owner only.
  const mayFlagInvestor = viewer?.is_owner === true;
  const [role, setRole] = useState<Role>(target.role);
  const [asking, setAsking] = useState<'role' | 'investor' | null>(null);

  const scopeWord = (r: Role, scope: AdminScope, owner: boolean) =>
    r !== 'admin' ? w.role(r) : owner ? `${w.role('admin')} · ${s.ownerBadge}` : `${w.role('admin')} · ${scope === 'assistant' ? s.assistantBadge : s.fullBadge}`;
  const locked = target.is_owner || (target.is_self && target.role === 'admin');
  const demotes = target.role === 'admin' && role !== 'admin';
  const leavesMerchant = target.role === 'merchant' && role !== 'merchant';

  const consequence =
    role === 'admin'
      ? s.newAdminNote + ' ' + loc('تُوسَّع الصلاحية من «صلاحية المساعد» (للمالك فقط).', 'Access is widened in «Assistant access» (owner only).', 'دەسەڵات لە «دەسەڵاتی یاریدەدەر» فراوان دەکرێت (تەنها خاوەن).')
      : demotes
        ? loc('يفقد الحساب لوحة الإدارة فورًا، وتُغلق اتصالاته بمكتب الدعم.', 'The account loses the admin panel at once, and its support desk connections close.', 'هەژمارەکە دەستبەجێ پانێڵی بەڕێوەبردن لەدەست دەدات و پەیوەندییەکانی بە مێزی پشتگیرییەوە دادەخرێن.')
        : role === 'merchant'
          ? loc('يصبح الحساب تاجرًا دون مراجعة مكتب طلبات التجار. الطريق المعتاد هو المكتب.', 'The account becomes a merchant without the merchant-applications desk review. The usual road is the desk.', 'هەژمارەکە دەبێتە بازرگان بێ پێداچوونەوەی مێزی داواکاریی بازرگانان. ڕێگای ئاسایی مێزەکەیە.')
          : leavesMerchant
            ? loc('يفقد الحساب أدوات التاجر.', 'The account loses its merchant tools.', 'هەژمارەکە ئامرازەکانی بازرگانی لەدەست دەدات.')
            : undefined;

  const saveRole = async (reason: string) => {
    const res = await api.patch<{ admin_scope?: AdminScope }>(`/api/admin/users/${encodeURIComponent(target.id)}`, { role, reason });
    // THE ROW SHOWS WHAT THE SERVER STORED (critique G-4): a promotion is stored
    // as 'assistant' by the 0177 trigger, whatever this screen assumed.
    const scope = res && 'admin_scope' in res ? (res.admin_scope ?? null) : target.admin_scope;
    onSaved({ role, admin_scope: role === 'admin' ? scope : null, is_investor: target.is_investor });
    toast.success(loc('تم تغيير الدور', 'Role changed', 'ڕۆڵ گۆڕدرا'));
  };

  const saveInvestor = async (reason: string) => {
    const next = !target.is_investor;
    await api.patch(`/api/admin/users/${encodeURIComponent(target.id)}`, {
      ...(mayFlagInvestor ? { is_investor: next } : {}),
      reason,
    });
    onSaved({ role: target.role, admin_scope: target.admin_scope, is_investor: next });
    toast.success(loc('تم تحديث صفة المستثمر', 'Investor status updated', 'دۆخی وەبەرهێنەر نوێکرایەوە'));
  };

  const roleIcon = (r: Role) => (r === 'admin' ? <Shield size={16} aria-hidden="true" /> : r === 'merchant' ? <Store size={16} aria-hidden="true" /> : <User size={16} aria-hidden="true" />);

  return (
    <div className="adm-stack" data-member-role>
      <Section title={s.fRole} as="h3">
        <div className="adm-row" data-wrap>
          <StatusPill tone={target.role === 'admin' ? 'info' : target.role === 'merchant' ? 'accent' : 'neutral'} dot={false}>
            {scopeWord(target.role, target.admin_scope, target.is_owner)}
          </StatusPill>
        </div>
        {target.is_owner ? (
          <p className="adm-users-note">{s.ownerLocked}</p>
        ) : target.is_self && target.role === 'admin' ? (
          <p className="adm-users-note">{s.selfLocked}</p>
        ) : !mayChangeRole ? (
          <p className="adm-users-note" data-tone="warning">
            <Lock size={14} aria-hidden="true" />{' '}
            {loc(
              'تغيير الدور يحتاج صلاحية كاملة. لجعل زبون تاجرًا أرسل طلبه عبر مكتب طلبات التجار.',
              'Changing a role needs full access. To make a customer a merchant, send them through the merchant-applications desk.',
              'گۆڕینی ڕۆڵ پێویستی بە دەسەڵاتی تەواو هەیە. بۆ ئەوەی کڕیارێک ببێتە بازرگان، لە ڕێگەی مێزی داواکاریی بازرگانانەوە بینێرە.'
            )}
          </p>
        ) : null}
        {mayChangeRole && !locked && (
          <div className="adm-stack">
            <Segmented
              group={`member-role-${target.id}`}
              label={s.fRole}
              value={role}
              onChange={(v) => setRole(v as Role)}
              items={(['customer', 'merchant', 'admin'] as const).map((r) => ({ id: r, label: w.role(r), icon: roleIcon(r) }))}
            />
            <div>
              <Button
                variant={demotes ? 'danger' : 'secondary'}
                disabled={role === target.role}
                onClick={() => setAsking('role')}
                data-member-role-change
              >
                {loc('تغيير الدور…', 'Change role…', 'گۆڕینی ڕۆڵ…')}
              </Button>
            </div>
          </div>
        )}
        {target.role === 'admin' && !target.is_owner && (
          <div>
            <Button variant="ghost" icon={<KeyRound size={16} aria-hidden="true" />} onClick={onManageAccess}>
              {loc('إدارة صلاحية الأدمن', 'Manage admin access', 'بەڕێوەبردنی دەسەڵاتی بەڕێوەبەر')}
            </Button>
          </div>
        )}
      </Section>

      <Section title={s.fInvestor} as="h3">
        <div className="adm-row" data-wrap>
          <StatusPill tone={target.is_investor ? 'success' : 'neutral'} icon={target.is_investor ? <TrendingUp size={12} aria-hidden="true" /> : undefined} dot={!target.is_investor}>
            {target.is_investor ? s.yes : s.no}
          </StatusPill>
        </div>
        {mayFlagInvestor && (
          <div>
            <Button variant="secondary" onClick={() => setAsking('investor')} data-member-investor>
              {target.is_investor
                ? loc('إزالة صفة المستثمر…', 'Remove investor status…', 'لابردنی دۆخی وەبەرهێنەر…')
                : loc('تعيين كمستثمر…', 'Mark as investor…', 'دیاریکردن وەک وەبەرهێنەر…')}
            </Button>
          </div>
        )}
        {!mayFlagInvestor && (
          <p className="adm-users-note">{loc('تغيير صفة المستثمر للمالك فقط.', 'Only the owner changes investor status.', 'تەنها خاوەن دۆخی وەبەرهێنەر دەگۆڕێت.')}</p>
        )}
      </Section>

      <ChangeConfirm
        open={asking === 'role'}
        onClose={() => setAsking(null)}
        testId="admin-user-role"
        title={loc('تغيير دور هذا الحساب؟', 'Change this account’s role?', 'ڕۆڵی ئەم هەژمارە بگۆڕدرێت؟')}
        who={who}
        rows={[
          {
            label: s.fRole,
            before: scopeWord(target.role, target.admin_scope, target.is_owner),
            after: role === 'admin' && target.role !== 'admin' ? `${w.role('admin')} · ${s.assistantBadge}` : scopeWord(role, target.admin_scope, false),
          },
        ]}
        consequence={consequence}
        confirmLabel={loc('تغيير الدور', 'Change role', 'گۆڕینی ڕۆڵ')}
        destructive={demotes || leavesMerchant}
        onConfirm={saveRole}
      />
      <ChangeConfirm
        open={asking === 'investor'}
        onClose={() => setAsking(null)}
        testId="admin-user-investor"
        title={target.is_investor ? loc('إزالة صفة المستثمر؟', 'Remove investor status?', 'دۆخی وەبەرهێنەر لاببرێت؟') : loc('تعيين هذا الحساب مستثمرًا؟', 'Mark this account as an investor?', 'ئەم هەژمارە وەک وەبەرهێنەر دیاری بکرێت؟')}
        who={who}
        rows={[{ label: s.fInvestor, before: target.is_investor ? s.yes : s.no, after: target.is_investor ? s.no : s.yes }]}
        consequence={loc('صفة المستثمر تفتح للحساب صفحة الاستثمار وأرباحه.', 'Investor status opens the investment page and its returns to the account.', 'دۆخی وەبەرهێنەر پەڕەی وەبەرهێنان و قازانجەکانی بۆ هەژمارەکە دەکاتەوە.')}
        confirmLabel={loc('تأكيد', 'Confirm', 'دڵنیاکردنەوە')}
        destructive={target.is_investor}
        onConfirm={saveInvestor}
      />
    </div>
  );
}
