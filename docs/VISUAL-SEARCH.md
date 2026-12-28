# LEVONIS visual search

This change extends the existing React search field and Hono Cloudflare Worker. The camera and support chat share a private CPU matcher and the same catalogue readers. Text search, cart, checkout, membership, printer package confirmation and order rules still live in the existing application.

## Cloudflare and camera upgrades

The [Cloudflare guide](VISUAL-CLOUDFLARE.md) covers the optional private Service binding, native CPU container, one Durable Object, Images preflight, memory limits, costs and the local workerd exercise. This checkout keeps the ready-to-use origin mode for native development. Use either the private `VISUAL_CPU` binding or an owned `VISUAL_URL` service. When both are set, requests go only to the binding.

The camera now offers 1–3× digital framing. The editor can suggest a crop after checking connected regions in a local preview up to 192 pixels square. The full frame remains the default. The customer can accept, move, resize, fit and undo the suggestion. Keyboard and touch controls share coordinates. Only the submitted crop is checked for a clear printed kit label using the existing local glyph rules. The catalogue resolves hints against indexed options, with suffixes and leading zeroes preserved. Uncertain labels do not force a purchase choice.

## Photo results and filament colour

On a phone, tap the camera icon in an empty search field. Choose product, barcode or filament, then open the camera or select a file. The camera fills the viewport. The shutter captures just the framed region. Flip and torch appear where supported. The album opens the browser file picker. Recent thumbnails are limited to the last three explicit choices in the current mode and are released on mode change or close. The browser never enumerates the device gallery. Moving to another mode closes the previous stream. A switch in the live camera requests a new stream.

The results drawer opens with two columns of existing store cards. Drag the handle down to compare the query and the results. Tap the handle or use the up and down keys to switch positions. The pencil restores the editor with the selected crop or sample. Photo and barcode results can be sorted by displayed price or filtered to available items. Colour results keep their nearest-first order across pages. The product link carries the exact combination in the existing `?v=` format. The product page still validates the selection and obtains its own quote.

Enter `#RRGGBB` in the ordinary search field and choose the filament shortcut, or enter three or six hex digits with an optional hash in colour mode. The picker can sample local photos, copy the value or open a native colour selector. Changing the draft does not start a search. Confirm with Enter or the search button. A reported exact code means the same digital sRGB triplet. It cannot guarantee a printed object's appearance under different light. For best results use a neutral light source and sample an even, opaque part of the material.

The colour endpoint reads visible filament listings, active colour choices, published option swatches, verified public specifications and unambiguous labelled HEX values. A product-wide shade is allowed only when the item has no other colour selector. The comparator favours stronger sources for each selection, computes ΔE₀₀ in Lab D50 and quotes the matching packs against current catalogue rules. Items without an eligible shade remain outside the comparison. A multi-colour item is compared on its documented shade only. The index dry run reports how many variants are missing a usable colour.

Send `{"hex":"#FF0000","filters":{"available":true}}` to the colour route. Fields `brand`, `material` and `finish` come from the response facets. Each page quotes a bounded window of 36 candidates and returns up to 12 selections. Repeat the same request with the returned `next_cursor` as `cursor` until it is null. A filtered page may be empty even when a later window has matches. Restart pagination when the sample or filters change. Results are live and may move if a merchant edits the catalogue.

See [the phone and filament checks](VISUAL-UX.md) for measurements and known limits.

## Operating boundary

The production default is off. Set `VISUAL_ENABLED=1` only in the Worker environment that should serve the feature. Remove the variable or set it to `0` to hide the entry point and stop API searches and scheduled maintenance without dropping data. The existing owner photo setting and daily maximum continue to limit product photos. The old administration key `searchImageAi` is preserved for compatibility. No provider credential is used. The admin panel still groups these controls with other store settings.

Use [the sample environment](../scripts/visual-dev/example.env) for names and defaults. For origin mode configure a LEVONIS-controlled CPU origin in `VISUAL_URL` with no path, username, query or fragment. Outside local loopback use HTTPS. Supply the same random `VISUAL_TOKEN` through the Worker's secret mechanism and the private CPU host's environment. Do not configure a browser variable, reverse proxy body logging, image analytics, request replay, cache or external processor for these routes. Keep the CPU host private. Use a single process or explicitly warm and route replicas as described in [the service guide](../visual-engine/README.md). Hosting CPU, RAM, private connectivity and Cloudflare storage and requests may cost money. No resources or live migrations are provisioned by this checkout.

### Reproduce on a clean checkout

The example commands use PowerShell, Python 3.12 and a recent Node installation. Node 24 satisfies the ZXing package engine declaration. The existing project was also exercised with Node 22.23.4, where npm can warn about that declaration. Keep ports 8787 and 8101 available.

```powershell
npm.cmd ci
npm.cmd ci --prefix studio
py -3.12 -m venv visual-engine/.venv
Set-Location visual-engine
.venv/Scripts/python.exe -m pip install --only-binary=:all: --require-hashes -r requirements.lock
.venv/Scripts/python.exe fetch_sample.py
.venv/Scripts/python.exe -m unittest -v
.venv/Scripts/python.exe benchmark.py cal
.venv/Scripts/python.exe benchmark.py test
.venv/Scripts/python.exe benchmark.py gallery
.venv/Scripts/python.exe evaluate_views.py --legacy
.venv/Scripts/python.exe evaluate_views.py
Set-Location ..
$env:NODE_OPTIONS='--max-old-space-size=6144'
$env:TZ='UTC'
npm.cmd run check
npm.cmd run test:unit -- --suite workspaces
Set-Location studio
node --test --test-concurrency=1 tests/*.test.mjs
Set-Location ..
npm.cmd run build
node --import tsx --test --test-concurrency=2 tests/imageRenderSites.test.ts tests/listingPredicateGuard.test.ts tests/adminAssetDelivery.test.ts tests/visualPixels.test.ts tests/visualSearchUi.test.ts tests/photoCatalog.test.ts tests/visualIndex.test.ts tests/visualCloud.test.ts tests/securityPolicy.test.ts tests/trafficGuard.test.ts tests/assistClaudeHms.test.ts tests/searchImage.test.ts tests/schemaVersion.test.ts
node --import tsx scripts/visual-dev/local.mjs --smoke
node --import tsx scripts/visual-dev/local.mjs
```

On Windows the release tests create and rename temporary directories. Run them in a shell with permission to rename files inside its own temporary directory. To repeat that check separately use `node --import tsx --test --test-concurrency=1 tests/adminAssetDelivery.test.ts`. The heap setting above also applies to `npm.cmd run check:runners`.

The sample fetch downloads only approved public store files and checks their digests. It can be replaced with the owner's matching files under `visual-engine/.measurements/sample`. The second local command stays open. Both commands initialize the local D1 and R2 resources, apply all migrations to the isolated database, seed five example listings with nineteen synthetic colour selections, run the actual pricing writer, start the CPU process, build and activate a version and check A1 retrieval. The local server runs the real Worker without an admin bypass. Open [the local results page](http://127.0.0.1:8787/products?search=lamp), clear the query and choose the camera. Use `visual-engine/.measurements/sample/08.webp` as an A1 photo, `036000291452` for the fixture UPC-A and `#ff0000` for a red sample. Use Ctrl+C to stop the development processes. Re-run the launcher after changes to built assets.

For the automated browser and timing checks run in another terminal. This optional browser harness uses the same Playwright Core convention as the repository's existing end-to-end scripts. Install the runner separately to avoid changing the production lockfile. Use an installed Chrome or set `CHROME_PATH` to its executable. The harness blocks off-origin requests. Allow a fresh minute between repeated runs because the actual rate limits apply.

```powershell
npm.cmd install --prefix scratchpad/visual-runner --no-audit --no-fund playwright-core@1.55.0
$env:NODE_PATH=(Resolve-Path scratchpad/visual-runner/node_modules).Path
$env:CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe'
node --import tsx scripts/visual-dev/browser.mjs
node scripts/visual-dev/measure.mjs
```

A checked-in binary is provided. To rebuild the isolated kernel, activate Emscripten 7.0.5, run `node scripts/visual-dev/build-pixels.mjs` at the repository root, then run `node --import tsx --test tests/visualPixels.test.ts`. The build accepts `EMCC_PY` pointing to emcc.py if the SDK is outside PATH. No Python image packages are included in the browser or Worker.

## Index lifecycle

[Visual index operations](VISUAL-INDEX.md) covers local bindings, snapshot consistency, D1 predicates, private artifacts, resumption, failure recovery and rollback. Migration `0273_visual_index.sql` adds version, mapping, file and control tables, supporting indexes and change triggers. Migration `0274_visual_choices.sql` adds only indexes to existing catalogue tables. Apply both in migration order before enabling. The local launcher applies them automatically. The production source of truth remains the existing DB and public product gallery. Image URLs from requests, quarantined objects, private files and external URLs are never accepted for indexing.

On an authorized installation use an existing administrator session. Set `VISUAL_ORIGIN` to the installation origin and supply `VISUAL_COOKIE` privately as the session Cookie header. Run the following from the repository root, replacing identifiers with values returned by the CLI. Activation is explicit. Rollback pauses automatic updates until the next validated activation.

```sh
node scripts/visual-index.mjs health
node scripts/visual-index.mjs dry-run
node scripts/visual-index.mjs build
node scripts/visual-index.mjs status
node scripts/visual-index.mjs resume VERSION
node scripts/visual-index.mjs activate VERSION
node scripts/visual-index.mjs rollback PREVIOUS
```

## Data contracts

| Request | Data sent | How results are obtained |
| --- | --- | --- |
| GET `/api/search/visual/status` | No picture or query | Only the public on/off state |
| POST `/api/search/visual/product` | Confirmed crop as JPEG, PNG or WebP | Index candidates, live gallery mapping, visibility checks, prices and availability |
| POST `/api/search/visual/barcode` | JSON with code and format | Exact live SKU, external codes and active merchant option fields. Neither QR navigation nor URL fetching |
| POST `/api/search/visual/colour` | JSON with sRGB hex, optional filters and a page cursor | Manufacturer or merchant swatches in the filament catalogue ranked by ΔE00 |
| POST `/api/support/assistant` | Confirmed resized image in `photo` and optional caption | Same private image matcher, existing public product cards and the previous conversation's product context |
| POST `/api/search/image` | Legacy resized data URL | Compatibility bridge with the same private matcher. Legacy image translation is disabled |

Customer search images and their fingerprints never enter D1, R2, the search-term index, analytics, service-worker caches or logs. Non-GET requests take the network-only path in `public/sw.js`. Chat previews use transient object URLs. A legacy `photo_key` cannot submit a support attachment to the matcher or a text provider. Files sent explicitly as ticket attachments still use the existing private ticket flow. The unrelated text-only assistant remains available. The app never sends a barcode image or an eyedropper image for recognition. Multiple symbols and the UPC-A / zero-prefixed EAN-13 ambiguity require an explicit choice. GTIN check digits are validated. Code 128 carries general product strings. An exact unique result opens the existing `?v=` variant URL.

The customer editor preflights 20 MiB, 36 megapixels and the project's dimension restrictions, uses a workspace up to 2048 pixels on the longest edge and submits a JPEG up to 1280 pixels and 2 MiB. HEIC needs actual native decoding or the customer receives conversion guidance. The browser samples a clipped 9×9 neighbourhood and ignores transparent pixels. Camera access follows an explicit action. The server sniffs and fully decodes allowed formats under separate byte, dimension, aspect ratio, frame count, timeout and concurrency guards. Search photo limits are six per minute and forty per day per caller, with the existing shop-wide cap of 300 per UTC day by default. Barcode and colour allow thirty requests per minute per mode. See the service guide for CPU limits, source size and error handling.

Edit merchant product SKU, combination SKU, option SKU and colour HEX in the existing product form. The import path continues to populate `product_external_ids` and `product_option_value_swatches`. Missing data is reported by the administrator's dry run. No colour is sampled from packaging. The palette uses stored material and finish attributes or explicit names in the catalogue. It skips missing and invalid HEX values. A gradient or multi-colour filament can only be compared by its documented swatch. Light, gloss, screens and transparent surfaces can change perceived colour. No identical model, kit, nozzle size or stock count is asserted from a shared photograph. If no clear match is available the customer can refine the crop or search by text.

## Tool and verification map

| Tool | Implementation | Verification |
| --- | --- | --- |
| OpenCV and imgproc | `visual-engine/vision.py` and `matcher.py`, sRGB normalization, grayscale, HSV histogram, contours and shape matching | `visual-engine/test_engine.py` and `benchmark.py` |
| ORB and SIFT | Independent candidate votes with binary Hamming and float32 L2 | Engine detector, descriptor and geometric tests |
| FLANN and RANSAC | KD-tree nearest neighbours, ratio test, homography support, spread and reprojection checks | Engine geometric tests and held-out crops |
| OpenCV Contrib | `cv2.img_hash` BlockMeanHash from the sole headless cv2 wheel | Engine serialization and hash comparisons |
| ImageHash | pHash, dHash, colorhash and crop-resistant segment distances | Engine unit tests and two pHash baselines |
| ZXing Browser and ZXing JS | `visualBarcode.ts` uses canvas readers, typed hints and five formats | `tests/visualSearchUi.test.ts` and browser scan |
| Color.js | `worker/lib/visual/colour.ts` adapts sRGB to Lab D50 and uses public CIEDE2000 | `tests/photoCatalog.test.ts` reference pair, equality, sorting, filters |
| WebAssembly and Emscripten | `pixels.c`, `visualPixels.worker.ts` and `visualPixelCore.ts` use a transparent-aware box filter and histograms | `tests/visualPixels.test.ts` byte equality and blocked-WASM mobile flow |
| Cloudflare Workers SDK and Wrangler | `scripts/visual-dev/local.mjs` starts the Worker with local bindings | Local smoke, browser and measure scripts |
| D1 and R2 | `worker/lib/visual/indexing` and migrations 0273–0274 | `tests/visualIndex.test.ts` and real local Worker, D1, R2 and CPU service |

License texts for browser dependencies and Color.js are distributed in `public/visual-licenses.txt`. The Python lock and [license review](../visual-engine/README.md) cover native and transitive components. See [measurements and limits](VISUAL-RESULTS.md) and [engine evaluation](../visual-engine/BENCHMARK.md).
