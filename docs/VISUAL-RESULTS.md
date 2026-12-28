# Local visual-search verification

This report accompanies [the implementation and reproduction guide](VISUAL-SEARCH.md). Measurements are local experiments. No production data, billing, deployment or production latency is represented.

See [camera, colour and multi-product checks](VISUAL-UX.md) for the latest verification. The following results describe earlier iterations.

## Original cv2 release

See [Cloudflare setup and verification](VISUAL-CLOUDFLARE.md) and the [repeatable cv2 benchmark](../visual-engine/BENCHMARK.md) for protocol details. These results supersede the earlier cv1 measurements below. No independent customer phone data was used.

| Controlled comparison, 50 references | cv1 | cv2 |
| --- | ---: | ---: |
| Partial JPEG, Top 1 | 14/32 | 30/32 |
| Synthetic screenshots, Top 1 | 18/32 | 32/32 |
| Held-out additional views, Top 1 | 4/12 | 4/12 |
| Held-out additional views, Top 5 | 4/12 | 5/12 |
| Out-of-index false accepts | 0/7 | 0/7 |
| Warm CPU median | 100.65 ms | 101.57 ms |
| Warm CPU p95 | 239.54 ms | 252.65 ms |
| Peak process memory | 157.5 MiB | 169.8 MiB |
| Feature bytes | 1,780,124 | 3,615,900 |

The first comparison was performed sequentially on a shared machine. A separate run during contention had a cv2 p95 of 1,443.93 ms. The old 44-reference regression improved from 118 to 128 first choices in 128 controlled variations. An earlier set of eight different views, used for diagnosis, improved from zero to two. The twelve newly held-out views above are a better indication of what remains difficult. Similar printer bodies, kits and very different angles can still return a sibling or no result. Do not infer product availability from a failed visual match.

The private transport test exercised Miniflare, workerd HTTP service bindings, a real Durable Object, Images metadata (1254 × 1254), a local native Python service and the actual serialization and search endpoints. It checked digest identity, publication and a successful match. A local container adapter stood in for Docker. Wrangler validated the private Worker bundle with container rollout skipped. The default container build was blocked by the missing Docker runtime. No production Worker, database, container or account setting changed.

### Current local integration checks

The release build, all seven asset markers, targeted lint and all three TypeScript checks (application, Worker and tests) passed. The updated build produced a 50.50 kB visual editor chunk (18.84 kB gzip), a 3.98 kB printed-code reader (2.02 kB gzip) and a 316.45 kB barcode chunk (88.25 kB gzip). The main application entry was 206.71 kB (71.56 kB gzip). The native engine passed 16 tests. The 48 targeted TypeScript tests across eight suites passed, including indexed kit numbers, ambiguous siblings, Arabic digits, colour, barcode, upload safety, R2 recovery and private transport. The six index tests include a 105-image simulated cold recovery, concurrent recovery and cv1 rollback. These are focused tests. The earlier full workspace counts below belong to the previous version.

Both 1366 × 900 desktop and 360 × 740 Arabic RTL browser runs passed with the actual compiled storefront. They exercised camera permission denial and reuse, 3× framing, touch, keyboard, suggested crop, reset, JavaScript fallback, late response isolation and a unique variant URL. Desktop used a simulated camera with a startup of 1,912 ms. Time from photo submission to the first response was 2,049 ms on desktop and 455 ms in mobile emulation, one observation each under shared host load. A repeat that explicitly awaited the decoded product and colour thumbnails passed on both screen sizes. Its corresponding times were 2,350 ms, 1,964 ms and 1,899 ms. The local development telemetry collector reported a span export timeout under load. The HTTP checks and both browser passes succeeded. The crop upload was 167,533 bytes. Barcode and colour submitted 40 and 30 bytes of JSON. The two supplied example screenshots produced the expected ZS024 and ZH019 headers. These two particular submissions were intercepted in the browser before transfer. Mapping to options was tested separately with local fixtures. No production availability was checked.

The following measurements include local HTTP, Worker, native CPU where applicable, current pricing and D1 on a disposable three-product store. Reproduce with `scripts/visual-dev/measure.mjs`. First requests went to running processes. The sample is too small for capacity planning.

| Route | First ms | Further requests | Warm p50 ms | Warm p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Barcode | 907.8 | 11 | 32.7 | 41.0 |
| Filament colour | 30.7 | 11 | 30.6 | 37.8 |
| Product photo | 326.5 | 4 | 184.6 | 267.8 |
| Assistant photo | 177.1 | 0 | — | — |

## Earlier release running cv1

All subsequent tables describe the first local implementation before the cv2 upgrade.

### Retrieval on public LEVONIS product media

The initial reference index used 44 different pictures. Twelve products were reserved for manual calibration. Thirty-two held-out products each supplied four queries without file names, text, product codes or EXIF. The separate gallery experiment used eight unindexed assets. A rejection counts as a miss. The calibrated pHash control uses Hamming distance at most 12. See [engine benchmarks](../visual-engine/BENCHMARK.md) for calibration choices, the unconditional pHash comparison and failures by category.

| Experiment | Queries | Top 1 | Top 5 | pHash Top 1 | pHash Top 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original pixels | 32 | 32 | 32 | 31 | 32 |
| Compressed and resized | 32 | 31 | 32 | 31 | 32 |
| Cropped screenshot simulation | 32 | 28 | 28 | 0 | 0 |
| Synthetic perspective and lighting | 32 | 27 | 27 | 0 | 0 |
| Controlled total | 128 | 118 (92.2%) | 119 (93.0%) | 62 | 64 |
| Different gallery assets held outside the index | 8 | 0 | 0 | 0 | 0 |

The combined matcher accepted 0 of 7 out-of-index negatives. The thresholded pHash control accepted 2 of 7. This sample is small. Seven gallery queries were rejected. One A1 gallery query returned a similar Combo starter picture. A label of similar is not evidence that a bundle or a specific variant has been identified. These experiments establish a strong benefit for related pixels, with poor retrieval for unseen compositions. Include every eligible gallery angle and test independently photographed products before enabling a production rollout. No independent phone photographs or physical iOS/Android devices were available.

## Performance

On Windows x64 with one OpenCV thread, the 44-picture index held 1,558,900 bytes of feature data. Extraction took 4.63 seconds and building the in-memory structures took 7.27 ms. The process peaked at 155.7 MiB in the held-out experiment and 324 MiB including preparation of the larger separate gallery images. The native service and HTTP integration were exercised. No Docker or Podman runtime was installed.

| In-process CPU work on 44 references | n | p50 ms | p95 ms |
| --- | ---: | ---: | ---: |
| First query after index loading | 1 | 82.85 | — |
| Warm search | 134 | 52.28 | 78.88 |
| Decode and extraction | 134 | 33.47 | 43.95 |
| Shortlist, geometric checks and scoring | 134 | 23.30 | 35.64 |

The following independent run used `scripts/visual-dev/measure.mjs` on loopback with three local test products. It includes request and response transfer, the Worker, D1, the CPU service where relevant and the time to read the result in Node. The first request of each batch reached an already running process. Warm percentiles use the nearest rank and exclude that first request. Do not subtract the separate 44-image timing from these three-product measurements.

| Route | First ms | Further requests | Warm p50 ms | Warm p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Barcode | 130.5 | 11 | 34.9 | 38.6 |
| Filament colour | 33.5 | 11 | 32.8 | 37.8 |
| Product photo | 244.9 | 4 | 176.6 | 263.5 |
| Assistant photo with no caption | 228.9 | 0 | — | — |

Storage checks use a counted adapter in `tests/visualIndex.test.ts`. A fixture with seven image associations required five distinct feature writes and five private reads to populate the matcher. The subsequent warm searches added zero private reads or writes. Warm index access uses one D1 pointer lookup and one indexed digest query for a positive shortlist. A rejected search omits the latter. These counts exclude ordinary product, membership, quota and pricing queries. Real local D1 and R2 were exercised through the Wrangler launcher. The unauthenticated admin status probe returned 401.

### Release bundle

Raw Vite output for the same base commit `22203d8` and the final local build, before admin asset relocation. Gzip sizes use Node zlib per JavaScript file. Total JavaScript includes lazy routes and administration modules.

| Asset | Previous bytes | Current bytes | Previous gzip | Current gzip |
| --- | ---: | ---: | ---: | ---: |
| Application entry | 206,612 | 206,707 | 71,509 | 71,574 |
| VisualSearch chunk | 28,851 | 43,620 | 10,559 | 16,475 |
| New visual barcode chunk | — | 316,452 | — | 88,252 |
| Pixel bridge | — | 1,701 | — | 984 |
| Pixel worker | — | 1,701 | — | 1,009 |
| All JavaScript, 633 versus 639 files | 13,544,680 | 13,884,168 | 4,452,232 | 4,551,441 |

The standalone Emscripten kernel is 894 bytes. Opening the page and typing did not request the visual editor, visual barcode module, pixel worker, WASM or image index. A confirmed photo produced a 167,533-byte JPEG. The colour and barcode flows sent 30 and 40 bytes of JSON respectively. Text and colour requests contain no customer photo. The public routes return no model, private image key, descriptor or confidence percentage.

### Storefront timing and browser checks

In headless Chrome at 1366 × 900, two starts of the simulated camera took 524 ms and 672 ms. The first confirmed product searches took 1,487 ms and 1,407 ms. The 360 × 740 run took 634 ms for its first product search with camera permission denied and WebAssembly blocked. These single-run observations include browser work and local service calls. They do not establish production percentiles. Reproduce with `scripts/visual-dev/browser.mjs`. Its screenshots go into `scratchpad/visual`.

The browser reached a product match, a filtered filament result and the exact `?v=c%3Alocal-red` variant after resolving the UPC ambiguity. It verified the WebAssembly and JavaScript paths, switched mode while a response was held and checked that the late response was discarded. The desktop checks also exercised a damaged JPEG, a service interruption, text input, Escape and focus restoration.

## Validation scope

* The 14 Python tests cover live HTTP auth, readiness and backpressure, malformed images, signatures, normalized features, matching and index replacement. The optional public-photo cases used the verified downloads.
* The release build passed Vite, all seven live markers and the Worker asset packaging checks. TypeScript checks passed for the application, Worker, tests, workspaces and Studio. All three embedded workflow scripts passed the separate runner check with the CI heap setting of 6,144 MiB after the default heap ran out. Repository ESLint reported 257 warnings and zero errors. The final targeted lint passed. After updating the ownership map, gateway limits and shared headers, all 71 boundary checks and 446 workspace tests passed.
* All 91 distinct targeted TypeScript tests passed across runs. These cover browser tools, D1 and R2 lifecycle, catalogue and support routes, release gates, security headers and traffic limits. The final grouped run passed 88. Three temporary directory renames failed inside the Windows sandbox. Repeating all five `adminAssetDelivery` tests outside that sandbox passed. Price changes and stock falling to zero were also exercised. The unrelated full root suite was outside this run.
* The separate Studio suite passed 434 tests in serial mode and skipped six requiring built Studio assets. The initial parallel run had timed out on a 25 ms MakerWorld save retry. No changes were made to Studio or its tests.
* The browser harness exercises an Arabic RTL storefront in desktop and small-screen headless Chrome. It uses generated barcode pixels, a synthetic solid-colour swatch and a verified store image with a neutral file name. The browser's simulated media device is distinct from physical hardware. HEIC on an actual device remains unverified.
* Real SKU coverage, availability-filter cost on a full palette, peak memory under concurrent production traffic and the 8,192-image service ceiling must be checked against the intended catalogue. A dry run reports incomplete fields. Large deployments require capacity planning and an owned CPU endpoint. No cloud credentials are needed to reproduce the isolated tests.
