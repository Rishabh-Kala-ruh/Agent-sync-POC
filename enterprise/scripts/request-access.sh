#!/usr/bin/env bash
# Enterprise org admin requests access to a synced marketplace agent.
set -euo pipefail

ENT_URL="${ENT_URL:-http://localhost:9001}"
AGENT="${1:-agent-a}"
REQUESTED_BY="${2:-tom@ecc.com}"

case "${AGENT}" in
  agent-a) CENTRAL_AGENT_ID="11111111-1111-1111-1111-111111111111" ;;
  agent-b) CENTRAL_AGENT_ID="22222222-2222-2222-2222-222222222222" ;;
  *) CENTRAL_AGENT_ID="${AGENT}" ;;
esac

echo "→ request access for ${CENTRAL_AGENT_ID} as ${REQUESTED_BY}"
curl -sS -X POST \
  "${ENT_URL}/marketplace/agents/${CENTRAL_AGENT_ID}/request-access?requested_by_email=${REQUESTED_BY}" | jq .
