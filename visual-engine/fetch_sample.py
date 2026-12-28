"""Opt in to fetch a fixed, public catalog sample for offline tests only."""
import hashlib
from pathlib import Path
import re
import urllib.request

FOLDER = Path(".measurements/sample")
MANIFEST = Path("sample.txt")
LIMIT = 8 * 1024**2


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("unexpected redirect")


def fetch(manifest=MANIFEST, folder=FOLDER):
    folder.mkdir(parents=True, exist_ok=True)
    opener = urllib.request.build_opener(NoRedirect())
    for i, line in enumerate(manifest.read_text("ascii").splitlines()):
        path, label = line.split()
        if not re.fullmatch(r"/files/products/(?:catalog|import)/gallery/[a-f0-9]{64}\.webp", path):
            raise ValueError("invalid fixture path")
        dest = folder / f"{i:02}.webp"
        if dest.is_file() and hashlib.sha256(dest.read_bytes()).hexdigest() == Path(path).stem:
            continue
        req = urllib.request.Request("https://levonis-iq.com" + path,
                                     headers={"User-Agent": "Levonis/1.0 (catalog tests)", "Accept": "image/webp"})
        with opener.open(req, timeout=16) as response:
            data = response.read(LIMIT + 1)
        if len(data) > LIMIT or data[8:12] != b"WEBP" or hashlib.sha256(data).hexdigest() != Path(path).stem:
            raise ValueError(f"unexpected data for {label}")
        dest.write_bytes(data)
        print(i, label, len(data), flush=True)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--fans", action="store_true", help="Fetch only the separate screen benchmark fixtures")
    if parser.parse_args().fans:
        fetch(Path("fan_sample.txt"), Path(".measurements/fans"))
    else:
        fetch()
