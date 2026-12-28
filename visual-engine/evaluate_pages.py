"""Local multi-product page benchmark. Ground truth stays outside retrieval."""
from hashlib import sha256
import json
from pathlib import Path
from time import perf_counter

from PIL import Image, ImageDraw, ImageOps
from benchmark import convert, photo, negatives, timing, peak_mb
from matcher import Catalog
from vision import decode, encode, extract, unpack, SOURCE_LIMIT

FANS = Path(".measurements/fans")
PRIMARY = 11


def fan(i):
    return (FANS / f"{i:02}.webp").read_bytes()


def composite(images, seed, grid=False):
    """Vary margins, chrome, overlays and background. Never render a product name."""
    width, height = (390, 844) if seed % 2 else (432, 892)
    color = ("#fafafa", "#ffffff", "#17181b")[seed % 3]
    page = Image.new("RGB", (width, height), color)
    draw = ImageDraw.Draw(page)
    offset = 58 + (17*seed % 52)
    draw.rounded_rectangle((28, 20, width-36, offset-9), 16, fill="#b4b9be")
    draw.ellipse((width-79, 25, width-58, 46), fill="#737b87")

    def paste(i, x, y, n):
        tile = ImageOps.contain(images[i], (n, n), Image.Resampling.LANCZOS)
        page.paste(tile, (x+(n-tile.width)//2, y+(n-tile.height)//2))

    if not grid:
        margin = (0, 17, 34, 6)[seed % 4]
        side = width-2*margin
        paste(0, margin, offset, side)
        draw.ellipse((margin+4, offset+4, margin+32, offset+32), fill="#727477")
        offset += side+13
        draw.rounded_rectangle((12, offset, width-113, offset+16), 6, fill="#707580")
        offset += 54
    span = width//2 - 12
    for row in range(3 if grid else 2):
        for col in range(2):
            x = col*(width//2) + 6
            i = (0 if grid else 1) + row*2 + col
            paste(i, x, offset, span)
            draw.rectangle((x+5, offset+span+6, x+span-28, offset+span+17), fill="#c4c5cb")
            draw.rectangle((x+5, offset+span+24, x+span-83, offset+span+35), fill="#ff702f")
        offset += span + 52
    return convert(page, "JPEG", quality=68+seed%17)


def run():
    labels = [line.split()[1] for line in Path("fan_sample.txt").read_text("ascii").splitlines()]
    data = [fan(i) for i in range(PRIMARY)] + [photo(i) for i in (8, 10, 12, 13, 17, 22, 28, 38, 39, 41, 43)]
    digest = [sha256(raw).hexdigest() for raw in data]
    assert len(set(digest)) == len(data)
    table = {}
    for key, raw in zip(digest, data):
        blob = encode(extract(raw, SOURCE_LIMIT), bytes.fromhex(key))
        table[key] = unpack(blob, key)
    gallery = Catalog(table)
    primary = [decode(raw, SOURCE_LIMIT) for raw in data[:PRIMARY]]
    metrics, times = {}, []

    def query(body):
        start = perf_counter()
        result = gallery.search_image(body)
        times.append((perf_counter()-start)*1000)
        return result["status"], [digest.index(c["id"]) for c in result["candidates"]]

    for group in ("individual", "leading", "grid", "other_photo"):
        records = []
        for i in (range(PRIMARY, len(labels)) if group == "other_photo" else range(PRIMARY)):
            if group == "other_photo":
                raw = fan(i)
                assert sha256(raw).hexdigest() not in table
                target = labels[:PRIMARY].index(labels[i])
                body = convert(decode(raw, SOURCE_LIMIT))
            elif group == "individual":
                target, body = i, convert(primary[i])
            else:
                sequence = [(i+3*j) % PRIMARY for j in range(6)]
                ordered = [primary[j] for j in sequence]
                target, body = i, composite(ordered, i, grid=group == "grid")
            status, ids = query(body)
            records.append((target, status, ids))
        if group == "grid":
            # Equal peers have no unique intent. Count top-row coverage and false certainty.
            hits = [len({i, (i+3) % PRIMARY}.intersection(ids[:5])) for i, _, ids in records]
            metrics[group] = dict(n=len(hits), either=sum(n > 0 for n in hits), both=hits.count(2),
                                  resolved=sum(s == "match" for _, s, _ in records))
        else:
            metrics[group] = dict(n=len(records), top1=sum(i in ids[:1] for i, _, ids in records),
                                  top5=sum(i in ids[:5] for i, _, ids in records),
                                  wrong_match=sum(i not in ids[:1] and s == "match" for i, s, ids in records))
    metrics["negatives"] = [name for name, raw in negatives("test") if query(raw)[1]]
    print(json.dumps(dict(metrics=metrics, first_ms=round(times[0], 1),
                          warm_ms=timing(times[1:]), peak_mib=peak_mb())))


if __name__ == "__main__":
    run()
