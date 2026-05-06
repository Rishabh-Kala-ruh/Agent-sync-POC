/**
 * Wraps the central marketplace API. In prod, this would live under
 * src/providers/ and load its API key from GSM. Here, env vars are fine.
 */

const BASE_URL = process.env.CENTRAL_BASE_URL ?? 'http://localhost:9000';
const API_KEY = process.env.CENTRAL_API_KEY ?? 'poc-central-api-key';

const authHeaders = () => ({ authorization: `Bearer ${API_KEY}` });

export interface CentralAgentSummary {
  central_agent_id: string;
  name: string;
  description: string;
  avatar: string;
  category: string;
  tags: string[];
  current_version_id: string;
  current_version_number: string;
  published_at: string;
}

export interface CentralVersionDetail {
  central_agent_id: string;
  central_version_id: string;
  version_number: string;
  feature_note: string | null;
  openclaw_manifest: Record<string, unknown>;
  identity_md: string;
  soul_md: string;
  skills: string[];
  trigger_type: string;
  env_vars_schema: Record<string, unknown>;
  zip_signed_url: string;
  zip_signed_url_expires_at: string;
}

export async function listMarketplaceAgents(): Promise<CentralAgentSummary[]> {
  const res = await fetch(`${BASE_URL}/v1/marketplace/agents`, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error(`central list ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as { agents: CentralAgentSummary[] };
  return body.agents;
}

export async function getVersionDetail(agentId: string, versionId: string): Promise<CentralVersionDetail> {
  const res = await fetch(`${BASE_URL}/v1/marketplace/agents/${agentId}/versions/${versionId}`, {
    headers: authHeaders(),
  });
  if (!res.ok) {
    throw new Error(`central version ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as CentralVersionDetail;
}

export async function downloadZip(signedUrl: string): Promise<Buffer> {
  const res = await fetch(signedUrl);
  if (!res.ok) {
    throw new Error(`zip download ${res.status}`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}
