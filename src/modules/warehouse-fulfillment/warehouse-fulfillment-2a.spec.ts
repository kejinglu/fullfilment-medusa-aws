import type {
  CalculateShippingOptionPriceDTO,
  CreateShippingOptionDTO,
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentOrderDTO,
  ValidateFulfillmentDataContext,
} from "@medusajs/types"
import { describe, expect, it, vi } from "vitest"

import {
  calculatePrice as shipmentCalculatePrice,
  validateShipmentRequest,
} from "./shipment-helpers"
import WarehouseFulfillmentProviderService from "./service"
import {
  DEFAULT_WEIGHT_TIERS,
  canCalculate,
  getShippingZone,
  rateForWeightAndZone,
  totalParcelWeightKg,
  type ShipmentRequest,
  type WarehouseFulfillmentConfig,
} from "./types"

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

const SAMPLE_TIERS = DEFAULT_WEIGHT_TIERS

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
    shipping: { weightTiers: SAMPLE_TIERS, homeCountryCode: "JP" },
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

function minimalCartContext(
  partial: Record<string, unknown> = {}
): ValidateFulfillmentDataContext {
  const line = {
    id: "line-1",
    quantity: 1,
    variant: {
      id: "var-1",
      weight: 1,
      length: 1,
      height: 1,
      width: 1,
      material: "x",
      product: { id: "prod-1" },
    },
    product: {
      id: "prod-1",
      collection_id: "col-1",
      categories: [],
      tags: [],
    },
  }
  return {
    id: "cart-1",
    shipping_address: {
      id: "addr-1",
      country_code: "JP",
      address_1: "1-1",
      city: "Tokyo",
      postal_code: "100-0001",
    },
    items: [line],
    from_location: { id: "loc-wh-1" },
    ...partial,
  } as unknown as ValidateFulfillmentDataContext
}

describe("2A — weight tiers & zones (types)", () => {
  it("getShippingZone treats same country as domestic", () => {
    expect(getShippingZone("JP", "JP")).toBe("domestic")
  })

  it("getShippingZone treats different country as international", () => {
    expect(getShippingZone("US", "JP")).toBe("international")
  })

  it("totalParcelWeightKg sums quantity × weight", () => {
    expect(
      totalParcelWeightKg([
        { sku: "a", quantity: 2, weightKg: 3 },
        { sku: "b", quantity: 1, weightKg: 1 },
      ])
    ).toBe(7)
  })

  it("rateForWeightAndZone uses assignment-style tiers (0–5, 5–20, 20+)", () => {
    expect(rateForWeightAndZone(1, "domestic", SAMPLE_TIERS)).toBe(8.99)
    expect(rateForWeightAndZone(5, "domestic", SAMPLE_TIERS)).toBe(8.99)
    expect(rateForWeightAndZone(5.01, "domestic", SAMPLE_TIERS)).toBe(14.99)
    expect(rateForWeightAndZone(20, "domestic", SAMPLE_TIERS)).toBe(14.99)
    expect(rateForWeightAndZone(20.01, "domestic", SAMPLE_TIERS)).toBe(29.99)
    expect(rateForWeightAndZone(1, "international", SAMPLE_TIERS)).toBe(24.99)
  })

  it("canCalculate accepts valid tier config", () => {
    expect(canCalculate(SAMPLE_TIERS)).toBe(true)
  })

  it("canCalculate rejects empty tiers", () => {
    expect(canCalculate([])).toBe(false)
  })

  it("canCalculate rejects negative rates", () => {
    expect(
      canCalculate([{ maxKg: 10, domesticRate: -1, internationalRate: 5 }])
    ).toBe(false)
  })
})

describe("2A — shipment helpers", () => {
  const baseShipment: ShipmentRequest = {
    orderId: "ord-1",
    warehouseId: "wh-1",
    destinationCountry: "JP",
    destinationAddress: "Somewhere",
    items: [{ sku: "sku-1", quantity: 1, weightKg: 2 }],
  }

  it("calculatePrice returns domestic rate for home country", () => {
    expect(shipmentCalculatePrice(baseShipment, SAMPLE_TIERS, "JP")).toBe(8.99)
  })

  it("calculatePrice returns international rate abroad", () => {
    expect(
      shipmentCalculatePrice(
        { ...baseShipment, destinationCountry: "DE" },
        SAMPLE_TIERS,
        "JP"
      )
    ).toBe(24.99)
  })

  it("calculatePrice throws when tiers are invalid", () => {
    expect(() =>
      shipmentCalculatePrice(baseShipment, [], "JP")
    ).toThrow("Invalid or empty weight tier configuration")
  })

  it("validateShipmentRequest passes for valid input", () => {
    expect(() => validateShipmentRequest(baseShipment)).not.toThrow()
  })

  it("validateShipmentRequest throws when orderId missing", () => {
    expect(() => validateShipmentRequest({ ...baseShipment, orderId: "" })).toThrow(
      "orderId is required"
    )
  })
})

describe("2A — WarehouseFulfillmentProviderService", () => {
  const service = new WarehouseFulfillmentProviderService({}, fixtureConfig())

  it("exposes static identifier warehouse", () => {
    expect(WarehouseFulfillmentProviderService.identifier).toBe("warehouse")
  })

  it("getFulfillmentOptions returns standard option", async () => {
    await expect(service.getFulfillmentOptions()).resolves.toEqual([
      { id: "standard", name: "Warehouse shipping" },
    ])
  })

  it("canCalculate reflects config tiers", async () => {
    await expect(service.canCalculate({} as CreateShippingOptionDTO)).resolves.toBe(true)
    const bad = new WarehouseFulfillmentProviderService(
      {},
      fixtureConfig({ shipping: { weightTiers: [] } })
    )
    await expect(bad.canCalculate({} as CreateShippingOptionDTO)).resolves.toBe(false)
  })

  it("calculatePrice uses cart weight and domestic zone", async () => {
    const dto = {
      optionData: {},
      data: {},
      context: minimalCartContext({
        shipping_address: {
          id: "a",
          country_code: "JP",
          address_1: "x",
          city: "y",
          postal_code: "z",
        },
        items: [
          {
            id: "l1",
            quantity: 1,
            variant: {
              id: "v1",
              weight: 2,
              length: 1,
              height: 1,
              width: 1,
              material: "m",
              product: { id: "p1" },
            },
            product: {
              id: "p1",
              collection_id: "c",
              categories: [],
              tags: [],
            },
          },
        ],
      }),
    } as CalculateShippingOptionPriceDTO

    await expect(service.calculatePrice(dto.optionData, dto.data, dto.context)).resolves.toEqual({
      calculated_amount: 8.99,
      is_calculated_price_tax_inclusive: false,
    })
  })

  it("calculatePrice uses international rate when country differs", async () => {
    const dto = {
      optionData: {},
      data: {},
      context: minimalCartContext({
        shipping_address: {
          id: "a",
          country_code: "US",
          address_1: "x",
          city: "y",
          postal_code: "z",
        },
      }),
    } as CalculateShippingOptionPriceDTO

    await expect(service.calculatePrice(dto.optionData, dto.data, dto.context)).resolves.toEqual({
      calculated_amount: 24.99,
      is_calculated_price_tax_inclusive: false,
    })
  })

  it("validateFulfillmentData returns merged data when shipment is valid", async () => {
    const ctx = minimalCartContext({})
    await expect(
      service.validateFulfillmentData({}, { note: "ok" }, ctx)
    ).resolves.toEqual({ note: "ok" })
  })

  it("validateFulfillmentData throws when cart has no items", async () => {
    const ctx = minimalCartContext({ items: [] })
    await expect(service.validateFulfillmentData({}, {}, ctx)).rejects.toThrow(
      "At least one item is required"
    )
  })

  it("createFulfillment uploads a label and stores S3 fields on data", async () => {
    const res = await service.createFulfillment(
      { foo: "bar" },
      [] as Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
      { id: "order-2a" } as Partial<FulfillmentOrderDTO>,
      { id: "ful-2a", location_id: "loc-x" } as Partial<
        Omit<FulfillmentDTO, "provider_id" | "data" | "items">
      >
    )
    expect(res.labels).toHaveLength(1)
    expect(res.labels[0].label_url).toBeDefined()
    expect(res.data).toMatchObject({ foo: "bar" })
    expect(res.data.fulfillment_id).toBe("ful-2a")
    expect(typeof res.data.label_s3_key).toBe("string")
    expect(String(res.data.label_s3_object_url)).toContain("test-bucket")
  })

  it("cancelFulfillment resolves", async () => {
    await expect(service.cancelFulfillment({})).resolves.toBeUndefined()
  })
})
