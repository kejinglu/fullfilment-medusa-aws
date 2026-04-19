import { defineConfig } from "@medusajs/framework/utils"

module.exports = defineConfig({
  modules: [
    {
      resolve: "@medusajs/medusa/fulfillment",
      options: {
        providers: [
          {
            resolve: "@medusajs/medusa/fulfillment-manual",
            id: "manual",
          },
          {
            resolve: "./src/modules/warehouse-fulfillment",
            id: "warehouse",
            options: {
              aws: {
                region: process.env.AWS_REGION || "us-east-1",
                accessKeyId: process.env.AWS_ACCESS_KEY_ID,
                secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
                s3Bucket: process.env.S3_LABEL_BUCKET,
                sqsQueueUrl: process.env.SQS_FULFILLMENT_QUEUE_URL,
              },
              shipping: {
                homeCountryCode: "JP",
                weightTiers: [
                  { maxKg: 5, domesticRate: 8.99, internationalRate: 24.99 },
                  { maxKg: 20, domesticRate: 14.99, internationalRate: 49.99 },
                  { maxKg: Infinity, domesticRate: 29.99, internationalRate: 89.99 },
                ],
              },
            },
          },
        ],
      },
    },
  ],
})
