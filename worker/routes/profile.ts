import { Hono } from 'hono';
import { listing } from '../lib/listing';
import { priceStatusOf, sellableNowOf } from '../lib/commercialState';
import { estimateClause, isEstimateRow, runWithEstimateClause } from '../lib/priceEstimateLabel';
import type { AppContext } from '../lib/types';
import { publicUser, localeToDb } from '../lib/types';
import { requireAuth, badRequest, conflict, notFound, str, oneOf, username, displayName } from '../lib/http';
import { assertDecent } from '../lib/decency';
import { newId, sha256Hex } from '../lib/crypto';
import { announceAfterResponse } from '../lib/adminTopicRouting';
import { allCountries } from '../lib/phone';
import { computeCompletion, shouldPromptCompletion } from '../lib/profileCompletion';
import { rateLimit } from '../lib/ratelimit';
import { isSafeMediaKey } from '../lib/mediaStorage';
import { loadAuthoritativeProductImages } from '../lib/productSelectionImage';
import { claimPublic, type ClaimRow } from './devices';

export const profileRoutes = new Hono<AppContext>();
profileRoutes.use('*', requireAuth);

const USERNAME_COOLDOWN_DAYS = 14;

const KNOWN_COUNTRIES = new Set(allCountries().map((x) => x.iso));
function isKnownCountry(iso: string): boolean {
  return KNOWN_COUNTRIES.has(iso);
}

profileRoutes.patch('/', async (c) => {
  await rateLimit(c, 'profile-save', 60, 3600);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));

  const name = body.name !== undefined ? displayName(body.name) : user.name;
  if (body.name !== undefined) await assertDecent(c.env.DB, { name });
  const bio = body.bio !== undefined ? str(body.bio, 'bio', { max: 500, required: false }) : user.bio;
  const website = body.website !== undefined ? str(body.website, 'website', { max: 200, required: false }) : user.website;
  // API speaks 'ckb'; the DB column stores 'ku' (see localeToDb).
  const locale =
    body.locale !== undefined
      ? localeToDb(oneOf(body.locale, 'locale', ['en', 'ar', 'ckb', 'ku'] as const))
      : user.locale;

  /**
   * THE WHATSAPP SWITCH — «لا يوجد زر لدى المستخدم يمكنه بالتفعيل الواتساب».
   *
   * A strict boolean, because a truthy string would let `"false"` turn the
   * channel ON. Omitting the key leaves the stored value alone, so every other
   * caller of this route (the language row, the avatar, the username) cannot
   * flip a notification preference it never mentioned.
   *
   * There is no "can you receive WhatsApp" check here on purpose: the account
   * may have no verified number yet, and recording the answer of somebody who
   * is about to verify one is better than refusing it and making them come
   * back. worker/lib/customerNotify.ts needs BOTH a number and this flag.
   */
  let notifyWhatsapp = user.notify_whatsapp !== 0 ? 1 : 0;
  if (body.notify_whatsapp !== undefined) {
    if (typeof body.notify_whatsapp !== 'boolean') {
      throw badRequest('notify_whatsapp must be true or false', 'BAD_NOTIFY_WHATSAPP');
    }
    notifyWhatsapp = body.notify_whatsapp ? 1 : 0;
  }

  let profileJson = user.profile_json;
  if (body.profile !== undefined) {
    if (typeof body.profile !== 'object' || body.profile === null || Array.isArray(body.profile)) {
      throw badRequest('profile must be an object');
    }
    const s = JSON.stringify(body.profile);
    if (s.length > 8000) throw badRequest('profile data is too large');
    profileJson = s;
  }

  let newUsername = user.username;
  if (body.username !== undefined && body.username !== user.username) {
    const uname = username(body.username);
    await assertDecent(c.env.DB, { username: uname });
    // Server-enforced 14-day cooldown, from the audit trail of past changes.
    const recent = await c.env.DB.prepare(
      `SELECT created_at FROM audit_log WHERE actor_id = ? AND action = 'profile.username_change'
        ORDER BY created_at DESC LIMIT 1`
    )
      .bind(user.id)
      .first<{ created_at: string }>();
    if (recent && Date.now() - new Date(recent.created_at).getTime() < USERNAME_COOLDOWN_DAYS * 86_400_000) {
      throw badRequest(`You can only change your username once every ${USERNAME_COOLDOWN_DAYS} days`);
    }
    const taken = await c.env.DB.prepare('SELECT id FROM users WHERE username = ? AND id <> ?')
      .bind(uname, user.id)
      .first();
    if (taken) throw conflict('This username is taken', 'USERNAME_TAKEN');
    newUsername = uname;
  }

  const avatarKey =
    body.avatarKey !== undefined ? str(body.avatarKey, 'avatarKey', { max: 300, required: false }) || null : user.avatar_key;
  // OWNERSHIP, not just shape: an avatar key is an R2 object path, and
  // without this prefix check a person could point their avatar at somebody
  // else's uploaded object.
  const ownsAvatar =
    avatarKey &&
    isSafeMediaKey(avatarKey) &&
    (avatarKey.startsWith(`avatars/${user.id}/`) || avatarKey.startsWith(`users/${user.id}/avatar/`));
  if (avatarKey && !ownsAvatar) {
    throw badRequest('Invalid avatar reference');
  }

  // '' clears the country back to "not said"; an unrecognised code is
  // refused rather than stored, because unlike signup this is a deliberate
  // edit and silently dropping it would look like the save failed.
  let country = user.country;
  if (body.country !== undefined) {
    const raw = String(body.country ?? '').trim().toUpperCase();
    if (raw === '') country = null;
    else if (isKnownCountry(raw)) country = raw;
    else throw badRequest('Unknown country code', 'BAD_COUNTRY');
  }

  /**
   * THE CREATOR PAGE SWITCH (0153). A strict boolean like the WhatsApp one:
   * on, /u/<username> shows this account's projects, bio, website and
   * socials to everyone; off, the page is a 404 as it always was. Publishing
   * a first project turns it on (worker/routes/communityPosts.ts says so in
   * the composer); this is the way back off.
   */
  let creatorPublic = user.creator_public === 1 ? 1 : 0;
  if (body.creator_public !== undefined) {
    if (typeof body.creator_public !== 'boolean') {
      throw badRequest('creator_public must be true or false', 'BAD_CREATOR_PUBLIC');
    }
    creatorPublic = body.creator_public ? 1 : 0;
  }

  try {
    await c.env.DB.prepare(
      `UPDATE users SET name = ?, bio = ?, website = ?, locale = ?, profile_json = ?, username = ?, avatar_key = ?,
          country = ?, notify_whatsapp = ?, creator_public = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
    )
      .bind(name, bio, website, locale, profileJson, newUsername, avatarKey, country, notifyWhatsapp, creatorPublic, user.id)
      .run();
  } catch (e) {
    // The availability check above and this write are not one operation, so
    // two people claiming the same handle at the same time both pass the
    // check. The UNIQUE index is what actually decides; its refusal becomes
    // the same 409 rather than a 500.
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('UNIQUE') && msg.includes('username')) {
      throw conflict('This username is taken', 'USERNAME_TAKEN');
    }
    throw e;
  }

  if (newUsername !== user.username) {
    await c.env.DB.prepare(
      "INSERT INTO audit_log (actor_id, action, target, detail) VALUES (?, 'profile.username_change', ?, ?)"
    )
      .bind(user.id, user.id, JSON.stringify({ to: newUsername }))
      .run();
  }

  /**
   * THE LANGUAGE PRESS IS RECORDED, NOT ONLY STORED.
   *
   * `users.locale` is `NOT NULL DEFAULT 'en'` (migrations/0001_init.sql) and
   * the Telegram/phone and Google sign-up paths bind no locale, so the column
   * conflates «chose English» with «was never asked» — which is how an
   * Arabic-reading customer came to get an English Telegram notification.
   * `worker/lib/customerNotify.ts` (`notificationLang`) has to tell those two
   * apart before it can send the right language, and THIS route is the only
   * place in the codebase where a customer states one. So the statement is
   * written down: one `profile.locale_change` line means a human chose, and
   * from then on their 'en' is honoured without second-guessing.
   *
   * IT IS WRITTEN EVEN WHEN THE VALUE DOES NOT CHANGE, deliberately. An
   * account sitting on the DEFAULTED 'en' has nothing to change — pressing
   * «English» stores the same three letters — and that press is precisely the
   * answer the notification path is waiting for. Without this arm, the one
   * customer the fallback gets wrong would have no way to correct it.
   *
   * THE `NOT EXISTS` ARM IS WHAT KEEPS IT FROM BEING A LOG. Somebody who
   * saves their profile every day sends `locale` every day; after the first
   * statement only a real CHANGE adds another line, so the trail stays a
   * record of decisions rather than of saves.
   *
   * A COLUMN would be the tidier home for this and is the right follow-up.
   * `audit_log` is used meanwhile because it already exists, is never pruned,
   * and already carries the sibling `profile.username_change` line — and
   * because a migration cannot be squeezed between a deploy and the customers
   * already getting the wrong language today.
   */
  if (body.locale !== undefined) {
    await c.env.DB.prepare(
      `INSERT INTO audit_log (actor_id, action, target, detail)
       SELECT ?1, 'profile.locale_change', ?1, ?2
        WHERE ?3 = 1
           OR NOT EXISTS (
                SELECT 1 FROM audit_log
                 WHERE target = ?1 AND action = 'profile.locale_change'
              )`
    )
      .bind(user.id, JSON.stringify({ to: locale }), locale !== user.locale ? 1 : 0)
      .run();
  }

  const updated = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return c.json({ success: true, user: publicUser(updated as never, c.env) });
});

// Onboarding and profile completion ------------------------------------------
//
// Two questions that look like one and are not:
//
//   ONBOARDING is "did this person finish the signup wizard". It is answered
//   once, and 'done' can mean they filled everything in OR that they skipped
//   every optional step — both are legitimate finishes.
//
//   COMPLETION is "does the profile have the pieces the platform uses". It is
//   computed from the fields on every read, so it can never disagree with
//   them, and it keeps changing as the person edits their account.
//
// Nothing in either is required to browse, buy or hold an account.

/** What is missing, and whether this is the one time to ask about it. */
profileRoutes.get('/completion', async (c) => {
  const user = c.get('user')!;
  const row = await c.env.DB.prepare(
    `SELECT name, username, avatar_key, locale, country, phone_e164, email,
            onboarding_state, profile_prompt_at, profile_prompt_count
       FROM users WHERE id = ?`
  )
    .bind(user.id)
    .first();
  if (!row) throw notFound('Account not found');

  const completion = computeCompletion(row as never);
  c.header('Cache-Control', 'no-store');
  return c.json({
    success: true,
    ...completion,
    // The ONE thing the client must not decide for itself. A "shown" flag
    // kept in the browser is per-device and per-browser: the same person
    // would be asked again on their phone, and again after clearing site data.
    shouldPrompt: shouldPromptCompletion(row as never),
    promptCount: Number((row as { profile_prompt_count?: number }).profile_prompt_count ?? 0),
  });
});

/**
 * The sheet is on screen: stamp it, so it is never shown again — whatever
 * happens next (a close, «أكمل الآن», the tab simply closed on it). Only the
 * signed-in person's own row: there is no id to pass, so no way to set it for
 * somebody else. Idempotent — a second call keeps the first stamp.
 */
profileRoutes.post('/completion/seen', async (c) => {
  await rateLimit(c, 'completion-seen', 20, 3600);
  const user = c.get('user')!;
  await c.env.DB.prepare(
    `UPDATE users SET profile_prompt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                      profile_prompt_count = profile_prompt_count + 1
      WHERE id = ? AND profile_prompt_at IS NULL`
  )
    .bind(user.id)
    .run();
  return c.json({ success: true });
});

/**
 * "Later" — the sheet was closed without completing. That is an answer: the
 * account leaves 'new' for 'skipped' (the wizard's own word for the same
 * outcome), and the sheet is stamped as shown if it was not already.
 * `WHERE onboarding_state = 'new'` so a close can never overwrite a 'done'.
 */
profileRoutes.post('/completion/dismiss', async (c) => {
  await rateLimit(c, 'completion-dismiss', 20, 3600);
  const user = c.get('user')!;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE users SET profile_prompt_at = COALESCE(profile_prompt_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                        profile_prompt_count = CASE WHEN profile_prompt_at IS NULL THEN profile_prompt_count + 1 ELSE profile_prompt_count END
        WHERE id = ?`
    ).bind(user.id),
    c.env.DB.prepare(
      `UPDATE users SET onboarding_state = 'skipped', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND onboarding_state = 'new'`
    ).bind(user.id),
  ]);
  const updated = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return c.json({ success: true, user: publicUser(updated as never, c.env) });
});

/**
 * Finish (or skip) the signup wizard.
 *
 * SKIPPING IS A REAL OUTCOME, not a failure to complete: the account is
 * already created and fully usable by the time this is called. All this does
 * is stop the wizard (and the first-run sheet) from reappearing. `state` is
 * the only required field for exactly that reason.
 *
 * Profile fields are NOT saved here — PATCH /api/profile already does that,
 * with the avatar ownership check, the username cooldown and the reserved
 * list. A second write path for the same columns is a second place for those
 * rules to be forgotten.
 */
profileRoutes.post('/onboarding', async (c) => {
  await rateLimit(c, 'onboarding', 30, 3600);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const state = oneOf(body.state, 'state', ['done', 'skipped'] as const);

  await c.env.DB.prepare(
    "UPDATE users SET onboarding_state = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
  )
    .bind(state, user.id)
    .run();

  // Somebody who walked through the wizard has been asked: the first-run
  // sheet is stamped as shown too, so it cannot follow on the next page.
  await c.env.DB.prepare(
    "UPDATE users SET profile_prompt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND profile_prompt_at IS NULL"
  )
    .bind(user.id)
    .run();

  const updated = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return c.json({ success: true, user: publicUser(updated as never, c.env) });
});

// Favorites ("Collection") ----------------------------------------------------

profileRoutes.get('/favorites', async (c) => {
  const user = c.get('user')!;
  // VISIBLE, with the SELLABLE flag (DECISIONS row 240): a catalog-only favourite stays in the
  // collection with no price — its row's `price_iqd` is the archived dinar figure and never leaves.
  const L = await listing(c.env.DB);
  // «سعر تقديري» (migration 0218; docs/SMART_PRICING.md §5.3): the label, computed from the row the price is
  // read with. On a database without 0218 the clause is dropped and the column reads 0 (no product is labelled).
  const { results } = await runWithEstimateClause(
    c.env.DB,
    `SELECT p.id, p.slug, p.name, p.name_ar, p.price_iqd, ${L.sellableFlag('p')} AS sellable_now,
            CASE WHEN 1${estimateClause('p')} THEN 0 ELSE 1 END AS price_estimate
       FROM favorites f JOIN products p ON p.id = f.product_id
      WHERE f.user_id = ? AND ${L.visible('p')} ORDER BY f.created_at DESC LIMIT 100`,
    (sql) => c.env.DB.prepare(sql).bind(user.id).all<Record<string, unknown>>()
  );
  const images = await loadAuthoritativeProductImages(
    c.env.DB,
    results.map((product) => String(product.id))
  );
  return c.json({
    success: true,
    favorites: results.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      name_ar: p.name_ar,
      image: images.get(String(p.id)) ?? '',
      price_status: priceStatusOf(sellableNowOf(p)),
      price_iqd: sellableNowOf(p) ? p.price_iqd : null,
      // A boolean label on a priced favourite only, never a figure or a source.
      ...(sellableNowOf(p) && isEstimateRow(p) ? { price_estimate: true as const } : {}),
    })),
  });
});

profileRoutes.put('/favorites/:productId', async (c) => {
  const user = c.get('user')!;
  const productId = c.req.param('productId');
  // Saving is not buying: a catalog-only product may be saved (VISIBLE).
  const product = await c.env.DB.prepare(`SELECT id FROM products WHERE id = ? AND ${(await listing(c.env.DB)).visible('products')}`)
    .bind(productId)
    .first();
  if (!product) throw notFound('Product not found');
  await c.env.DB.prepare('INSERT INTO favorites (user_id, product_id) VALUES (?, ?) ON CONFLICT DO NOTHING')
    .bind(user.id, productId)
    .run();
  return c.json({ success: true, favorite: true });
});

profileRoutes.delete('/favorites/:productId', async (c) => {
  const user = c.get('user')!;
  await c.env.DB.prepare('DELETE FROM favorites WHERE user_id = ? AND product_id = ?')
    .bind(user.id, c.req.param('productId'))
    .run();
  return c.json({ success: true, favorite: false });
});

// Warranty claims -------------------------------------------------------------

profileRoutes.get('/warranty-claims', async (c) => {
  const user = c.get('user')!;
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM warranty_claims WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'
  )
    .bind(user.id)
    .all<ClaimRow>();
  // Through the claimant's own view (worker/routes/devices.ts `claimPublic`),
  // never the raw row: `SELECT *` handed the customer the staff member it was
  // assigned to and the raw row's internal columns (security
  // round, DECISIONS row 384).
  return c.json({ success: true, claims: results.map((r) => claimPublic(r)) });
});

/**
 * ONE PRESS, ONE CLAIM — «أكثر من طلب في نفس الوقت».
 *
 * THE DEFECT. Nothing on this route was ever a replay guard. `rateLimit` below
 * permits ten claims an hour, which is a flood limit and not an identity, and
 * the overlay's own `if (busy) return` only blocks a second press while the
 * first request is still in flight — it releases the instant that request
 * settles. A customer whose first POST appeared to fail pressed send again,
 * which is the reasonable thing to do, and got two real claims: two rows in
 * the admin queue and two conversations about one broken printer.
 *
 * THE KEY IS SCOPED BY USER, AND IT IS SCOPED INSIDE THE ID ITSELF. That is
 * the guarantee migration 0064 wrote down for the checkout, and it is not
 * optional: a key the CLIENT mints must never be unique GLOBALLY, or one
 * account can spend a key another account is about to use and deny it for
 * ever. `orders` buys that with a `(user_id, client_idempotency_key)` unique
 * index. Here the claim id is DERIVED — `wc_` + the first 20 hex digits of
 * SHA-256 over the caller's id and the key — so the caller's own id is part of
 * the preimage and this table's PRIMARY KEY already IS the per-user unique
 * index the guarantee needs. Two accounts carrying an identical key land on
 * two different rows; the same account retrying lands back on its own. NEVER
 * hash the key on its own: that is exactly the global uniqueness 0064 exists
 * to remove, rebuilt by hand.
 *
 * THE RACE IS CLOSED BY THE DATABASE, NOT BY THE LOOKUP. `ON CONFLICT(id) DO
 * NOTHING` plus `meta.changes === 0` is the entire test, so two taps that
 * arrive in the same instant cannot both win — and unlike a match on the text
 * «UNIQUE» in an error message it cannot be confused by some other constraint
 * on the same statement, which is the cost worker/routes/orders.ts spells out
 * at its own collision arm. The conflict target is named for the same reason.
 *
 * THE KEY IS OPTIONAL, AND THAT IS A DEPLOYMENT FACT RATHER THAN A CHOICE. A
 * caller that sends none keeps the old random id and the old behaviour; making
 * it required would 400 every browser still running the page it shipped with.
 * The other half lives in the overlay and is stated here because this route
 * cannot enforce it: mint ONE key per OPEN of the form — per open, never per
 * mount — so a retry after a failure reuses it while a customer's SECOND,
 * genuinely different claim on the same product gets a new one. A key that
 * outlives the overlay would silently replay the first claim instead of
 * recording the second, which is a worse bug than the duplicate it removes.
 *
 * A REPLAY IS SILENT. The customer is shown the claim they already have, with
 * the status actually stored on it rather than a hard-coded 'submitted',
 * because by the time they retry an admin may already have moved it on.
 */
profileRoutes.post('/warranty-claims', async (c) => {
  await rateLimit(c, 'warranty', 10, 3600);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const productName = str(body.productName, 'productName', { min: 2, max: 200 });
  const description = str(body.description, 'description', { min: 10, max: 3000 });
  const idempotencyKey = str(body.idempotencyKey, 'idempotencyKey', { min: 8, max: 80, required: false });
  let orderItemId: string | null = null;
  if (body.orderItemId) {
    orderItemId = str(body.orderItemId, 'orderItemId', { max: 60 });
    const owned = await c.env.DB.prepare(
      `SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.id = ? AND o.user_id = ?`
    )
      .bind(orderItemId, user.id)
      .first();
    if (!owned) throw badRequest('That order item does not belong to your account');
  }
  const id = idempotencyKey
    ? `wc_${(await sha256Hex(`${user.id}\n${idempotencyKey}`)).slice(0, 20)}`
    : newId('wc');
  const written = await c.env.DB.prepare(
    `INSERT INTO warranty_claims (id, user_id, order_item_id, product_name, description)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
  )
    .bind(id, user.id, orderItemId, productName, description)
    .run();

  if (written.meta.changes === 0) {
    const existing = await c.env.DB.prepare(
      'SELECT id, status FROM warranty_claims WHERE id = ? AND user_id = ?'
    )
      .bind(id, user.id)
      .first<{ id: string; status: string }>();
    /**
     * The replay lookup is scoped by user as well as by id, and the arm below
     * is what that scoping is FOR. If the derived id is taken by a row that is
     * not this caller's, something has collided across two accounts — an
     * 80-bit second preimage, i.e. not reachable by chance and not reachable
     * by search. It says so with its own code instead of quietly retrying
     * under a random id, because a guard that silently stops guarding is how
     * the duplicate comes back, and instead of returning the row, because
     * returning it would hand one customer another customer's claim.
     */
    if (!existing) throw conflict('That claim could not be recorded; please try again', 'CLAIM_KEY_COLLISION');
    return c.json({ success: true, id: existing.id, status: existing.status, replay: true });
  }

  /**
   * «تذاكر الضمان» — THE THIRD PATH INTO THE WARRANTY TOPIC, AND THE ONE THAT
   * WAS STILL TELLING NOBODY.
   *
   * worker/routes/devices.ts announces the FORMAL claim, and a support ticket
   * that names a unit reaches the same topic through `ticketTopic`. This one —
   * the GENERAL claim, opened from «منتج غير مرتبط كطابعة؟» by a customer who
   * has nothing the shop ever serialized — announced nothing at all: it sat in
   * `status='submitted'` until somebody happened to open the admin queue. It
   * carries the weakest evidence of the three and is therefore the likeliest
   * to be a customer who simply cannot find their device, which is precisely
   * why it must not wait for a page refresh.
   *
   * WHAT IS IN IT. The claim id, the product the customer typed clipped to one
   * lock-screen line, and the fact that no unit is attached — so staff know
   * before opening it that there is no serial, no delivery date and no
   * evidence to look at. NOT the description: it is up to 3000 characters the
   * customer wrote to support, and §12.1 (minimum necessary data) holds in a
   * group message exactly as it holds in a wallet caption.
   *
   * ONLY ON A GENUINE INSERT. A replayed double-tap returned above without
   * reaching this line; announcing there would put two identical messages in
   * the owner's group for the one claim the replay guard exists to collapse.
   *
   * Contained and after the response: the row has committed, the text is built
   * from values validated above, and an unreachable Telegram must never turn a
   * committed claim into an error for a customer whose machine is already
   * broken.
   */
  announceAfterResponse(
    c,
    'warranty',
    `🔥 General warranty claim ${id}` +
      `\nProduct: ${productName.slice(0, 80)}` +
      '\nNot linked to a device' +
      (orderItemId ? `\nOrder item: ${orderItemId}` : '')
  );
  return c.json({ success: true, id, status: 'submitted' });
});
