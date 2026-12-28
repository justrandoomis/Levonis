"""Offline benchmark. No internet, training, query cache or product metadata."""
import argparse
from collections import defaultdict
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from time import perf_counter
import sys

from vision import SOURCE_LIMIT, cv, decode, encode, extract, np, unpack
from matcher import Catalog, HASH_K, LOCAL_K
from PIL import Image

SAMPLE = Path(".measurements/sample")
CAL = tuple(range(8)) + (32, 35, 36, 37)
TEST = tuple(range(8, 32)) + (33, 34, 38, 39, 40, 41, 42, 43)
NEGATIVE = {"cal": (46, 47, 48), "test": (44, 45, 49, 50, 51)}
GALLERY = (8, 8, 10, 10, 12, 12, 17, 17)
PHASH_LIMIT = 12


def peak_mb():
    if sys.platform == "win32":
        import ctypes
        counters = (ctypes.c_size_t * 11)()
        ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1),
                                                 ctypes.byref(counters), ctypes.sizeof(counters))
        size = counters[1 if ctypes.sizeof(ctypes.c_size_t) == 8 else 2]
    else:
        import resource
        size = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024)
    return round(size/1024**2, 1)


def photo(number):
    return (SAMPLE / f"{number:02}.webp").read_bytes()


def convert(image, fmt="PNG", **options):
    stream = BytesIO()
    image.save(stream, format=fmt, **options)
    return stream.getvalue()


def variants(data):
    # No filenames, EXIF, SKU or query digest enter matching. Generate queries from pixels.
    image = decode(data, SOURCE_LIMIT)
    w, h = image.size
    yield "original", convert(image)
    yield "jpeg", convert(image.resize((round(.48*w), round(.48*h))), "JPEG", quality=36)
    yield "crop", convert(image.crop((round(.15*w), round(.18*h), round(.83*w), round(.85*h))))
    corners = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    tilted = np.float32([[.18*w, .08*h], [.90*w, .20*h], [.79*w, .91*h], [.07*w, .77*h]])
    mat = cv.getPerspectiveTransform(corners, tilted)
    warped = cv.warpPerspective(np.asarray(image), mat, (w, h), borderValue=(83, 98, 74))
    yield "synthetic", convert(Image.fromarray(cv.convertScaleAbs(warped, alpha=.72, beta=7)),
                               "JPEG", quality=80)


def negatives(split):
    for i in NEGATIVE[split]:
        yield f"unseen-{i}", convert(decode(photo(i), SOURCE_LIMIT))
    yield "blank", convert(Image.new("RGB", (400, 300), "white" if split == "test" else "black"))
    size = "512" if split == "test" else "192"
    logo = next(Path("../public/icons").glob(f"icon-{size}.*.png"))
    yield "logo", convert(decode(logo.read_bytes()))


def timing(samples):
    return dict(n=len(samples), p50=round(float(np.percentile(samples, 50)), 2),
                p95=round(float(np.percentile(samples, 95)), 2))


def run(split):
    ids, table, total = {}, {}, 0
    start = perf_counter()
    for i in CAL + TEST:
        data = photo(i)
        digest = sha256(data)
        blob = encode(extract(data, SOURCE_LIMIT), digest.digest())
        ids[i] = digest.hexdigest()
        table[ids[i]] = unpack(blob, ids[i])
        total += len(blob)
    after_features = perf_counter()
    catalog = Catalog(table)
    after_load = perf_counter()
    summary = dict(split=split, refs=len(table), bytes=total, feature_s=round(after_features-start, 2),
                   load_ms=round(1000*(after_load-after_features), 2), peak_index_mib=peak_mb())
    results = defaultdict(list)
    times, cpu, extraction, candidate_counts = [], [], [], []
    recalls = defaultdict(list)
    wrong = []

    def evaluate(data, target, key, group):
        trace = {}
        start = perf_counter()
        query = extract(data)
        middle = perf_counter()
        out = catalog.search(query, trace)
        end = perf_counter()
        times.append((end-start)*1000)
        cpu.append((end-middle)*1000)
        extraction.append((middle-start)*1000)
        ph = trace["ph"]
        order = np.argsort(-ph, kind="stable")
        unconditional = [catalog.ids[i] for i in order]
        baseline = [catalog.ids[i] for i in order if ph[i] >= 1-PHASH_LIMIT/64]
        actual = [item["id"] for item in out["candidates"]]
        if target is not None:
            row = catalog.ids.index(target)
            for k in (1, 2, 4, 6, 8, 12):
                union = set(trace["hashes"][:k] + trace["orb"][:k] + trace["sift"][:k])
                recalls[f"hash{k}"].append(row in trace["hashes"][:k])
                recalls[f"local{k}"].append(row in (trace["orb"][:k] + trace["sift"][:k]))
                recalls[f"union{k}"].append(row in union)
            union = set(trace["hashes"][:HASH_K] + trace["orb"][:LOCAL_K] + trace["sift"][:LOCAL_K])
            candidate_counts.append(len(union))
            recalls["selected"].append(row in union)
            results[group].append([int(target in values[:k]) for values in (actual, baseline, unconditional) for k in (1, 5)])
        else:
            results[group].append([int(bool(actual)), int(bool(baseline))])
        if (target is None and actual) or (target is not None and actual[:1] != [target]):
            wrong.append((key, group, out["status"], [
                {**item, "id": next(i for i, v in ids.items() if v == item["id"])}
                for item in out["candidates"][:2]]))
        if split == "cal":
            print(key, group, round((1-ph[order[0]])*64),
                  [x["score"] for x in out["candidates"][:3]], out["status"], flush=True)

    if split == "gallery":
        for i, target in enumerate(GALLERY, 52):
            data = photo(i)
            assert sha256(data).hexdigest() not in table
            evaluate(convert(decode(data, SOURCE_LIMIT)), ids[target], i, "gallery")
    else:
        for i in CAL if split == "cal" else TEST:
            for group, data in variants(photo(i)):
                evaluate(data, ids[i], i, group)
        for key, data in negatives(split):
            evaluate(data, None, key, "negative")
    summary.update(
        counts={k: [len(rows), *np.sum(rows, axis=0).tolist()] for k, rows in results.items()},
        recall={k: sum(items) for k, items in recalls.items()},
        mean_candidates=round(float(np.mean(candidate_counts)), 2),
        cold_ms=round(times[0], 2), warm_ms=timing(times[1:]), rank_ms=timing(cpu[1:]),
        extract_ms=timing(extraction[1:]), peak_mib=peak_mb(), errors=wrong)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("split", choices=("cal", "test", "gallery"))
    run(parser.parse_args().split)
