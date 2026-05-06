#!/usr/bin/env bash
# RUH superadmin approves a pending access request and issues a signed entitlement.
set -euo pipefail

CENTRAL_URL="${CENTRAL_URL:-http://localhost:9000}"
REQUEST_ID="${1:?usage: approve-request.sh <request-id> [expiresInSeconds]}"
EXPIRES_IN_SECONDS="${2:-31536000}"

echo "→ approve request ${REQUEST_ID} for ${EXPIRES_IN_SECONDS}s"
curl -sS -X POST \
  "${CENTRAL_URL}/admin/requests/${REQUEST_ID}/approve?expiresInSeconds=${EXPIRES_IN_SECONDS}" | jq .
