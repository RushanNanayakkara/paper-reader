"""Download PDF.js into static/pdfjs (checksum-verified). Used by the build workflow.
The voice model is not bundled: the app downloads it on first launch.

    python tools/fetch_assets.py
"""
import hashlib
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = [
    ("static/pdfjs/pdf.min.mjs", "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs",
     "27fc2a057a00f92a4334ad06e17dbd7259912954e9fb7f76400bcca5fd190a9c"),
    ("static/pdfjs/pdf.worker.min.mjs", "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs",
     "1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36"),
]


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def main():
    for rel, url, digest in FILES:
        dest = ROOT / rel
        if dest.exists() and sha256(dest.read_bytes()) == digest:
            print("ok      ", rel)
            continue
        data = urllib.request.urlopen(url, timeout=60).read()
        if sha256(data) != digest:
            sys.exit(f"checksum mismatch for {rel}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        print("fetched ", rel)


if __name__ == "__main__":
    main()
