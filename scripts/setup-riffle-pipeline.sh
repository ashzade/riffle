#!/usr/bin/env bash
set -euo pipefail

# Bootstrap the Python riffle-pipeline environment (mirrors .github/workflows/ci.yml
# and docs/v2/riffle-deck-app-bridge.md §2).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PIPELINE_DIR="$REPO_ROOT/riffle-pipeline"

WITH_NLP=false
for arg in "$@"; do
  case "$arg" in
    --nlp)
      WITH_NLP=true
      ;;
    -h|--help)
      echo "Usage: $0 [--nlp]"
      echo "  --nlp   Install optional spaCy extra and download en_core_web_sm"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

if ! command -v uv >/dev/null 2>&1; then
  echo "error: uv is required to install riffle-pipeline dependencies." >&2
  echo "Install uv from https://docs.astral.sh/uv/getting-started/installation/ and re-run." >&2
  exit 1
fi

if [ ! -d "$PIPELINE_DIR" ]; then
  echo "error: expected riffle-pipeline directory at $PIPELINE_DIR" >&2
  exit 1
fi

cd "$PIPELINE_DIR"

if [ "$WITH_NLP" = true ]; then
  uv sync --frozen --extra nlp
  uv run --frozen python -m spacy download en_core_web_sm
else
  uv sync --frozen
fi

if [ ! -x "$PIPELINE_DIR/.venv/bin/riffle" ]; then
  echo "error: expected CLI binary at $PIPELINE_DIR/.venv/bin/riffle" >&2
  exit 1
fi

"$PIPELINE_DIR/.venv/bin/riffle" --help >/dev/null
echo "riffle-pipeline ready at $PIPELINE_DIR/.venv/bin/riffle"
