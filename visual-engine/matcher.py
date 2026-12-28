"""Two independent retrieval paths followed by a small geometric rerank."""
from dataclasses import dataclass
from threading import Lock

from vision import Features, cv, np, decode, describe, panels, page_regions, page_crops, EDGE_SIDE

HASH_K = 6
LOCAL_K = 5
MIN_SIMILAR = .53
MIN_MATCH = .84
AMBIGUITY = .05
RATIO = {"orb": .76, "sift": .73}


def hash_signals(q, packed, crops, counts):
    # Compare only corresponding bits. The last six bits of colorhash are padding.
    d = np.bitwise_count(packed ^ q.hashes)
    ph = 1 - d[:, :8].sum(1) / 64
    dh = 1 - d[:, 8:16].sum(1) / 64
    color = 1 - d[:, 16:22].sum(1) / 42
    block = 1 - d[:, 22:].sum(1) / 256
    # ImageHash segment semantics: best candidate segment for each query segment,
    # ignore distances over 12 bits and penalize uncovered query segments.
    distance = np.bitwise_count(crops[:, :, None] ^ q.crops).sum(3, dtype=np.int32)
    distance[np.arange(crops.shape[1])[None, :] >= counts[:, None]] = 65
    best = distance.min(1)
    segments = np.where(best <= 12, 1-best/64, 0).mean(1)
    # Correlated hashes share one vote.
    return ph, .40*ph + .24*dh + .23*block + .08*segments + .05*color


def good_neighbors(pairs, ratio):
    # Train descriptors cannot be reused for many query points on a repeating pattern.
    taken = set()
    valid = [pair[0] for pair in pairs if len(pair) == 2 and pair[0].distance < ratio * pair[1].distance]
    for match in sorted(valid, key=lambda m: m.distance):
        if match.trainIdx not in taken:
            taken.add(match.trainIdx)
            yield match


def make_matcher(kind):
    if kind == "orb":
        return cv.BFMatcher(cv.NORM_HAMMING)
    # Algorithm 1 is KD-tree. The descriptors are float32; FLANN returns L2 distances.
    return cv.FlannBasedMatcher(dict(algorithm=1, trees=3), dict(checks=48))


def descriptor(points, kind, modern):
    if not modern or kind == "orb":
        return points.desc
    # Hellinger distance on SIFT histograms via L2 on square-root-normalized values.
    values = points.desc
    return np.sqrt(values / np.maximum(values.sum(1, keepdims=True), 1))


class LocalIndex:
    """Keep the strongest points from each image for independent shortlist voting."""

    def __init__(self, kind, references):
        self.kind = kind
        self.modern = references[0].edges is not None
        limit = (72 if self.modern else 48) if kind == "orb" else (128 if self.modern else 64)
        arrays = [descriptor(getattr(f, kind), kind, self.modern)[:limit] for f in references]
        self.owner = np.repeat(np.arange(len(arrays)), [len(a) for a in arrays])
        self.lock = Lock()
        self.matcher = make_matcher(kind)
        if len(self.owner) >= 2:
            self.matcher.add([np.concatenate(arrays)])
            self.matcher.train()

    def votes(self, query):
        desc = descriptor(getattr(query, self.kind), self.kind, self.modern)[:256 if self.modern else 128]
        if len(desc) == 0 or len(self.owner) < 2:
            return []
        with self.lock:
            pairs = self.matcher.knnMatch(desc, k=2)
        ratio = .83 if self.modern and self.kind == "sift" else RATIO[self.kind]
        votes = [self.owner[m.trainIdx] for m in good_neighbors(pairs, ratio)]
        counts = np.bincount(votes)
        return [int(i) for i in np.argsort(-counts, kind="stable") if counts[i] >= 2]


def spread(points, size):
    if len(points) < 3:
        return 0.
    scaled = points / np.array(size, np.float32)
    if len(np.unique((scaled*4).astype(np.int32), axis=0)) < 3:
        return 0.
    return cv.contourArea(cv.convexHull(scaled))


@dataclass(frozen=True)
class Geometry:
    inliers: int = 0
    ratio: float = 0
    coverage: float = 0
    error: float = 0
    score: float = 0
    alignment: float = 0


def verify_geometry(a, b, src, dest):
    # Require distributed support in *both* frames to suppress repeated box logos.
    if len(a) < 8 or min(spread(a, src), spread(b, dest)) < .025:
        return Geometry()
    tolerance = max(2., max(dest) * .009)
    h, mask = cv.findHomography(a, b, cv.RANSAC, tolerance, maxIters=300, confidence=.995)
    if h is None or mask is None or not np.isfinite(h).all():
        return Geometry()
    ok = mask.ravel().astype(bool)
    count, ratio = int(ok.sum()), float(ok.mean())
    if count < 8 or ratio < .37:
        return Geometry()
    x, y = a[ok], b[ok]
    coverage = min(spread(x, src), spread(y, dest))
    if coverage < .025:
        return Geometry()
    # Widely spaced corner watermarks can enclose a large hull without touching the object.
    for coords, frame in ((x, src), (y, dest)):
        center = np.max(np.abs(coords/frame - .5), axis=1) < .34
        if center.sum() < max(3, .12*count):
            return Geometry()
    w, hgt = src
    corners = np.float32([[0, 0], [w, 0], [w, hgt], [0, hgt]])
    projected = cv.perspectiveTransform(corners[None], h)[0]
    relative = cv.contourArea(projected, oriented=True) / (dest[0]*dest[1])
    if not .075 < relative < 12 or not cv.isContourConvex(projected):
        return Geometry()
    jacobian = h[:2, :2] - np.outer(h[:2, 2], h[2, :2])
    if np.linalg.cond(jacobian) > 10:
        return Geometry()
    errors = cv.perspectiveTransform(x[None], h)[0] - y
    error = float(np.median(np.linalg.norm(errors, axis=1)))
    if error > tolerance * .72:
        return Geometry()
    score = (.32*min(count/28, 1) + .28*ratio + .25*min(coverage/.18, 1)
             + .15*(1-error/tolerance))
    return Geometry(count, ratio, coverage, error, score)


def affine_support(a, b, q, ref):
    """Use a lower-DOF fit for small or differently framed areas and verify pixels."""
    if len(a) < 7:
        return Geometry()
    m, mask = cv.estimateAffinePartial2D(a, b, method=cv.RANSAC, ransacReprojThreshold=4,
                                        maxIters=350, confidence=.995)
    if m is None or mask is None or not np.isfinite(m).all():
        return Geometry()
    ok = mask.ravel().astype(bool)
    n, ratio = int(ok.sum()), float(ok.mean())
    if n < 7 or ratio < .18:
        return Geometry()
    x, y = a[ok], b[ok]
    qa, ra = spread(x, q.size), spread(y, ref.size)
    coverage = min(qa, ra)
    if coverage < .012 or max(qa, ra) < .045:
        return Geometry()
    for coords, size in ((x, q.size), (y, ref.size)):
        if (np.max(np.abs(coords/size - .5), axis=1) < .34).sum() < 3:
            return Geometry()
    error = float(np.median(np.linalg.norm(cv.transform(x[None], m)[0] - y, axis=1)))
    if error > 2.9:
        return Geometry()
    matrix = np.diag(EDGE_SIDE/np.asarray(ref.size)) @ m @ np.diag([*q.size, EDGE_SIDE])/EDGE_SIDE
    if not .045 < np.linalg.det(matrix[:, :2]) < 20:
        return Geometry()
    dim = (EDGE_SIDE, EDGE_SIDE)
    aligned = cv.warpAffine(q.edges, matrix, dim)
    overlap = cv.warpAffine(np.ones_like(q.edges), matrix, dim, flags=cv.INTER_NEAREST)
    valid = cv.erode(overlap, np.ones((5, 5), np.uint8)).astype(bool)
    if valid.sum() < 600:
        return Geometry()
    # Both directions must agree. Clamp isolated high-contrast watermark strokes.
    def profile(z):
        return cv.GaussianBlur(np.minimum(z, 100), (3, 3), .7)[valid].astype(np.float32)
    u, v = profile(aligned), profile(ref.edges)
    if min(u.std(), v.std()) < 4:
        return Geometry()
    u -= u.mean()
    v -= v.mean()
    alignment = float(np.clip(u@v/(np.linalg.norm(u)*np.linalg.norm(v)), 0, 1))
    if alignment < .22 or (n < 12 and alignment < .43):
        return Geometry()
    score = (.25*min(n/22, 1) + .20*ratio + .20*min(coverage/.12, 1)
             + .12*(1-error/4) + .23*alignment)
    return Geometry(n, ratio, coverage, error, score, alignment)


def local_signals(q, ref):
    # ORB and SIFT can observe the same corner. De-duplicate spatially before RANSAC.
    used_q, used_r = set(), set()
    a, b = [], []
    counts = {}
    for kind in ("sift", "orb"):
        left, right = getattr(q, kind), getattr(ref, kind)
        if not len(left.xy) or len(right.xy) < 2:
            continue
        modern = q.edges is not None
        matches = make_matcher(kind).knnMatch(descriptor(left, kind, modern),
                                              descriptor(right, kind, modern), k=2)
        counts[kind] = 0
        ratio = .80 if modern and kind == "sift" else RATIO[kind]
        for match in good_neighbors(matches, ratio):
            x, y = left.xy[match.queryIdx], right.xy[match.trainIdx]
            key_q, key_r = tuple((x/5).astype(int)), tuple((y/5).astype(int))
            if key_q in used_q or key_r in used_r:
                continue
            used_q.add(key_q)
            used_r.add(key_r)
            a.append(x)
            b.append(y)
            counts[kind] += 1
    x, y = np.float32(a), np.float32(b)
    geometry = verify_geometry(x, y, q.size, ref.size)
    if q.edges is not None:
        affine = affine_support(x, y, q, ref)
        if affine.alignment and (not geometry.inliers or affine.alignment > .42):
            geometry = affine
    extent = min(spread(x, q.size), spread(y, ref.size))
    local = min(len(a)/30, 1)*min(extent/.12, 1) if counts else None
    return counts, geometry, local, extent


def outline_profile(f):
    """A bounded comparison of internal edges in object-relative coordinates."""
    empty = np.zeros(24*24, np.float32)
    if f.edges is None or len(f.shape) < 5:
        return empty
    # An outline is only available for an isolated, enclosed object. Normalize
    # its own bounding rectangle to reduce dependence on the surrounding page.
    coords = np.rint(f.shape * (EDGE_SIDE/np.asarray(f.size))).astype(np.int32)
    x, y, w, h = cv.boundingRect(coords)
    if min(w, h) < 22 or w*h < .13*EDGE_SIDE**2:
        return empty
    mask = cv.fillPoly(np.zeros_like(f.edges), [coords], 1)
    inside = cv.erode(mask, np.ones((3, 3), np.uint8))
    crop = (np.minimum(f.edges, 105)*inside)[y:y+h, x:x+w]
    profile = cv.resize(crop, (24, 24), interpolation=cv.INTER_AREA).astype(np.float32)
    if profile.std() < 4 or np.count_nonzero(profile > 12) < 48:
        return empty
    profile -= profile.mean()
    return (profile/np.linalg.norm(profile)).ravel()


def rank_pair(q, ref, similarity, interior=0.):
    cv.setRNGSeed(17)
    counts, geo, local, extent = local_signals(q, ref)
    histogram = 1 - cv.compareHist(q.hist, ref.hist, cv.HISTCMP_BHATTACHARYYA)
    shape = None
    if len(q.shape) and len(ref.shape):
        shape = 1 / (1 + 5*cv.matchShapes(q.shape, ref.shape, cv.CONTOURS_MATCH_I1, 0))
    # A contour and a colour cannot identify a model. Demand independent evidence:
    # whole frame + local points, or distributed correspondences + sound geometry.
    n = sum(counts.values())
    exact_like = similarity >= .865 and n >= 5 and extent >= .024 and histogram >= .47
    nonplanar = (similarity >= .72 and n >= 16 and min(counts.values(), default=0) >= 3
                 and len(counts) == 2 and extent >= .10 and histogram >= .56)
    transformed = geo.inliers >= 14 and geo.ratio >= .88 and geo.coverage >= .05
    planar = (geo.inliers >= 10 and geo.coverage >= .045 and geo.score >= .55 and
              (similarity >= .62 or geo.inliers >= 17 or transformed))
    piece = geo.alignment >= .43 and (geo.inliers >= 10 or geo.alignment >= .65)
    # Near-identical parts on different backdrops can lose a plane fit.
    # Reject a silhouette, logo, flat colour or shared border on its own.
    structured = (interior >= .58 and shape is not None and shape >= .38
                  and histogram >= .46 and n >= 7 and extent >= .065
                  and len(counts) == 2 and min(counts.values()) >= 2)
    if not (exact_like or nonplanar or planar or piece or structured):
        return None
    # Downweight the entire appearance family for a tight crop or a lit background.
    appearance = .40 if transformed and similarity < .72 else 1.
    weights = [(.34*appearance, max(0., (similarity-.45)/.55)), (.24, local),
               (.30, geo.score if geo.inliers else None), (.08*appearance, histogram), (.04*appearance, shape)]
    active = [(w, v) for w, v in weights if v is not None]
    score = sum(w*v for w, v in active) / sum(w for w, _ in active)
    if piece:
        # An aligned crop can be very different globally. Keep it ambiguous unless the
        # original full-frame calculation also establishes a strong match.
        score = max(score, min(.83, .24 + .33*geo.alignment + .27*geo.score + .08*min(n/20, 1)))
    if structured:
        score = max(score, min(.79, .29 + .35*interior + .10*shape + .10*histogram))
    if score < MIN_SIMILAR:
        return None
    evidence = {
        "hash": round(float(similarity), 4), "orb": counts.get("orb", 0),
        "sift": counts.get("sift", 0), "inliers": geo.inliers, "ratio": round(geo.ratio, 3),
        "coverage": round(geo.coverage, 4), "error": round(geo.error, 3),
        "alignment": round(geo.alignment, 3), "interior": round(float(interior), 3),
        "histogram": round(histogram, 4), "shape": None if shape is None else round(shape, 4),
    }
    return round(float(min(score, 1)), 5), evidence


class Catalog:
    """Immutable after construction. The Worker owns product/variant resolution."""

    def __init__(self, by_id):
        cv.setRNGSeed(17)
        self.by_id = by_id
        self.ids = sorted(by_id)
        refs = [by_id[i] for i in self.ids]
        self.legacy = refs[0].edges is None
        if any((r.edges is None) != self.legacy for r in refs):
            raise ValueError("mixed processing versions")
        self.hashes = np.stack([r.hashes for r in refs])
        self.interiors = None if self.legacy else np.stack([outline_profile(r) for r in refs])
        self.counts = np.array([len(r.crops) for r in refs])
        self.crops = np.zeros((len(refs), max(self.counts), 8), np.uint8)
        for i, r in enumerate(refs):
            self.crops[i, :len(r.crops)] = r.crops
        self.orb = LocalIndex("orb", refs)
        self.sift = LocalIndex("sift", refs)

    def shortlist(self, query):
        ph, hashes = hash_signals(query, self.hashes, self.crops, self.counts)
        global_order = np.argsort(-hashes, kind="stable").tolist()
        orb, sift = self.orb.votes(query), self.sift.votes(query)
        return ph, hashes, global_order, orb, sift

    def search_image(self, data):
        image = decode(data)
        regions = [] if self.legacy else page_regions(image)
        if regions:
            # Peer tiles do not establish intent. A dominant top photo outranks
            # lower recommendations, and any automatically inferred crop is tentative.
            votes = {}
            for tile in page_crops(data, image, regions):
                for item in self.search(describe(tile))["candidates"]:
                    prior = votes.get(item["id"])
                    if prior is None or item["score"] > prior["score"]:
                        votes[item["id"]] = item
            if votes:
                return dict(status="similar", candidates=sorted(
                    votes.values(), key=lambda item: (-item["score"], item["id"])))
        primary = self.search(describe(image, self.legacy))
        if regions and primary["candidates"]:
            # Never present a full-screen fallback as a certain product.
            primary["status"] = "similar"
        if self.legacy or regions or primary["status"] == "match":
            return primary
        for panel in panels(image):
            alternate = self.search(describe(panel))
            if not alternate["candidates"]:
                continue
            # Merge by best view, never count repeated observations twice.
            all_hits = primary["candidates"] + alternate["candidates"]
            best = {v["id"]: v for v in sorted(all_hits, key=lambda v: v["score"])}
            result = sorted(best.values(), key=lambda v: (-v["score"], v["id"]))
            return dict(status="similar", candidates=result)
        return primary

    def search(self, query: Features, trace=None):
        if self.legacy != (query.edges is None):
            raise ValueError("incompatible query processing")
        ph, hashes, order, orb, sift = self.shortlist(query)
        if trace is not None:
            trace.update(ph=ph, hashes=order, orb=orb, sift=sift)
        h, k = (5, 4) if self.legacy else (HASH_K, LOCAL_K)
        union = dict.fromkeys(order[:h] + orb[:k] + sift[:k])
        interior = np.zeros(len(self.ids), np.float32)
        if self.interiors is not None and len(query.shape):
            interior = np.clip(self.interiors @ outline_profile(query), 0, 1)
            for i in np.argsort(-interior, kind="stable")[:3]:
                if interior[i] >= .58:
                    union[int(i)] = None
        accepted = []
        for i in union:
            ident = self.ids[i]
            result = rank_pair(query, self.by_id[ident], hashes[i], interior[i])
            if result:
                score, evidence = result
                accepted.append(dict(id=ident, score=score, evidence=evidence))
        accepted.sort(key=lambda item: (-item["score"], item["id"]))
        status = "none"
        if accepted:
            first = accepted[0]
            margin = first["score"] - accepted[1]["score"] if len(accepted) > 1 else 1.
            certain = (first["score"] >= MIN_MATCH and margin >= AMBIGUITY
                       and first["evidence"]["inliers"] >= 12)
            status = "match" if certain else "similar"
            if certain:
                accepted = [item for item in accepted if item["score"] >= first["score"] - .10]
        return dict(candidates=accepted, status=status)
