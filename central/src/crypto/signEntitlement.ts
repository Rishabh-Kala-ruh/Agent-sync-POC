import { sign } from 'node:crypto';
import { canonicalJson } from './canonicalJson';

const DEV_PRIVATE_KEY = process.env.ENTITLEMENT_PRIVATE_KEY_PEM ?? `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEINDk+bWYXPszLichQJTiGMbNJmnXlliTuxvRgte10pSW
-----END PRIVATE KEY-----`;

export interface EntitlementPayload {
  tenant_id: string;
  central_agent_id: string;
  issued_at: string;
  expires_at: string;
  key_version: number;
}

export function signEntitlement(payload: EntitlementPayload): string {
  const message = Buffer.from(canonicalJson(payload), 'utf8');
  return sign(null, message, DEV_PRIVATE_KEY).toString('base64');
}
