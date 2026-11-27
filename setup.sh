#!/usr/bin/env bash
# Paper Reader setup (macOS / Linux).
# Creates .venv with a compatible Python, installs the packages, and downloads the
# voice model and PDF.js, checking each download against a SHA-256 checksum.
# Safe to re-run: anything already in place is kept.
#
# Usage:  ./setup.sh
set -euo pipefail
cd "$(dirname "$0")"

DOWNLOADS=(
  "models/kokoro-v1.0.onnx|https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx|7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5|310 MB"
  "models/voices-v1.0.bin|https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin|bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d|27 MB"
  "static/pdfjs/pdf.min.mjs|https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs|27fc2a057a00f92a4334ad06e17dbd7259912954e9fb7f76400bcca5fd190a9c|0.3 MB"
  "static/pdfjs/pdf.worker.min.mjs|https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs|1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36|1.3 MB"
)

step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

# 1. Python 3.10-3.12 (the speech stack doesn't support newer versions yet)
step "Looking for Python 3.10-3.12"
if [ -x .venv/bin/python ]; then
  echo "Using existing .venv ($(.venv/bin/python -V))"
else
  PY=""
  for c in python3.12 python3.11 python3.10 python3; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] <= (3,12) else 1)' 2>/dev/null; then
      PY="$c"; break
    fi
  done
  if [ -z "$PY" ]; then
    echo "No Python 3.10-3.12 found. Install Python 3.12 (e.g. 'brew install python@3.12' or your distro's package) and re-run." >&2
    exit 1
  fi
  echo "Found: $PY ($("$PY" -V))"
  step "Creating .venv"
  "$PY" -m venv .venv
fi

# 2. Packages
step "Installing Python packages"
.venv/bin/python -m pip install --quiet --disable-pip-version-check -r requirements.txt

# 3. Model + PDF.js
step "Downloading the voice model and PDF.js (skipped if already present)"
for entry in "${DOWNLOADS[@]}"; do
  IFS='|' read -r path url sum size <<< "$entry"
  if [ -f "$path" ] && [ "$(sha256 "$path")" = "$sum" ]; then
    echo "  ok        $path"; continue
  fi
  mkdir -p "$(dirname "$path")"
  echo "  download  $path ($size)..."
  curl -fL --retry 3 -o "$path.part" "$url"
  if [ "$(sha256 "$path.part")" != "$sum" ]; then
    rm -f "$path.part"
    echo "Checksum mismatch for $path - the download is corrupt or has changed." >&2
    exit 1
  fi
  mv -f "$path.part" "$path"
  echo "  ok        $path"
done

# 4. Done
step "Done"
echo "Start Paper Reader:   ./run.sh"
echo
echo "Optional - let AI agents open documents in it (Claude Code):"
echo "  claude mcp add paper-reader --scope user -- \"$PWD/.venv/bin/python\" \"$PWD/mcp_server.py\""
