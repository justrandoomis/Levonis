"""Fast offline tests using generated geometry. Optional public photo regression."""
import base64
from dataclasses import replace
from hashlib import sha256
import json
import socket
from time import monotonic
import unittest
from unittest.mock import patch

from benchmark import SAMPLE, convert, photo, variants
from evaluate_views import transforms
from evaluate_pages import composite
from vision import page_regions, page_crops
from matcher import outline_profile
from matcher import (Catalog, Geometry, good_neighbors, hash_signals, local_signals,
                     rank_pair, verify_geometry)
from service import Conflict, IndexStore
from vision import (Image, ImageCms, BadImage, SCHEMA, cv, decode, encode, extract, np, unpack,
                    EDGE_SIDE, LEGACY_SETTINGS, panels)


def pattern(seed=401):
    rng = np.random.default_rng(seed)
    canvas = np.full((370, 380, 3), 243, np.uint8)
    cv.rectangle(canvas, (31, 43), (351, 318), (41, 75, 50), 5)
    for _ in range(130):
        center = tuple(map(int, rng.integers(60, 304, size=2)))
        cv.circle(canvas, center, int(rng.integers(2, 14)), tuple(map(int, rng.integers(0, 199, 3))), -1)
    return Image.fromarray(canvas)


def entry(data):
    digest = sha256(data)
    encoded = encode(extract(data), digest.digest())
    return {"id": digest.hexdigest(), "data": base64.b64encode(encoded).decode()}


class Pixels(unittest.TestCase):
    def test_orientation_alpha_srgb_and_metadata(self):
        source = Image.new("RGBA", (90, 60), (100, 20, 10, 0))
        source.putpixel((0, 0), (0, 0, 0, 255))
        exif = Image.Exif()
        exif[274] = 6
        exif[270] = "This EXIF must disappear"
        profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        rgb = decode(convert(source, exif=exif, icc_profile=profile))
        self.assertEqual(rgb.size, (60, 90))
        self.assertEqual(rgb.mode, "RGB")
        self.assertEqual(rgb.getpixel((59, 0)), (0, 0, 0))
        self.assertEqual(rgb.getpixel((0, 0)), (255, 255, 255))
        self.assertEqual(rgb.info, {})

    def test_reject_payloads_before_matching(self):
        good = convert(pattern())
        damaged = bytearray(good)
        damaged[60] ^= 1
        jpg = convert(pattern(), "JPEG")
        webp = convert(pattern(), "WEBP")
        bad = [b"", b"https://invalid.local/", b"<svg/>", b"ftypheic", good[:100],
               jpg[:60]+jpg[-2:], webp[:-2], bytes(damaged), convert(Image.new("RGB", (6, 6))),
               convert(Image.new("RGB", (8500, 100))), convert(pattern(), icc_profile=b"invalid")]
        for fmt in ("PNG", "WEBP"):
            bad.append(convert(pattern(), fmt, save_all=True, append_images=[pattern(7)], duration=10))
        with patch("vision.points", side_effect=AssertionError("ran a detector")):
            for data in bad:
                with self.subTest(size=len(data)), self.assertRaises(BadImage):
                    extract(data)
            with self.assertRaises(BadImage):
                extract(good, len(good)-1)
            with patch("vision.MAX_PIXELS", 100000):
                with self.assertRaises(BadImage):
                    extract(good)

    def test_supported_formats_and_blank_rejection(self):
        blank = Image.new("RGB", (800, 400))
        for fmt in ("JPEG", "WEBP", "PNG"):
            self.assertEqual(decode(convert(blank, fmt)).size, (480, 240))
        f = extract(convert(blank))
        self.assertEqual(Catalog({"blank": f}).search(f), {"candidates": [], "status": "none"})

    def test_binary_schema_integrity_provenance_and_roundtrip(self):
        data = convert(pattern())
        digest = sha256(data)
        f = extract(data)
        raw = encode(f, digest.digest())
        self.assertLess(len(raw), 131072)
        g = unpack(raw, digest.hexdigest())
        for left, right in ((f.hist, g.hist), (f.orb.desc, g.orb.desc), (f.sift.desc, g.sift.desc),
                            (f.crops, g.crops), (f.hashes, g.hashes), (f.shape, g.shape)):
            np.testing.assert_array_equal(left, right)
        self.assertEqual(g.edges.shape, (EDGE_SIDE, EDGE_SIDE))
        np.testing.assert_array_equal(g.edges, f.edges)
        self.assertEqual(g.orb.desc.dtype, np.uint8)
        self.assertEqual(g.sift.desc.dtype, np.float32)
        self.assertGreater(SCHEMA.size, 32)
        with self.assertRaises(ValueError):
            unpack(raw, "0"*64)
        for failed in (b"", raw[:100], raw+b"x", raw[:4]+b"x"+raw[5:]):
            with self.assertRaises(ValueError):
                unpack(failed, digest.hexdigest())
        damaged = b"LCV0"+raw[4:-32]
        with self.assertRaises(ValueError):
            unpack(damaged+sha256(damaged).digest(), digest.hexdigest())


class Matching(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reference = extract(convert(pattern()))
        cls.other = extract(convert(pattern(33)))
        cls.catalog = Catalog({"true": cls.reference, "other": cls.other})

    def test_each_hash_and_crop_segment_comparison(self):
        q = self.reference
        hashes = np.repeat(q.hashes[None], 5, axis=0)
        for i, offset in enumerate((0, 8, 16, 22)):
            hashes[i, offset] ^= 128
        crops = np.repeat(q.crops[None], 5, axis=0)
        ph, combined = hash_signals(q, hashes, crops, np.full(5, len(q.crops)))
        np.testing.assert_allclose(ph, [63/64, 1, 1, 1, 1])
        np.testing.assert_allclose(1-combined, [.4/64, .24/64, .05/42, .23/256, 0])
        crops[4] = 0
        self.assertLess(hash_signals(q, hashes, crops, np.full(5, len(q.crops)))[1][4], 1)

    def test_k_nearest_and_ratio_require_two_and_unique_train(self):
        m = lambda q, d: cv.DMatch(q, 0, float(d))
        self.assertEqual(list(good_neighbors([[], [m(0, 2)]], .8)), [])
        self.assertEqual(list(good_neighbors([[m(0, 8), m(0, 10)]], .8)), [])
        valid = list(good_neighbors([[m(0, 2), m(0, 10)], [m(1, 1), m(1, 10)]], .8))
        self.assertEqual([item.queryIdx for item in valid], [1])

    def test_independent_paths_and_rejection_of_colour_only(self):
        q = self.reference
        _, _, global_order, orb, sift = self.catalog.shortlist(q)
        self.assertTrue(all(self.catalog.ids[x[0]] == "true" for x in (global_order, orb, sift)))
        self.assertGreater(len(q.shape), 2)
        counts, geometry, _, _ = local_signals(q, q)
        self.assertGreater(geometry.inliers, 20)
        self.assertGreater(counts["orb"], 0)
        self.assertGreater(counts["sift"], 0)
        first = self.catalog.search(q)["candidates"][0]
        self.assertEqual(first["evidence"]["histogram"], 1)
        self.assertEqual(first["evidence"]["shape"], 1)
        no_shape = replace(q, shape=np.empty((0, 2), np.int32))
        self.assertGreater(rank_pair(no_shape, q, 1)[0], .95)
        empty = extract(convert(Image.new("RGB", q.size)))
        self.assertIsNone(rank_pair(replace(q, orb=empty.orb, sift=empty.sift), q, 1))

    def test_partial_and_panel_retain_original_and_reject_small_logo(self):
        data = convert(pattern())
        for kind, view in transforms(data):
            with self.subTest(kind=kind):
                self.assertEqual(self.catalog.search_image(view)["candidates"][0]["id"], "true")
        # A genuine rectangular inset causes one extra hypothesis. Cropping never
        # rewrites the primary frame or duplicates a digest in the response.
        frame = Image.new("RGB", (410, 460), "#415980")
        frame.paste(pattern().resize((252, 250)), (90, 100))
        self.assertEqual(len(list(panels(frame))), 1)
        items = self.catalog.search_image(convert(frame))["candidates"]
        self.assertEqual([v["id"] for v in items].count("true"), 1)
        logo = pattern(900).resize((80, 71))
        reference = pattern(2)
        reference.paste(logo, (0, 0))
        result = Catalog({"ref": extract(convert(reference))}).search_image(convert(logo))
        self.assertEqual(result["status"], "none")

    def test_multiple_products_and_prominent_subject(self):
        images = [pattern(seed) for seed in (401, 33, 99, 71, 8, 77)]
        page = composite(images, 1, grid=True)
        preview = decode(page)
        regions = page_regions(preview)
        self.assertEqual(len(regions), 2)
        crops = list(page_crops(page, preview, regions))
        self.assertTrue(all(c.width > regions[0][2]-regions[0][0] for c in crops))
        result = self.catalog.search_image(page)
        self.assertEqual(result["status"], "similar")
        self.assertEqual({row["id"] for row in result["candidates"]}, {"true", "other"})
        dominant = self.catalog.search_image(composite(images, 2))
        self.assertEqual(dominant["candidates"][0]["id"], "true")
        self.assertFalse(page_regions(images[0]))

    def test_interior_requires_independent_points(self):
        # Exercise a well-defined non-rectangular outline around the pattern.
        outline = np.int32([[55, 42], [320, 42], [345, 67], [345, 295],
                            [320, 317], [55, 317], [31, 295], [31, 67]])
        reference = replace(self.reference, shape=outline)
        self.assertAlmostEqual(float(np.linalg.norm(outline_profile(reference))), 1., places=5)
        flat = extract(convert(Image.new("RGB", reference.size)))
        self.assertEqual(np.count_nonzero(outline_profile(flat)), 0)
        no_points = replace(reference, orb=flat.orb, sift=flat.sift)
        self.assertIsNone(rank_pair(no_points, reference, .8, 1.))

    def test_geometry_degenerate_corner_and_outliers(self):
        points = np.float32([[x, y] for x in (15, 80, 150, 230) for y in (10, 92, 180, 220)])
        size = (256, 256)
        other = points + [3, 5]
        other[-3:] = 99
        fit = verify_geometry(points, other.astype(np.float32), size, size)
        self.assertEqual(fit.inliers, 13)
        self.assertGreater(fit.coverage, .4)
        for wrong in (points/20, np.zeros_like(points), -points * [1., -1.]):
            self.assertEqual(verify_geometry(points, wrong.astype(np.float32), size, size), Geometry())
        self.assertEqual(verify_geometry(points/10, points/10, size, size), Geometry())
        with patch("matcher.verify_geometry", return_value=Geometry()):
            self.assertIsNotNone(rank_pair(self.reference, self.reference, .82))

    def test_network_free_ambiguous_and_transformed(self):
        with patch.object(socket.socket, "connect", side_effect=AssertionError("outbound request")):
            same = self.reference
            result = Catalog({"one": same, "two": same}).search(same)
            self.assertEqual(result["status"], "similar")
            self.assertEqual(len(result["candidates"]), 2)
            for kind, data in variants(convert(pattern())):
                with self.subTest(kind=kind):
                    self.assertEqual(self.catalog.search(extract(data))["candidates"][0]["id"], "true")


class AtomicIndex(unittest.TestCase):
    def test_legacy_snapshot_compatible_without_mixing(self):
        data = convert(pattern())
        digest = sha256(data)
        prior = extract(data, legacy=True)
        blob = encode(prior, digest.digest())
        self.assertEqual(blob[:4], b"LCV1")
        old = unpack(blob, digest.hexdigest())
        self.assertIsNone(old.edges)
        current = extract(data)
        catalog = Catalog({"old": old})
        self.assertTrue(catalog.legacy)
        self.assertEqual(catalog.search_image(data)["status"], "match")
        with self.assertRaises(ValueError):
            catalog.search(current)
        with self.assertRaises(ValueError):
            Catalog({"old": old, "new": current})
        store = IndexStore()
        self.assertEqual(store.ready()["compatible"], [{"processing": "cv1", "settings": LEGACY_SETTINGS}])
        self.assertEqual(store.ready()["processing"], "cv2")

    def test_partial_replay_publish_rollback_reuse(self):
        store = IndexStore()
        a, b = entry(convert(pattern())), entry(convert(pattern(4)))

        def send(version, entries, total=1, reset=True, final=True, timeout=60, **kwargs):
            request = dict(entries=entries, total=total, reset=reset, final=final, **kwargs)
            return store.load(version, json.dumps(request).encode(), monotonic()+timeout)

        self.assertTrue(send("old", [a])["ready"])
        self.assertTrue(send("old", [a])["ready"])
        with self.assertRaises(Conflict):
            send("old", [b])
        for _ in range(2):
            result = send("new", [dict(id=a["id"])], total=2, final=False, base="old")
            self.assertEqual(result, dict(version="new", count=1, ready=False))
        with self.assertRaises(Conflict):
            send("new", [a], total=2, reset=False)
        with self.assertRaises(Conflict):
            store.search("new", b"not a query")
        with self.assertRaises(ValueError):
            send("new", [dict(id=b["id"], data=a["data"])], total=2, reset=False)
        with self.assertRaises(TimeoutError):
            send("new", [b], total=2, reset=False, timeout=-1)
        self.assertEqual(list(store.published), ["old"])
        self.assertTrue(send("new", [b], total=2, reset=False)["ready"])
        self.assertEqual(store.search("old", convert(pattern()))["status"], "match")
        self.assertEqual(store.ready()["versions"][-1]["count"], 2)
        self.assertTrue(send("three", [b])["ready"])
        self.assertEqual(list(store.published), ["new", "three"])
        with self.assertRaises(Conflict):
            send("missing", [dict(id=a["id"])], base="old")


@unittest.skipUnless((SAMPLE/"31.webp").is_file(), "optional public store sample")
class StorePhotos(unittest.TestCase):
    def test_a1_combo_and_nearly_identical_hotends(self):
        catalog = Catalog({i: extract(photo(i)) for i in (8, 9, 10, 30, 31)})
        for kind, data in list(variants(photo(8)))[:3]:
            with self.subTest(kind=kind):
                self.assertEqual(catalog.search(extract(data))["candidates"][0]["id"], 8)
        resized = list(variants(photo(30)))[1][1]
        self.assertEqual(catalog.search(extract(resized))["status"], "similar")
