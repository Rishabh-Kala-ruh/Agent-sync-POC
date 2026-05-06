import { verify } from 'node:crypto';
import { canonicalJson } from './canonicalJson';

const DEV_PUBLIC_KEY = process.env.RUH_PUBLIC_KEY_PEM ?? `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAIRt84Xad0oKkD4/4I8f55xIvcIyqzdsqLoMXVS61KPU=
-----END PUBLIC KEY-----`;

export interface EntitlementPayload {
  tenant_id: string;
  central_agent_id: string;
  issued_at: string;
  expires_at: string;
  key_version: number;
}

export function verifyEntitlement(payload: EntitlementPayload, signatureBase64: string): boolean {
  const message = Buffer.from(canonicalJson(payload), 'utf8');
  return verify(null, message, DEV_PUBLIC_KEY, Buffer.from(signatureBase64, 'base64'));
}
