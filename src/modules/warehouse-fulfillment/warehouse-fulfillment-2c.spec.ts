import type {
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentOrderDTO,
} from "@medusajs/types"
import { beforeEach, describe, expect, it, vi } from "vitest"

import WarehouseFulfillmentProviderService from "./service"
import type { WarehouseFulfillmentConfig } from "./types"
import { sendJsonMessageWithBackoff } from "./utils/sqs-client"

vi.mock("./utils/s3-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/s3-client")>()
  return {
    ...actual,
    uploadShippingLabelObject: vi.fn().mockResolvedValue(undefined),
    getPresignedLabelGetUrl: vi.fn().mockResolvedValue("https://signed.example/label"),
  }
})

vi.mock("./utils/sqs-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/sqs-client")>()
  return {
    ...actual,
    sendJsonMessageWithBackoff: vi.fn().mockResolvedValue(undefined),
  }
})

function testConfigBaseAws(): WarehouseFulfillmentConfig["aws"] {
  return {
    region: "us-east-1",
    accessKeyId: "test",
    secretAccessKey: "test",
    s3Bucket: "test-bucket",
    sqsQueueUrl: "https://sqs.us-east-1.amazonaws.com/000/fulfillment-events.fifo",
  }
}

function fixtureConfig(overrides?: Partial<WarehouseFulfillmentConfig>): WarehouseFulfillmentConfig {
  const base: WarehouseFulfillmentConfig = {
    aws: testConfigBaseAws(),
    shipping: {
      weightTiers: [
        { maxKg: 5, domesticRate: 8.99, internationalRate: 24.99 },
        { maxKg: 20, domesticRate: 14.99, internationalRate: 49.99 },
        { maxKg: Infinity, domesticRate: 29.99, internationalRate: 89.99 },
      ],
      homeCountryCode: "JP",
    },
  }
  if (!overrides) return base
  return {
    aws: { ...base.aws, ...overrides.aws },
    shipping: {
      weightTiers: overrides.shipping?.weightTiers ?? base.shipping.weightTiers,
      homeCountryCode: overrides.shipping?.homeCountryCode ?? base.shipping.homeCountryCode,
    },
  }
}

describe("2C — SQS from fulfillment service", () => {
  beforeEach(() => {
    vi.mocked(sendJsonMessageWithBackoff).mockClear()
  })

  it("createFulfillment publishes FULFILLMENT_CREATED with order-based messageGroupId", async () => {
    vi.useFakeTimers({ now: new Date("2026-04-19T12:00:00.000Z") })
    const service = new WarehouseFulfillmentProviderService({}, fixtureConfig())

    const order = {
      id: "order-sqs-1",
      currency_code: "jpy",
      email: "buyer@example.com",
      display_id: 42,
      items: [
        {
          id: "oli-1",
          variant_id: "var-a",
          quantity: 2,
        },
      ],
    } as unknown as Partial<FulfillmentOrderDTO>

    const fulfillment = {
      id: "ful-sqs-1",
      location_id: "loc-sqs",
      delivery_address: {
        first_name: "C",
        last_name: "D",
        address_1: "3-3",
        city: "Kyoto",
        postal_code: "600",
        country_code: "jp",
      },
    } as Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>

    await service.createFulfillment(
      {},
      [
        {
          line_item_id: "oli-1",
          sku: "SKU-A",
          quantity: 2,
        },
      ] as Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
      order,
      fulfillment
    )

    expect(vi.mocked(sendJsonMessageWithBackoff)).toHaveBeenCalledTimes(1)
    const arg = vi.mocked(sendJsonMessageWithBackoff).mock.calls[0][0]
    expect(arg.messageGroupId).toBe("order-sqs-1")
    expect(arg.queueUrl).toContain("fulfillment-events.fifo")
    expect(arg.body).toMatchObject({
      eventType: "FULFILLMENT_CREATED",
      orderId: "order-sqs-1",
      fulfillmentId: "ful-sqs-1",
      warehouseId: "loc-sqs",
      currencyCode: "jpy",
      orderEmail: "buyer@example.com",
      orderDisplayId: 42,
    })
    expect(arg.body.items).toEqual([{ variantId: "var-a", quantity: 2 }])
    vi.useRealTimers()
  })

  it("cancelFulfillment publishes FULFILLMENT_CANCELLED", async () => {
    const service = new WarehouseFulfillmentProviderService({}, fixtureConfig())
    await service.cancelFulfillment({
      fulfillment_id: "ful-x",
      warehouse_event_order_id: "ord-x",
      warehouse_location_id: "loc-x",
      event_line_items: [{ variantId: "v1", quantity: 3 }],
    })
    expect(vi.mocked(sendJsonMessageWithBackoff)).toHaveBeenCalledWith(
      expect.objectContaining({
        messageGroupId: "ord-x",
        body: expect.objectContaining({
          eventType: "FULFILLMENT_CANCELLED",
          orderId: "ord-x",
          fulfillmentId: "ful-x",
          warehouseId: "loc-x",
          items: [{ variantId: "v1", quantity: 3 }],
        }),
      })
    )
  })

  it("skips SQS when queue URL is empty", async () => {
    const service = new WarehouseFulfillmentProviderService(
      {},
      fixtureConfig({ aws: { ...testConfigBaseAws(), sqsQueueUrl: "" } })
    )
    await service.cancelFulfillment({
      fulfillment_id: "f",
      warehouse_event_order_id: "o",
    })
    expect(vi.mocked(sendJsonMessageWithBackoff)).not.toHaveBeenCalled()
  })
})
