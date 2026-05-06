#!/usr/bin/env bash
# Simulates runtime use; enterprise checks the signed entitlement before allowing invocation.
set -euo pipefail

ENT_URL="${ENT_URL:-http://localhost:9001}"
AGENT="${1:-agent-a}"
USER_ID="${2:-priya@ecc.com}"

case "${AGENT}" in
  agent-a) CENTRAL_AGENT_ID="11111111-1111-1111-1111-111111111111" ;;
  agent-b) CENTRAL_AGENT_ID="22222222-2222-2222-2222-222222222222" ;;
  *) CENTRAL_AGENT_ID="${AGENT}" ;;
esac

echo "→ invoke ${CENTRAL_AGENT_ID} as ${USER_ID}"
curl -sS -X POST \
  "${ENT_URL}/marketplace/agents/${CENTRAL_AGENT_ID}/invoke?user_id=${USER_ID}" | jq .
