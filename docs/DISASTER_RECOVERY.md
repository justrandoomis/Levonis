# Disaster recovery — levonis-iq.com

Security round 2026-12-02 (DECISIONS row 384). What exists to bring the shop back, in which order to use it, and
how to rotate every secret. Read `docs/WORKERS.md` first: the Worker `levonis-staging` and the database
`levonis-db-staging` ARE the live site (the names are historical).

**The golden rule (DECISIONS row 185).** Restoring the database to an earlier moment erases every order, payment,
wallet movement and message written after it. After any live write, prefer fixing forward (a new commit, a
corrective migration). Restore only when the data itself is wrong and nothing better exists — and export the
current state first, so the restore itself can be undone.

## 1. What exists today

| Layer | Copy | Where | How long | Proven by |
| --- | --- | --- | --- | --- |
| D1 (live database) | Time Travel, point-in-time restore | Cloudflare | 30 days (Workers Paid) | Cloudflare |
| D1 | A named bookmark before every migration | workflow 7 step «Record a Time Travel bookmark», printed in the run summary | within Time Travel's window | `tests/migrationRestorePoint.test.ts` |
| D1 | Pre-wipe export (only if workflow 17 runs in WIPE mode) | run artifact, **AES-256 encrypted** with the repository secret `BACKUP_ARTIFACT_PASSPHRASE` | 90 days | `tests/workflowHardening.test.ts` |
| D1 | Off-Cloudflare nightly export | the owner's PC, `D:\lv-backups\backup-levonis.ps1` | 30 newest | restore drill below — **not scheduled yet** (needs a Levonis API token from the owner) |
| R2 private files (receipts, claims, chat files) | Off-Cloudflare incremental mirror | same script, `r2-mirror.mjs` | kept forever (a deleted object stays in the mirror) | mock drill below — **not scheduled yet** |
| R2 public media | none besides the sources (supplier pages, the owner's originals) | — | — | — |
| Code | every commit | GitHub (public repository) | forever | — |
| Worker versions | the last deployments | Cloudflare dashboard → Workers → levonis-staging → Deployments | Cloudflare's retention | — |

R2 has no object versioning: an object deleted or overwritten in R2 comes back only from the mirror. The media
cleanup queue (`worker/lib/jobs.ts` step 16) deletes only objects no row references, and dead-letters what it
cannot prove.

## 2. Scenarios

### A. A bad deploy (the site errors, a page is broken) — the database is fine

1. Cloudflare dashboard → Workers & Pages → `levonis-staging` → Deployments → the last good version → **Rollback**.
   Instant, touches no data. (CLI: `npx wrangler rollback <version-id> --name levonis-staging`.)
2. Then fix forward: `git revert` the bad commit on the default branch and push — workflow 7 runs the full gate and
   deploys it. Workflow 7 refuses a superseded release, so do not try to "deploy an old commit" by dispatch.
3. Migrations are additive (`tests/migrationsAdditive.test.ts`): older code runs against a newer database.

### B. Wrong data (a mass edit or delete, a bad migration) — within 30 days

1. Stop the writer: pause the job or the screen that caused it; if needed put the owner's maintenance notice up.
2. Export the database as it is NOW (so the restore can be undone and the later orders re-entered):
   `npx wrangler d1 export levonis-db-staging --remote --output now-<date>.sql` — keep it off the repository.
3. Find the restore point: the bookmark in the workflow 7 run summary of the deploy before the damage, or
   `npx wrangler d1 time-travel info levonis-db-staging --timestamp=<ISO time before the damage>`.
4. Restore: `npx wrangler d1 time-travel restore levonis-db-staging --bookmark=<bookmark>`. The command prints the
   bookmark of the state it replaced — write it down: restoring THAT bookmark undoes the restore.
5. Re-enter what was written between the restore point and step 2 (orders, payments) from `now-<date>.sql` — owner's
   decision, row by row; never by replaying the whole file.
6. Check: run workflow 7's probes (dispatch with `DEPLOY-CODE`) or `verify-live-guest.yml`, and open the owner's
   «فحص الحسابات» (finance checks) page.

### C. The database is gone or older than 30 days

1. Pick the newest good zip in `D:\lv-backups` and check it: `node D:\lv-backups\verify-levonis-backup.mjs <file.sql>`.
2. Load it into a NEW database, never over the live one:
   `npx wrangler d1 create levonis-db-restore` then `npx wrangler d1 execute levonis-db-restore --remote --file <file.sql>`.
3. Point the live Worker at it (the `DB` binding's `database_name` in `wrangler.jsonc` env `staging`, resolved to its id
   by `scripts/prepare-deploy-config.mjs`) in a commit, and push: workflow 7 applies any later migrations and deploys.
4. Everything after the backup's time is lost unless it is in Time Travel: say so to the owner before step 3.

### D. A file in R2 was deleted or damaged

1. Find it in the mirror: `D:\lv-backups\r2\<bucket>\<key>` (the manifest `<bucket>.manifest.json` has its size and
   sha256 at the time it was copied).
2. Put it back: `npx wrangler r2 object put <bucket>/<key> --file <local file> --remote`.
3. Public product pictures: re-upload from the product's source; the small copies regenerate on the quarter-hour
   job (`worker/lib/imageVariants.ts`).

### E. A secret leaked, or a person with access left — rotate

Rotate the leaked one at once; after an account compromise rotate all of them. A Worker secret is replaced with
`npx wrangler secret put <NAME> --env staging` (from a computer logged in to the Levonis account), a repository secret
in GitHub → Settings → Secrets and variables → Actions.

| Secret | Where | Rotating it also… |
| --- | --- | --- |
| Cloudflare account: password, **2FA**, API tokens | Cloudflare → My Profile | Use account-scoped tokens with the least permissions and an expiry date; delete user tokens that never expire. Update the repository secret `CLOUDFLARE_API_TOKEN` (deploys) and `D:\lv-backups\levonis-cf.env` (backups, read-only token). |
| GitHub account (owner) | GitHub → Settings | 2FA on; review «Collaborators» and «Deploy keys»; any collaborator with write access can run every manual workflow. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | Worker + repository | BotFather → revoke; then workflow «telegram-webhook» in repair mode. Without `SECURITY_CANARY_KEY` the webhook secret also keys the deception layer: the trap data and device tags already handed out stop matching. |
| `TELEGRAM_ADMIN_BOT_TOKEN`, `TELEGRAM_ADMIN_WEBHOOK_SECRET` | Worker + repository | BotFather → revoke; workflow «telegram-admin-webhook» in repair mode. |
| `SECURITY_CANARY_KEY` | Worker | Ends every device tag and trap token already issued (`docs/SECURITY.md` §5). |
| `ANTHROPIC_API_KEY` (support chat, search) | Worker; the stored provider key in Creative Studio (the owner's key card) | Anthropic console → revoke. The repository secret of the same name is the CI assistant's own key — rotate it separately. |
| `CREATIVE_STUDIO_ENC_KEY` | Worker | **Re-enter the stored provider keys afterwards**: they are encrypted with it. |
| `KYC_ENC_KEY` | Worker + repository | Encrypts identity documents — rotating without re-encryption makes the old ones unreadable. Plan it with the owner. |
| `EMAIL_API_KEY` (Resend), `WASENDER_API_KEY`, `META_CAPI_ACCESS_TOKEN`, `GEMINI_API_KEY`, `IRAQ_PARALLEL_FX_API_KEY`, `ALWASEET_PASSWORD` | Worker (and the repository where a workflow names them) | Revoke at the provider first, then put the new one. |
| `PRINT_CLOUD_PAYMENT_WEBHOOK_SECRET`, `PRINT_CLOUD_FILE_URL_SECRET`, `STUDIO_HANDOFF_SECRET`, `CORE_SIGNING_KEY`, `HEALTH_PROBE_TOKEN` | Worker + repository | Signed links already handed out stop working (by design). |
| R2 S3 keys (`R2_S3_*`, `CLOUDFLARE_R2_*`) | repository | Cloudflare → R2 → Manage API tokens → roll. |
| `E2E_ADMIN_PASSWORD` | repository | Change the probe admin's password on the site first. |
| `BACKUP_ARTIFACT_PASSPHRASE` | repository | Keep the old one until every artifact encrypted with it has expired (90 days). |
| Every customer session | database | The owner's «إنهاء الجلسات الأخرى» ends the owner's; a password change ends that account's. After a database leak, end them all with a migration that empties `sessions`. |

## 3. Drills

- **Off-Cloudflare export (offline, 2026-12-02):** a fully migrated database was dumped in the `sqlite3 .dump` shape the
  export uses and loaded by `verify-levonis-backup.mjs` (540 tables, key tables counted, integrity ok); a cut dump was
  refused (exit 1). The R2 mirror ran against a local mock of the two Cloudflare API calls it makes: three objects
  copied, the second run copied nothing (incremental), keys with spaces and folders kept. The PowerShell runner refuses
  without its credentials file. Neither was run against the live account.
- **Every quarter:** run `verify-levonis-backup.mjs` on the newest zip, open the file count of the R2 mirror, and read
  the last line of `D:\lv-backups\backup.log` (`LAST-BACKUP-FAILED.txt` exists only after a failure).
- **Time Travel:** cannot be drilled without touching the live database; workflow 7 proves on every deploy that a
  bookmark is returned before it migrates.
