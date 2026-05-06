/**
 * Central S3 client. Backed by MinIO in the POC; in real production this
 * would point at Ruh's central S3 / GCS bucket.
 */
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';

const ENDPOINT = process.env.CENTRAL_S3_ENDPOINT ?? 'http://localhost:9020';
const ACCESS_KEY = process.env.CENTRAL_S3_ACCESS_KEY ?? 'minioadmin';
const SECRET_KEY = process.env.CENTRAL_S3_SECRET_KEY ?? 'minioadmin';
export const BUCKET = process.env.CENTRAL_S3_BUCKET ?? 'central-zips';

export const s3 = new S3Client({
  region: 'us-east-1',
  endpoint: ENDPOINT,
  credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
  forcePathStyle: true,
});

export async function putZip(key: string, body: Buffer): Promise<void> {
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: body,
    ContentType: 'application/zip',
  }));
}

export async function getZip(key: string): Promise<Buffer | null> {
  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    if (!out.Body) return null;
    const chunks: Uint8Array[] = [];
    // @ts-expect-error — Node Readable.async-iterator
    for await (const chunk of out.Body) chunks.push(chunk);
    return Buffer.concat(chunks);
  } catch (err: any) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}
