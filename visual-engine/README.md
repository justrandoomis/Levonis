# LEVONIS private visual matcher

Run this service on a LEVONIS-controlled CPU host. The only callers are the authenticated indexing and search handlers. The browser never talks to it. There is no database, model, remote inference, external image fetch, user identifier, product metadata or runtime file store in the matcher.

## Local start

From this directory on Windows with Python 3.12 and uv, run the following in PowerShell. Use the same freshly generated VISUAL_TOKEN value for the Worker secret, in a local file ignored by Git. The token must remain server-side.

```powershell
uv venv --python 3.12
uv pip sync --require-hashes --only-binary :all: requirements.lock
uv pip check
$env:VISUAL_TOKEN = .venv/Scripts/python.exe -c "import secrets;print(secrets.token_urlsafe(36))"
.venv/Scripts/python.exe service.py
```

On Linux or macOS use `.venv/bin/python`. For a system without uv, create a Python 3.12 virtual environment with `python -m venv .venv` and run `python -m pip install --require-hashes --only-binary=:all: -r requirements.lock` inside it. To deliberately refresh pins, review the wheel notices below, run `uv pip compile requirements.in -o requirements.lock --python-version 3.12 --universal --generate-hashes` and re-run all checks. Bump both PROCESSING and MAGIC in `vision.py` and rebuild the catalog for any change to the feature representation, its preprocessing or its dependencies.

## Deployment boundary

```sh
docker build -t levonis-visual:cv2 .
docker run --rm --read-only --cap-drop ALL --security-opt=no-new-privileges \
  -e VISUAL_TOKEN -p 127.0.0.1:8099:8099 levonis-visual:cv2
```

Set the secret in the parent environment or inject it from a secret manager. Bind the local port only to loopback. On a separate owned host expose only an authenticated HTTPS route through a private gateway to this service. Disable request and response body logging, header capture, caching, tracing of inputs, proxy retry of customer requests and outbound internet access. Restrict accepted request sizes and connection duration there too. The only network request in the container health check goes to loopback. Docker and Podman were unavailable on the test host. The Python process and real HTTP routes were exercised natively. No infrastructure was provisioned. A dedicated CPU host, memory for the two serving versions plus staging, private transport and R2 operations can add charges. Size and price depend on actual corpus, traffic and provider.

Use a single Uvicorn process per endpoint. State is process-local. For multiple replicas, hydrate each one before routing traffic or route index updates and queries to the same replica. The service requires no writable volume. After a restart, a missing version yields HTTP 409 and the Worker restores it from private R2 before retrying. GET /ready means the process is available. Check its versions array to establish readiness of a particular catalog.

| Environment variable | Default | Scope |
| --- | --- | --- |
| VISUAL_TOKEN | Required | Bearer secret of at least 32 printable ASCII characters |
| VISUAL_HOST, VISUAL_PORT | 127.0.0.1, 8099 | Container overrides host to 0.0.0.0 |
| VISUAL_QUERY_BYTES | 2097152 | Compressed query, also bounded by the Worker |
| VISUAL_SOURCE_BYTES | 8388608 | Compressed private catalog image |
| VISUAL_PIXELS, VISUAL_SIDE | 16000000, 8192 | Decoded image caps, minimum side 16 and maximum aspect 24 |
| VISUAL_CONCURRENCY | 2 | In-flight body reads and CPU jobs per instance |
| VISUAL_RPM | 180 | Sliding one-minute allowance for all authenticated POSTs combined. Pace indexing to leave capacity for search |
| VISUAL_TIMEOUT | 6 | Seconds for reading a body and separately for feature or query processing |
| VISUAL_BUILD_TIMEOUT | 60 | Seconds for publishing one batch. The Worker can time out earlier |
| VISUAL_MAX_ENTRIES | 8192 | Hard guard on distinct images per version. Measure memory and runtime on the intended hardware before increasing |

Timeouts return 504. A native operation already executing runs to completion with its concurrency slot held. An expired publication cannot replace an older snapshot. A 429 indicates capacity or the request budget has been reached. No query is stored or logged. Decoder buffers, query evidence and intermediates are confined to the request or its still-running bounded job. Set conservative process limits, especially for untrusted compressed input.

## Rolling upgrade

The cv2 engine reads homogeneous LCV1 snapshots and publishes their exact settings in the compatible list on /ready. It retains the original cv1 preprocessing, feature budgets, ratios, shortlist sizes and ranking path for those snapshots. New extraction always writes LCV2. Use a fresh version with fresh features for a rebuild. Do not reuse binary records across processing versions. Any mixed snapshot is rejected. Keep the prior immutable snapshot until indexing and activation succeed. If rolling back to cv1, switch the Worker pointer first. An old engine cannot parse LCV2. Each publication request still accepts 8 MiB including base64 expansion, so size batches by encoded bytes.

## Protocol

Use Authorization Bearer on every request. Only send raw image bytes or JSON batches, with no content encoding. Responses have Cache-Control no-store. HTTP 401 indicates an invalid secret, 413 oversized content, 422 invalid pixels, 400 malformed batches, and 409 an unavailable version, incomplete batch or missing reusable entry. A successful search includes a Server-Timing measurement of processing wall time in milliseconds excluding body transfer.

| Endpoint | Behavior |
| --- | --- |
| GET /ready | Returns readiness, processing version, settings and the two most recently published version IDs with image counts |
| POST /v1/features | Takes trusted catalog JPEG, PNG or WebP and returns a bounded LCV2 binary record. It contains the source SHA-256, dimensions, counts, hashes, histogram, optional contour, keypoint locations, native descriptors and a 96 × 96 absolute Laplacian edge map, with an integrity digest. No pickle or archive parsing |
| POST /v1/index/{version} | JSON includes total unique image count, reset, final and entries, optionally base. An entry has an id equal to the lowercase hex source SHA-256, plus data as base64. Omit data only for reuse of that id from base. Limit 512 entries and 8 MiB per request |
| POST /v1/search/{version} | Takes raw query JPEG, PNG or WebP and returns status match, similar or none and only accepted candidate IDs, ranking scores and evidence. No score is a probability |

Start a version with reset true. Replays of the same immutable version merge by digest. A different version with reset true starts new staging. Serialize competing builds at the Worker. Final publication requires exactly total unique, validated entries. An invalid or incomplete batch leaves serving snapshots intact. Only two published snapshots are retained. D1 and the Worker determine the active pointer, publication, current price, stock, options, shared-image ambiguity and deduplication. The engine cannot infer packaging or nozzle dimensions.

## Offline verification

```powershell
.venv/Scripts/python.exe -m unittest -v
.venv/Scripts/python.exe fetch_sample.py
.venv/Scripts/python.exe -m unittest -v
.venv/Scripts/python.exe benchmark.py cal
.venv/Scripts/python.exe benchmark.py test
.venv/Scripts/python.exe benchmark.py gallery
.venv/Scripts/python.exe evaluate_views.py --legacy
.venv/Scripts/python.exe evaluate_views.py
.venv/Scripts/python.exe fetch_sample.py --fans
.venv/Scripts/python.exe evaluate_pages.py
```

The first test command runs entirely offline and skips one optional store-photo test. The opt-in fetcher reads the 78 public LEVONIS gallery keys in `sample.txt` on levonis-iq.com. The separate `--fans` option fetches 18 unique public gallery files listed in `fan_sample.txt` for multi-product page tests. It refuses redirects, non-gallery paths, files above 8 MiB, non-WebP and SHA-256 mismatches. Photos stay under the ignored `.measurements/sample` and `.measurements/fans` directories. Their rights remain with their owners. No external image license or redistribution right is assumed. Only the digest paths and product labels are checked in. Running the fetcher again uses validated local copies. If a public URL is retired, use the corresponding authorized catalog export with the same digest. All tests and benchmarks run locally. Matchers see only pixels and reference feature arrays keyed by opaque digests. No filename, EXIF, code or slug enters a query. The benchmark ground truth is held separately. [BENCHMARK.md](BENCHMARK.md) gives measured results and limitations for both protocols.

| Implementation | Verification |
| --- | --- |
| Pillow and ImageCms in vision.decode | Pixels verifies orientation before stripping metadata, sRGB ICC conversion, alpha on white, unchanged proportions, bounded dimensions, signatures, corrupt files and animation rejection |
| ImageHash pHash, dHash, colorhash and crop_resistant_hash plus cv.img_hash.blockMeanHash | Matching tests each binary Hamming slice, padding and segment-specific distance. Segments match their nearest counterpart within 12 bits, with missing coverage penalized |
| ORB WTA_K=2 with BF Hamming, SIFT float32 with FLANN KD-tree L2 | Matching checks both independent votes, two actual neighbors, ratio and uniqueness. Pixels tests exact descriptor round-trip. SIFT storage uses its integral byte values. cv2 uses spatially distributed points and square roots of L1-normalized float32 SIFT histograms before L2 retrieval. ORB remains binary |
| calcHist, compareHist, findContours and matchShapes | Matching checks identical shape and histogram, missing shape reweighting and rejection of colour-only evidence. Ambiguous contours retain full-frame extraction |
| RANSAC homography and distributed alternatives | Matching tests outliers, coverage, collapse, reflection, concentration, no planar fit and same-image ties. A mask over the border only affects secondary colour evidence |
| Partial screenshots and multiview | Catalog.search_image checks for a prominent upper photo or a pair of equal product cards on tall screenshots. It can re-read up to two crops with more source detail. An uncertain layout falls back to full-frame search and an ordinary inset if needed. Each digest survives only once at its highest score. Affine RANSAC can corroborate a small crop using local edge correlation over the aligned overlap. Tests include a pasted logo, a partial query and an inset |
| Interior detail | outline_profile compares 24 × 24 maps of object-relative internal edges. Up to three additional candidates can be verified. A proposed candidate still needs contour, colour, ORB and SIFT evidence with spatial coverage. Legacy indexes skip this step |
| IndexStore and HTTP service | AtomicIndex and Loopback exercise replay, rollback, stale dependencies, timeouts, authorization, malformed inputs, backpressure, no-store and search end to end |
| Network isolation | Matching patches socket connections to fail during retrieval. The service contains no HTTP client. The opt-in fixture fetcher and tests are excluded from the image |

## Dependency and license review

Only `opencv-contrib-python-headless` provides cv2. The pinned distribution includes general-purpose optional components such as DNN and example Haar cascade files. The pipeline never loads them, trains anything, makes model calls, runs OCR, uses OpenCL or calls external services. OpenCV threading and BLAS thread count are limited to one per job. ImageHash uses SciPy for the DCT, and NumPy for array arithmetic. PyWavelets is required by the ImageHash distribution. Uvicorn uses h11 and Click. No other optional extras are installed in the isolated environment.

| Pinned distributions | Notice inventory from installed wheels |
| --- | --- |
| opencv-contrib-python-headless 4.14.0.94 | MIT packaging, Apache-2.0 OpenCV, bundled third-party notices including FFmpeg in LICENSE-3RD-PARTY.txt |
| ImageHash 4.3.2, Pillow 12.3.0 | BSD-2-Clause and MIT-CMU |
| NumPy 2.5.5, SciPy 1.18.1, PyWavelets 1.10.0 | BSD-3-Clause and component notices for NumPy and SciPy, MIT and BSD-3-Clause for PyWavelets |
| Uvicorn 0.58.0, Click 8.5.1, h11 0.16.0 | BSD-3-Clause, BSD-3-Clause and MIT |

The Docker image preserves package and bundled component notices. Review the target platform's wheel notices and redistribution obligations, including those of bundled native libraries, before sharing any image outside the organization. Source files include no vendored wheels or proprietary binaries.
