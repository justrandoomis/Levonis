"""Two independent retrieval paths followed by a small geometric rerank."""
from dataclasses import dataclass
from threading import Lock

from vision import Features, cv, np

HASH_K = 5
LOCAL_K = 4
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


class LocalIndex:
    """Keep the strongest points from each image for independent shortlist voting."""

    def __init__(self, kind, references):
        self.kind = kind
        limit = 48 if kind == "orb" else 64
        arrays = [getattr(f, kind).desc[:limit] for f in references]
        self.owner = np.repeat(np.arange(len(arrays)), [len(a) for a in arrays])
        self.lock = Lock()
        self.matcher = make_matcher(kind)
        if len(self.owner) >= 2:
            self.matcher.add([np.concatenate(arrays)])
            self.matcher.train()

    def votes(self, query):
        desc = getattr(query, self.kind).desc[:128]
        if len(desc) == 0 or len(self.owner) < 2:
            return []
        with self.lock:
            pairs = self.matcher.knnMatch(desc, k=2)
        votes = [self.owner[m.trainIdx] for m in good_neighbors(pairs, RATIO[self.kind])]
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


def local_signals(q, ref):
    # ORB and SIFT can observe the same corner. De-duplicate spatially before RANSAC.
    used_q, used_r = set(), set()
    a, b = [], []
    counts = {}
    for kind in ("sift", "orb"):
        left, right = getattr(q, kind), getattr(ref, kind)
        if not len(left.xy) or len(right.xy) < 2:
            continue
        matches = make_matcher(kind).knnMatch(left.desc, right.desc, k=2)
        counts[kind] = 0
        for match in good_neighbors(matches, RATIO[kind]):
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
    extent = min(spread(x, q.size), spread(y, ref.size))
    local = min(len(a)/30, 1)*min(extent/.12, 1) if counts else None
    return counts, geometry, local, extent


def rank_pair(q, ref, similarity):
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
    if not (exact_like or nonplanar or planar):
        return None
    # Downweight the entire appearance family for a tight crop or a lit background.
    appearance = .40 if transformed and similarity < .72 else 1.
    weights = [(.34*appearance, max(0., (similarity-.45)/.55)), (.24, local),
               (.30, geo.score if geo.inliers else None), (.08*appearance, histogram), (.04*appearance, shape)]
    active = [(w, v) for w, v in weights if v is not None]
    score = sum(w*v for w, v in active) / sum(w for w, _ in active)
    if score < MIN_SIMILAR:
        return None
    evidence = {
        "hash": round(float(similarity), 4), "orb": counts.get("orb", 0),
        "sift": counts.get("sift", 0), "inliers": geo.inliers, "ratio": round(geo.ratio, 3),
        "coverage": round(geo.coverage, 4), "error": round(geo.error, 3),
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
        self.hashes = np.stack([r.hashes for r in refs])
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

    def search(self, query: Features, trace=None):
        ph, hashes, order, orb, sift = self.shortlist(query)
        if trace is not None:
            trace.update(ph=ph, hashes=order, orb=orb, sift=sift)
        union = dict.fromkeys(order[:HASH_K] + orb[:LOCAL_K] + sift[:LOCAL_K])
        accepted = []
        for i in union:
            ident = self.ids[i]
            result = rank_pair(query, self.by_id[ident], hashes[i])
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
