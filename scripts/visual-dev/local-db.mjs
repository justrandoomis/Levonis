import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { writeV2 } from '../../tests/fixtures/pricingV2.ts';

export const localPort = Number(process.env.VISUAL_LOCAL_PORT ?? 8787);
if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65533) throw new Error('Invalid preview port');
export const persist = resolve(localPort === 8787 ? '.wrangler/visual-local' : '.wrangler/visual-local-' + localPort);
export const config = resolve('scripts/visual-dev/local.jsonc');

async function migrate(db, split) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`).run();
  const done = new Set((await db.prepare('SELECT name FROM d1_migrations').all()).results.map(r => r.name));
  const files = readdirSync('migrations').filter(f => f.endsWith('.sql') && !done.has(f)).sort();
  console.log('Applying', files.length, 'migrations to isolated local D1');
  for (const name of files) {
    try {
      const queries = split(readFileSync('migrations/' + name, 'utf8'));
      await db.batch([
        ...queries.map(sql => db.prepare(sql)),
        db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
      ]);
    } catch (error) {
      throw new Error(name + ' ' + error.message);
    }
  }
}

export function sample(i) {
  const url = readFileSync('visual-engine/sample.txt', 'utf8').split(/\r?\n/)[i].split(' ')[0];
  const body = readFileSync('visual-engine/.measurements/sample/' + String(i).padStart(2,'0') + '.webp');
  const digest = createHash('sha256').update(body).digest('hex');
  if (!url.endsWith('/' + digest + '.webp')) throw new Error('Fixture hash mismatch');
  return { key: url.slice(7), url, body };
}

async function seed({ DB: db, R2_PUBLIC: photos }) {
  const products = [
    ['local-a1', 'Bambu Lab A1', 8, '320'],
    ['local-combo', 'Bambu Lab A1 Combo Starter Kit', 9, '480'],
    ['local-pla', 'Bambu Lab PLA Matte Spool', 22, '20'],
    ['local-plus', 'eSUN PLA+ Spool', 19, '18'],
    ['local-petg', 'Bambu Lab PETG Basic Refill', 20, '23'],
  ];
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO brands (id,slug,name_en,name_ar) VALUES ('local-brand','local-brand','Bambu Lab','بامبو لاب')"),
    db.prepare("INSERT OR IGNORE INTO brands (id,slug,name_en,name_ar) VALUES ('local-esun','local-esun','eSUN','إيسن')"),
    db.prepare("DELETE FROM admin_settings WHERE key='catalogHideIncomplete'"),
    db.prepare(`UPDATE fx_rate_pairs SET effective_rate='1500',effective_version=effective_version+1,effective_source='review_approved',
        effective_applied_at=?1,last_known_good_rate='1500',last_known_good_at=?1,drift_anchor_rate='1500',
        drift_anchor_at=?1,market_rate='1500',status='OK',fetch_status='OK'
      WHERE pair='USD_IQD' AND effective_rate IS NULL`).bind(new Date().toISOString()),
    db.prepare(`UPDATE pricing_fx_rates SET rate_iqd='1500',usd_iqd_rate='1500',
      usd_version=(SELECT effective_version FROM fx_rate_pairs WHERE pair='USD_IQD'),version=version+1
      WHERE currency='USD' AND rate_iqd IS NULL`),
  ]);
  for (const [id, name, i, usd] of products) {
    const { body, url, key } = sample(i);
    const filament = id === 'local-pla' || id === 'local-plus' || id === 'local-petg';
    const specs = id === 'local-plus' ? {material_type:'PLA+',finish:'Gloss'}
      : id === 'local-petg' ? {material_type:'PETG',finish:'Basic'} : {material_type:'PLA',finish:'Matte'};
    await photos.put(key, new Uint8Array(body), { httpMetadata: { contentType: 'image/webp' } });
    const media = [{ id: 'image-'+id, url, key, primary: true }];
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO products
        (id,slug,name,name_ar,name_ku,brand_id,price_iqd,stock,sale_types,images,template_family,spec_fields,inventory_mode)
        VALUES(?,?,?,?,?,?,?,?,'["direct_sale"]',?,?,?,?)`).bind(
        id,id,name,name,name,id === 'local-plus' ? 'local-esun' : 'local-brand',Number(usd)*1500,filament ? 0 : 5,JSON.stringify(media),
        filament ? 'materials' : 'printers',filament ? JSON.stringify(specs) : '{}',
        filament ? 'VARIANT_COMBINATION' : 'BASE'),
      db.prepare(`INSERT OR IGNORE INTO product_images (id,product_id,url,r2_key,is_primary,content_type,bytes)
        VALUES (?,?,?,?,1,'image/webp',?)`).bind('image-'+id,id,url,key,body.length),
    ]);
    if (id === 'local-pla') await db.batch([
      db.prepare(`INSERT OR IGNORE INTO product_colors(id,product_id,name_en,hex,active)
        VALUES ('local-red','local-pla','Red (10200)','#FF0000',1)`),
      db.prepare(`INSERT OR IGNORE INTO product_variants(id,product_id,combo_key,sku,active,stock)
        VALUES ('v-red','local-pla','c:local-red','036000291452',1,5)`),
    ]);
    // Synthetic colours and availability for local pagination, filter and deep-link tests.
    if (filament) {
      const palette = id === 'local-plus' ? [['Vermilion','FA4621'],['Ink','102035'],['White','FFFDF3'],['Sage','87AD91'],['Coral','FE8488']]
        : id === 'local-petg' ? [['Sand','C2AD93'],['Rose','D1667C'],['Azure','178CDC'],['Mint','88E0BC'],['Orange','F86D17']]
        : [['Ruby','CC293C'],['Olive','748152'],['Cream','F5E7C7'],['Graphite','424247'],['Honey','E5B735'],['Violet','744AAA'],['Blue','1062E3'],['Terracotta','B95740']];
      await db.batch(palette.flatMap(([name, hex], index) => {
        const key = id + '-' + hex;
        return [
          db.prepare(`INSERT OR IGNORE INTO product_colors(id,product_id,name_en,hex,active)
            VALUES (?,?,?,?,1)`).bind(key,id,name,'#'+hex),
          db.prepare(`INSERT OR IGNORE INTO product_variants(id,product_id,combo_key,sku,active,stock)
            VALUES (?,?,?,?,1,?)`).bind('v-'+key,id,'c:'+key,'TEST-'+key,index === 2 ? 0 : 4),
        ];
      }));
    }
    if (!(await db.prepare('SELECT 1 FROM pricing_v2_sku_results WHERE product_id=?').bind(id).first())) {
      await writeV2(db, id, { method: 'usd', points: [{scope:'product', scope_id:'', kind:'fixed', usd}] });
    }
  }
}

export async function usingLocalStore(work) {
  const { getPlatformProxy, unstable_splitSqlQuery } = await import('wrangler');
  const proxy = await getPlatformProxy({
    configPath: config, envFiles: [], remoteBindings: false, persist: { path: resolve(persist, 'v3') },
  });
  try {
    await migrate(proxy.env.DB, unstable_splitSqlQuery);
    await seed(proxy.env);
    await work(proxy.env);
  } finally {
    await proxy.dispose();
  }
}
