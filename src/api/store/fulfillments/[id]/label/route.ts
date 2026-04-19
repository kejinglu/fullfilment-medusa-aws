import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { IFulfillmentModuleService, IOrderModuleService } from "@medusajs/types"

import type { WarehouseFulfillmentConfig } from "../../../../../modules/warehouse-fulfillment/types"
import {
  LABEL_SIGNED_URL_TTL_SECONDS,
  createS3Client,
  getPresignedLabelGetUrl,
} from "../../../../../modules/warehouse-fulfillment/utils/s3-client"

function awsConfigFromEnv(): WarehouseFulfillmentConfig["aws"] {
  return {
    region: process.env.AWS_REGION || "us-east-1",
    accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? "",
    s3Bucket: process.env.S3_LABEL_BUCKET ?? "",
    sqsQueueUrl: process.env.SQS_FULFILLMENT_QUEUE_URL ?? "",
    endpoint: process.env.AWS_ENDPOINT_URL?.trim() || undefined,
  }
}

function strData(data: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const v = data?.[key]
  return typeof v === "string" && v.length > 0 ? v : undefined
}

/**
 * GET /store/fulfillments/:id/label
 * 2D: 認証済み顧客が当該注文の所有者のとき、ラベル用の署名付き S3 URL を返す。
 */
export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse): Promise<void> => {
  const fulfillmentId = req.params.id
  if (!fulfillmentId) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Missing fulfillment id")
  }

  const fulfillmentModule = req.scope.resolve(Modules.FULFILLMENT) as IFulfillmentModuleService
  const orderModule = req.scope.resolve(Modules.ORDER) as IOrderModuleService

  let fulfillment
  try {
    fulfillment = await fulfillmentModule.retrieveFulfillment(fulfillmentId)
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Fulfillment not found")
  }

  const labelKey = strData(fulfillment.data, "label_s3_key")
  if (!labelKey) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "No shipping label for this fulfillment")
  }

  const orderId = strData(fulfillment.data, "warehouse_event_order_id")
  if (!orderId) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Fulfillment is not linked to an order")
  }

  let order
  try {
    order = await orderModule.retrieveOrder(orderId)
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found")
  }

  const actorType = String(req.auth_context?.actor_type ?? "").toLowerCase()
  if (actorType !== "customer") {
    throw new MedusaError(MedusaError.Types.FORBIDDEN, "Only customers can download this label")
  }

  const customerId = req.auth_context.actor_id
  if (!order.customer_id || order.customer_id !== customerId) {
    throw new MedusaError(MedusaError.Types.FORBIDDEN, "You do not have access to this fulfillment")
  }

  const aws = awsConfigFromEnv()
  if (!aws.s3Bucket) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Label storage is not configured")
  }

  const client = createS3Client(aws)
  const signedUrl = await getPresignedLabelGetUrl({
    client,
    bucket: aws.s3Bucket,
    key: labelKey,
    expiresInSeconds: LABEL_SIGNED_URL_TTL_SECONDS,
  })

  res.status(200).json({
    url: signedUrl,
    expires_in_seconds: LABEL_SIGNED_URL_TTL_SECONDS,
  })
}
