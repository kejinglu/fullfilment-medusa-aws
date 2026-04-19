import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"

import type { WarehouseFulfillmentConfig } from "../types"

export const LABEL_SIGNED_URL_TTL_SECONDS = 15 * 60

/** S3 キー: `labels/{年}/{月}/{order_id}_{fulfillment_id}.pdf`（UTC・月はゼロ埋め） */
export function buildLabelObjectKey(
  orderId: string,
  fulfillmentId: string,
  refDate: Date = new Date()
): string {
  const y = refDate.getUTCFullYear()
  const m = String(refDate.getUTCMonth() + 1).padStart(2, "0")
  const safeOrder = orderId.replaceAll("/", "_")
  const safeFulfillment = fulfillmentId.replaceAll("/", "_")
  return `labels/${y}/${m}/${safeOrder}_${safeFulfillment}.pdf`
}

export function publicObjectUrl(
  bucket: string,
  region: string,
  key: string,
  endpoint?: string
): string {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/")
  if (endpoint) {
    const base = endpoint.replace(/\/$/, "")
    return `${base}/${bucket}/${encodedKey}`
  }
  if (region === "us-east-1") {
    return `https://${bucket}.s3.amazonaws.com/${encodedKey}`
  }
  return `https://${bucket}.s3.${region}.amazonaws.com/${encodedKey}`
}

export function createS3Client(aws: WarehouseFulfillmentConfig["aws"]): S3Client {
  const endpoint = aws.endpoint?.trim()
  return new S3Client({
    region: aws.region,
    ...(endpoint
      ? {
          endpoint,
          forcePathStyle: true,
        }
      : {}),
    credentials:
      aws.accessKeyId && aws.secretAccessKey
        ? { accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey }
        : undefined,
  })
}

export async function uploadShippingLabelObject(params: {
  client: S3Client
  bucket: string
  key: string
  body: Buffer
}): Promise<void> {
  await params.client.send(
    new PutObjectCommand({
      Bucket: params.bucket,
      Key: params.key,
      Body: params.body,
      ContentType: "text/plain; charset=utf-8",
    })
  )
}

export async function getPresignedLabelGetUrl(params: {
  client: S3Client
  bucket: string
  key: string
  expiresInSeconds?: number
}): Promise<string> {
  const cmd = new GetObjectCommand({ Bucket: params.bucket, Key: params.key })
  return getSignedUrl(params.client, cmd, {
    expiresIn: params.expiresInSeconds ?? LABEL_SIGNED_URL_TTL_SECONDS,
  })
}
