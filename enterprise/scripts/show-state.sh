#!/usr/bin/env bash
# Prints enterprise DB state + lists objects in MinIO.
set -euo pipefail

ENT_URL="${ENT_URL:-http://localhost:9001}"

echo "── Enterprise DB ──"
curl -sS "${ENT_URL}/admin/state" | jq .

echo ""
echo "── Enterprise S3 (MinIO) ──"
docker exec poc-enterprise-minio sh -c "mc alias set local http://localhost:9000 minioadmin minioadmin >/dev/null 2>&1 && mc ls --recursive local/enterprise-zips" \
  || echo "(MinIO not reachable — is docker compose up?)"
