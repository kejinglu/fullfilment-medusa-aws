//FulfillmentProviderService
//IFulfillmentService インターフェースの必須メソッドを実装する: canCalculate,
//calculatePrice, validateFulfillmentData, createFulfillment, cancelFulfillment

import type { S3Client } from "@aws-sdk/client-s3"
import type { SQSClient } from "@aws-sdk/client-sqs"
import { v4 as uuidv4 } from "uuid"
import type {
  CalculateShippingOptionPriceDTO,
  CalculatedShippingOptionPrice,
  CartPropsForFulfillment,
  CreateFulfillmentResult,
  CreateShippingOptionDTO,
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentOption,
  FulfillmentOrderDTO,
  ValidateFulfillmentDataContext,
} from "@medusajs/framework/types"
import { AbstractFulfillmentProviderService } from "@medusajs/framework/utils"

import {
  calculatePrice as shipmentPrice,
  validateShipmentRequest,
} from "./shipment-helpers"
import {
  type FulfillmentEventPayload,
  type ParcelItem,
  type ShipmentRequest,
  type WarehouseFulfillmentConfig,
  canCalculate,
} from "./types"
import { buildTextShippingLabelBody } from "./utils/label-generator"
import {
  buildLabelObjectKey,
  createS3Client,
  getPresignedLabelGetUrl,
  LABEL_SIGNED_URL_TTL_SECONDS,
  publicObjectUrl,
  uploadShippingLabelObject,
} from "./utils/s3-client"
import { createSqsClient, sendJsonMessageWithBackoff } from "./utils/sqs-client"

type InjectedDependencies = Record<string, unknown>

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

type OrderLineItem = NonNullable<FulfillmentOrderDTO["items"]>[number]

function weightKgFromOrderLine(li: OrderLineItem): number {
  const m = li.metadata?.weight_kg
  if (typeof m === "number" && Number.isFinite(m) && m > 0) {
    return m
  }
  return 0.5
}

function totalWeightKgFromOrder(order: Partial<FulfillmentOrderDTO> | undefined): number {
  const items = order?.items
  if (!items?.length) {
    return 0.5
  }
  let sum = 0
  for (const li of items) {
    const q =
      typeof li.quantity === "number" && Number.isFinite(li.quantity) && li.quantity > 0
        ? li.quantity
        : 1
    sum += weightKgFromOrderLine(li) * q
  }
  return sum > 0 ? sum : 0.5
}

function formatShipTo(
  fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>,
  order: Partial<FulfillmentOrderDTO> | undefined
): string {
  const addr = fulfillment.delivery_address ?? order?.shipping_address
  if (!addr) {
    return "unknown"
  }
  const name = [addr.first_name, addr.last_name].filter(Boolean).join(" ").trim()
  const parts = [
    name || undefined,
    addr.company ?? undefined,
    addr.address_1 ?? undefined,
    addr.address_2 ?? undefined,
    addr.city ?? undefined,
    addr.postal_code ?? undefined,
    addr.country_code ?? undefined,
  ].filter(Boolean)
  return parts.join(", ") || "unknown"
}

function trackingNumber(): string {
  return `WH-${uuidv4().replace(/-/g, "").slice(0, 16).toUpperCase()}`
}

function eventLineItemsForCreated(
  order: Partial<FulfillmentOrderDTO> | undefined,
  fulfillmentItems: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[]
): FulfillmentEventPayload["items"] {
  if (fulfillmentItems.length) {
    const orderItems = order?.items ?? []
    const byLineId = new Map(orderItems.map((li) => [li.id, li]))
    return fulfillmentItems.map((fi) => {
      const oli = fi.line_item_id ? byLineId.get(fi.line_item_id) : undefined
      return {
        variantId: String(oli?.variant_id ?? fi.sku ?? "unknown"),
        quantity: Math.max(1, Number(fi.quantity) || 1),
      }
    })
  }
  const oi = order?.items ?? []
  return oi.map((li) => ({
    variantId: String(li.variant_id ?? li.id ?? "unknown"),
    quantity: Math.max(1, li.quantity ?? 1),
  }))
}

function eventLineItemsForCancel(fulfillment: Record<string, unknown>): FulfillmentEventPayload["items"] {
  const raw = fulfillment.event_line_items
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.map((entry) => {
    const o = entry as Record<string, unknown>
    return {
      variantId: String(o.variantId ?? o.variant_id ?? "unknown"),
      quantity: Math.max(1, Number(o.quantity) || 1),
    }
  })
}

//重量ティア（0〜5kg, 5〜20kg, 20kg 以上）と配送ゾーン（国内、国際）に基づく設定可
//能な配送料計算をサポートする

function lineItemWeightKg(item: CartPropsForFulfillment["items"][number]): number {
  const meta = item.metadata?.weight_kg
  if (typeof meta === "number" && Number.isFinite(meta) && meta > 0) {
    return meta
  }
  const w = num(item.variant?.weight)
  if (w <= 0) {
    return 0.01
  }
  return w >= 200 ? w / 1000 : w
}

function cartToShipmentRequest(
  context: CartPropsForFulfillment & { from_location?: { id?: string } },
  options: WarehouseFulfillmentConfig
): ShipmentRequest {
  const addr = context.shipping_address
  const home = options.shipping.homeCountryCode ?? "JP"
  const country = addr?.country_code ?? home
  const addressLine = addr
    ? [addr.address_1, addr.address_2, addr.city, addr.postal_code].filter(Boolean).join(", ") ||
      "unknown"
    : "unknown"

  const items: ParcelItem[] = (context.items ?? []).map((li) => ({
    sku: String(li.variant?.id ?? li.variant_sku ?? li.id),
    quantity: Math.max(1, Math.floor(num(li.quantity)) || 1),
    weightKg: lineItemWeightKg(li),
  }))

  return {
    orderId: String(context.id),
    warehouseId: String(context.from_location?.id ?? "default"),
    destinationCountry: country,
    destinationAddress: addressLine,
    items,
  }
}

class WarehouseFulfillmentProviderService extends AbstractFulfillmentProviderService {
  static identifier = "warehouse"

  protected options_: WarehouseFulfillmentConfig

  private s3Client_!: S3Client

  private sqsClient_!: SQSClient

  constructor(_cradle: InjectedDependencies, options: WarehouseFulfillmentConfig) {
    super()
    this.options_ = options
    this.s3Client_ = createS3Client(options.aws)
    this.sqsClient_ = createSqsClient(options.aws)
  }

  async getFulfillmentOptions(): Promise<FulfillmentOption[]> {
    return [{ id: "standard", name: "Warehouse shipping" }]
  }

  async validateOption(): Promise<boolean> {
    return true
  }

  async canCalculate(_data: CreateShippingOptionDTO): Promise<boolean> {
    return canCalculate(this.options_.shipping.weightTiers)
  }

  async validateFulfillmentData(
    _optionData: Record<string, unknown>,
    data: Record<string, unknown>,
    context: ValidateFulfillmentDataContext
  ): Promise<Record<string, unknown>> {
    const req = cartToShipmentRequest(context, this.options_)
    validateShipmentRequest(req)
    return { ...data }
  }

  async calculatePrice(
    _optionData: CalculateShippingOptionPriceDTO["optionData"],
    _data: CalculateShippingOptionPriceDTO["data"],
    context: CalculateShippingOptionPriceDTO["context"]
  ): Promise<CalculatedShippingOptionPrice> {
    const home = this.options_.shipping.homeCountryCode ?? "JP"
    const req = cartToShipmentRequest(context, this.options_)
    const amount = shipmentPrice(req, this.options_.shipping.weightTiers, home)
    return {
      calculated_amount: amount,
      is_calculated_price_tax_inclusive: false,
    }
  }

  /**
   * 2B: テキストラベルを S3 に保存し、`fulfillment.data` にオブジェクト URL / キーを格納（Admin API で参照可）。
   * 署名付きダウンロードは {@link getLabelUrl}。
   */
  async createFulfillment(
    data: Record<string, unknown>,
    items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
    order: Partial<FulfillmentOrderDTO> | undefined,
    fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>
  ): Promise<CreateFulfillmentResult> {
    const bucket = this.options_.aws.s3Bucket
    if (!bucket) {
      throw new Error(
        "Warehouse fulfillment: aws.s3Bucket (S3_LABEL_BUCKET) is required to upload shipping labels"
      )
    }

    const orderId = String(order?.id ?? "unknown-order")
    const fulfillmentId = String(fulfillment.id ?? data.fulfillment_id ?? uuidv4())
    const weightKg = totalWeightKgFromOrder(order)
    const track = trackingNumber()
    const shipFrom = `Stock location: ${String(fulfillment.location_id ?? "default")}`
    const customerAddress = formatShipTo(fulfillment, order)

    const labelBody = buildTextShippingLabelBody({
      orderId,
      customerAddress,
      shipFrom,
      trackingNumber: track,
      weightKg,
    })

    const key = buildLabelObjectKey(orderId, fulfillmentId)
    await uploadShippingLabelObject({
      client: this.s3Client_,
      bucket,
      key,
      body: labelBody,
    })

    const objectUrl = publicObjectUrl(
      bucket,
      this.options_.aws.region,
      key,
      this.options_.aws.endpoint
    )

    const warehouseId = String(fulfillment.location_id ?? "default")
    const lineItems = eventLineItemsForCreated(order, items ?? [])
    const queueUrl = this.options_.aws.sqsQueueUrl?.trim()
    if (queueUrl) {
      const payload: FulfillmentEventPayload = {
        eventType: "FULFILLMENT_CREATED",
        orderId,
        fulfillmentId,
        warehouseId,
        items: lineItems,
        timestamp: new Date().toISOString(),
        currencyCode: order?.currency_code,
        orderEmail: order?.email,
        orderDisplayId: order?.display_id,
      }
      await sendJsonMessageWithBackoff({
        client: this.sqsClient_,
        queueUrl,
        body: { ...payload } as Record<string, unknown>,
        messageGroupId: orderId,
      })
    }

    return {
      data: {
        ...data,
        fulfillment_id: fulfillmentId,
        label_s3_key: key,
        label_s3_object_url: objectUrl,
        label_tracking_number: track,
        warehouse_event_order_id: orderId,
        warehouse_location_id: warehouseId,
        event_line_items: lineItems,
      },
      labels: [
        {
          tracking_number: track,
          tracking_url: objectUrl,
          label_url: objectUrl,
        },
      ],
    }
  }

  async cancelFulfillment(fulfillment: Record<string, unknown>): Promise<void> {
    const queueUrl = this.options_.aws.sqsQueueUrl?.trim()
    if (!queueUrl) {
      return
    }
    const orderId = String(fulfillment.warehouse_event_order_id ?? "unknown-order")
    const fulfillmentId = String(fulfillment.fulfillment_id ?? "unknown")
    const warehouseId = String(fulfillment.warehouse_location_id ?? "default")
    const payload: FulfillmentEventPayload = {
      eventType: "FULFILLMENT_CANCELLED",
      orderId,
      fulfillmentId,
      warehouseId,
      items: eventLineItemsForCancel(fulfillment),
      timestamp: new Date().toISOString(),
    }
    await sendJsonMessageWithBackoff({
      client: this.sqsClient_,
      queueUrl,
      body: { ...payload } as Record<string, unknown>,
      messageGroupId: orderId,
    })
  }

  async createReturnFulfillment(fulfillment: Record<string, unknown>): Promise<CreateFulfillmentResult> {
    return { data: { ...fulfillment }, labels: [] }
  }

  async retrieveDocuments(
    _fulfillmentData: Record<string, unknown>,
    _documentType: string
  ): Promise<void> {
    return
  }

  /**
   * 2B: 15 分有効の署名付き GET URL（ラベルオブジェクト用）。
   */
  async getLabelUrl(fulfillmentData: Record<string, unknown>): Promise<string> {
    const bucket = this.options_.aws.s3Bucket
    if (!bucket) {
      throw new Error("Warehouse fulfillment: aws.s3Bucket is not configured")
    }
    const key = fulfillmentData.label_s3_key
    if (typeof key !== "string" || !key.length) {
      throw new Error("Warehouse fulfillment: no label_s3_key on fulfillment data")
    }
    return getPresignedLabelGetUrl({
      client: this.s3Client_,
      bucket,
      key,
      expiresInSeconds: LABEL_SIGNED_URL_TTL_SECONDS,
    })
  }
}

export default WarehouseFulfillmentProviderService
