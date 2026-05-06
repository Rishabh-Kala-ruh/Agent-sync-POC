#!/usr/bin/env bash
# Nukes Postgres + MinIO data on BOTH sides and re-pushes the Drizzle schemas.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "→ docker compose down -v"
docker compose down -v

echo "→ docker compose up -d"
docker compose up -d

echo "→ waiting for both Postgres instances to be healthy"
for i in $(seq 1 30); do
  if docker exec poc-enterprise-postgres pg_isready -U enterprise >/dev/null 2>&1 \
     && docker exec poc-central-postgres pg_isready -U central >/dev/null 2>&1; then
    echo "  both ready"
    break
  fi
  sleep 1
done

echo "→ pushing schema to enterprise DB"
cd enterprise && bun run db:push && cd ..

echo "→ pushing schema to central DB"
cd central && bun run db:push && cd ..

echo ""
echo "✅ Reset complete. Now (in two more terminals):"
echo "   cd central    && bun run dev   # central will auto-seed on first run"
echo "   cd enterprise && bun run dev"
