#!/usr/bin/env bash
# Start Paper Reader (macOS / Linux). Opens it in your browser.
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  echo "Paper Reader isn't set up yet. Run ./setup.sh first." >&2
  exit 1
fi
exec .venv/bin/python server.py "$@"
