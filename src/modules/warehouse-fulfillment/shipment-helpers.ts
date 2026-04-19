/**
 * Medusa プロバイダーとは別の、倉庫向けドメイン／イベント用ヘルパー。
 */
import { v4 as uuidv4 } from "uuid"

import {
  MAX_SHIPMENT_LINE_ITEMS,
  type FulfillmentEventPayload,
  canCalculate,
  getShippingZone,
  rateForWeightAndZone,
  totalParcelWeightKg,
  type ShipmentRequest,
  type WeightTier,
} from "./types"

export function calculatePrice(
  input: ShipmentRequest,
  weightTiers: WeightTier[],
  homeCountry = "JP"
): number {
  if (!canCalculate(weightTiers)) {
    throw new Error("Invalid or empty weight tier configuration")
  }
  const weightKg = totalParcelWeightKg(input.items)
  const zone = getShippingZone(input.destinationCountry, homeCountry)
  return rateForWeightAndZone(weightKg, zone, weightTiers)
}

export function validateShipmentRequest(input: ShipmentRequest): void {
  if (!input.orderId) throw new Error("orderId is required")
  if (!input.warehouseId) throw new Error("warehouseId is required")
  if (!input.destinationCountry) throw new Error("destinationCountry is required")
  if (!input.destinationAddress) throw new Error("destinationAddress is required")
  if (!input.items.length) throw new Error("At least one item is required")
  if (input.items.length > MAX_SHIPMENT_LINE_ITEMS) {
    throw new Error(`At most ${MAX_SHIPMENT_LINE_ITEMS} line items per shipment`)
  }

  for (const item of input.items) {
    if (!item.sku) throw new Error("sku is required")
    if (item.quantity <= 0) throw new Error("quantity must be > 0")
    if (item.weightKg <= 0) throw new Error("weightKg must be > 0")
  }
}

interface Fulfillment extends ShipmentRequest {
  fulfillmentId: string
}

export function createFulfillment(input: ShipmentRequest): FulfillmentEventPayload {
  return {
    eventType: "FULFILLMENT_CREATED",
    orderId: input.orderId,
    fulfillmentId: uuidv4(),
    warehouseId: input.warehouseId,
    items: input.items.map((item) => ({
      variantId: item.sku,
      quantity: item.quantity,
    })),
    timestamp: new Date().toISOString(),
  }
}

export function cancelFulfillment(input: Fulfillment): FulfillmentEventPayload {
  return {
    eventType: "FULFILLMENT_CANCELLED",
    orderId: input.orderId,
    fulfillmentId: input.fulfillmentId,
    warehouseId: input.warehouseId,
    items: input.items.map((item) => ({
      variantId: item.sku,
      quantity: item.quantity,
    })),
    timestamp: new Date().toISOString(),
  }
}
