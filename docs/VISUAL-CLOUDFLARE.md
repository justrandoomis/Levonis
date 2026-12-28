# LEVONIS visual search on Cloudflare

This is an opt-in hosting path for the existing store. Nothing in the local tests requires a Cloudflare account, a live domain or a deployed container. The default storefront configuration does not reference an unprovisioned service.

## Request path

1. The camera, crop preview, suggested subject, printed kit number, colour eyedropper and barcode reading run on the device. The customer explicitly confirms a crop before upload. Barcode and colour modes submit only structured data.
2. The storefront Worker keeps its existing Smart Placement, rate limits, daily photo budget, authorization and membership logic. Exact indexed variant codes and filament colours use D1. Confirmed photos use the private `VISUAL_CPU` service binding when present. The only alternate configuration is a LEVONIS-owned service selected beforehand using `VISUAL_URL`. A failed private request is never retried at that origin.
3. The separate `levonis-visual-cpu` Worker has no public routes, workers.dev URL or preview URLs. The proxy and Durable Object validate the secret, route, method and media type. One named Durable Object owns the current, previous and staging state of one Python process. Only the dedicated container receives bytes. It has no storefront database, R2 credentials or outbound Internet. Its process is replaceable.
4. The CPU process checks the raw image, extracts classical descriptors and compares the input to the private versioned index. It returns candidate identifiers and evidence. The main Worker resolves visibility, prices, stock, variant choice and public cards from the current store. There is no image-model provider or neural inference in any of these steps.
5. D1 stores the active pointer, previous version, leases, cursor and gallery associations. Private R2 stores catalogue features. The client and Cloudflare Cache never receive that index. Search photos, EXIF and search descriptors are excluded from persistent storage. User photos never pass through the Images binding.

## Settings and cost controls

| Setting | Default | Purpose |
| --- | --- | --- |
| `VISUAL_ENABLED` on storefront | off | Enables storefront routes, admin index routes and scheduled work. The owner photo switch also applies. |
| `VISUAL_TOKEN` on both services | unset | Same secret on both Workers, 32–256 printable non-space ASCII characters. Use a secret manager. Never place it in a browser variable. |
| `VISUAL_CPU` | absent | A [private HTTP service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) on the storefront. The binding name is not a URL or an API token. |
| `VISUAL_URL` | unset in cloud mode | Existing owned HTTPS CPU origin or loopback in development. |
| `VISUAL_KEEP_WARM` | `0` | Set to `1` on both Workers for eligible quarter-hour readiness checks and a 20-minute idle timeout. The default timeout is five minutes. Builds, repairs and interrupted restores may still wake the instance. |
| `VISUAL_LARGE_IMAGES` | `0` | Allow Images scale-down for large public originals that exceed native dimensions. |
| `limits.cpu_ms` | 1000 on proxy | A per-invocation [JavaScript CPU limit](https://developers.cloudflare.com/workers/platform/limits/#cpu-time). Native CPU execution is metered separately. Main-store limits are unchanged. |
| `instance_type` | `standard-2` | One vCPU and 6 GiB per [container instance](https://developers.cloudflare.com/containers/platform-details/limits/), at most one. Two concurrent jobs. Check measured memory on a complete catalogue before raising capacity. |

The [Images binding](https://developers.cloudflare.com/images/optimization/binding/) inspects new public WebP sources with `info()`. Existing images inside the engine limits retain their exact bytes and colour profile. If inspection is unavailable, the native validator still runs. Oversized still originals up to 8 MiB, 64 megapixels and 16,384 pixels on the long edge may be reduced to a proportional 2048-pixel box with explicit opt-in. Transforms can incur charges. The feature digest always covers the actual extractor input. The existing R2 object and product record are never replaced. There is no arbitrary remote source URL.

Review the account plan, [Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/) and spending limits before activation. The single-instance choice keeps in-memory state consistent and caps concurrency. It is a bottleneck under load. Idle sleep discards memory, so a large cold index may require more than one request or cron pass. The matched results do not claim a product is absent during recovery.

## Local verification

Follow the [clean checkout instructions](VISUAL-SEARCH.md) first. Run from the repository root.

```powershell
node scripts/visual-cloud.mjs check
node --import tsx --test tests/visualCloud.test.ts tests/visualIndex.test.ts
node scripts/visual-dev/cloud-check.mjs
node node_modules/wrangler/bin/wrangler.js deploy --dry-run --containers-rollout=none --config worker/visual-cloud/wrangler.jsonc --outdir scratchpad/visual-cloud-dry
```

The cloud check uses Miniflare and workerd with a real HTTP service binding, Durable Object, Images metadata and the authenticated native service on loopback port 8198. It replaces VM startup and the VM port with a local adapter. It verifies a gallery digest, builds a transient one-image index and confirms a match. It needs the public store sample downloaded by the engine setup. The last command checks the Worker bundle without building or publishing the Docker image. For a full **local** container build where Docker is installed, run the same command without `--containers-rollout=none`, keeping `--dry-run`. No remote deployment was performed here.

The normal site preview and the cloud check are separate tests. To launch another isolated full site with real local D1, R2 and the native backend, use `$env:VISUAL_LOCAL_PORT='8793'` before starting `node --import tsx scripts/visual-dev/local.mjs`. This reserves 8794 for the engine. Use the same port variable in the browser and HTTP measurement shells.

## Authorized rollout and rollback

1. Verify the intended Cloudflare account and the `levonis-staging` Worker serving the live site. Stop if the expected worker and `levonis-db-staging` are absent. The local CLI account used for verification did not expose these resources. Do not create replacements for a missing storefront.
2. An authorized operator can provision the private Worker and its container from `worker/visual-cloud/wrangler.jsonc`. Use Docker, the pinned Wrangler version and a server secret on both services. Keep logging of request bodies, headers and images disabled. See [native Container runtime environment](https://developers.cloudflare.com/containers/examples/env-vars-and-secrets/). To rotate the secret, coordinate both services and restart the old process.
3. `node scripts/visual-cloud.mjs connect` makes one reversible **local configuration edit** to connect the storefront to the provisioned service. Review that diff. It performs no deployment and sets no secret. The repository's existing authorized release workflow is the only route for publishing the main site. Keep its original resources and ordering, including migrations 0273 and 0274. This upgrade adds no database migration.
4. In an authorized installation, set the Worker variables per the table, use the owner photo switch to keep public photo requests off during initial indexing, and provide `VISUAL_COOKIE` and `VISUAL_ORIGIN` privately for the administrative CLI. `node scripts/visual-index.mjs health` wakes the CPU to check connectivity and reports the transport, recipe, active count and residency. `status` and `dry-run` do not wake the CPU. Use [build, resume, activation and rollback](VISUAL-INDEX.md). A new cv2 build is required for improved retrieval. The service can still read explicitly compatible cv1 snapshots during transition.
5. If necessary, roll back the index while the compatible service is running. Disable `VISUAL_ENABLED` on the storefront to stop queries and scheduled work. `node scripts/visual-cloud.mjs disconnect` removes only the generated binding in local source. Removing a binding does not delete a container, service, storage or billing agreement. Releasing or removing infrastructure requires separate authorization.
