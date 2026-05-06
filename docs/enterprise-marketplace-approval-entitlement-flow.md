# Enterprise Marketplace Approval, Entitlement, Sync, and Expiry Flow

## Purpose

This document explains the full enterprise marketplace flow for syncing agents from the RUH central marketplace into a customer enterprise deployment, requesting approval to use an agent, issuing a signed entitlement, verifying that entitlement locally, and blocking access after expiry or revocation.

The key idea is:

> Enterprise can browse synced marketplace agents, but it can only install or run an agent when it has a valid RUH-signed entitlement for that agent.

This POC is backend-only. No frontend is required to prove the flow.

## Flowchart

![Enterprise marketplace approval and entitlement flow](./enterprise-marketplace-approval-flow.png)

## Systems Involved

### RUH Central

RUH central is the source of truth for:

- Public marketplace agents
- Enterprise tenants
- Enterprise access requests
- Superadmin approvals
- Signed entitlements
- Private signing key

In production, the private signing key should live in KMS. In the POC, a local development key can be used.

### Enterprise Deployment

The enterprise deployment runs on the customer's infrastructure. It has:

- Its own backend
- Its own database
- Its own marketplace copy
- Its own users
- A compiled-in RUH public verification key

The enterprise deployment does not have RUH's private signing key.

## High-Level Flow

1. Agent is published on RUH central marketplace.
2. Enterprise scheduler runs daily at 10 AM.
3. Enterprise pulls marketplace agent metadata from central.
4. Agent appears in enterprise marketplace as locked or browse-only.
5. Enterprise org admin requests access to the agent.
6. Request is sent to RUH central.
7. RUH superadmin reviews and approves the request.
8. Central creates an agent-level entitlement payload.
9. Central signs the payload using RUH private key.
10. Enterprise scheduler pulls the signed entitlement.
11. Enterprise verifies the signature using RUH public key.
12. Enterprise stores the verified entitlement locally.
13. Enterprise users can now add/install the agent.
14. Every install and runtime use checks the local entitlement.
15. If the entitlement is expired or revoked, enterprise blocks access.

## What Gets Synced

### Marketplace Agent Metadata

Enterprise pulls public marketplace metadata from central:

- Central agent ID
- Name
- Description
- Avatar
- Category
- Tags
- Current version metadata
- Bundle or zip URL
- Bundle checksum, if applicable

This makes the agent visible in enterprise marketplace, but it does not grant usage access.

### Entitlements

Enterprise also pulls signed entitlements from central.

An entitlement proves:

> RUH approved this tenant to use this agent until this expiry date.

The entitlement is agent-level only. It does not approve individual versions.

## Signed Entitlement Payload

For now, do not include `allowed_versions` or `version_constraint`.

The POC entitlement payload should be:

```json
{
  "tenant_id": "ecc",
  "central_agent_id": "11111111-1111-1111-1111-111111111111",
  "issued_at": "2026-05-06T10:00:00Z",
  "expires_at": "2027-05-06T10:00:00Z",
  "key_version": 1
}
```

Central signs this payload:

```text
signature = sign(canonicalJson(payload), RUH_PRIVATE_KEY)
```

Enterprise stores both:

- Payload fields
- Signature

Enterprise verifies locally:

```text
verify(canonicalJson(payload), signature, RUH_PUBLIC_KEY)
```

## Why Expiry Cannot Be Tampered With

The `expires_at` field is part of the signed payload.

If an enterprise employee changes:

```text
expires_at = 2027-05-06
```

to:

```text
expires_at = 2035-05-06
```

then the payload no longer matches the signature.

Verification fails, and enterprise blocks the agent.

The correct validation order is:

```text
1. Load local entitlement row
2. Rebuild signed payload from local row
3. Verify signature with RUH public key
4. Check expires_at
5. Check revoked_at
6. Allow or block access
```

Never check `expires_at` without first verifying the signature.

## Does Enterprise Call Central Every Time?

No.

When a user clicks `Add Agent`, enterprise does not call central.

Enterprise checks its local database:

```text
1. Is there a synced entitlement for this agent?
2. Does the signature verify?
3. Is expires_at still in the future?
4. Is revoked_at empty?
```

If all checks pass, the user can add the agent.

Central is called only by scheduler sync jobs or request submission flows, not during every install or runtime invocation.

## How Expiry Works

Normal expiry does not require central to send a new signature.

The original signed entitlement already contains:

```text
expires_at
```

After that date, enterprise blocks the agent by local time check:

```ts
if (new Date() > entitlement.expires_at) {
  throw new ForbiddenError('Entitlement expired');
}
```

This should be enforced in:

- Marketplace display
- Add/install agent API
- Runtime/invoke agent API

## Previously Installed Agents

If a user installed an agent before expiry, runtime still needs to check entitlement before every invocation.

Example:

```text
May 1  - Priya installs Agent A
May 30 - Agent A entitlement expires
May 31 - Priya invokes Agent A
       - Enterprise checks entitlement
       - Enterprise sees expires_at is in the past
       - Invocation is blocked
```

So access is removed at runtime, not by deleting the agent row.

## Revocation

Expiry is automatic based on `expires_at`.

Revocation is different. Revocation means RUH wants to stop access before `expires_at`.

For early revocation, central should update:

```text
revoked_at = now()
```

Enterprise syncs that update and blocks the agent locally.

For stronger offline proof, central can send an updated signed entitlement or signed revocation payload that includes `revoked_at`.

POC rule:

```text
expired if now > expires_at
revoked if revoked_at is not null
```

## Approval Model

Approval is agent-level.

If enterprise is approved for `Agent A`, then all versions of `Agent A` can sync and be used while the entitlement is active.

There is no per-version approval in the current POC.

This means:

```text
Agent approved once
        ↓
Signed entitlement stored
        ↓
Enterprise can sync/use that agent
        ↓
New versions sync automatically
        ↓
Access ends when entitlement expires or is revoked
```

## Backend API Flow

### Catalog Sync

Enterprise scheduler calls central:

```text
GET /v1/marketplace/agents
```

Central returns public marketplace agents.

Enterprise upserts local synced agent rows.

### Request Access

Enterprise org admin requests access:

```text
POST /marketplace/agents/:centralAgentId/request-access
```

Enterprise stores local request:

```text
access_requests.status = pending_submit
```

Enterprise forwards request to central:

```text
POST /v1/marketplace/requests
```

Central stores:

```text
agent_purchase_requests.status = pending
```

### Superadmin Approval

RUH superadmin approves:

```text
POST /admin/requests/:requestId/approve
```

Central:

1. Creates entitlement payload
2. Signs payload
3. Stores signed entitlement
4. Marks request approved

### Entitlement Sync

Enterprise scheduler calls central:

```text
GET /v1/marketplace/entitlements
```

Enterprise:

1. Receives payload + signature
2. Verifies signature
3. Stores valid entitlement
4. Discards invalid entitlement

### Add Agent

User clicks Add Agent:

```text
POST /marketplace/agents/:centralAgentId/install
```

Enterprise:

1. Loads local entitlement
2. Verifies signature
3. Checks expiry
4. Checks revocation
5. Installs agent for user

### Runtime Use

User invokes agent:

```text
POST /api/agents/:id/invoke
```

Enterprise:

1. Confirms user has installed the agent
2. Loads entitlement by `central_agent_id`
3. Verifies signature or uses a short verified cache
4. Checks expiry and revocation
5. Runs or blocks the agent

## POC Tables To Add

### Central

```text
tenants
- id
- name
- api_key_hash
- status
- created_at

agent_purchase_requests
- id
- tenant_id
- central_agent_id
- requested_by_email
- status
- approved_at
- rejected_at
- created_at

entitlements
- id
- tenant_id
- central_agent_id
- issued_at
- expires_at
- revoked_at
- key_version
- signature
- source_request_id
- created_at
```

### Enterprise

```text
access_requests
- id
- central_agent_id
- requested_by_email
- status
- central_request_id
- created_at

synced_entitlements
- central_agent_id
- tenant_id
- issued_at
- expires_at
- revoked_at
- key_version
- signature
- verified_at
- created_at

user_agents
- user_id
- agent_id
- central_agent_id
- installed_at
```

## POC File Structure

Keep the POC structure close to the real gateway repo so the code can later move into:

```text
/Users/rapidinnovation/Desktop/main-gateway/ruh-api-gateway
```

Recommended POC files:

```text
central/src/modules/marketplace/
  marketplaceRequests.controller.ts
  marketplaceRequests.service.ts
  marketplaceEntitlements.controller.ts
  marketplaceEntitlements.service.ts

central/src/modules/admin/
  adminEntitlements.controller.ts
  adminEntitlements.service.ts

central/src/crypto/
  canonicalJson.ts
  signEntitlement.ts
  signingKeys.ts

enterprise/src/modules/marketplace/
  enterpriseMarketplace.controller.ts
  accessRequests.service.ts
  installAgent.service.ts

enterprise/src/modules/marketplace-sync/
  marketplaceSync.job.ts
  syncAgents.service.ts
  syncEntitlements.service.ts
  pushPendingRequests.service.ts

enterprise/src/crypto/
  canonicalJson.ts
  verifyEntitlement.ts
  publicKey.ts
```

## Later Gateway Mapping

When the POC is complete, port the structure into `ruh-api-gateway`:

```text
POC central/src/modules/admin/*
  → ruh-api-gateway/src/modules/admin/*

POC central/src/modules/marketplace/*
  → ruh-api-gateway/src/modules/marketplace/*

POC enterprise/src/modules/marketplace/*
  → ruh-api-gateway/src/modules/marketplace/* with ENTERPRISE_MODE guards

POC enterprise/src/modules/marketplace-sync/*
  → ruh-api-gateway/src/queue/jobs/* or src/modules/marketplace/sync/*

POC src/crypto/*
  → ruh-api-gateway/src/lib/entitlements/*
```

Expected gateway config additions:

```text
ENTERPRISE_MODE
TENANT_ID
TENANT_API_KEY
CENTRAL_MARKETPLACE_URL
RUH_PUBLIC_KEY
ENTITLEMENT_PRIVATE_KEY   # local/dev only
```

## POC Demo Script Flow

Use scripts instead of frontend:

```text
1. enterprise/scripts/trigger-sync.sh
   - syncs marketplace agents
   - agents appear locked

2. enterprise/scripts/request-access.sh agent-a
   - creates enterprise access request
   - forwards request to central

3. central/scripts/show-requests.sh
   - shows pending requests

4. central/scripts/approve-request.sh <request-id>
   - creates signed entitlement

5. enterprise/scripts/trigger-sync.sh
   - pulls signed entitlement
   - verifies and stores locally

6. enterprise/scripts/install-agent.sh agent-a priya@ecc.com
   - succeeds if entitlement is valid

7. central/scripts/expire-entitlement.sh agent-a
   - marks entitlement expired/revoked for demo

8. enterprise/scripts/trigger-sync.sh
   - pulls expiry/revocation update

9. enterprise/scripts/install-agent.sh agent-a priya@ecc.com
   - fails with expired/revoked entitlement
```

## Final Rules

- Agent approval is agent-level, not version-level.
- Do not include `allowed_versions` for now.
- Do not call central on every Add Agent or runtime invocation.
- Enterprise verifies signed entitlements locally.
- Expiry is enforced locally using the signed `expires_at`.
- Tampering with `expires_at` breaks the signature.
- Previously installed agents must still be checked at runtime.
- Expired agents should not be deleted; they should be blocked.
