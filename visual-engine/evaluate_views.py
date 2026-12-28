"""Offline partial and unseen view protocol. No filenames enter the matcher."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from time import perf_counter

from benchmark import CAL, TEST, convert, photo, timing, peak_mb, negatives
from vision import decode, encode, extract, unpack, SOURCE_LIMIT, Image, PROCESSING
from matcher import Catalog
from PIL import ImageDraw

EXTRA_IDS = (11, 13, 14, 15, 16, 18)


def transforms(data):
    pixels = decode(data, SOURCE_LIMIT)
    pixels.thumbnail((480, 480))
    w, h = pixels.size
    yield "partial", convert(pixels.crop((.27*w, .22*h, .73*w, .69*h)), "JPEG", quality=70)
    canvas = Image.new("RGB", (412, 780), (241, 243, 249))
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((0, 0, 411, 101), fill="#1c2135")
    draw.rounded_rectangle((21, 39, 390, 80), radius=6, fill="#d8dde8")
    pixels.thumbnail((313, 313))
    canvas.paste(pixels, ((412-pixels.width)//2, 163))
    for i in range(4):
        draw.rectangle((30, 503+37*i, 318-28*i, 517+37*i), fill="#657380")
    draw.rounded_rectangle((20, 681, 392, 748), radius=10, fill="#147560")
    yield "screenshot", convert(canvas, "JPEG", quality=76)


def run(legacy=False):
    refs, identity, nbytes = {}, {}, 0
    for i in (*CAL, *TEST, *range(60, 66)):
        data = photo(i)
        digest = sha256(data)
        ident = digest.hexdigest()
        assert ident not in identity
        identity[ident] = EXTRA_IDS[i-60] if i >= 60 else i
        blob = encode(extract(data, SOURCE_LIMIT, legacy=legacy), digest.digest())
        nbytes += len(blob)
        refs[ident] = unpack(blob, ident)
    catalog = Catalog(refs)
    summary = {}
    times, failures = [], []

    def check(group, answer, data):
        start = perf_counter()
        out = catalog.search_image(data)
        times.append((perf_counter()-start)*1000)
        products = list(dict.fromkeys(identity[x["id"]] for x in out["candidates"]))
        row = summary.setdefault(group, [0, 0, 0, 0])
        row[0] += 1
        row[1] += answer in products[:1]
        row[2] += answer in products[:5]
        row[3] += (out["status"] == "match" and answer not in products[:1])
        if answer not in products[:1]:
            failures.append([group, answer, out["status"], products[:5]])

    for i in TEST:
        for kind, data in transforms(photo(i)):
            check(kind, i, data)
    for i, answer in enumerate(EXTRA_IDS*2, 66):
        data = photo(i)
        assert sha256(data).hexdigest() not in refs
        check("multiview", answer, convert(decode(data, SOURCE_LIMIT)))
    false_accepts = [label for label, data in negatives("test")
                     if catalog.search_image(data)["candidates"]]
    print(json.dumps(dict(negative_false_accepts=false_accepts, processing="cv1" if legacy else PROCESSING, sample_top1_top5_mistaken_matches=summary,
                          refs=len(refs), bytes=nbytes, first_ms=round(times[0], 1),
                          warm_ms=timing(times[1:]), peak_mib=peak_mb(), failures=failures)))


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--legacy", action="store_true", help="Rebuild and query the cv1 baseline")
    run(parser.parse_args().legacy)
