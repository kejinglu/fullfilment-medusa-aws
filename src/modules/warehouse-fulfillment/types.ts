
//TypeScript インターフェース

export type ShippingZone = "domestic" | "international"

/** 国内判定の既定（ISO 3166-1 alpha-2） */
export const DEFAULT_HOME_COUNTRY_CODE = "JP"

/** `validateShipmentRequest` などで使う行数上限 */
export const MAX_SHIPMENT_LINE_ITEMS = 99

export interface ParcelItem {
    sku: string
    quantity: number
    weightKg: number
  }

export interface WeightTier {
  maxKg: number
  domesticRate: number
  internationalRate: number
}

/** 重量ティア例: 0〜5kg / 5〜20kg / 20kg以上（設定で差し替え可） */
export const DEFAULT_WEIGHT_TIERS: WeightTier[] = [
  { maxKg: 5, domesticRate: 8.99, internationalRate: 24.99 },
  { maxKg: 20, domesticRate: 14.99, internationalRate: 49.99 },
  { maxKg: Infinity, domesticRate: 29.99, internationalRate: 89.99 },
]

export interface ShipmentRequest {
  orderId: string
  warehouseId: string
  destinationCountry: string
  destinationAddress: string
  items: ParcelItem[]
}

/** 届先国と基準国から {@link ShippingZone} を決定する */
export function getShippingZone(
  destinationCountry: string,
  homeCountry: string = DEFAULT_HOME_COUNTRY_CODE
): ShippingZone {
  return destinationCountry === homeCountry ? "domestic" : "international"
}

/** 合計重量*/
export function totalParcelWeightKg(items: ParcelItem[]): number {
  return items.reduce((sum, item) => sum + item.weightKg * item.quantity, 0)
}

/** 合計重量とゾーンに対応するティアから送料を返す */
export function rateForWeightAndZone(
  weightKg: number,
  zone: ShippingZone,
  tiers: WeightTier[]
): number {
  const tier = tiers.find((t) => weightKg <= t.maxKg)
  if (!tier) {
    throw new Error("No matching rate tier")
  }
  return zone === "domestic" ? tier.domesticRate : tier.internationalRate
}

export interface WarehouseFulfillmentConfig {
  aws: {
    region: string
    accessKeyId: string
    secretAccessKey: string
    s3Bucket: string
    sqsQueueUrl: string
    /** LocalStack 等のカスタムエンドポイント（例: `http://localhost:4566`）。指定時は S3 を path-style で利用 */
    endpoint?: string
  }
  shipping: {
    weightTiers: WeightTier[]
    // 国内判定 default: JP
    homeCountryCode?: string
  }
}
export interface FulfillmentEventPayload {
  eventType: "FULFILLMENT_CREATED" | "FULFILLMENT_CANCELLED"
  orderId: string
  fulfillmentId: string
  warehouseId: string
  items: { variantId: string; quantity: number }[]
  timestamp: string
  /** 注文の補足情報（2C） */
  currencyCode?: string
  orderEmail?: string
  orderDisplayId?: number
}

export function canCalculate(tiers: WeightTier[]): boolean {
  if (!tiers?.length) {
    return false
  }
  return tiers.every((t) => {
    const ratesOk =
      typeof t.domesticRate === "number" &&
      typeof t.internationalRate === "number" &&
      Number.isFinite(t.domesticRate) &&
      Number.isFinite(t.internationalRate) &&
      t.domesticRate >= 0 &&
      t.internationalRate >= 0
    const maxOk =
      typeof t.maxKg === "number" &&
      (t.maxKg === Infinity || (Number.isFinite(t.maxKg) && t.maxKg > 0))
    return ratesOk && maxOk
  })
}