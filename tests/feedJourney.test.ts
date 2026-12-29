import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { approveMerchants, asD1, dbThrough, freshDb, stubApp, get, put, send, post, json, pending, type StubUser } from './fixtures/app';
import { orderByFollows } from '../src/components/community/feed/localOrder';
import { communitySocialRoutes } from '../worker/routes/communitySocial';
import { FEED_SWITCH, feedBucket, pruneFeedData } from '../worker/lib/feedPolicy';
import { communityGate } from '../worker/lib/communityGate';
import { feedApi } from '../src/components/community/feed/api';
import type { PostCard } from '../src/components/community/social/api';

const url = '/api/community/feed';
const user = (id: string): StubUser => ({ id, role: 'customer', username: id, email: id+'@x.co' });
function client(raw: DatabaseSync, id: string | null = 'sara', db = asD1(raw)) {
  return stubApp(db, id ? user(id) : null, app => app.route('/api/community',communitySocialRoutes), { publishV2: false });
}
function setSwitch(raw: DatabaseSync, rankedPercent: number, enabled = true) {
  raw.prepare('INSERT OR REPLACE INTO admin_settings(key,value) VALUES(?,?)').run(FEED_SWITCH, JSON.stringify({ enabled,rankedPercent }));
}
function seed(n=36) {
  const raw = freshDb();
  raw.exec(`INSERT OR REPLACE INTO admin_settings (key,value) VALUES ('communityGate','{"open":true}')`);
  for(const id of ['sara','omar','ali','eve','dan','jay','sam','bob']) {
    raw.prepare("INSERT INTO users (id,name,email,password_hash,role,username) VALUES(?,?,?,'h','customer',?)").run(id,id,id+'@x.co',id);
  }
  const stmt=raw.prepare(`INSERT INTO community_posts(id,author_id,state,title,material,published_at)
    VALUES(?,?,'published',?,?,datetime('now','-1 hour'))`);
  for(let i=0;i<n;i++) {
    const id='p'+String(i).padStart(3,'0');
    stmt.run(id,['ali','eve','dan','jay','sam','bob'][i%6],id,i%2?'PLA':'PETG');
  }
  raw.exec("INSERT INTO community_saves(user_id,post_id) VALUES('sara','p001'),('omar','p000')");
  setSwitch(raw,100);
  return raw;
}
function ids(body: Record<string,unknown>) {
  assert.ok(Array.isArray(body.posts));
  return body.posts.map((p: { id: string }) => p.id);
}
const page = (cursor:string, limit=6) => url+'?limit='+limit+'&cursor='+encodeURIComponent(cursor);

test('private suggestions match an approved store by its follow ID without following its owner', async t => {
  const db = seed(10);
  t.after(() => db.close());
  db.exec(`INSERT INTO community_merchants (id,user_id,name,status) VALUES ('m_ali','ali','Ali 3D','active');
    INSERT INTO merchant_stores (id,merchant_id,user_id,slug,name,status) VALUES ('s_ali','m_ali','ali','ali3d','Ali 3D Store','active');
    UPDATE community_posts SET store_id='s_ali' WHERE author_id='ali';
    INSERT INTO follows(user_id,merchant_id) VALUES ('sara','m_ali');`);
  approveMerchants(db);
  const app = client(db);
  const social = await json(await get(app, '/api/community/me/social'));
  assert.deepEqual(social.following_users, []);
  assert.deepEqual(social.following_stores, ['m_ali']);
  const read = async () => (await json(await get(app, url, { 'Sec-GPC': '1' }))).posts as PostCard[];
  const order = (posts: PostCard[]) => orderByFollows(posts, new Set(social.following_users), new Set(social.following_stores));
  const result = order(await read());
  assert.equal(result.matched, true);
  assert.equal(result.rows[0].store?.id, 's_ali');
  assert.equal(result.rows[0].store?.merchantId, 'm_ali');
  assert.equal(result.rows[0].suggestion?.reason, 'following');
  db.exec("UPDATE community_merchants SET status='suspended' WHERE id='m_ali'");
  const hidden = await read();
  assert.ok(hidden.every(p => p.store === null));
  assert.equal(order(hidden).matched, false);
});

test('the release enables ranking for eligible readers and migration replay respects a rollback', () => {
  const raw = freshDb();
  const setting = () => JSON.parse(String(raw.prepare('SELECT value FROM admin_settings WHERE key=?').get(FEED_SWITCH)?.value));
  assert.deepEqual(setting(), { enabled: true, rankedPercent: 100 });
  setSwitch(raw, 0, false);
  raw.exec(readFileSync('migrations/0275_community_feed.sql','utf8'));
  assert.deepEqual(setting(), { enabled: false, rankedPercent: 0 });
  raw.close();
});

test('one gate read per request across routers, one page of IDs, marks and only listed embeds', async t => {
  const raw = seed(144);
  t.after(() => raw.close());
  raw.exec(`INSERT INTO products (id,slug,name,status,composition) VALUES
     ('filament','pla','PLA','active',''), ('kit','kit','Kit','active','bundle');
    UPDATE community_posts SET material_product_id='filament',printer_product_id='kit';
    INSERT INTO community_likes(user_id,post_id) SELECT 'sara',id FROM community_posts;
    INSERT OR IGNORE INTO community_saves(user_id,post_id) SELECT 'sara',id FROM community_posts;`);
  const db = asD1(raw);
  const prepare = db.prepare.bind(db);
  let gateReads = 0;
  const lengths: number[] = [];
  db.prepare = sql => {
    if (sql.includes('SELECT value FROM admin_settings WHERE key = ?')) gateReads++;
    const statement = prepare(sql);
    if (sql.includes('AS feed_position')) {
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => {
        lengths.push(JSON.parse(String(args[1])).length);
        return bind(...args);
      };
    }
    return statement;
  };
  const app = stubApp(db, user('sara'), a => {
    a.use('/api/community/*', communityGate());
    a.use('/api/community/*', communityGate());
    a.route('/api/community', communitySocialRoutes);
  }, { publishV2: false });
  const response = await json(await get(app, url+'?limit=12'));
  assert.equal(response.posts.length, 12);
  assert.ok(response.next_cursor.startsWith('fy1.'));
  assert.deepEqual(lengths, [13]);
  assert.equal(gateReads, 1);
  assert.deepEqual(response.posts[0].viewer, { liked:true, saved:true });
  assert.equal(response.posts[0].material.product.id, 'filament');
  assert.equal(response.posts[0].printer.product, null, 'unpriced bundle');
  raw.exec(`INSERT INTO product_completeness(product_id,complete,held,missing_json,missing_count,computed_at)
    VALUES ('filament',0,1,'[{"c":"IMAGE"}]',1,CURRENT_TIMESTAMP)`);
  const next = await json(await get(app, page(response.next_cursor, 12)));
  assert.equal(next.posts[0].material.product, null, 'catalog hold on a cached page');
  assert.deepEqual(lengths, [13, 13]);
  raw.exec("UPDATE admin_settings SET value='{}' WHERE key='communityGate'");
  assert.equal((await get(app,url)).status,503);
  assert.equal(gateReads, 3, 'a closed gate takes effect on the next request');
});

test('report uses closed 24h windows, unique saved projects, equal user weights and excludes crossovers',()=>{
  const db=seed();
  const stmt=db.prepare(`INSERT INTO community_feed_exposures
     (token,session_id,user_id,post_id,author_id,arm,version,created_at,impression_at,saved_at,load_ms)
     SELECT token,'s',reader,project,'maker',arm,'interest-v1',at,at,datetime(at,delay),latency
       FROM (SELECT ? AS token,? AS reader,? AS project,? AS arm,datetime('now',?) AS at,? AS delay,? AS latency)`);
  const day='-3 days';
  stmt.run('1','sara','p001','ranked',day,'+2 hours',80);
  stmt.run('2','sara','p001','ranked',day,'+3 hours',100);
  stmt.run('3','omar','p002','ranked',day,'+24 hours',132);
  stmt.run('4','bob','p001','control',day,'+1 hour',104);
  stmt.run('5','dan','p003','control',day,'+1 hour',101);
  stmt.run('6','dan','p003','ranked',day,'+1 hour',101);
  stmt.run('7','sara','p004','ranked','-3 hours','+1 hour',900);
  const rows=db.prepare(readFileSync('scripts/community-feed-report.sql','utf8')).all();
  assert.equal(rows.length,2);
  assert.equal(rows[1].views,3);
  assert.equal(rows[1].readers,2);
  assert.equal(rows[1].unique_saves,1);
  assert.equal(rows[1].mean_user_save_rate,0.25);
  assert.equal(rows[1].p95_load_ms,132);
  assert.equal(rows[1].excluded_crossovers,1);
  assert.equal(rows[1].difference_from_control,-0.75);
  db.close();
});

test('a pre-0275 database retains public criteria and the chronological feed',async()=>{
  const db=dbThrough('0274');
  db.exec(`INSERT OR REPLACE INTO admin_settings (key,value) VALUES ('communityGate','{"open":true}');
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('sara','sara','s@x.co','h','customer','sara');
    INSERT INTO community_posts(id,author_id,state,title,published_at) VALUES ('ok','sara','published','A',CURRENT_TIMESTAMP),
      ('draft','sara','draft','B',NULL)`);
  const body=await json(await get(client(db),url));
  assert.deepEqual(ids(body),['ok']);
  assert.equal(body.ranking,undefined);
  db.close();
});

test('Back revalidates every revision and consent. An outdated label cannot leak from a snapshot',async()=>{
  const db=seed();
  const app=client(db);
  const a=await json(await get(app,url+'?limit=3'));
  const items=a.posts.map((item:PostCard)=>[item.id,item.suggestion?.revision,item.suggestion?.token]);
  const valid=async()=> (await json(await post(app,url+'/validate',{items,version:a.ranking.version,privacy:false}))).valid;
  assert.equal(await valid(),true);
  db.prepare("UPDATE community_posts SET consent_status='declined' WHERE id=?").run(items[0][0]);
  assert.equal(await valid(),false);
  const p=await json(await get(app,page(a.next_cursor,12)));
  const changed=p.posts.find((item:{suggestion:{value?:string}})=>item.suggestion.value==='PLA');
  assert.ok(changed);
  db.prepare("UPDATE community_posts SET material='Wood' WHERE id=?").run(changed.id);
  const refreshed=await json(await get(app,page(a.next_cursor,12)));
  const card=refreshed.posts.find((item:{id:string})=>item.id===changed.id);
  assert.equal(card.suggestion.value,undefined);
  assert.equal(card.material.name,'Wood');
  db.close();
});

test('Back refreshes detail reactions in one query and rejects a different reader or a partial page', async t => {
  const raw = seed();
  const db = asD1(raw);
  const app = client(raw, 'sara', db);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; raw.close(); });
  const page = await json(await get(app, url + '?limit=6'));
  await Promise.all(pending.splice(0));
  const cached: PostCard[] = page.posts;
  const card = cached.find(p => !p.viewer?.saved)!;
  const path = '/api/community/posts/' + card.id;
  for (const action of ['/like','/save']) assert.equal((await put(app,path+action)).status,200);
  raw.prepare('UPDATE community_posts SET comment_count=4,view_count=8 WHERE id=?').run(card.id);
  const prepare = db.prepare.bind(db);
  const sql: string[] = [];
  db.prepare = stmt => { sql.push(stmt); return prepare(stmt); };
  let body: Record<string, unknown> = {};
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), url + '/validate');
    body = JSON.parse(String(init?.body));
    return post(app, String(input), body);
  };
  const restored = await feedApi.validate(cached,page.ranking);
  assert.ok(restored);
  assert.deepEqual(restored.map(p=>p.id),cached.map(p=>p.id));
  assert.equal(sql.filter(s=>s.includes('community_posts')).length,1);
  const updated = restored.find(p=>p.id===card.id)!;
  assert.deepEqual(updated.viewer,{liked:true,saved:true});
  assert.deepEqual(updated.counts,{likes:1,saves:card.counts.saves+1,comments:4,views:8});
  assert.equal(updated.suggestion,card.suggestion);
  assert.equal(card.viewer?.liked,false);
  assert.equal(JSON.stringify(body).includes('sara'),false);
  const switched = await json(await post(client(raw,'omar'),url+'/validate',body));
  assert.deepEqual(switched,{success:true,valid:false});
  const tampered = cached.map(p=>[p.id,p.suggestion?.revision,p.suggestion?.token]);
  tampered[1][2] = tampered[0][2];
  assert.deepEqual(await json(await post(app,url+'/validate',{...body,items:tampered})),{success:true,valid:false});
  const oldItems = tampered.map(item=>item.slice(0,2));
  assert.equal((await json(await post(app,url+'/validate',{...body,items:oldItems}))).valid,false);
  for (const action of ['/like','/save']) assert.equal((await send(app,'DELETE',path+action)).status,200);
  const undone = await feedApi.validate(restored,page.ranking);
  assert.deepEqual(undone?.find(p=>p.id===card.id)?.viewer,{liked:false,saved:false});
  globalThis.fetch = async () => Response.json({success:true,valid:true});
  assert.equal(await feedApi.validate(cached,page.ranking),null);
});

test('Back refreshes unmeasured discovery without requiring receipts', async t => {
  const raw = seed();
  t.after(() => raw.close());
  const app = client(raw);
  await put(app,url+'/preference',{personalized:false});
  const a = await json(await get(app,url+'?limit=2'));
  const items = a.posts.map((p:PostCard)=>[p.id,p.suggestion?.revision]);
  const back = await json(await post(app,url+'/validate',{items,version:a.ranking.version,privacy:false}));
  assert.equal(back.valid,true);
  assert.deepEqual(back.updates.map((u:{id:string})=>u.id),ids(a));
  assert.equal(raw.prepare('SELECT count(*) n FROM community_feed_exposures').get()?.n,0);
});

test('opt-out during ranking cannot recreate a personal cursor or issue measurements',async()=>{
  const db=seed();
  const racing=asD1(db);
  const prepare=racing.prepare.bind(racing);
  racing.prepare=sql=>{
    if (sql.includes('INSERT INTO community_feed_pages')) {
      db.exec("INSERT OR IGNORE INTO community_feed_preferences(user_id,personalized) VALUES('sara',0)");
    }
    return prepare(sql);
  };
  const out=await json(await get(client(db,'sara',racing),url));
  assert.equal(out.ranking.mode,'discovery');
  assert.equal(out.ranking.personalized,false);
  db.exec("DELETE FROM community_feed_preferences WHERE user_id='sara'");
  const local=await json(await get(client(db,'sara',racing),url,{'Sec-GPC':'1'}));
  assert.equal(local.ranking.localOrdering,false);
  assert.equal(db.prepare("SELECT count(*) n FROM community_feed_pages WHERE mode='personalized'").get()?.n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM community_feed_exposures").get()?.n,0);
  db.close();
});

test('privacy signals permit only local ordering and Back checks the current preference', async t => {
  const db = seed();
  t.after(() => db.close());
  const sara = client(db);
  const omar = client(db, 'omar');
  const headers = { 'Sec-GPC': '1' };
  const first = await json(await get(sara, url, headers));
  const other = await json(await get(omar, url, { DNT: '1' }));
  // Distinct saves, identical discovery order, no personal reasons or receipts.
  assert.deepEqual(ids(first), ids(other));
  for (const result of [first, other]) {
    assert.equal(result.ranking.privacy, true);
    assert.equal(result.ranking.localOrdering, true);
    assert.equal(result.ranking.personalized, false);
    assert.equal(result.ranking.mode, 'discovery');
    assert.ok(result.posts.every((p: PostCard) => p.suggestion && !p.suggestion.token
      && ['popular', 'recent', 'discover'].includes(p.suggestion.reason)));
  }
  assert.equal((await get(omar, page(first.next_cursor), headers)).status, 400);
  const next = await json(await get(sara, page(first.next_cursor), headers));
  assert.equal(next.ranking.localOrdering, true);
  assert.equal((await json(await get(client(db, null), url, headers))).ranking.localOrdering, undefined);

  const body = {
    version: first.ranking.version, privacy: true,
    items: first.posts.map((p: PostCard) => [p.id, p.suggestion?.revision]),
  };
  const valid = async (localOrdering?: boolean) =>
    (await json(await post(sara, url+'/validate', { ...body, localOrdering }, headers))).valid;
  assert.equal(await valid(), false);
  assert.equal(await valid(true), true);
  await put(sara, url+'/preference', { personalized: false }, headers);
  assert.equal(await valid(true), false);
  assert.equal(await valid(false), true);
  assert.equal((await get(sara, page(first.next_cursor), headers)).status, 400);
  assert.equal((await json(await get(sara, url, headers))).ranking.localOrdering, false);
  await put(sara, url+'/preference', { personalized: true }, headers);
  assert.equal(await valid(false), false);
  assert.equal((await json(await get(sara, url, headers))).ranking.localOrdering, true);
  setSwitch(db, 0, false);
  assert.equal((await json(await get(sara, url, headers))).ranking, undefined);
  await Promise.all(pending.splice(0));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM community_feed_exposures').get()?.n, 0);
});

test('same-age projects reflect distinct saves, stable split, private control, guest and browser opt-out',async()=>{
  const db=seed();
  const sara=client(db);
  const a=await get(sara,url);
  assert.equal(a.headers.get('cache-control'),'private, no-store');
  const first=await json(a);
  assert.equal(first.ranking.mode,'personalized');
  assert.equal(first.ranking.localOrdering,undefined);
  const other=await json(await get(client(db,'omar'),url));
  assert.equal(first.posts[0].suggestion.value,'PLA');
  assert.equal(other.posts[0].suggestion.value,'PETG');
  assert.ok(first.posts[0].suggestion.token);
  assert.ok(first.next_cursor.startsWith('fy1.'));
  for(const privacy of ['DNT','Sec-GPC']){
    const nonpersonal=await json(await get(sara,url,{[privacy]:'1'}));
    assert.equal(nonpersonal.ranking.mode,'discovery');
    assert.equal(nonpersonal.ranking.privacy,true);
    assert.equal(nonpersonal.posts[0].suggestion.token,undefined);
  }
  const guest=await get(client(db,null),url);
  const publicPage=await json(guest);
  assert.equal(publicPage.ranking.mode,'discovery');
  assert.equal(publicPage.posts[0].suggestion.token,undefined);
  const cookie=guest.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await get(client(db,null),page(publicPage.next_cursor))).status,400);
  assert.equal((await get(client(db,null),page(publicPage.next_cursor),{Cookie:cookie})).status,200);
  setSwitch(db,0);
  const control=await json(await get(sara,url));
  assert.equal(control.ranking.mode,'latest');
  assert.equal(control.ranking.degraded,undefined);
  assert.equal(control.posts[0].id,'p035');
  assert.ok(control.posts[0].suggestion.token);
  assert.equal((await get(sara,page(first.next_cursor))).status,400);
  setSwitch(db,50);
  for (const _ of [1,2]) {
    const mode=feedBucket('sara')<50?'personalized':'latest';
    assert.equal((await json(await get(sara,url))).ranking.mode,mode);
  }
  setSwitch(db,100,false);
  const off=await json(await get(sara,url));
  assert.equal(off.ranking,undefined);
  assert.equal(off.posts[0].suggestion,undefined);
  assert.deepEqual(ids(off),ids(control));
  db.close();
});

test('revalidate each page, fill holes, scope cursor, handle expiry, and read beyond the ranking window',async()=>{
  const db=seed(157);
  const app=client(db);
  const first=await json(await get(app,url+'?limit=6'));
  assert.ok(first.next_cursor);
  const nextUrl=page(first.next_cursor);
  const another=await get(client(db,'omar'),nextUrl);
  assert.equal(another.status,400);
  assert.equal((await json(another)).code,'FEED_CURSOR_EXPIRED');
  const before=await json(await get(app,nextUrl));
  assert.equal(before.posts.length,6);
  const excluded=ids(before);
  for (const [i,assignment] of ["visibility='private'","state='archived'","consent_status='declined'","admin_hidden_at=CURRENT_TIMESTAMP"].entries()) {
    db.prepare('UPDATE community_posts SET '+assignment+' WHERE id=?').run(excluded[i]);
  }
  assert.equal((await put(app,url+'/hidden/'+excluded[4])).status,200);
  assert.equal((await post(app,'/api/community/reports',{target_type:'post',target_id:excluded[5],reason:'other'})).status,201);
  const after=await json(await get(app,nextUrl));
  assert.equal(after.posts.length,6);
  assert.ok(ids(after).every(id=>!excluded.includes(id)));
  assert.equal((await put(app,'/api/community/posts/'+after.posts[0].id+'/like')).status,200);
  assert.deepEqual(ids(await json(await get(app,nextUrl))),ids(after));
  const seen=ids(first);
  let cursor=first.next_cursor;
  while(cursor && seen.length < 170){
    const current=await json(await get(app,page(cursor,13)));
    seen.push(...ids(current));
    cursor=current.next_cursor;
  }
  assert.equal(seen.length,151);
  assert.equal(new Set(seen).size,151);
  db.exec("UPDATE community_feed_pages SET created_at=datetime('now','-21 minutes')");
  assert.equal((await get(app,nextUrl)).status,400);
  await pruneFeedData(asD1(db));
  assert.equal(db.prepare('SELECT count(*) AS n FROM community_feed_pages').get()?.n,0);
  db.close();
});

test('mute and both block directions win on cached lists. Hidden and reported are individual even on rank failure',async()=>{
  const db=seed();
  const app=client(db);
  const a=await json(await get(app,url+'?limit=2'));
  db.exec(`INSERT INTO user_blocks(user_id,blocked_id) VALUES ('ali','sara'),('sara','eve');
    INSERT INTO user_mutes(user_id,muted_id) VALUES ('sara','dan')`);
  const blocked=await json(await get(app,page(a.next_cursor,30)));
  assert.ok(blocked.posts.length>0);
  assert.ok(ids(blocked).every(id=>Number(id.slice(1))%6>=3));
  await put(app,url+'/hidden/p035');
  await post(app,'/api/community/reports',{target_type:'post',target_id:'p034',reason:'other'});
  const broken=asD1(db);
  const prepare=broken.prepare.bind(broken);
  broken.prepare=sql=>{
    if(sql.includes('community_feed_exposures')) throw new Error('simulated unavailable suggestions');
    return prepare(sql);
  };
  const fallback=await json(await get(client(db,'sara',broken),url));
  assert.equal(fallback.ranking.mode,'latest');
  assert.equal(fallback.ranking.degraded,true);
  assert.ok(!fallback.posts[0].suggestion.token);
  assert.ok(ids(fallback).every(id=>!['p035','p034'].includes(id) && Number(id.slice(1))%6>=3));
  assert.equal((await send(app,'DELETE',url+'/hidden/p035')).status,200);
  assert.ok(ids(await json(await get(app,url+'?limit=30'))).includes('p035'));
  assert.ok(ids(await json(await get(client(db,'omar'),url+'?limit=30'))).includes('p034'));
  db.close();
});

test('receipt belongs to a user. One real save, no extra credit for moving it. Opt out deletes history and cursors',async()=>{
  const db=seed();
  const app=client(db);
  const {posts,next_cursor}=await json(await get(app,url));
  const {token}=posts[0].suggestion;
  const payload={events:[{token,impressionDelayMs:0,loadMs:113}]};
  const exposure=()=>db.prepare('SELECT * FROM community_feed_exposures WHERE token=?').get(token);
  await post(client(db,'omar'),url+'/events',payload);
  await Promise.all(pending.splice(0));
  assert.equal(exposure()?.impression_at,null);
  await post(app,url+'/events',payload);
  await Promise.all(pending.splice(0));
  assert.ok(exposure()?.impression_at);
  const save='/api/community/posts/'+posts[0].id+'/save';
  assert.equal((await put(app,save)).status,200);
  assert.ok(exposure()?.saved_at);
  assert.equal((await put(app,save,{collection:'art'})).status,200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM community_feed_exposures WHERE saved_at IS NOT NULL').get()?.n,1);
  assert.equal((await put(client(db,null),url+'/preference',{personalized:false})).status,401);
  assert.equal((await put(app,url+'/preference',{personalized:'false'})).status,400);
  assert.equal((await put(app,url+'/preference',{personalized:false})).status,200);
  assert.equal((await get(app,page(next_cursor))).status,400);
  assert.equal(exposure(),undefined);
  const fresh=await json(await get(app,url));
  assert.equal(fresh.ranking.mode,'discovery');
  assert.equal(fresh.ranking.personalized,false);
  assert.equal(fresh.posts[0].suggestion.token,undefined);
  await put(app,url+'/preference',{personalized:true});
  assert.equal((await json(await get(app,url))).ranking.mode,'personalized');
  db.exec("UPDATE community_feed_exposures SET created_at=datetime('now','-15 days')");
  await pruneFeedData(asD1(db));
  assert.equal(db.prepare('SELECT count(*) AS n FROM community_feed_exposures').get()?.n,0);
  db.close();
});
