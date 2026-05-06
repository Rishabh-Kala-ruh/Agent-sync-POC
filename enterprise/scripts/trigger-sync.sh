#!/usr/bin/env bash
# Calls the enterprise sync endpoint, like Cloud Scheduler would.
set -euo pipefail

ENT_URL="${ENT_URL:-http://localhost:9001}"
SECRET="${SCHEDULER_SHARED_SECRET:-poc-scheduler-secret}"

echo "→ POST ${ENT_URL}/internal/scheduler/marketplace-sync"
curl -sS -X POST \
  -H "X-Scheduler-Secret: ${SECRET}" \
  -H "content-type: application/json" \
  "${ENT_URL}/internal/scheduler/marketplace-sync" | jq .
