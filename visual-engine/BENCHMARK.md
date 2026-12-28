# Visual retrieval benchmark

## Mobile pages and fan grids

Run `fetch_sample.py`, `fetch_sample.py --fans` and `evaluate_pages.py` with the isolated Python interpreter as shown in [README.md](README.md). The second fixture manifest contains 11 public LEVONIS fan listing images plus 7 distinct additional gallery files from 5 of those listings. Another 11 products from the earlier store sample act as distractors. Duplicate gallery digests are excluded. No real customer screenshots, private assets or names are used for ranking.

The page benchmark uses synthetic phone layouts made from public product photos. The lead layout shows a large photo above two-column recommendations. The grid layout gives equal space to six products. Width, margin, chrome height, background, overlay and JPEG quality vary. The first two gallery items visible on each grid count as peers. No one choice is assumed correct. Development used unrelated printer scenes and generated patterns. The fan layouts and seven additional fan files were reserved for comparison to revision b7f0ad7 with the same renderer and manifest. The independent files can share underlying artwork. This test does not measure live camera performance or another store's service.

| Outcome | b7f0ad7 | Updated cv2 |
| --- | ---: | ---: |
| Isolated fan ranked first | 11/11 | 11/11 |
| Lead fan ranked first above recommendations | 11/11 | 11/11 |
| At least one top-row fan in the first five | 6/11 | 9/11 |
| Both top-row fans in the first five | 3/11 | 9/11 |
| Grid incorrectly resolved to a single certain choice | 0/11 | 0/11 |
| Other gallery photo ranked correctly first or in the first five | 1/7 | 1/7 |
| False accepts on the earlier seven negatives | 0/7 | 0/7 |

The new method checks edge density, object spacing and alignment between neighboring cards on tall images. It recovers up to two higher-detail regions from the original bytes. A strong lead image takes priority over lower recommendations. Equal cards remain similar choices. Full-frame fallback is retained if automatic localization cannot establish a result. The engine cannot identify intent among equal cards. An explicit crop remains important. A second candidate path normalizes internal object edges within a clear contour, and up to three extra candidates can be verified per view. Shape-only or colour-only matches cannot qualify. No stored feature or processing version changed.

The improvement was concentrated in grid handling. Two grids still missed both top-row items and alternate fan photos remained difficult. Index eligible gallery assets and preserve ambiguity. A broader sample is needed before estimating novel-angle or out-of-catalog accuracy.

| In-process timing and memory for 22 references | b7f0ad7 | Updated cv2 |
| --- | ---: | ---: |
| First query after indexing (ms) | 151.5 | 170.6 |
| Warm p50 / p95 for 46 queries (ms) | 151.69 / 288.85 | 144.52 / 394.47 |
| Peak working set (MiB) | 174.8 | 174.9 |

These measurements include image decode and processing. They exclude fixture generation, indexing, HTTP, browser and storage. Shared host load varied. The extra crops increase worst-case work. No latency guarantee is implied.

The 50-reference rerun of `evaluate_views.py` retained 30/32 first-place partials, 32/32 first-place simulated screenshots, and 4/12 first-place and 5/12 Top-5 additional gallery files. There were zero false accepts on the seven negatives. First query 156.0 ms, warm p50 / p95 240.23 / 672.05 ms, peak 170.7 MiB. The same page changes improved the paired-grid case without a measurable gain on these distinct gallery files.

The 44-reference full-frame rerun of `benchmark.py test` retained all 128 controlled first choices and zero false accepts on seven negatives. The 12-bit pHash baseline returned 62/128 first choices and two false accepts. First query 427.87 ms, warm p50 / p95 193.68 / 1,041.24 ms under host contention, peak 165.4 MiB. The reported shortlist size and recall in this protocol refer to hash and keypoint candidates before the optional interior path.

For the exact b7f0ad7 page comparison, run the same `evaluate_pages.py` from a directory with that revision's `matcher.py`, `vision.py` and `benchmark.py`, keeping the current directory at the visual-engine root for the two fixture manifests and cached images. The `--legacy` flag in the separate views protocol selects the older cv1 reader.

## Earlier cv2 results

The new protocol in `evaluate_views.py` limits the catalog to 44 primary photos plus a second catalog photo for each of six products (manifest entries 60–65). This gives 50 distinct digests for 44 products. Product grouping happens after ranking, outside the engine. No catalog labels, filenames, query digests, EXIF or test IDs enter the matcher. Features are serialized and reloaded using each version's own settings. The unmodified 853fddc engine and the legacy reader in `evaluate_views.py --legacy` returned the same baseline rankings and misses.

* Partial JPEG queries use a central 46% width by 47% height crop compressed at quality 70, retaining about 22% of the pixels. The other 32 queries put the reference on an artificial 412 × 780 screen with page bars, a button and varied spacing. The screenshots here are generated from reference pixels. Independent phone captures were unavailable.
* The new multiview group uses twelve previously unseen public store files (66–77) from A2L, H2C, H2S, X2D, Snapmaker U1 and AMS 2 Pro. Each model has two indexed and two held-out gallery files. Every query file digest must be absent from the catalog. These are additional gallery assets and may share underlying product artwork.
* Partial and synthetic screen transformations were defined before the new matcher was evaluated. The original gallery failure set (52–59) was used for diagnosis, so its rerun is a regression check. The 12 additional gallery files were held out. No hyperparameters or retrieval decisions were changed after reading their results.

| Query family | Count | cv1 Top-1 / Top-5 | cv2 Top-1 / Top-5 |
| --- | ---: | ---: | ---: |
| Partial JPEG | 32 | 14 / 14 | 30 / 30 |
| Synthetic screenshot | 32 | 18 / 18 | 32 / 32 |
| Separate multiview files | 12 | 4 / 4 | 4 / 5 |

The two missed partials were PLA matte and an uninterruptible power supply. No incorrect first choice was marked as a clear match in these 76 queries. Alternate artwork remains difficult. The twelve additional gallery queries included two H2S files for which H2C was suggested as similar. On one X2D query an X2D starter kit ranked above the intended product among similar items. Five queries returned none. The browser must preserve uncertainty and never infer a kit or variant from these results.

The new engine distributes ORB and SIFT across a 6 × 6 grid, applies RootSIFT before KD-tree matching, and checks the correlation of aligned local edge responses after an affine RANSAC fit. A full frame remains available even when the service detects an inset. At most one extra view is considered. Inset and partial-only evidence cannot independently force a clear match. Six whole-frame and five candidates per local path limit the rerank to 16 images per view. The versioned schema and the cv1 reader keep incompatible features apart.

| Resource in 50-reference protocol | cv1 | cv2 |
| --- | ---: | ---: |
| Serialized bytes | 1,780,124 | 3,615,900 |
| First search after loading (ms) | 56.3 | 63.8 |
| Warm p50 / p95, 75 searches (ms) | 100.65 / 239.54 | 101.57 / 252.65 |
| Peak process working set (MiB) | 157.5 | 169.8 |

Running the seven earlier negative queries through the full 50-reference search path, including the optional panel fallback in cv2, produced 0/7 false accepts in both versions. These extra queries are outside the timed section.

The table reports sequential runs of the legacy and current reader. An earlier run had warm p50 / p95 of 62.17 / 107.60 ms for cv1 and 227.29 / 1,443.93 ms for cv2 during host contention. These are in-process measurements on a shared Windows 11 host with varying concurrent development load. The first query is a partial image. Disk reads, test image generation, network, storage and Worker time are excluded. Increased descriptor counts and the optional second pass cost memory and CPU. These samples cannot establish a deployment latency guarantee.

## cv2 regression on the earlier 44-reference protocol

The four controlled transformations returned the expected image first in 128/128 queries, compared with 118/128 for cv1. Calibration gave 48/48. Accepted negatives remained 0/7 in the test and 0/5 in calibration. At the same 12-bit limit, pHash alone ranked 62/128 first on the test and returned 2/7 false accepts. The full-frame shortlist included 128/128 targets with an average 8.34 candidates. These measurements use `benchmark.py` to isolate one view without the optional panel pass.

The eight previously inspected gallery assets improved from 0/8 to 2/8 first choices, both AMS lite. Five queries were rejected. One A1 image again produced an A1 Combo starter suggestion as similar. Only five correct references reached the shortlist. Additional indexed views remain essential, particularly where product artwork differs significantly. Avoid automatically signing off a variant, kit or nozzle size on appearance alone.

| Full-frame cv2 cost | Result |
| --- | ---: |
| Binary payload for 44 refs | 3,147,188 bytes |
| Feature creation / packing indexes | 10.28 s / 27.30 ms |
| First search after indexing | 271.31 ms |
| Warm p50 / p95, 134 searches | 237.32 / 444.19 ms |
| Warm feature extraction p50 / p95 | 89.88 / 204.37 ms |
| Warm ranking p50 / p95 | 139.99 / 312.50 ms |
| Peak test / separate gallery run working set | 166.0 / 334.2 MiB |

## Historical cv1 measurements and original protocol

These are offline experiments on selected real LEVONIS photos. They do not measure the full catalog, an independent phone camera, the browser, a Worker cold start, barcode accuracy or colour search. Run the commands in [README.md](README.md). A fresh run requires network access only for the optional first-party sample download.

### Design

Manifest positions below start at zero. In the first 52 files, the reference set has 44 distinct product photos indexed once each. The 12 calibration targets are positions 0–7, 32 and 35–37. The 32 final targets are positions 8–31, 33, 34 and 38–43. Query variants are generated from each target's normalized pixels, without names, EXIF, SKUs or text search. Each product has a single correct image ID. These are controlled duplicate and transformation tests. The gallery check uses eight additional files, positions 52–59, that never enter the index.

* Original uses a lossless PNG encode of the normalized reference pixels.
* JPEG reduces each dimension to 48% and compresses at quality 36.
* Crop retains width 68% and height 67% with an off-centre crop, simulating a cropped screenshot.
* Synthetic uses perspective warp, reduced illumination, a coloured border and JPEG quality 80. This reuses the underlying pixels.
* Calibration negatives comprise separate products 46, 47 and 48, a black frame and the project's 192 px icon. Final negatives comprise products 44, 45, 49, 50 and 51, a white frame and the project's 512 px icon. These five products are outside the experimental index. The logo is one brand in two resolutions.
* Gallery uses two additional store files each for A1, A1 mini, P1S and AMS lite. Separate file hashes prevent exact file reuse. Gallery assets can share studio artwork with other files. No independent phone photos were available.

### Manual calibration

The original shortlist used eight appearance and six local votes per detector. It included all 48 known targets, averaged 9.06 candidates and produced a 34.55 ms median ranking time on that run. Hash-only recall at four was 31/48 and local-only was 47/48. The union at four reached 48/48. Selecting five appearance and four local votes per detector kept all 48, averaged 6.08 candidates and took 22.86 ms median to rank in the second run. CPU load varied between runs.

On the calibration run, several incorrect secondary printer candidates scored as high as 0.835. The lowest correct resized JPEG scored 0.903. A distributed geometric fit and at least 0.84 with a 0.05 lead are required for a clear match. Weaker but independently supported results require 0.53. Fits with at least 14 inliers, 88% inliers and 5% minimum frame coverage reduce the appearance weight to 40% when a transformation alters the whole-frame hash. Widely spaced corner marks alone cannot establish a fit. The close sibling products and shared photos remain subject to Worker checks. The pHash comparison uses at most 12 differing bits out of 64. The nearest calibration negative was 14 bits away. No threshold was fitted to the final test or gallery outcomes.

The calibrated engine returned the correct target first on 47/48 positives, missing a synthetic view of the screws kit. It accepted 0/5 negatives. The candidate set contained 127/128 known final transformation targets, averaging 6.59 candidates.

### Final counts

Each cell gives Top-1 and Top-5 counts. A rejected query misses both. The second baseline accepts the nearest pHash even at large Hamming distance. In benchmark JSON, positive rows contain sample count followed by these three pairs. Negative rows contain sample count and two false-accept counts.

| Sample | n | Combined | pHash at 12 bits | pHash always ranked |
| --- | ---: | ---: | ---: | ---: |
| Original | 32 | 32 / 32 | 31 / 32 | 31 / 32 |
| JPEG | 32 | 31 / 32 | 31 / 32 | 31 / 32 |
| Crop | 32 | 28 / 28 | 0 / 0 | 2 / 7 |
| Synthetic | 32 | 27 / 27 | 0 / 0 | 2 / 9 |
| Four controlled variants | 128 | 118 / 119 | 62 / 64 | 66 / 80 |
| Separate gallery files | 8 | 0 / 0 | 0 / 0 | 0 / 0 |

False acceptance was 0/7 (0%) combined and 2/7 (28.6%) for pHash at the calibrated threshold. This small sample cannot establish a population error rate. Unthresholded pHash always produces a result.

The resized high-flow hotend returned the standard-flow hotend first, with both marked similar and a gap of 0.00011. Four crops were rejected for AMS lite, AMS 2 Pro, PLA matte and textured plate. Five synthetic views were rejected for H2C, AMS 2 Pro, PETG translucent, textured plate and a print tool base. On distinct gallery files only two true references reached the shortlist. The matcher rejected seven queries. It labeled the remaining A1 query similar to an A1 Combo starter image and did not establish a match. This is a serious limitation for unindexed views. Index all eligible gallery angles and avoid inferring a bundle from visual similarity.

### Resources

Windows 11 x64, Python 3.12.10, one OpenCV CPU thread. For 44 indexed references the feature payload total was 1,558,900 bytes, excluding transport, manifest, D1 and R2 overhead. Extraction took 4.63 s in the first held-out run. Building the two in-memory local indexes and packing the hash arrays took 7.27 ms. Peak process working set was 147.9 MiB after indexing and 155.7 MiB over the run. This includes runtime, loaded libraries and benchmark overhead. The separate gallery run peaked at 324.0 MiB including preparation of the additional source files.

| Local phase | n | p50 ms | p95 ms |
| --- | ---: | ---: | ---: |
| First search after loading references | 1 | 82.85 | — |
| Warm end to end in process | 134 | 52.28 | 78.88 |
| Warm decode and feature extraction | 134 | 33.47 | 43.95 |
| Warm shortlist, verification and ranking | 134 | 23.30 | 35.64 |

No network or storage requests occur inside these measured queries. Local sample reads and query creation are outside the timed section. HTTP transport, browser preprocessing, private storage hydration and Worker queries need separate integration measurements. A new process also pays import costs. No extrapolation to the live store has been made.
