/**
 * THE OWNER'S VALUATION RECORD of one request (spec §6.13; GET /requests/:id/valuation, cost_read):
 * each computation (at submit, at intake, an override, the cut-over) with its offer, ceiling, store
 * cap and expected margin, and per part today's public price, what was actually paid, the base,
 * the condition, the expected resale, the costs, the margin, the store cap and the highest offer
 * allowed; then the stock the device became — its lot, its cost and the hidden used draft.
 *
 * Its own lazy chunk, mounted for the verified owner only; the server refuses everyone else with
 * COST_ACCESS_DENIED (the same body for a real and an invented id). Nothing here is cached. Each
 * computation is a closed <details> but the newest: the desk reads the latest first.
 */
import React, { useEffect, useState } from 'react';
import { ExternalLink, Lock } from 'lucide-react';
import { api } from '../../lib/api';
import { KeyValueList } from '../adminKit';
import { dateText } from '../tradeIn/model';
import { useA } from './useA';
import type { AdminKey } from './copy';

interface ComponentLine {
  role: string;
  family: string;
  now_iqd?: number;
  paid_iqd?: number;
  base_iqd?: number;
  q_bp?: number;
  cond_iqd?: number;
  resale_iqd?: number;
  costs_iqd?: number;
  margin_iqd?: number;
  store_cap_iqd?: number;
  max_offer_iqd?: number;
  offer_iqd?: number;
}
interface Valuation {
  phase: string;
  offer: number | null;
  ceiling: number | null;
  store_cap: number | null;
  expected_margin: number | null;
  components: ComponentLine[];
  created_at: string;
}
interface Answer {
  valuations: Valuation[];
  stock: { lot_id: string; draft_product_id: string; cost_basis_iqd: number; order_id: string; booked_at: string } | null;
}

const PHASES = new Set(['submit', 'intake', 'override', 'cutover']);

export default function OwnerValuationPanel({ requestId }: { requestId: string }) {
  const { a, money, lang, fail } = useA();
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    api
      .get<Answer>(`/api/admin/trade-in/requests/${encodeURIComponent(requestId)}/valuation`)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(fail(e, 'loadError')));
    return () => {
      alive = false;
    };
  }, [requestId, fail]);

  const rows: Array<[AdminKey, keyof ComponentLine, 'money' | 'pct']> = [
    ['owner.todayPrice', 'now_iqd', 'money'],
    ['owner.paid', 'paid_iqd', 'money'],
    ['owner.base', 'base_iqd', 'money'],
    ['owner.quality', 'q_bp', 'pct'],
    ['owner.cond', 'cond_iqd', 'money'],
    ['owner.resale', 'resale_iqd', 'money'],
    ['owner.costs', 'costs_iqd', 'money'],
    ['owner.margin', 'margin_iqd', 'money'],
    ['owner.storeCap', 'store_cap_iqd', 'money'],
    ['owner.maxOffer', 'max_offer_iqd', 'money'],
    ['owner.offer', 'offer_iqd', 'money'],
  ];
  const num = (n: number | null | undefined) => (
    <bdi dir="ltr" className="adm-num">
      {money(n)}
    </bdi>
  );

  return (
    <section className="adm-ti-owner" data-owner-valuation aria-labelledby="ti-owner-title">
      <h4 id="ti-owner-title" className="adm-row adm-ti-tight">
        <Lock aria-hidden="true" className="adm-ti-ico" />
        {a('owner.title')}
      </h4>
      {error ? (
        <p className="adm-ti-err" role="alert">
          {error}
        </p>
      ) : null}
      {!data && !error ? <p className="adm-muted adm-small">{a('loading')}</p> : null}
      {data && data.valuations.length === 0 ? <p className="adm-muted adm-small">{a('owner.none')}</p> : null}
      {data?.valuations.map((v, i) => (
        <details key={`${v.phase}-${v.created_at}-${i}`} className="adm-ti-val" data-valuation={v.phase} open={i === 0}>
          <summary>
            <span className="adm-grow">{PHASES.has(v.phase) ? a(`phase.${v.phase}` as AdminKey) : a('phase.other')}</span>
            <span className="adm-muted adm-small">{dateText(v.created_at, lang)}</span>
          </summary>
          <KeyValueList
            items={[
              { id: 'offer', label: a('owner.offer'), value: num(v.offer) },
              { id: 'ceiling', label: a('owner.ceiling'), value: num(v.ceiling) },
              { id: 'cap', label: a('owner.storeCap'), value: num(v.store_cap) },
              { id: 'margin', label: a('owner.expectedMargin'), value: num(v.expected_margin) },
            ]}
          />
          {Array.isArray(v.components) && v.components.length ? (
            <div className="adm-ti-tablewrap">
              <table className="adm-ti-table adm-ti-numtable">
                <thead>
                  <tr>
                    <th scope="col">
                      <span className="sr-only">{a('col.field')}</span>
                    </th>
                    {v.components.map((c) => (
                      <th key={c.role} scope="col">
                        {a(c.role === 'ams' ? 'part.ams' : 'part.device')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([label, key, kind]) => (
                    <tr key={key}>
                      <th scope="row">{a(label)}</th>
                      {v.components.map((c) => {
                        const n = c[key] as number | undefined;
                        return (
                          <td key={c.role} className="adm-num" dir="ltr">
                            {n === undefined ? '—' : kind === 'pct' ? `${(n / 100).toFixed(1)}%` : money(n)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </details>
      ))}
      {data?.stock ? (
        <div data-owner-stock>
          <KeyValueList
            items={[
              { id: 'cost', label: a('owner.stockCost'), value: num(data.stock.cost_basis_iqd) },
              { id: 'lot', label: a('owner.lot'), value: <bdi className="adm-ti-mono">{data.stock.lot_id}</bdi>, ltr: true },
              {
                id: 'draft',
                label: a('owner.draft'),
                value: (
                  <a className="adm-ti-link" href={`/admin?tab=products&edit=${encodeURIComponent(data.stock.draft_product_id)}`} data-owner-draft>
                    {a('owner.openDraft')} <ExternalLink aria-hidden="true" />
                  </a>
                ),
              },
            ]}
          />
        </div>
      ) : null}
    </section>
  );
}
