import type {
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentOrderDTO,
} from "@medusajs/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import WarehouseFulfillmentProviderService from "./service"
import type { WarehouseFulfillmentConfig } from "./types"
import { buildTextShippingLabelBody } from "./utils/label-generator"
import {
  buildLabelObjectKey,
  getPresignedLabelGetUrl,
  uploadShippingLabelObject,
} from "./utils/s3-client"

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
    sqsQueueUrl: "https://sqs.us-east-1.amazonaws.com/000/test",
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

describe("2B — label generator (text / easy)", () => {
  it("includes order id, address, ship-from, tracking, weight", () => {
    const buf = buildTextShippingLabelBody({
      orderId: "order_01",
      customerAddress: "1 Main St, Tokyo",
      shipFrom: "Stock location: loc-1",
      trackingNumber: "WH-ABC",
      weightKg: 3.25,
    })
    const text = buf.toString("utf-8")
    expect(text).toContain("order_01")
    expect(text).toContain("1 Main St, Tokyo")
    expect(text).toContain("Stock location: loc-1")
    expect(text).toContain("WH-ABC")
    expect(text).toContain("3.250")
  })
})

describe("2B — S3 object key pattern", () => {
  it("uses labels/{year}/{month}/{order}_{fulfillment}.pdf (UTC)", () => {
    const d = new Date(Date.UTC(2026, 3, 19))
    expect(buildLabelObjectKey("ord-1", "ful-2", d)).toBe("labels/2026/04/ord-1_ful-2.pdf")
  })

  it("sanitizes slashes in ids for S3 keys", () => {
    const d = new Date(Date.UTC(2026, 0, 1))
    expect(buildLabelObjectKey("a/b", "c/d", d)).toBe("labels/2026/01/a_b_c_d.pdf")
  })
})

describe("2B — createFulfillment + getLabelUrl", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-04-19T12:00:00.000Z") })
    vi.mocked(uploadShippingLabelObject).mockClear()
    vi.mocked(getPresignedLabelGetUrl).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it("uploads label, returns S3 URL in data and labels", async () => {
    const service = new WarehouseFulfillmentProviderService({}, fixtureConfig())
    const order = {
      id: "order-xyz",
      items: [
        {
          quantity: 2,
          metadata: { weight_kg: 1 },
        },
      ],
    } as unknown as Partial<FulfillmentOrderDTO>

    const fulfillment = {
      id: "fulfill-abc",
      location_id: "loc-1",
      delivery_address: {
        first_name: "A",
        last_name: "B",
        address_1: "2-2",
        city: "Osaka",
        postal_code: "540",
        country_code: "jp",
      },
    } as Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>

    const res = await service.createFulfillment(
      { note: "x" },
      [] as Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
      order,
      fulfillment
    )

    expect(vi.mocked(uploadShippingLabelObject)).toHaveBeenCalledTimes(1)
    const uploadArg = vi.mocked(uploadShippingLabelObject).mock.calls[0][0]
    expect(uploadArg.bucket).toBe("test-bucket")
    expect(uploadArg.key).toBe("labels/2026/04/order-xyz_fulfill-abc.pdf")
    expect(uploadArg.body.length).toBeGreaterThan(10)

    expect(res.data).toMatchObject({
      note: "x",
      fulfillment_id: "fulfill-abc",
      label_s3_key: "labels/2026/04/order-xyz_fulfill-abc.pdf",
    })
    expect(String(res.data.label_s3_object_url)).toContain("test-bucket")
    expect(String(res.data.label_s3_object_url)).toContain("labels")

    expect(res.labels).toHaveLength(1)
    expect(res.labels[0].tracking_number).toMatch(/^WH-/)
    expect(res.labels[0].label_url).toBe(res.data.label_s3_object_url)
  })

  it("getLabelUrl delegates to presigner with stored key", async () => {
    const service = new WarehouseFulfillmentProviderService({}, fixtureConfig())
    await expect(
      service.getLabelUrl({ label_s3_key: "labels/2026/04/a_b.pdf" })
    ).resolves.toBe("https://signed.example/label")
    expect(vi.mocked(getPresignedLabelGetUrl)).toHaveBeenCalledWith(
      expect.objectContaining({
        bucket: "test-bucket",
        key: "labels/2026/04/a_b.pdf",
      })
    )
  })

  it("throws when bucket missing on createFulfillment", async () => {
    const service = new WarehouseFulfillmentProviderService(
      {},
      fixtureConfig({ aws: { ...testConfigBaseAws(), s3Bucket: "" } })
    )
    await expect(
      service.createFulfillment(
        {},
        [],
        { id: "o1" } as Partial<FulfillmentOrderDTO>,
        { id: "f1" } as Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>
      )
    ).rejects.toThrow("s3Bucket")
  })
})
