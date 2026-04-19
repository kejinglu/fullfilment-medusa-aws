import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs"

import type { WarehouseFulfillmentConfig } from "../types"

/** Total send attempts (initial try + retries), per assignment “最大3回”. */
export const SQS_SEND_MAX_ATTEMPTS = 3

const BASE_BACKOFF_MS = 100

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createSqsClient(aws: WarehouseFulfillmentConfig["aws"]): SQSClient {
  return new SQSClient({
    region: aws.region,
    credentials:
      aws.accessKeyId && aws.secretAccessKey
        ? { accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey }
        : undefined,
  })
}

/** FIFO queues use `.fifo` suffix in the queue name segment of the URL. */
export function isFifoQueueUrl(queueUrl: string): boolean {
  const last = queueUrl.split("/").pop() ?? ""
  return last.endsWith(".fifo")
}

function fifoDeduplicationId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * Sends a JSON message with exponential backoff on failure (max {@link SQS_SEND_MAX_ATTEMPTS} attempts).
 * For FIFO queues, sets `MessageGroupId` (order-scoped) and `MessageDeduplicationId`.
 */
export async function sendJsonMessageWithBackoff(params: {
  client: SQSClient
  queueUrl: string
  body: Record<string, unknown>
  /** Required for FIFO; should be order id for ordering guarantee. */
  messageGroupId?: string
}): Promise<void> {
  const fifo = isFifoQueueUrl(params.queueUrl)
  const body = JSON.stringify(params.body)

  let lastErr: unknown
  for (let attempt = 0; attempt < SQS_SEND_MAX_ATTEMPTS; attempt++) {
    try {
      await params.client.send(
        new SendMessageCommand({
          QueueUrl: params.queueUrl,
          MessageBody: body,
          ...(fifo
            ? {
                MessageGroupId: (params.messageGroupId ?? "default").slice(0, 128),
                MessageDeduplicationId: fifoDeduplicationId(),
              }
            : {}),
        })
      )
      return
    } catch (err) {
      lastErr = err
      if (attempt < SQS_SEND_MAX_ATTEMPTS - 1) {
        const delay = BASE_BACKOFF_MS * Math.pow(2, attempt)
        await sleep(delay)
      }
    }
  }
  throw lastErr
}
