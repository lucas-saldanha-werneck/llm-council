#!/usr/bin/env bash
# Builds the Agensi package: dist/agensi/llm-council.zip with SKILL.md and a standalone
# scripts/council.mjs generated from the plugin's council.mjs. LISTING.md (the submit-form text)
# stays out of the ZIP.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/dist/agensi"
STAGE="$OUT/llm-council"
ZIP="$OUT/llm-council.zip"

command -v zip >/dev/null || { echo "ERROR: the zip command is needed." >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$STAGE/scripts"
cp "$ROOT/agensi/SKILL.md" "$STAGE/SKILL.md"
node "$ROOT/scripts/build-agensi.mjs" "$STAGE/scripts/council.mjs"

# The standalone script must work with nothing next to it.
node --check "$STAGE/scripts/council.mjs"

(cd "$STAGE" && zip -q -X -r "$ZIP" SKILL.md scripts)

# Text only: every file in the ZIP must be valid UTF-8 text.
bad=0
while IFS= read -r f; do
  if ! grep -Iq . "$STAGE/$f"; then bad=1; echo "binary or empty: $f" >&2; fi
  if ! iconv -f UTF-8 -t UTF-8 "$STAGE/$f" >/dev/null 2>&1; then bad=1; echo "not UTF-8: $f" >&2; fi
done < <(cd "$STAGE" && find . -type f | sed 's|^\./||')
[ "$bad" = 0 ] || { echo "ERROR: the package has non-text files." >&2; exit 1; }

unzip -l "$ZIP"
echo "ok: $ZIP ($(wc -c < "$ZIP" | tr -d ' ') bytes)"
