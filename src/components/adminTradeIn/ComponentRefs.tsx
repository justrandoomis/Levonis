/**
 * «أسعار مرجعية للأجزاء» — THE OWNER'S COMPONENT REFERENCES (spec §4.3 rules 2–4, §6.13): for a
 * model whose printer-only or AMS-only part has no price of its own today, a LISTED product that
 * stands for it (its V2 price is read) or a dollar figure (converted at the approved rate). Private:
 * read with the costs (GET /component-refs, cost_read), written by the owner.
 *
 * Redesign 2026-12-14: the model and the reference are PICKED from the catalogue by name (the
 * shared ProductPicker, searched on the server), never typed as ids; the option id stays a typed
 * field for the rare per-option reference. A removal asks first.
 */
import React, { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { Button, IconButton } from '../ui/Button';
import { toast } from '../ui/Toast';
import { ConfirmAction, FormRow, Panel } from '../adminKit';
import ProductPicker from '../adminProducts/form/ProductPicker';
import { useA } from './useA';

interface Ref {
  product_id: string;
  option_value_id: string;
  role: 'device' | 'ams';
  ref_product_id: string | null;
  ref_price_usd: string | null;
  product_name: string | null;
  ref_product_name: string | null;
  updated_at: string;
}

const EMPTY = { product_id: '', option_value_id: '', role: 'ams' as 'device' | 'ams', ref_product_id: '', ref_price_usd: '' };

export default function ComponentRefs() {
  const { a, fail } = useA();
  const [refs, setRefs] = useState<Ref[] | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ refs: Ref[] }>('/api/admin/trade-in/component-refs')
      .then((d) => setRefs(d.refs))
      .catch((e) => setError(fail(e, 'loadError')));
  }, [fail]);

  /** A DELETE with a body: the api helper sends none, so the one place that needs it uses fetch. */
  const send = async (method: 'PUT' | 'DELETE', body: Record<string, unknown>) => {
    const res = await fetch('/api/admin/trade-in/component-refs', {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = (await res.json().catch(() => ({}))) as { refs?: Ref[]; code?: string; error?: string };
    if (!res.ok) throw Object.assign(new Error(d.error || 'failed'), { code: d.code, status: res.status });
    setRefs(d.refs ?? []);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await send('PUT', {
        product_id: form.product_id,
        option_value_id: form.option_value_id,
        role: form.role,
        ref_product_id: form.ref_product_id || null,
        ref_price_usd: form.ref_price_usd || null,
      });
      setForm((f) => ({ ...f, ref_product_id: '', ref_price_usd: '' }));
      toast.success(a('refs.saved'));
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  const roleWord = (r: 'device' | 'ams') => a(r === 'ams' ? 'refs.role.ams' : 'refs.role.device');

  return (
    <Panel title={a('refs')} subtitle={a('refs.hint')} as="h2">
      <div className="adm-stack" data-component-refs>
        {refs === null && !error ? <p className="adm-muted">{a('loading')}</p> : null}
        {refs && refs.length === 0 ? <p className="adm-muted">{a('refs.empty')}</p> : null}
        {refs && refs.length ? (
          <ul className="adm-ti-refs">
            {refs.map((r) => (
              <li key={`${r.product_id}|${r.option_value_id}|${r.role}`}>
                <span className="adm-grow">
                  <span className="adm-ti-name adm-trunc">{r.product_name ?? r.product_id}</span>
                  <span className="adm-ti-sub">
                    {roleWord(r.role)}
                    {r.option_value_id ? (
                      <>
                        {' · '}
                        <bdi dir="ltr">{r.option_value_id}</bdi>
                      </>
                    ) : null}
                    {' · '}
                    {a('refs.standsFor')} {r.ref_product_name ?? r.ref_product_id ?? ''}
                    {r.ref_price_usd ? (
                      <bdi dir="ltr" className="adm-num">
                        {' '}${r.ref_price_usd}
                      </bdi>
                    ) : null}
                  </span>
                </span>
                <ConfirmAction
                  title={a('refs.removeQ', { name: r.product_name ?? r.product_id })}
                  consequence={a('refs.removeWhy')}
                  confirmLabel={a('remove')}
                  destructive
                  errorText={(e) => fail(e)}
                  onConfirm={async () => {
                    await send('DELETE', { product_id: r.product_id, option_value_id: r.option_value_id, role: r.role });
                    toast.success(a('refs.removed'));
                  }}
                >
                  {(open) => <IconButton variant="ghost" label={a('remove')} icon={<Trash2 aria-hidden="true" />} onClick={open} />}
                </ConfirmAction>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="adm-ti-form">
          <p className="adm-ti-label">{a('refs.new')}</p>
          <FormRow label={a('refs.product')}>
            <ProductPicker value={form.product_id} onChange={(id) => setForm({ ...form, product_id: id })} excludeComposition ariaLabel={a('refs.product')} placeholder={a('refs.pick')} />
          </FormRow>
          <FormRow label={a('refs.role')}>
            <div className="adm-chips">
              {(['ams', 'device'] as const).map((r) => (
                <button key={r} type="button" className="adm-chip" aria-pressed={form.role === r} onClick={() => setForm({ ...form, role: r })}>
                  {roleWord(r)}
                </button>
              ))}
            </div>
          </FormRow>
          <FormRow label={a('refs.option')} htmlFor="ti-ref-option" hint={a('refs.optionHint')}>
            <input id="ti-ref-option" className="lv-input" dir="ltr" value={form.option_value_id} onChange={(e) => setForm({ ...form, option_value_id: e.target.value.trim() })} />
          </FormRow>
          <FormRow label={a('refs.refProduct')}>
            <ProductPicker value={form.ref_product_id} onChange={(id) => setForm({ ...form, ref_product_id: id })} excludeComposition ariaLabel={a('refs.refProduct')} placeholder={a('refs.pick')} />
          </FormRow>
          <FormRow label={a('refs.usd')} htmlFor="ti-ref-usd" hint={a('refs.usdHint')}>
            <input
              id="ti-ref-usd"
              className="lv-input adm-num adm-ti-short"
              dir="ltr"
              inputMode="decimal"
              value={form.ref_price_usd}
              onChange={(e) => setForm({ ...form, ref_price_usd: e.target.value.replace(/[^0-9.]/g, '') })}
            />
          </FormRow>
          {error ? (
            <p className="adm-ti-err" role="alert">
              {error}
            </p>
          ) : null}
          <div className="adm-row">
            <Button variant="primary" className="adm-primary" loading={busy} disabled={busy || !form.product_id || (!form.ref_product_id && !form.ref_price_usd)} onClick={save} data-refs-save>
              {a('refs.add')}
            </Button>
          </div>
        </div>
      </div>
    </Panel>
  );
}
