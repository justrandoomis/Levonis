# Camera, colour and multi-product verification

Read [the operating guide](VISUAL-SEARCH.md) for installation, dependencies, the feature switch, bindings, migration order, dry runs, rollback and tool coverage. [The private CPU guide](VISUAL-CLOUDFLARE.md) covers optional Cloudflare configuration. This release reuses the cv2 gallery format. Existing cv2 snapshots do not need new image descriptors. It adds no cloud resource, schema migration or external recognition call.

## What changed

| Area | Implementation | Verification |
| --- | --- | --- |
| Live view | `SearchCamera.tsx` and `useSearchCamera.ts` frame a full mobile viewport with capture, scan and filament modes. The gallery contains only session thumbnails. | Real Chromium media API with a simulated input, denial and stopping tracks across switches. |
| Search and results | `FieldExtras.tsx`, `LiveSearchPanel.tsx` and `searchKit.tsx` keep the HEX shortcut in the on-demand panel. `VisualTray.tsx` presents the selected sample or crop and the two-column store cards. | Keyboard and pointer drawer transitions, selection links, decoded card thumbnails and small-screen layout. |
| Swatch | `VisualEditor.tsx` measures a local median via the existing Worker kernel. `HexField.tsx` supports a colour control, entry and copy. | The supplied fan screenshot stayed inside Chromium. A second pixel read sorted each channel of the same 9×9 area independently and matched all three bytes. The test sent no search request for that image. |
| Options | `worker/lib/visual/choices.ts` and `colour.ts` select and rank active shades. `visualQuotes` in `worker/routes/products.ts` maps combinations to live prices and stock. | Published swatches, references hidden from the response, inactive options, exact codes, manufacturer precedence, pack labels, 35 complete pack choices split 12 + 12 + 11 and continuation after 36 unavailable shades and a five-listing local Worker. |
| Multi-product images | `visual-engine/vision.py` and `matcher.py` use image geometry and bounded CPU comparisons. | See [the controlled benchmark](../visual-engine/BENCHMARK.md) for dataset boundaries and cost. |

The original store card, selection parameter, membership, pricing, quantity and purchase checks still control opening a listing and buying a specific option. A typed colour has no effect on ordinary text searches unless the customer selects the shortcut.

## Local integration checks

The preview applies the repository migrations to disposable Wrangler bindings. Five public product images were resolved through R2. The data set contains two printers and three example filament listings with nineteen synthetic colour choices. These measurements describe local software. They carry no statement about which products or colours the live shop has.

The initial D1 test exposed a compound SELECT error after the same query passed in Node SQLite. A separate materialized selector query now keeps the sources within local D1 limits. The launcher validates the actual palette and the red selection before starting the Worker. The browser test verifies a second page without duplicate purchase links, invalid HEX without a request, three-digit conversion, Bambu Lab and eSUN filters and cancellation during a pending filter request.

### Commands after setup

```powershell
$env:TZ='UTC'
$env:NODE_OPTIONS='--max-old-space-size=6144'
npm.cmd run build
node --import tsx --test --test-concurrency=1 tests/visualCloud.test.ts tests/visualIndex.test.ts tests/visualPixels.test.ts tests/visualSearchUi.test.ts tests/photoCatalog.test.ts tests/searchImage.test.ts tests/adminAssetDelivery.test.ts tests/imageStoredCap.test.ts tests/listingPredicateGuard.test.ts tests/liveSearchGhost.test.ts tests/overlayViewportFit.test.ts tests/bundleBudget.test.ts
node node_modules/typescript/bin/tsc -p worker/tsconfig.json --pretty false
node node_modules/typescript/bin/tsc -p tests/tsconfig.json --pretty false
node node_modules/typescript/bin/tsc --noEmit --pretty false
Push-Location visual-engine
.venv/Scripts/python.exe -m unittest -v
Pop-Location
$env:VISUAL_LOCAL_PORT='8801'
node --import tsx scripts/visual-dev/local.mjs
```

In a second shell, configure Chrome and Playwright using [the operating guide](VISUAL-SEARCH.md). Run the commands below. For optional tests point `VISUAL_TEST_ZS024` and `VISUAL_TEST_ZH019` at local JPEG screenshots and `VISUAL_TEST_COLOUR` at an opaque upright sRGB JPEG below the editor's 2048-pixel resizing threshold. The two printed-label requests are intercepted before transfer. No private photo is included in this delivery.

```powershell
$env:VISUAL_LOCAL_PORT='8801'
node --import tsx scripts/visual-dev/browser.mjs
node scripts/visual-dev/measure.mjs
```

## Measurements

Local HTTP checks against a running Worker, local D1, local R2 and the in-process gallery. The first call in this run followed the browser checks. The service was already warm. Times are milliseconds. The assistant query used the same catalogue sample and resolved the A1 product link.

| Path | First | Further requests | Warm p50 | Warm p95 |
| --- | ---: | ---: | ---: | ---: |
| Barcode | 268.9 | 11 | 33.4 | 49.5 |
| Filament | 49.9 | 11 | 32.9 | 35.7 |
| Confirmed product photo | 211.5 | 4 | 195.5 | 204.4 |
| Assistant photo | 199.9 | 0 | — | — |

Two-column fan grids returned both top-row items among the first five candidates in 9 of 11 cases, up from 3 of 11. Lead images remained first in 11 of 11. Only one of seven distinct additional fan views was first. For the separate 50-image reference set, partial JPEGs ranked first in 30 of 32 cases, synthetic screenshots in 32 of 32 and distinct views in 4 of 12. Five of the twelve distinct views appeared among the first five. Seven negative queries produced no false acceptances. The controlled 44-reference run found all 128 transformed positives first. These sets are small. Do not generalize them to physical phone photography or a complete live gallery.

The preview is an Arabic RTL storefront in desktop and mobile Chromium emulation. The synthetic camera feed is green. A denied camera and a blocked WebAssembly fetch are exercised independently from the normal desktop path. Real iOS Safari, physical Android cameras, flash and lens switching, native HEIC decoding, full-catalogue latency and production entitlements remain unverified. No production deployment was performed.

## Build and browser observations

The focused runs passed 107 distinct TypeScript cases across twelve files and all 18 Python tests. Later successful reruns of individual checks replace earlier failures in this count. TypeScript checks passed for the application, Worker and tests. The final additional availability test was also exercised directly with the TypeScript test runner. Focused ESLint, the asset packer and all seven live markers passed. Tests specific to unrelated store features were outside these focused runs.

The production build reports 25.46 kB gzip for the lazy visual search chunk versus 18.84 kB in the previous build. It reports 71.32 kB for the application entry versus 71.56 kB previously. The optional printed-code and barcode chunks measure 2.02 and 88.30 kB. The existing budget checks use their own level-9 gzip measurement. Public styles total 61399 bytes of 61,440 allowed. The remaining 41 bytes leave little room for new global styles. Product opening uses 284.9 KiB of 285 allowed. No limits were raised.

In the final local browser run the simulated desktop camera became ready in 783 ms. The first confirmed photo returned in 1761 ms at 1366 × 900 and 1641 ms at 360 × 740. Each is a single observation. The mobile run first denied camera access, then explicitly granted it for a full-viewport simulated capture and scan. The final browser checks also cover the normal WebAssembly path, forced JavaScript fallback, a delayed response, a failed fetch, the typed HEX shortcut and a barcode resolving to the red variant. The HTTP table above was measured separately against the same local fixtures and Worker before the final UI size reductions.
