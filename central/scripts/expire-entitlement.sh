#!/usr/bin/env bash
# Demo helper: expire/revoke an entitlement for an agent immediately.
set -euo pipefail

CENTRAL_URL="${CENTRAL_URL:-http://localhost:9000}"
AGENT="${1:-agent-a}"

case "${AGENT}" in
  agent-a) CENTRAL_AGENT_ID="11111111-1111-1111-1111-111111111111" ;;
  agent-b) CENTRAL_AGENT_ID="22222222-2222-2222-2222-222222222222" ;;
  *) CENTRAL_AGENT_ID="${AGENT}" ;;
esac

echo "→ expire entitlement for ${CENTRAL_AGENT_ID}"
curl -sS -X POST \
  "${CENTRAL_URL}/admin/entitlements/${CENTRAL_AGENT_ID}/expire" | jq .
