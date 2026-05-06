# Enterprise Marketplace Sync — POC

Proves the central → enterprise daily sync flow works end-to-end on a laptop.

## What it shows

1. Enterprise backend calls a mock central API on demand
2. Downloads "zip" files from central storage and re-uploads to enterprise S3 (MinIO)
3. Writes correct rows to enterprise DB (new agent / new version / skip)
4. Repeating the trigger is idempotent
5. Bumping a version on central, then re-triggering, correctly creates a new `agent_versions` row

## Stack

| Layer | Choice |
|---|---|
| Runtime | Bun |
| HTTP framework | Elysia |
| ORM | Drizzle |
| DB | Postgres 16 (in Docker — separate instances for central and enterprise) |
| S3-compatible storage | MinIO (in Docker — separate instances for central and enterprise) |

Both central and enterprise run their own real Postgres + MinIO so you can inspect each side the same way. Identical to prod stack so the sync code can lift straight into `ruh-api-gateway` later.

## Ports

| Component | Port | Notes |
|---|---|---|
| Central API | 9000 | The HTTP API enterprise calls |
| Enterprise API | 9001 | The sync endpoint |
| Central Postgres | 5434 | `postgres://central:central@localhost:5434/central` |
| Enterprise Postgres | 5433 | `postgres://enterprise:enterprise@localhost:5433/enterprise` |
| Central MinIO API | 9020 | S3-compatible endpoint |
| Central MinIO Console | 9021 | http://localhost:9021 (`minioadmin` / `minioadmin`) |
| Enterprise MinIO API | 9010 | S3-compatible endpoint |
| Enterprise MinIO Console | 9011 | http://localhost:9011 (`minioadmin` / `minioadmin`) |

## Setup (one-time)

```bash
# 1. Make sure Docker and Bun are installed
docker --version
bun --version

# 2. Copy env
cp .env.example .env

# 3. Install deps in both apps
cd central && bun install && cd ..
cd enterprise && bun install && cd ..

# 4. Boot both Postgres + both MinIO instances
docker compose up -d

# 5. Push the Drizzle schemas into both DBs
cd enterprise && bun run db:push && cd ..
cd central    && bun run db:push && cd ..
```

Central will auto-seed the marketplace with two agents (Agent A, Agent B) the first time you run `bun run dev` against an empty central DB.

## Run the demo (3 terminals)

**Terminal 1 — central mock:**
```bash
cd central && bun run dev
# Listening on :9000
```

**Terminal 2 — enterprise backend:**
```bash
cd enterprise && bun run dev
# Listening on :9001
```

**Terminal 3 — drive the demo:**

Each script lives in the folder of the side it exercises — central scripts under `central/scripts/`, enterprise scripts under `enterprise/scripts/`, and the cross-cutting `reset.sh` at the POC root.

```bash
./enterprise/scripts/show-state.sh        # empty DB, empty bucket
./enterprise/scripts/trigger-sync.sh      # first sync — adds 2 agents
./enterprise/scripts/show-state.sh        # 2 agents, 2 versions, 2 zips

./central/scripts/bump-central.sh agent-a # central now has agent-a v2
./enterprise/scripts/trigger-sync.sh      # second sync — adds 1 version
./enterprise/scripts/show-state.sh        # 2 agents, 3 versions, 3 zips
                                          # agent-a.current_version_id → v2

./enterprise/scripts/trigger-sync.sh      # third sync — nothing to do (idempotent)
./enterprise/scripts/show-state.sh        # unchanged from previous
```

## Run the approval / entitlement demo

This extends the sync demo with the enterprise commercial gate:

- Agents can sync into enterprise marketplace.
- They are not usable until RUH central issues a signed agent-level entitlement.
- Enterprise verifies that entitlement locally.
- Expiry/revocation blocks install and runtime use without calling central.

```bash
# 1. Sync central marketplace metadata into enterprise.
./enterprise/scripts/trigger-sync.sh

# 2. Try to install before approval — expected: 403 No entitlement.
./enterprise/scripts/install-agent.sh agent-a priya@ecc.com

# 3. ECC org admin requests access.
./enterprise/scripts/request-access.sh agent-a tom@ecc.com

# 4. RUH superadmin views pending central requests.
./central/scripts/show-requests.sh

# 5. Approve the request. Use the request id from the previous command.
./central/scripts/approve-request.sh <request-id>

# 6. Enterprise pulls the signed entitlement and verifies it locally.
./enterprise/scripts/trigger-sync.sh

# 7. Install now succeeds.
./enterprise/scripts/install-agent.sh agent-a priya@ecc.com

# 8. Runtime invocation is allowed while the entitlement is active.
./enterprise/scripts/invoke-agent.sh agent-a priya@ecc.com

# 9. Expire/revoke the entitlement on central, then sync the update.
./central/scripts/expire-entitlement.sh agent-a
./enterprise/scripts/trigger-sync.sh

# 10. Runtime invocation is now blocked locally by enterprise.
./enterprise/scripts/invoke-agent.sh agent-a priya@ecc.com
```

For a faster expiry demo, approve with a short lifetime:

```bash
./central/scripts/approve-request.sh <request-id> 30
```

The entitlement payload is intentionally agent-level only:

```json
{
  "tenant_id": "ecc",
  "central_agent_id": "11111111-1111-1111-1111-111111111111",
  "issued_at": "2026-05-06T10:00:00.000Z",
  "expires_at": "2027-05-06T10:00:00.000Z",
  "key_version": 1
}
```

There is no per-version approval in this POC. New versions of an approved agent can sync automatically until the entitlement expires or is revoked.

## Reset

```bash
./scripts/reset.sh   # nukes BOTH DBs + BOTH MinIO bucketts, restarts containers, re-pushes both schemas
```

## How to inspect each side

Both sides have the same tooling now — one set of inspection paths for central, one for enterprise.

### Central (the source of truth)

| What | How |
|---|---|
| Marketplace agents | `docker exec poc-central-postgres psql -U central -d central -c "SELECT id, name, current_version_id FROM marketplace_agents;"` |
| Versions | `docker exec poc-central-postgres psql -U central -d central -c "SELECT id, agent_id, version_number FROM marketplace_versions;"` |
| MinIO console | http://localhost:9021 (`minioadmin` / `minioadmin`) — bucket `central-zips` |
| Drizzle Studio | `cd central && bun run db:studio` (opens at https://local.drizzle.studio on port 4984) |
| Marketplace API | `curl -s -H "authorization: Bearer poc-central-api-key" http://localhost:9000/v1/marketplace/agents \| jq .` |

### Enterprise (what got synced)

| What | How |
|---|---|
| Synced agents | `docker exec poc-enterprise-postgres psql -U enterprise -d enterprise -c "SELECT name, current_version_id, central_agent_id FROM agents;"` |
| Versions | `docker exec poc-enterprise-postgres psql -U enterprise -d enterprise -c "SELECT version_number, central_version_id FROM agent_versions;"` |
| Run history | `docker exec poc-enterprise-postgres psql -U enterprise -d enterprise -c "SELECT job_name, started_at, outcome, stats FROM scheduler_runs ORDER BY started_at DESC LIMIT 5;"` |
| MinIO console | http://localhost:9011 (`minioadmin` / `minioadmin`) — bucket `enterprise-zips` |
| Drizzle Studio | `cd enterprise && bun run db:studio` |
| State JSON | `curl -s http://localhost:9001/admin/state \| jq .` |

## What's in scope vs. out

In:
- All sync logic (decision tree, transactional writes)
- Real Postgres + Drizzle + S3-compatible storage
- Bun + Elysia (same DX as prod)
- Logs you can read

Out (deliberately, since this is a POC):
- GCP Cloud Scheduler trigger (use `trigger-sync.sh` instead)
- OIDC token verification (use a fixed shared secret)
- Audit events (just logs and `scheduler_runs`)
- Per-agent locks (only one tenant in this DB)
- Production error handling
- Tests
- Production KMS signing (uses a local Ed25519 dev key)
- Stripe / quote / invoice flow (approval is one superadmin helper endpoint)

## Showcase UIs

Once central and enterprise are running, open both consoles side by side:

```text
RUH central:  http://localhost:9000/showcase
Enterprise:   http://localhost:9001/showcase
```

The showcase UIs drive the same backend flow as the scripts:

```text
Enterprise Run Sync
→ Enterprise Request Access
→ Central Approve & Sign
→ Enterprise Run Sync
→ Enterprise Add Agent
→ Enterprise Invoke
→ Central Expire / Revoke
→ Enterprise Run Sync
→ Enterprise Invoke blocked
```

The central UI represents RUH superadmin approval/signing. The enterprise UI represents the customer deployment that only has the public key and verifies entitlements locally.

## Folder layout

```
agent-sync-poc/
├── docker-compose.yml             # postgres + minio
├── .env.example
├── scripts/
│   └── reset.sh                   # cross-cutting — touches all infra
│
├── central/                       # mock central API
│   ├── src/
│   │   └── index.ts               # GET /v1/marketplace/agents + version detail + storage
│   └── scripts/
│       └── bump-central.sh        # exercises the central API
│
└── enterprise/                    # the real-ish backend
    ├── drizzle.config.ts
    ├── src/
    │   ├── index.ts               # Elysia app
    │   ├── db/{client,schema}.ts
    │   ├── providers/{centralClient,s3}.ts
    │   ├── jobs/marketplaceSync.ts
    │   └── routes/scheduler.ts
    └── scripts/
        ├── trigger-sync.sh        # exercises the enterprise sync endpoint
        └── show-state.sh          # inspects enterprise DB + S3
```

The script split mirrors the production split: `central/scripts/` would belong with central's repo (the agent-builder team's), `enterprise/scripts/` belongs with `ruh-api-gateway`. `reset.sh` is POC-only — it doesn't have a production equivalent.
