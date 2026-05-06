#!/usr/bin/env bash
# Cuts a new version of an agent on the central side.
# Usage: ./bump-central.sh agent-a   (or use central agent UUID)
set -euo pipefail

CENTRAL_URL="${CENTRAL_URL:-http://localhost:9000}"
AGENT="${1:-}"

if [ -z "${AGENT}" ]; then
  echo "Usage: $0 <agent-name|uuid>"
  echo "Known agents:"
  echo "  agent-a  →  11111111-1111-1111-1111-111111111111"
  echo "  agent-b  →  22222222-2222-2222-2222-222222222222"
  exit 1
fi

# Map shortcuts to central UUIDs
case "${AGENT}" in
  agent-a) ID="11111111-1111-1111-1111-111111111111" ;;
  agent-b) ID="22222222-2222-2222-2222-222222222222" ;;
  *)       ID="${AGENT}" ;;
esac

echo "→ POST ${CENTRAL_URL}/admin/bump/${ID}"
curl -sS -X POST "${CENTRAL_URL}/admin/bump/${ID}" | jq .
