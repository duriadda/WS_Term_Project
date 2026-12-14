#!/usr/bin/env bash
# docs/report/report.html → docs/report.pdf (macOS의 Google Chrome 헤드리스 인쇄 사용)
set -euo pipefail
cd "$(dirname "$0")/.."
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="$(mktemp -d)"
"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer --user-data-dir="$PROFILE" \
  --print-to-pdf="$PWD/docs/report.pdf" "file://$PWD/docs/report/report.html" >/dev/null 2>&1
rm -rf "$PROFILE"
echo "생성: docs/report.pdf"
