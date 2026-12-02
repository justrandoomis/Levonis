/**
 * Deciding a wallet deposit or withdrawal is MONEY (canMoveMoney): the owner and
 * full-scope admins, never an assistant (security round 2026-12-02, sec-authz).
 *
 * The Telegram buttons already refused an assistant (walletNotify
 * `resolveAdminActor`), and so did binding a Telegram identity and the manual
 * credit — "the one authority the scope exists to withhold". The site routes
 * that do the same thing carried only `requireAdmin`: an assistant could record
 * the observed amount of a deposit he filed from his own customer account,
 * approve it and spend the credited balance, or walk any withdrawal to paid.
 *
 * Run: node --import tsx --test tests/secAuthzWalletMoneyScope.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, asD1, stubApp, post, json, OWNER, type StubUser } from './fixtures/app';
import { walletRoutes } from '../worker/routes/wallet';
import { adminRoutes } from '../worker/routes/admin';
import { requestWithdrawal } from '../worker/lib/walletOps';

const ASSISTANT: StubUser = { id: 'usr_asst', role: 'admin', email: 'asst@x.co', admin_scope: 'assistant' };
const FULL: StubUser = { id: 'usr_full', role: 'admin', email: 'full@x.co', admin_scope: 'full' };

function world() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users (id,name,email,role,username,admin_scope) VALUES
    ('usr_owner','Boss','boss@x.co','admin','boss',NULL),
    ('usr_asst','Asst','asst@x.co','admin','asst','assistant'),
    ('usr_full','Full','full@x.co','admin','full','full'),
    ('u1','One','u1@x.co','customer','u1',NULL)`);
  raw.exec(`INSERT INTO wallet_transactions (id,user_id,type,currency,amount,status,note,created_by,decided_at)
    VALUES ('seed','u1','deposit','USD',100000,'approved','seed','admin',strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
  raw.exec(`INSERT INTO wallet_transactions (id,user_id,type,currency,amount,status,note,created_by)
    VALUES ('dep1','u1','deposit','USD',50000,'pending','declared','user')`);
  raw.exec(`INSERT INTO wallet_deposit_meta (tx_id,user_id,reference,reference_norm,declared_amount_cents)
    VALUES ('dep1','u1','REF-1','ref1',50000)`);
  return raw;
}

const mount = (a: Parameters<Parameters<typeof stubApp>[2]>[0]) => {
  a.route('/api/wallet', walletRoutes);
  a.route('/api/admin', adminRoutes);
};

const status = (raw: ReturnType<typeof freshDb>, id: string) =>
  (raw.prepare('SELECT status FROM wallet_transactions WHERE id = ?').get(id) as { status: string }).status;

test('an assistant admin cannot observe, approve or reject a deposit, on either door', async () => {
  const raw = world();
  const app = stubApp(asD1(raw), ASSISTANT, mount);
  for (const [path, body] of [
    ['/api/wallet/admin/deposits/dep1/observe', { observedAmountCents: 50000 }],
    ['/api/wallet/admin/deposits/dep1/approve', {}],
    ['/api/wallet/admin/deposits/dep1/reject', { reason: 'no transfer' }],
    ['/api/admin/wallet-requests/dep1/decide', { status: 'approved' }],
  ] as const) {
    const res = await post(app, path, body);
    assert.equal(res.status, 403, path);
    assert.equal((await json(res)).code, 'FINANCIAL_SCOPE_REQUIRED', path);
  }
  assert.equal(status(raw, 'dep1'), 'pending');
  const meta = raw.prepare('SELECT observed_amount_cents, reviewed_by FROM wallet_deposit_meta WHERE tx_id = ?').get('dep1') as Record<string, unknown>;
  assert.equal(meta.observed_amount_cents, null);
  assert.equal(meta.reviewed_by, '');
});

test('an assistant admin cannot move a withdrawal through its workflow', async () => {
  const raw = world();
  const w = await requestWithdrawal(asD1(raw), {
    userId: 'u1', amountCents: 20000, eventKey: 'wd-key-0001', destination: { kind: 'manual_transfer', account: '0770-000-0000', holder: 'One' },
  } as never);
  assert.ok((w as { ok: boolean }).ok, JSON.stringify(w));
  const wdId = String((raw.prepare('SELECT id FROM wallet_withdrawals LIMIT 1').get() as { id: string }).id);
  const app = stubApp(asD1(raw), ASSISTANT, mount);
  for (const [step, body] of [
    ['approve', {}], ['processing', {}], ['paid', { payoutReference: 'TRX-123' }],
    ['reject', { reason: 'nope' }], ['fail', { reason: 'nope' }],
    ['reconcile', { note: 'checked' }], ['reconcile/clear', { finding: 'x' }],
  ] as const) {
    const res = await post(app, `/api/wallet/admin/withdrawals/${wdId}/${step}`, body);
    assert.equal(res.status, 403, step);
    assert.equal((await json(res)).code, 'FINANCIAL_SCOPE_REQUIRED', step);
  }
  assert.equal((raw.prepare('SELECT state FROM wallet_withdrawals WHERE id = ?').get(wdId) as { state: string }).state, 'requested');
});

test('control: a full-scope admin and the owner still decide deposits and withdrawals', async () => {
  const raw = world();
  const full = stubApp(asD1(raw), FULL, mount);
  assert.equal((await post(full, '/api/wallet/admin/deposits/dep1/observe', { observedAmountCents: 50000 })).status, 200);
  assert.equal((await post(full, '/api/wallet/admin/deposits/dep1/approve', {})).status, 200);
  assert.equal(status(raw, 'dep1'), 'approved');

  await requestWithdrawal(asD1(raw), {
    userId: 'u1', amountCents: 20000, eventKey: 'wd-key-0002', destination: { kind: 'manual_transfer', account: '0770-000-0000', holder: 'One' },
  } as never);
  const wdId = String((raw.prepare('SELECT id FROM wallet_withdrawals LIMIT 1').get() as { id: string }).id);
  const owner = stubApp(asD1(raw), OWNER, mount);
  const res = await post(owner, `/api/wallet/admin/withdrawals/${wdId}/approve`, {});
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
});
