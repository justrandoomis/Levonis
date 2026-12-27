import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const migrations = new URL('../migrations/', import.meta.url);
const change = '0272_warehouse_sales.sql';
const read = (name: string) => readFileSync(new URL(name, migrations), 'utf8');

test('0272 preserves existing orders, serials and BNPL rules, and admits only counter guests', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(migrations).filter(f => f.endsWith('.sql') && f < change).sort()) db.exec(read(file));

  const addOrder = (id: string, user: string | null, origin: string, key: string, payment = 'cash') =>
    db.prepare(`INSERT INTO orders (id,user_id,origin,client_idempotency_key,status,address_snapshot,
        delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,
        total_iqd,due_on_delivery_iqd,delivered_at)
      VALUES (?,?,?,?,'delivered','{}','pickup','{}',?,840000,1500,840000,0,'2026-01-01T00:00:00.000Z')`)
      .run(id, user, origin, key, payment);
  const addItem = (id: string, orderId: string) =>
    db.prepare(`INSERT INTO order_items (id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd)
      VALUES (?,?,'p1','Printer',1,840000,840000)`).run(id, orderId);
  const addUnit = (id: string, orderId: string, itemId: string, owner: string | null) =>
    db.prepare(`INSERT INTO order_item_units (id,order_id,order_item_id,product_id,owner_user_id,
        unit_index,delivered_at,warranty_base_months,warranty_start_at,warranty_end_at)
      VALUES (?,?,?,'p1',?,1,'2026-01-01',12,'2026-01-01','2027-01-01')`).run(id, orderId, itemId, owner);

  db.exec(`INSERT INTO users (id,name,email,password_hash,role) VALUES
    ('buyer','Buyer','buyer@example.com','h','customer'), ('holder','Holder','holder@example.com','h','customer'),
    ('boss','Boss','boss@example.com','h','admin');
    INSERT INTO products (id,slug,name,price_iqd) VALUES ('p1','printer','Printer',840000)`);
  addOrder('o1', 'buyer', 'store', 'key1');
  addOrder('o2', 'holder', 'store', 'key1', 'bnpl');
  addItem('i1', 'o1');
  addItem('i2', 'o2');
  addUnit('u1', 'o1', 'i1', 'buyer');
  db.exec(`INSERT INTO device_serials (serial_norm,serial_raw,unit_id,assigned_by) VALUES ('SN123456','SN-123456','u1','boss');
    INSERT INTO device_registrations (unit_id,user_id) VALUES ('u1','holder')`);

  const tables = ['users','orders','order_items','order_item_units','device_serials','device_registrations'];
  const snapshot = () => tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const relations = () => tables.map(table => db.prepare(`SELECT "table","from","to",on_update,on_delete
    FROM pragma_foreign_key_list(?) ORDER BY "from"`).all(table));
  const indexes = () => db.prepare(`SELECT name,sql FROM sqlite_master WHERE type='index'
    AND tbl_name IN ('orders','order_item_units') ORDER BY name`).all()
    .map(r => [r.name, String(r.sql).replace(/\s+/g, ' ')]);
  const charge = () => db.prepare("SELECT sql FROM sqlite_master WHERE name='trg_bnpl_charge_guard'").get();
  const rows = snapshot(), foreignKeys = relations(), keys = indexes(), trigger = charge();
  assert.ok(trigger);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  db.exec('BEGIN');
  db.exec(read(change));
  db.exec('COMMIT');
  assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
  assert.deepEqual(snapshot(), rows);
  assert.deepEqual(relations(), foreignKeys);
  assert.deepEqual(indexes(), keys);
  // Wrangler requires spaces around CASE and END, unlike the original 0066.
  assert.equal(charge()?.sql, String(trigger.sql).replace('SUM(CASE', 'SUM( CASE').replace('ELSE l.amount_iqd END)', 'ELSE l.amount_iqd END )'));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.throws(() => addOrder('dup', 'buyer', 'store', 'key1'), /UNIQUE/);
  assert.throws(() => addOrder('bad', 'unknown', 'store', 'key2'), /FOREIGN KEY/);
  const attemptCharge = (user: string) => db.prepare(`INSERT INTO bnpl_ledger
    (id,user_id,order_id,kind,amount_iqd,idempotency_key) VALUES ('credit',?,'o2','charge',840000,'credit-1')`).run(user);
  assert.throws(() => attemptCharge('buyer'), /BNPL_ORDER_INVALID/);
  assert.throws(() => attemptCharge('holder'), /BNPL_PRO_REQUIRED/);

  assert.throws(() => addOrder('guest', null, 'store', 'k'), /INVALID_GUEST_ORDER/);
  assert.throws(() => addOrder('guest', 'buyer', 'pos', 'k'), /INVALID_GUEST_ORDER/);
  assert.throws(() => addOrder('guest', null, 'pos', 'k', 'bnpl'), /INVALID_GUEST_ORDER/);
  assert.throws(() => db.exec("UPDATE orders SET origin='pos',user_id=NULL WHERE id='o1'"), /INVALID_GUEST_ORDER/);
  assert.throws(() => addUnit('u2', 'o2', 'i2', null), /INVALID_GUEST_UNIT/);
  assert.throws(() => db.exec("UPDATE order_item_units SET owner_user_id=NULL WHERE id='u1'"), /INVALID_GUEST_UNIT/);
  addOrder('guest', null, 'pos', 'k');
  addItem('ig', 'guest');
  addUnit('ug', 'guest', 'ig', null);
  assert.throws(() => db.exec("UPDATE orders SET user_id='buyer' WHERE id='guest'"), /INVALID_GUEST_ORDER/);
  db.exec(`INSERT INTO warehouse_sales (order_id,actor_id,request_key,request_digest,created_at)
    VALUES ('guest','boss','request','digest','2026-01-01')`);
  addOrder('guest2', null, 'pos', 'k2');
  assert.throws(() => db.exec(`INSERT INTO warehouse_sales (order_id,actor_id,request_key,request_digest,created_at)
    VALUES ('guest2','boss','request','digest','2026-01-01')`), /UNIQUE/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
