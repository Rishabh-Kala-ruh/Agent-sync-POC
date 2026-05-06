# POC API Trace — what every demo step actually does

A wire-level walkthrough of the POC sync flow. Use this **alongside the detailed flow diagram** during demos. Every step has a copy-pasteable curl command and the expected response.

> **Setup:** containers up (`docker compose up -d`), central running on `:9000`, enterprise running on `:9001`.

---

## Step 0 — Verify both sides are reachable

```bash
curl -s http://localhost:9000/healthz       # central
# → {"ok":true}

curl -s http://localhost:9001/healthz       # enterprise
# → {"ok":true}
```

If either fails, the corresponding `bun run dev` isn't running.

---

## Step 1 — The trigger (simulating GCP Cloud Scheduler)

The driver fires the sync via shared-secret-protected endpoint. **In production this becomes a Google OIDC-signed request from Cloud Scheduler**; the rest is identical.

```bash
curl -sS -X POST \
  -H "X-Scheduler-Secret: poc-scheduler-secret" \
  -H "content-type: application/json" \
  http://localhost:9001/internal/scheduler/marketplace-sync | jq .
```

**Expected response (first run):**
```json
{
  "ok": true,
  "duration_ms": 234,
  "agents_added": 2,
  "versions_added": 2,
  "errors": 0
}
```

**Behind the scenes, the enterprise process:**
1. Verified `X-Scheduler-Secret` matches.
2. Inserted a row into `scheduler_runs` with status `null`, `started_at = now()`.
3. Ran the rest of the flow (Steps 2–5 below).
4. Updated the `scheduler_runs` row with `finished_at`, `outcome`, `stats`.

---

## Step 2 — Enterprise asks central "what's in the marketplace?"

The first thing the sync job does is call central:

```bash
curl -sS -H "Authorization: Bearer poc-central-api-key" \
  http://localhost:9000/v1/marketplace/agents | jq .
```

**Expected response:**
```json
{
  "agents": [
    {
      "central_agent_id": "11111111-1111-1111-1111-111111111111",
      "name": "Agent A",
      "description": "A demo agent that does A things",
      "current_version_id": "<uuid>",
      "current_version_number": "1.0.0",
      "approved_at": "2026-05-04T..."
    },
    { "central_agent_id": "22222222-...", "name": "Agent B", ... }
  ]
}
```

**Behind central:** runs a JOIN against `agent_marketplace × agents × agent_versions`, filtering by `deleted_at IS NULL`. Only listed (super-admin-approved) agents come back — drafts never leak.

---

## Step 3a — Path: CREATE_AGENT (brand new)

For each agent in the response, enterprise checks its local DB:

```bash
docker exec poc-enterprise-postgres psql -U enterprise -d enterprise -c "
  SELECT id, name FROM agents
  WHERE central_agent_id = '11111111-1111-1111-1111-111111111111';
"
# → 0 rows   (first sync = brand new)
```

So enterprise fetches the version detail:

```bash
AGENT_ID=11111111-1111-1111-1111-111111111111
VERSION_ID=$(curl -s -H "Authorization: Bearer poc-central-api-key" \
  http://localhost:9000/v1/marketplace/agents \
  | jq -r ".agents[] | select(.central_agent_id==\"$AGENT_ID\") | .current_version_id")

curl -s -H "Authorization: Bearer poc-central-api-key" \
  "http://localhost:9000/v1/marketplace/agents/$AGENT_ID/versions/$VERSION_ID" | jq .
```

**Expected response:**
```json
{
  "central_agent_id": "11111111-...",
  "central_version_id": "<uuid>",
  "version_number": "1.0.0",
  "openclaw_manifest": { "name": "Agent A", "version": "1.0.0" },
  "identity_md": "# Agent A\n\nVersion 1.0.0 identity content.",
  "soul_md": "# Soul\n\nv1.0.0 soul content.",
  "skills": ["skill-1", "skill-2"],
  "trigger_type": "manual",
  "env_vars_schema": { "OPENAI_API_KEY": { "required": true } },
  "zip_signed_url": "http://localhost:9000/storage/zips/...?t=poc-central-api-key",
  "zip_signed_url_expires_at": "2026-05-04T..."
}
```

Then enterprise downloads the zip:

```bash
SIGNED_URL=$(curl -s -H "Authorization: Bearer poc-central-api-key" \
  "http://localhost:9000/v1/marketplace/agents/$AGENT_ID/versions/$VERSION_ID" \
  | jq -r .zip_signed_url)

curl -s "$SIGNED_URL" | head -c 80
# → Fake zip artifact
#   label: Agent A v1.0.0
#   built-at: 2026-05-04T...
```

Uploads the bytes into enterprise's MinIO (under the hood, via the AWS SDK `PutObjectCommand`). You can verify after-the-fact:

```bash
docker exec poc-enterprise-minio sh -c "
  mc alias set local http://localhost:9000 minioadmin minioadmin >/dev/null
  mc ls --recursive local/enterprise-zips
"
# → marketplace-agents/11111.../<uuid>.zip
#   marketplace-agents/22222.../<uuid>.zip
```

Finally writes the rows in one transaction:

```sql
BEGIN;
INSERT INTO agents
  (name, central_agent_id, central_synced_at, visibility, ...)
  VALUES ('Agent A', '11111...', now(), 'public', ...);

INSERT INTO agent_versions
  (agent_id, central_version_id, zip_url, ...)
  VALUES (<new_agent_id>, '<central_vid>', 'http://localhost:9010/enterprise-zips/...', ...);

UPDATE agents
  SET current_version_id = <new_version_id>
  WHERE id = <new_agent_id>;

INSERT INTO agent_marketplace
  (agent_id, agent_version_id)
  VALUES (<new_agent_id>, <new_version_id>);
COMMIT;
```

You can verify directly:

```bash
docker exec poc-enterprise-postgres psql -U enterprise -d enterprise -c "
  SELECT a.name, v.version_number, a.central_agent_id, v.central_version_id
  FROM agents a JOIN agent_versions v ON v.id = a.current_version_id;
"
```

---

## Step 3b — Path: UPDATE_VERSION (newer central version)

Bump central first:

```bash
curl -sS -X POST http://localhost:9000/admin/bump/11111111-1111-1111-1111-111111111111 | jq .
# → {"ok":true,"agent_id":"...","new_version_id":"<new>","version_number":"1.1.0"}
```

Now central has Agent A v1.1.0; enterprise still has v1.0.0. Trigger again:

```bash
curl -sS -X POST -H "X-Scheduler-Secret: poc-scheduler-secret" \
  http://localhost:9001/internal/scheduler/marketplace-sync | jq .
# → { "ok": true, "agents_added": 0, "versions_added": 1, "errors": 0 }
```

**Behind the scenes:**

1. Same fetch of `/v1/marketplace/agents` — but now `current_version_id` for Agent A is the new uuid.
2. Local lookup finds Agent A but with a different `central_version_id` than central is now reporting → **mismatch detected**.
3. Same fetch of version detail, same zip download from central, same upload to enterprise S3.
4. Different DB writes:
   ```sql
   BEGIN;
   INSERT INTO agent_versions (agent_id, central_version_id=<new>, zip_url=<new>, ...);
   UPDATE agents
     SET current_version_id = <new>, central_synced_at = now();
   UPDATE agent_marketplace
     SET agent_version_id = <new>
     WHERE agent_id = <agent_a_id>;
   COMMIT;
   ```

Old `agent_versions` row for v1.0.0 is left untouched — versions are immutable.

---

## Step 3c — Path: SKIP (no change)

Run the same trigger a second time without bumping anything:

```bash
curl -sS -X POST -H "X-Scheduler-Secret: poc-scheduler-secret" \
  http://localhost:9001/internal/scheduler/marketplace-sync | jq .
# → { "ok": true, "agents_added": 0, "versions_added": 0, "errors": 0 }
```

**Behind the scenes:** for both agents, central's `current_version_id` matches enterprise's local `central_version_id`. Job only writes:

```sql
UPDATE agents SET central_synced_at = now() WHERE id = ?;
```

No transactions, no zip transfers, no central API calls beyond the marketplace-list call. Idempotent.

---

## Step 4 — Verify run was logged

```bash
docker exec poc-enterprise-postgres psql -U enterprise -d enterprise -c "
  SELECT job_name, started_at, finished_at, outcome, stats
  FROM scheduler_runs
  ORDER BY started_at DESC
  LIMIT 5;
"
```

**Expected:** every trigger produced one row. `outcome = success`, `stats = {agents_added, versions_added, errors}`.

---

## Failure paths to demo (optional)

### Central is down

Stop central (`Ctrl+C` in its terminal), then trigger:

```bash
curl -sS -X POST -H "X-Scheduler-Secret: poc-scheduler-secret" \
  http://localhost:9001/internal/scheduler/marketplace-sync
# → 500 Internal Server Error  (exit code 1 if invoking via run-scheduler.sh)
```

`scheduler_runs` shows `outcome = failed` with the error captured. **No DB rows for agents are partially written.** Nothing in `agent_versions` either.

### Wrong / missing scheduler secret

```bash
curl -sS -i -X POST http://localhost:9001/internal/scheduler/marketplace-sync
# → HTTP/1.1 401 Unauthorized
# → {"error":"unauthorized"}
```

No DB writes. No central call.

### Wrong / missing API key on central

```bash
curl -sS -i http://localhost:9000/v1/marketplace/agents
# → HTTP/1.1 401 Unauthorized
```

---

## Mapping to the production flow

Every wire-level call in this trace has a direct equivalent in production:

| POC | Production |
|---|---|
| `X-Scheduler-Secret: poc-scheduler-secret` | Google OIDC token from GCP Cloud Scheduler, verified against Google JWKS |
| `Authorization: Bearer poc-central-api-key` | Per-enterprise API key issued by Ruh, stored in enterprise GSM |
| `http://localhost:9000` | The agent-builder team's central API URL |
| `http://localhost:9020` (central MinIO) | Central S3 bucket (Ruh-managed, presigned URLs) |
| `http://localhost:9010` (enterprise MinIO) | Customer's S3 / GCS bucket |
| Manual `curl` trigger | Daily Cloud Scheduler cron tick at 02:00 customer-local |
| In-process Bun server | Same code, deployed on customer's GKE / Cloud Run |

**The HTTP shape, the DB shape, the S3 shape, and the decision logic don't change.** Auth method changes, network paths change, schedule changes — but the sync code lifts straight in.
