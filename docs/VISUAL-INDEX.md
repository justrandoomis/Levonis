# Visual index operations

Only the index administration and local test commands described here produce files. Customer requests never write photos, query descriptors or codes to the index.

## Isolated Wrangler test

From the repository root, install the project's locked dependencies, create the CPU environment and fetch the pinned public product samples. Sample fetch is a one-time download from the store. It does not upload images. The native Python stack runs on the local CPU.

```powershell
npm ci
py -3.12 -m venv visual-engine/.venv
Set-Location visual-engine
.venv/Scripts/python.exe -m pip install --require-hashes -r requirements.lock
.venv/Scripts/python.exe fetch_sample.py
Set-Location ..
node --import tsx scripts/visual-dev/local.mjs --api --smoke
npm run build
node --import tsx scripts/visual-dev/local.mjs
```

On macOS or Linux replace the Python launcher with python3 and the environment executable with .venv/bin/python. Use Node 22. The test command runs local Workers bindings, the real product pricing writer and the project's own CPU service. The first run installs the repository migrations in a disposable D1. The script uses isolated names in scripts/visual-dev/local.jsonc, disables remote bindings, and keeps its database and two media stores under .wrangler/visual-local. Its generated credential is passed in memory. The default mode serves the built site at http://127.0.0.1:8787 and starts the CPU process on 127.0.0.1 port 8101. Stop with Ctrl+C. Use --index-only for D1, R2 and CPU without the web server. Use --api to omit the built assets.

The test database has three synthetic listings. Two use public A1 and A1 Combo gallery photos. The filament demo uses a public sample photo and a fixture red swatch, UPC 036000291452, test prices and stock. These values exercise the normal storefront without asserting any actual SKU, swatch or price. The seeder never registers a route or grants an admin role. It reuses the disposable storage on subsequent runs.

```sh
node --import tsx --test tests/visualIndex.test.ts
```

## Building, resuming and publishing a store index

Apply migrations 0273 and 0274 in the intended test environment. Configure VISUAL_ENABLED=1, VISUAL_TOKEN as a shared server secret, and the existing DB, R2_PUBLIC, BUCKET and R2_PRIVATE bindings. Use the project's private VISUAL_CPU binding or set VISUAL_URL to the storefront's own CPU origin. The private binding takes precedence and has no network fallback. Use HTTPS except on loopback. Set VISUAL_ORIGIN for the CLI to the storefront origin. Supply VISUAL_COOKIE through the environment as the complete Cookie header from an existing authorized admin session. Never put secrets in command arguments, checked-in files, browser build variables or tickets.

```sh
node scripts/visual-index.mjs dry-run
node scripts/visual-index.mjs build
node scripts/visual-index.mjs status
node scripts/visual-index.mjs resume VERSION
node scripts/visual-index.mjs activate VERSION
node scripts/visual-index.mjs rollback PREVIOUS
```

The CLI defaults to loopback port 8787. Replace VERSION and PREVIOUS with the identifiers printed by status. Dry run counts eligible links, products, unique keys, keys without cached digests and missing catalog fields without touching R2 or the CPU. Starting a build supersedes an idle pending build. If a step holds the lease, wait for it to finish and check status before retrying. Resume continues the pending build. Failed files record an error and attempt count. Fix the unavailable object or service, then resume. For a changed manifest, start a fresh build.

Each extraction step fetches up to eight source keys and their stored ETags together, reads the sources serially, then saves successes and failures in a single fenced D1 batch. The CLI receives lightweight progress after each step. The status command returns the full counts and up to ten failed rows.

Activation requires the exact staged version, zero unresolved photos, matching distinct digest counts, CPU acknowledgement, and bidirectional equality to the current eligible catalog. The last comparison and pointer swap are one conditional D1 write. Rollback may select only the previous complete version. It pauses automatic publication until an explicit new build is activated. Live checks still suppress removed photos, inactive selectors, hidden products and catalog holds. Turning off VISUAL_ENABLED stops indexing and searching without changing prices, inventory or the text search path.

## What is stored

- visual_control contains the active, previous and pending version IDs, scheduler state and reconciliation cursor.
- visual_versions records CPU processing, settings, state, retry lease and staged upload progress. A namespace derived from processing and settings separates incompatible feature artifacts.
- visual_images maps each catalog image to its owning product, optional selector, public object key, ETag and SHA-256. It records failures, and indexes candidate lookup by version and digest.
- visual_files maps previously read source keys and ETags to content digests. The private R2 path is visual/NAMESPACE/DIGEST.bin. Repeated image bytes share one feature artifact and one CPU entry. Old artifacts persist for reuse. No blanket R2 expiry rule is safe for this prefix.

Only canonical public products/*.webp references qualify. Private objects, hotlinks, quarantined relations and URL/key mismatches are excluded. A legacy products.images mirror is used only in the complete absence of gallery rows. A generic picture carries no selector. Conflicting assignments to a shared digest and near ties suppress the selector. The matched product alone goes to the store's live listing and pricing code.

Catalog triggers set one change flag and never call the CPU. The scheduled job checks for actual mapping changes before building, retains unchanged content and can reuse opaque descriptors already in the CPU process. Price and stock are excluded. The hourly comparison also rotates through twelve known public ETags to detect out-of-band overwrites. Catalog upload keys normally identify immutable images. The rotation can take several ticks on larger catalogs.

## Cold starts and concurrent requests

A warm lookup performs one pointer query, one CPU search and one mapping query for candidate digests. The engine returning no candidates skips the mapping query. If all mappings vanished, the Worker checks for a concurrent pointer change before reporting an empty answer. It never walks the entire catalog on behalf of a shopper.

The CPU service has a single staging buffer. D1 grants a single writer a four-minute lease across all retained versions. Each acknowledged chunk renews it. Lease expiry permits recovery after an abandoned request. A concurrent customer gets the temporary index-not-ready response while that version is loading. When the cursor shows partial progress, the next request continues the restore directly and sends its own image only after the CPU acknowledges the complete index. The Worker shares only catalog metadata between requests.

| Invocation | Upload limit | Maximum private R2 reads for restoration |
|---|---|---|
| Customer request after a version miss | 1 chunk | 24 |
| Admin step, activation or rollback | 1 chunk | 24 |
| Scheduled restore with sufficient remaining job budget | 4 chunks | 96 |

These are application bounds for restoring features. Other request handling, including D1 reads and CPU calls, has a separate cost. A chunk can refer to up to 256 digests when an already resident snapshot has matching processing settings and feature IDs. The Worker reads at most four private objects concurrently. This leaves connection capacity under the [Workers connection and subrequest limits](https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections). See also [D1 limits and batching](https://developers.cloudflare.com/d1/platform/limits/).

An interrupted transfer keeps the last acknowledged cursor. When the CPU loses its own staging buffer or reports an inconsistent count, the next attempt starts from the first digest. A lost final response is resolved by checking the published version and count. In the 105-image test with simulated storage and CPU, an empty CPU recovered in two scheduled passes with 96 and 9 private reads. Production latency remains unmeasured.

The existing quarter-hour schedule runs this work only when its budget permits. A configured VISUAL_URL service is probed on eligible ticks. With VISUAL_CPU, proactive probes are **off by default** to allow a private container to sleep. Setting VISUAL_KEEP_WARM=1 enables them and can increase hosting costs. Changes, automatic builds and interrupted restores still make progress with the default setting. A rollback pauses automatic publication while allowing restoration of the selected version.

## Processing upgrades

New builds always use the exact current processing and settings reported by the CPU. A changed recipe requires new extraction even when public bytes are unchanged. The scheduler starts a fresh automatic build when it detects the change, unless publication is paused or a manual build is pending. For a planned upgrade, use the explicit build and activation commands above. This also works when idle probes are off. Recovery and rollback can use an older recipe only if the service advertises the exact old processing and settings as compatible. Unsupported descriptors are never sent to the new index. A manual build started under the old recipe must be restarted.
