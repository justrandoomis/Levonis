// Offline by design. Input files and reports can contain private competitor and margin data.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const benchmark = new URL('./iraq-queries.csv', import.meta.url);
const fields = {
  observations:
    'id,engine,surface,at,location,country,language,device,web,valid,organicRank,ordered,sellers,mentions,citations,priceIQD,priceCorrect,stockCorrect,useful,competitor,evidence,gap,next',
  console: 'id,at,country,url,impressions,clicks,position',
  funnel: 'id,at,channel,discoveries,correctVariant,baskets,completed',
  competition:
    'seller,url,sku,at,verified,stock,evidence,condition,bundle,warranty,governorate,mode,currency,price,fees,shipping,floor',
};

export function parse(text) {
  const rows = [];
  let field = '',
    row = [],
    quoted = false;
  const csv = text.replace(/^\uFEFF/, '') + '\n';
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field);
      field = '';
      if (c === '\n') {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (c !== '\r') field += c;
  }
  if (quoted || !rows.length) throw Error('Malformed CSV');
  const header = rows.shift();
  if (new Set(header).size !== header.length) throw Error('Duplicate column');
  return rows.map((r) => {
    if (r.length !== header.length) throw Error('CSV column mismatch');
    return Object.fromEntries(header.map((k, i) => [k, r[i].trim()]));
  });
}
const load = (f) => parse(readFileSync(f, 'utf8'));
const number = (s) => (s !== '' && s != null && Number.isFinite(Number(s)) && Number(s) >= 0 ? Number(s) : null);
const ratio = (n, d) => (d ? n / d : null);
const list = (s) =>
  (s || '')
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean);
const store = (s) => /^(levonis|ليفونيس|levonis-iq\.com)$/i.test(s || '');
const cited = (s) => {
  try {
    return ['levonis-iq.com', 'www.levonis-iq.com'].includes(new URL(s).hostname);
  } catch {
    return false;
  }
};
function groups(rows, by) {
  const m = new Map();
  for (const r of rows) {
    const k = by(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return [...m];
}
export function observations(rows, queries = load(benchmark)) {
  const byId = new Map(queries.map((q) => [q.id, q]));
  const scores = [],
    losses = [],
    unavailable = [];
  const prepared = rows.map((r) => ({ ...r, query: byId.get(r.id) }));
  const valid = prepared.filter((r) => {
    const ok =
      r.valid === '1' &&
      r.web === '1' &&
      r.country === 'IQ' &&
      r.query &&
      r.location &&
      r.language &&
      r.device &&
      r.engine &&
      Number.isFinite(Date.parse(r.at)) &&
      (r.surface === 'ai' || (r.surface === 'organic' && (/^[1-9]\d*$/.test(r.organicRank) || r.organicRank === 'absent')));
    if (!ok) unavailable.push({ id: r.id, engine: r.engine, at: r.at });
    return ok;
  });
  for (const [key, rs] of groups(valid, (r) => [r.engine, r.surface, r.query.family, r.query.scorecard].join('/'))) {
    const n = rs.length,
      ai = rs[0].surface === 'ai',
      q = rs[0].query;
    const shopping = ai && q.scorecard !== 'advice';
    const first = (r) => (ai ? r.ordered === '1' && store(list(r.sellers)[0]) : r.organicRank === '1');
    const count = (pred) => rs.filter(pred).length;
    const correctness = (k) => ({ correct: count((r) => r[k] === '1'), known: count((r) => ['0', '1'].includes(r[k])) });
    const distinct = new Set(rs.map((r) => r.id)).size;
    scores.push({
      key,
      n,
      distinct,
      repeats: n - distinct,
      coverage: ratio(distinct, queries.filter((x) => x.family === q.family && x.scorecard === q.scorecard).length),
      organicFirst: ai ? null : count(first) / n,
      topThree: ai ? null : count((r) => Number(r.organicRank) <= 3) / n,
      recommendationFirst: shopping ? count(first) / n : null,
      mentions: count((r) => r.mentions === '1'),
      cited: count((r) => list(r.citations).some(cited)),
      firstCitation: count((r) => cited(list(r.citations)[0])),
      price: correctness('priceCorrect'),
      stock: correctness('stockCorrect'),
      useful: correctness('useful'),
    });
    for (const r of rs)
      if (ai && !shopping ? r.useful !== '1' : !first(r))
        losses.push({
          key,
          id: r.id,
          query: r.query.query,
          path: r.query.path,
          competitor: r.competitor || null,
          evidence: r.evidence || null,
          gap: r.gap || null,
          next: r.next || null,
        });
  }
  const engines = [
    'Google/organic',
    'Bing/organic',
    'Google/ai',
    'ChatGPT/ai',
    'Bing/ai',
    'Gemini/ai',
    'Copilot/ai',
    'Claude/ai',
    'Perplexity/ai',
  ];
  return { scores, losses, unavailable, unobserved: engines.filter((k) => !scores.some((s) => s.key.startsWith(k + '/'))) };
}
export function searchConsole(rows, queries = load(benchmark)) {
  const index = new Map(queries.map((q) => [q.id, q.scorecard]));
  return groups(
    rows.filter((r) => r.country === 'IQ'),
    (r) => (index.get(r.id) || 'new') + ' ' + r.url
  ).map(([key, group]) => {
    if (group.some((r) => ['clicks', 'impressions', 'position'].some((k) => number(r[k]) === null)))
      throw Error('Unknown Search Console values');
    const impressions = group.reduce((n, r) => n + Number(r.impressions), 0);
    const clicks = group.reduce((n, r) => n + Number(r.clicks), 0);
    return {
      key,
      impressions,
      clicks,
      ctr: ratio(clicks, impressions),
      averagePosition: ratio(
        group.reduce((n, r) => n + r.position * r.impressions, 0),
        impressions
      ),
    };
  });
}
// Fixed output schema for nested reports. Quoting alone does not neutralize spreadsheet formulas.
export function exportCsv(report) {
  function field(value) {
    let text = String(value ?? '');
    if (typeof value === 'string' && /^\s*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  }
  const output = ['period,section,row,metric,value'];
  function append(period, section, index, value, prefix = '') {
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) append(period, section, index, child, prefix ? prefix + '.' + key : key);
    } else output.push([period, section, index, prefix || 'value', value].map(field).join(','));
  }
  const periods = Object.hasOwn(report, '0') && !Array.isArray(report) ? Object.entries(report) : [['all', report]];
  for (const [period, part] of periods) {
    for (const [section, rows] of Object.entries(Array.isArray(part) ? { results: part } : part)) {
      rows.forEach((row, i) => append(period, section, i + 1, row));
    }
  }
  return output.join('\r\n');
}
const verifiedTerm = (s) => !!s && !/^(unknown|unverified|n\/a|غير معروف|\?)$/i.test(s);
export function competitors(rows, now = Date.now()) {
  const rejected = [];
  const accepted = rows.filter((r) => {
    const age = now - Date.parse(r.at);
    const eligible =
      r.verified === '1' &&
      r.stock === 'in_stock' &&
      r.mode === 'direct_sale' &&
      r.currency === 'IQD' &&
      age >= 0 &&
      age < 86400000 &&
      /^https?:\/\/[^/]+\/.+/.test(r.url) &&
      [r.evidence, r.sku, r.seller, r.condition, r.warranty, r.bundle, r.governorate].every(verifiedTerm) &&
      number(r.price) > 0 &&
      number(r.fees) !== null;
    if (!eligible) rejected.push({ seller: r.seller, url: r.url, reason: 'Check evidence, age, exact terms and direct stock' });
    return eligible;
  });
  const comparisons = [];
  for (const [key, items] of groups(accepted, (r) =>
    JSON.stringify([r.sku, r.condition, r.bundle, r.warranty, r.governorate, r.mode])
  )) {
    const unique = groups(items, (r) => r.seller.toLowerCase())
      .map(([seller, offers]) => {
        if (new Set(offers.map((o) => [o.price, o.fees, o.shipping].join('/'))).size > 1) {
          rejected.push({ seller, reason: 'conflicting offers' });
          return null;
        }
        return offers[0];
      })
      .filter(Boolean);
    const ours = unique.find((x) => store(x.seller));
    if (!ours) continue;
    for (const r of unique.filter((x) => !store(x.seller))) {
      const gap = Number(ours.price) - Number(r.price);
      const known = number(ours.shipping) !== null && number(r.shipping) !== null;
      const deliveredGap = known ? gap + Number(ours.fees) - Number(r.fees) + Number(ours.shipping) - Number(r.shipping) : null;
      const floor = number(ours.floor);
      comparisons.push({
        key,
        seller: r.seller,
        url: r.url,
        itemGap: gap,
        deliveredGap,
        expires: new Date(Math.min(Date.parse(r.at), Date.parse(ours.at)) + 86400000).toISOString(),
        reviewPrice: floor > 0 && deliveredGap > 0 ? Math.max(floor, Number(ours.price) - deliveredGap) : null,
      });
    }
  }
  return { comparisons, rejected };
}

export function funnel(rows, queries = load(benchmark)) {
  const index = new Map(queries.map((q) => [q.id, q.family]));
  return groups(rows, (r) => [index.get(r.id) || 'new', r.channel].join('/')).map(([key, group]) => {
    const out = { key };
    for (const k of ['discoveries', 'correctVariant', 'baskets', 'completed'])
      out[k] = group.some((r) => number(r[k]) === null) ? null : group.reduce((a, b) => a + Number(b[k]), 0);
    return out;
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode = 'observations', file, date, additional] = process.argv.slice(2).filter((s) => s !== '--csv');
  const output = (report) => console.log(process.argv.includes('--csv') ? exportCsv(report) : JSON.stringify(report, null, 2));
  if (!Object.hasOwn(fields, mode)) throw Error('Use observations, console, funnel or competition');
  if (!file) console.log(fields[mode]);
  else {
    const rows = load(file);
    const queries = load(benchmark);
    if (additional)
      for (const q of load(additional)) {
        if (queries.some((x) => x.id === q.id || x.query === q.query)) throw Error('Keep the baseline fixed');
        queries.push({ ...q, scorecard: 'new' });
      }
    if (mode === 'competition') output(competitors(rows));
    else {
      const report = { observations, console: searchConsole, funnel }[mode];
      const start = date ? Date.parse(date + 'T00:00:00+03:00') : null;
      if (date && !Number.isFinite(start)) throw Error('Use YYYY-MM-DD in Baghdad');
      const result =
        start === null
          ? report(rows, queries)
          : Object.fromEntries(
              [0, 7, 28, 90].map((day) => [
                day,
                report(
                  rows.filter((r) => Math.floor((Date.parse(r.at) - start) / 86400000) === day),
                  queries
                ),
              ])
            );
      output(result);
    }
  }
}
