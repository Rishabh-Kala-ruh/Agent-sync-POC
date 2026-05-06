/**
 * Enterprise S3 client. In the POC we point at MinIO; in prod we'd point
 * at the customer's S3 / GCS bucket. The interface stays the same.
 */
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const ENDPOINT = process.env.ENTERPRISE_S3_ENDPOINT ?? 'http://localhost:9010';
const ACCESS_KEY = process.env.ENTERPRISE_S3_ACCESS_KEY ?? 'minioadmin';
const SECRET_KEY = process.env.ENTERPRISE_S3_SECRET_KEY ?? 'minioadmin';
export const BUCKET = process.env.ENTERPRISE_S3_BUCKET ?? 'enterprise-zips';

export const s3 = new S3Client({
  region: 'us-east-1',
  endpoint: ENDPOINT,
  credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
  forcePathStyle: true, // required for MinIO
});

export async function uploadZip(key: string, body: Buffer): Promise<string> {
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: body,
    ContentType: 'application/zip',
  }));
  // Return a stable URL we'll store in agent_versions.zip_url. The customer's
  // orchestrator would later read from this URL when deploying.
  return `${ENDPOINT}/${BUCKET}/${key}`;
}
