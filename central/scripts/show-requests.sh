#!/usr/bin/env bash
# Shows central-side enterprise access requests.
set -euo pipefail

CENTRAL_URL="${CENTRAL_URL:-http://localhost:9000}"

echo "→ GET ${CENTRAL_URL}/admin/requests"
curl -sS "${CENTRAL_URL}/admin/requests" | jq .
