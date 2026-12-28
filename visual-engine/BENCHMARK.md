# Visual retrieval benchmark

These are offline experiments on selected real LEVONIS photos. They do not measure the full catalog, an independent phone camera, the browser, a Worker cold start, barcode accuracy or colour search. Run the commands in [README.md](README.md). A fresh run requires network access only for the optional first-party sample download.

## Design

Manifest positions below start at zero. In the first 52 files, the reference set has 44 distinct product photos indexed once each. The 12 calibration targets are positions 0–7, 32 and 35–37. The 32 final targets are positions 8–31, 33, 34 and 38–43. Query variants are generated from each target's normalized pixels, without names, EXIF, SKUs or text search. Each product has a single correct image ID. These are controlled duplicate and transformation tests. The gallery check uses eight additional files, positions 52–59, that never enter the index.

* Original uses a lossless PNG encode of the normalized reference pixels.
* JPEG reduces each dimension to 48% and compresses at quality 36.
* Crop retains width 68% and height 67% with an off-centre crop, simulating a cropped screenshot.
* Synthetic uses perspective warp, reduced illumination, a coloured border and JPEG quality 80. This reuses the underlying pixels.
* Calibration negatives comprise separate products 46, 47 and 48, a black frame and the project's 192 px icon. Final negatives comprise products 44, 45, 49, 50 and 51, a white frame and the project's 512 px icon. These five products are outside the experimental index. The logo is one brand in two resolutions.
* Gallery uses two additional store files each for A1, A1 mini, P1S and AMS lite. Separate file hashes prevent exact file reuse. Gallery assets can share studio artwork with other files. No independent phone photos were available.

## Manual calibration

The original shortlist used eight appearance and six local votes per detector. It included all 48 known targets, averaged 9.06 candidates and produced a 34.55 ms median ranking time on that run. Hash-only recall at four was 31/48 and local-only was 47/48. The union at four reached 48/48. Selecting five appearance and four local votes per detector kept all 48, averaged 6.08 candidates and took 22.86 ms median to rank in the second run. CPU load varied between runs.

On the calibration run, several incorrect secondary printer candidates scored as high as 0.835. The lowest correct resized JPEG scored 0.903. A distributed geometric fit and at least 0.84 with a 0.05 lead are required for a clear match. Weaker but independently supported results require 0.53. Fits with at least 14 inliers, 88% inliers and 5% minimum frame coverage reduce the appearance weight to 40% when a transformation alters the whole-frame hash. Widely spaced corner marks alone cannot establish a fit. The close sibling products and shared photos remain subject to Worker checks. The pHash comparison uses at most 12 differing bits out of 64. The nearest calibration negative was 14 bits away. No threshold was fitted to the final test or gallery outcomes.

The calibrated engine returned the correct target first on 47/48 positives, missing a synthetic view of the screws kit. It accepted 0/5 negatives. The candidate set contained 127/128 known final transformation targets, averaging 6.59 candidates.

## Final counts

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

## Resources

Windows 11 x64, Python 3.12.10, one OpenCV CPU thread. For 44 indexed references the feature payload total was 1,558,900 bytes, excluding transport, manifest, D1 and R2 overhead. Extraction took 4.63 s in the first held-out run. Building the two in-memory local indexes and packing the hash arrays took 7.27 ms. Peak process working set was 147.9 MiB after indexing and 155.7 MiB over the run. This includes runtime, loaded libraries and benchmark overhead. The separate gallery run peaked at 324.0 MiB including preparation of the additional source files.

| Local phase | n | p50 ms | p95 ms |
| --- | ---: | ---: | ---: |
| First search after loading references | 1 | 82.85 | — |
| Warm end to end in process | 134 | 52.28 | 78.88 |
| Warm decode and feature extraction | 134 | 33.47 | 43.95 |
| Warm shortlist, verification and ranking | 134 | 23.30 | 35.64 |

No network or storage requests occur inside these measured queries. Local sample reads and query creation are outside the timed section. HTTP transport, browser preprocessing, private storage hydration and Worker queries need separate integration measurements. A new process also pays import costs. No extrapolation to the live store has been made.
