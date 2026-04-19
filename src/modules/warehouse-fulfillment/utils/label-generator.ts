/**
 * Easy (text-based) shipping label for 2B — plain UTF-8 body stored under a `.pdf` key in S3.
 */

export type ShippingLabelContentInput = {
  orderId: string
  customerAddress: string
  shipFrom: string
  trackingNumber: string
  weightKg: number
}

export function buildTextShippingLabelBody(input: ShippingLabelContentInput): Buffer {
  const lines = [
    "====================================",
    "       WAREHOUSE SHIPPING LABEL",
    "====================================",
    "",
    `Order ID:         ${input.orderId}`,
    `Tracking number:  ${input.trackingNumber}`,
    `Weight (kg):      ${input.weightKg.toFixed(3)}`,
    "",
    "Ship from:",
    `  ${input.shipFrom}`,
    "",
    "Ship to (customer):",
    `  ${input.customerAddress}`,
    "",
    "====================================",
  ]
  return Buffer.from(lines.join("\n"), "utf-8")
}
