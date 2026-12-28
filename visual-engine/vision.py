"""Bounded CPU feature extraction. This module never opens a path or a URL."""
import hashlib
from dataclasses import dataclass
from io import BytesIO
import os
import struct
import warnings

# Set before NumPy loads, including when imported by a test runner.
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["OPENCV_OPENCL_RUNTIME"] = "disabled"

import cv2 as cv
import imagehash
import numpy as np
from PIL import Image, ImageCms, ImageOps

cv.setNumThreads(1)
cv.ocl.setUseOpenCL(False)
# Corrupt EXIF or ICC data must never appear in logs.
warnings.filterwarnings("error", category=UserWarning, module=r"PIL\..*")

PROCESSING = "cv2"
SIDE = 480
ORB_LIMIT, SIFT_LIMIT, SEGMENTS = 448, 368, 6
EDGE_SIDE = 96
LEGACY_SETTINGS = {
    "space": "sRGB", "alpha": "#ffffff", "side": SIDE, "orientation": "exif",
    "orb": 300, "wtaK": 2, "sift": 176, "blockMeanMode": 0,
    "hashSize": 8, "colorBits": 3, "cropSegments": SEGMENTS,
    "cropSide": 80, "minSegment": 48, "gray": "RGB2GRAY",
    "opencv": cv.__version__, "imagehash": imagehash.__version__,
    "pillow": Image.__version__,
}
SETTINGS = dict(LEGACY_SETTINGS, orb=ORB_LIMIT, sift=SIFT_LIMIT, edgeSide=EDGE_SIDE,
                spatialGrid=6, siftContrast=.018, rootSift=True)
MAX_PIXELS = int(os.getenv("VISUAL_PIXELS", "16000000"))
MAX_SIDE = int(os.getenv("VISUAL_SIDE", "8192"))
QUERY_LIMIT = int(os.getenv("VISUAL_QUERY_BYTES", "2097152"))
SOURCE_LIMIT = int(os.getenv("VISUAL_SOURCE_BYTES", "8388608"))
SCHEMA = struct.Struct("<4s32sHHHHHH")
# Fixed widths, no pickle, unbounded decompression or object arrays.
MAGIC = b"LCV2"


class BadImage(ValueError):
    pass


def check_dimensions(w, h):
    if min(w, h) < 16 or max(w, h) > MAX_SIDE or w*h > MAX_PIXELS or max(w, h) > 24*min(w, h):
        raise BadImage()


def signature(data):
    # WebP's decoder may allocate during Image.open, so inspect its dimensions first.
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        if len(data) < 30 or int.from_bytes(data[4:8], "little") + 8 != len(data):
            raise BadImage()
        kind = data[12:16]
        if kind == b"VP8X" and not data[20] & 2:
            check_dimensions(1 + int.from_bytes(data[24:27], "little"),
                             1 + int.from_bytes(data[27:30], "little"))
        elif kind == b"VP8L" and data[20] == 0x2f:
            size = int.from_bytes(data[21:25], "little")
            check_dimensions(1 + (size & 16383), 1 + ((size >> 14) & 16383))
        elif kind == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
            w, h = struct.unpack_from("<HH", data, 26)
            check_dimensions(w & 16383, h & 16383)
        else:
            raise BadImage()
        return "WEBP"
    if data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9"):
        return "JPEG"
    if data.startswith(b"\x89PNG\r\n\x1a\n") and data.endswith(b"IEND\xaeB\x60\x82"):
        return "PNG"
    raise BadImage()


def decode(data: bytes, limit=QUERY_LIMIT, *, side=SIDE) -> Image.Image:
    """Same full-frame pipeline for gallery and customer crop, without retaining metadata."""
    if not data or len(data) > limit:
        raise BadImage()
    fmt = signature(data)
    try:
        if fmt == "PNG":
            with Image.open(BytesIO(data), formats=[fmt]) as test:
                check_dimensions(*test.size)
                if "loop" in test.info or test.is_animated:
                    raise BadImage()
                test.verify()
        with Image.open(BytesIO(data), formats=[fmt]) as src:
            check_dimensions(*src.size)
            if getattr(src, "n_frames", 1) != 1 or src.format != fmt:
                raise BadImage()
            src.load()
            ImageOps.exif_transpose(src, in_place=True)
            profile = src.info.get("icc_profile")
            if profile is not None and len(profile) > 512 * 1024:
                raise BadImage()
            alpha = src.convert("RGBA").getchannel("A") if src.has_transparency_data else None
            if profile:
                base = src if src.mode in ("RGB", "L", "CMYK") else src.convert("RGB")
                rgb = ImageCms.profileToProfile(base, BytesIO(profile), ImageCms.createProfile("sRGB"),
                                                outputMode="RGB")
            else:
                rgb = src.convert("RGB")
            if alpha is not None:
                opaque = Image.new("RGB", rgb.size, "white")
                opaque.paste(rgb, mask=alpha)
                rgb = opaque
            rgb.info.clear()
            rgb.thumbnail((side, side), Image.Resampling.LANCZOS)
            return rgb
    except Exception:
        # Some codecs raise plugin-specific errors containing data from the image.
        raise BadImage() from None


@dataclass(frozen=True, slots=True)
class Points:
    xy: np.ndarray
    desc: np.ndarray


@dataclass(frozen=True, slots=True)
class Features:
    size: tuple[int, int]
    hashes: np.ndarray
    crops: np.ndarray
    hist: np.ndarray
    shape: np.ndarray
    orb: Points
    sift: Points
    edges: np.ndarray | None = None


def points(gray, detector, limit, columns, dtype, balanced=False):
    keypoints, descriptors = detector.detectAndCompute(gray, None)
    if descriptors is None:
        return Points(np.empty((0, 2), np.float32), np.empty((0, columns), dtype))
    order = sorted(range(len(keypoints)), key=lambda i: -keypoints[i].response)
    if balanced:
        # Spread strong corners across cells instead of spending most of the
        # descriptor budget on one wordmark. Prioritize central cells within each round.
        h, w = gray.shape
        ranks = {}
        counts = {}
        for i in order:
            x, y = keypoints[i].pt
            cell = (int(6*x/w), int(6*y/h))
            distance = max(abs(x/w-.5), abs(y/h-.5))
            ranks[i] = counts.get(cell, 0) * (1.8 if distance > .38 else 1)
            counts[cell] = counts.get(cell, 0) + 1
        order.sort(key=ranks.get)
    order = order[:limit]
    return Points(np.array([keypoints[i].pt for i in order], np.float32), descriptors[order])


def appearance(rgb, gray):
    # Contours only inform ranking when a single large, enclosed boundary is visible.
    edges = cv.Canny(cv.GaussianBlur(gray, (5, 5), 1), 30, 90)
    closed = cv.morphologyEx(edges, cv.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    contours, _ = cv.findContours(closed, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    contours = sorted(contours, key=cv.contourArea, reverse=True)
    shape, mask = np.empty((0, 2), np.int32), None
    if contours:
        main = contours[0]
        area = cv.contourArea(main)
        x, y, w, h = cv.boundingRect(main)
        if (0.075 < area / gray.size < 0.88 and min(x, y) > 1 and
                x + w < gray.shape[1]-1 and y + h < gray.shape[0]-1 and
                (len(contours) == 1 or area > cv.contourArea(contours[1])*2)):
            poly = cv.approxPolyDP(main, 0.006 * cv.arcLength(main, True), True)
            if 3 <= len(poly) <= 128:
                shape = poly.reshape(-1, 2)
                mask = cv.drawContours(np.zeros_like(gray), [main], -1, 255, cv.FILLED)
    if mask is None:
        # Suppress the border's contribution only to the auxiliary colour statistic.
        mask = cv.ellipse(np.zeros_like(gray), tuple(n//2 for n in gray.shape[::-1]),
                          tuple(round(n*.46) for n in gray.shape[::-1]), 0, 0, 360, 255, -1)
    hsv = cv.cvtColor(rgb, cv.COLOR_RGB2HSV)
    hist = cv.calcHist([hsv], [0, 1, 2], mask, [12, 4, 4], [0, 180, 0, 256, 0, 256])
    return cv.normalize(hist, None, 1, 0, cv.NORM_L1).flatten(), shape


def extract(data: bytes, limit=QUERY_LIMIT, *, legacy=False) -> Features:
    return describe(decode(data, limit), legacy)


def describe(image, legacy=False):
    cv.setRNGSeed(17)
    rgb = np.asarray(image)
    gray = cv.cvtColor(rgb, cv.COLOR_RGB2GRAY)
    mono = Image.fromarray(gray)
    ph = imagehash.phash(mono, hash_size=8)
    dh = imagehash.dhash(mono, hash_size=8)
    ch = imagehash.colorhash(image, binbits=3)
    block = cv.img_hash.blockMeanHash(gray, mode=0)
    hashes = np.concatenate([np.packbits(ph.hash), np.packbits(dh.hash), np.packbits(ch.hash),
                             block.ravel()])
    segments = imagehash.crop_resistant_hash(
        mono, hash_func=imagehash.dhash, segmentation_image_size=SETTINGS["cropSide"],
        min_segment_size=SETTINGS["minSegment"], limit_segments=SEGMENTS)
    crops = np.stack([np.packbits(h.hash) for h in segments.segment_hashes])
    hist, contour = appearance(rgb, gray)
    if legacy:
        orb = points(gray, cv.ORB_create(nfeatures=300, WTA_K=2, edgeThreshold=16), 300, 32, np.uint8)
        sift = points(gray, cv.SIFT_create(nfeatures=176), 176, 128, np.float32)
        return Features(image.size, hashes, crops, hist, contour, orb, sift)
    orb = points(gray, cv.ORB_create(nfeatures=900, WTA_K=2, edgeThreshold=12),
                 ORB_LIMIT, 32, np.uint8, True)
    sift = points(gray, cv.SIFT_create(nfeatures=1000, contrastThreshold=.018),
                  SIFT_LIMIT, 128, np.float32, True)
    small = cv.resize(gray, (EDGE_SIDE, EDGE_SIDE), interpolation=cv.INTER_AREA)
    # Local contrast independent of gradient polarity. Never store a thumbnail.
    edges = cv.convertScaleAbs(cv.Laplacian(small, cv.CV_32F, ksize=3), alpha=.55)
    return Features(image.size, hashes, crops, hist, contour, orb, sift, edges)


def panels(image):
    """One bounded second view for a photo inset in page chrome. Keep original too."""
    gray = cv.cvtColor(np.asarray(image), cv.COLOR_RGB2GRAY)
    edges = cv.Canny(gray, 35, 90)
    closed = cv.morphologyEx(edges, cv.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    outlines, _ = cv.findContours(closed, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    for outline in sorted(outlines, key=cv.contourArea, reverse=True)[:4]:
        x, y, w, h = cv.boundingRect(outline)
        if not (.09 < w*h/gray.size < .78 and min(w, h) >= 90 and .5 < w/h < 2):
            continue
        if cv.contourArea(outline)/(w*h) < .88 or np.count_nonzero(edges[y:y+h, x:x+w]) < .025*w*h:
            continue
        yield image.crop((x+1, y+1, x+w-1, y+h-1))
        return


def page_regions(image):
    """Locate a prominent photo or a row of equal peers in a tall product page.

    Use edge activity and spacing rather than names, text recognition or a
    fixed screenshot template. A lone isolated product stays on the usual path.
    """
    w, h = image.size
    if w < 100 or h < 1.25*w:
        return []
    gray = cv.cvtColor(np.asarray(image), cv.COLOR_RGB2GRAY)
    edges = cv.Canny(cv.GaussianBlur(gray, (3, 3), .7), 24, 70)
    # The column gutter is often just a handful of pixels after downsampling.
    gap = max(3, int(w*.018))
    joined = cv.morphologyEx(edges, cv.MORPH_CLOSE, np.ones((gap, gap), np.uint8))
    contours, _ = cv.findContours(joined, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    objects = []
    for contour in contours:
        x, y, width, height = cv.boundingRect(contour)
        if (min(width, height) < .145*w or not .42 < width/height < 2.45 or
                height > 1.28*w or y > .86*h):
            continue
        area = edges[y:y+height, x:x+width]
        if np.count_nonzero(area) < .030*area.size:
            continue
        objects.append((x + width/2, y + height/2, width, height))
    objects.sort(key=lambda r: r[1])
    for cx, cy, bw, bh in objects:
        if cy > .62*h:
            break
        # Paired cards should be separated by a narrow gutter, not just
        # disjoint pieces of a single logo or two arbitrary product parts.
        for u, v, aw, ah in objects:
            if not (cx < .40*w and u > .60*w and .32*w < u-cx < .66*w
                    and abs(v-cy) < .12*w and max(ah, bh) < .59*w
                    and min(ah, bh) > .50*max(ah, bh)):
                continue
            lower_row = any(other[1] > max(cy, v)+.36*w for other in objects)
            if lower_row:
                return [square_region(w, h, px, py, .49*w) for px, py in ((cx, cy), (u, v))]
        # Require a second visual row. The bottom row is context and must
        # not outrank the main product even when its textures are sharper.
        if (.27*w < cx < .73*w and max(bw, bh) >= .36*w and
                any(r[1] > cy + .50*bh + .14*w for r in objects)):
            side = min(w, max(.71*w, 1.26*max(bw, bh)))
            return [square_region(w, h, cx, cy, side)]
    return []


def square_region(width, height, cx, cy, side):
    side = int(side)
    x = min(width-side, max(0, round(cx - side/2)))
    y = min(height-side, max(0, round(cy - side/2)))
    return x, y, x+side, y+side


def page_crops(data, preview, regions):
    # Recover native detail before resizing each candidate. The first pass
    # already validated the same immutable bytes, including decompressed size.
    source = decode(data, side=SIDE*3)
    scale_x, scale_y = source.width/preview.width, source.height/preview.height
    for box in regions[:2]:
        tile = source.crop(tuple(round(p * (scale_x if i%2 == 0 else scale_y))
                                 for i, p in enumerate(box)))
        tile.thumbnail((SIDE, SIDE), Image.Resampling.LANCZOS)
        yield tile


def encode(feature: Features, digest: bytes) -> bytes:
    head = SCHEMA.pack(MAGIC if feature.edges is not None else b"LCV1", digest, *feature.size, len(feature.crops), len(feature.shape),
                       len(feature.orb.xy), len(feature.sift.xy))
    # OpenCV's native SIFT values are integral in [0,255]. Store losslessly, match as float32.
    arrays = (feature.hashes, feature.crops, feature.hist.astype("<f4"), feature.shape.astype("<u2"),
              feature.orb.xy.astype("<f4"), feature.orb.desc, feature.sift.xy.astype("<f4"),
              feature.sift.desc.astype(np.uint8))
    if feature.edges is not None:
        arrays += (feature.edges,)
    result = head + b"".join(x.tobytes() for x in arrays)
    return result + hashlib.sha256(result).digest()


def unpack(data: bytes, ident: str) -> Features:
    if not SCHEMA.size + 32 < len(data) <= 131072 or hashlib.sha256(data[:-32]).digest() != data[-32:]:
        raise ValueError()
    magic, digest, w, h, n, c, o, s = SCHEMA.unpack_from(data)
    if magic == b"LCV1" and (o > 300 or s > 176):
        raise ValueError()
    if (magic not in (MAGIC, b"LCV1") or digest.hex() != ident or not 1 <= n <= SEGMENTS or
            c > 128 or c in (1, 2) or o > ORB_LIMIT or s > SIFT_LIMIT or not 0 < min(w, h) <= max(w, h) <= SIDE):
        raise ValueError()
    cursor = SCHEMA.size

    def take(rows, cols=1, dtype="u1"):
        nonlocal cursor
        array = np.frombuffer(data, dtype=dtype, count=rows*cols, offset=cursor)
        cursor += array.nbytes
        if dtype == "<f4" and not np.isfinite(array).all():
            raise ValueError()
        return array.reshape(rows, cols) if cols != 1 else array

    hashes, crops, hist, contour = take(54), take(n, 8), take(192, dtype="<f4"), take(c, 2, "<u2")
    orb = Points(take(o, 2, "<f4"), take(o, 32))
    sift = Points(take(s, 2, "<f4"), take(s, 128).astype(np.float32))
    edges = take(EDGE_SIDE, EDGE_SIDE) if magic == MAGIC else None
    if (cursor + 32 != len(data) or not .99 < hist.sum() < 1.01 or hist.min() < 0 or
            any((xy < 0).any() or (xy >= [w, h]).any() for xy in (orb.xy, sift.xy, contour))):
        raise ValueError()
    return Features((w, h), hashes, crops, hist, contour.astype(np.int32), orb, sift, edges)
