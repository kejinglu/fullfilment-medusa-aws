import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs"

import type { WarehouseFulfillmentConfig } from "../types"

/** 送信試行回数の上限（初回＋リトライ、課題の「最大3回」に相当） */
export const SQS_SEND_MAX_ATTEMPTS = 3

const BASE_BACKOFF_MS = 100

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createSqsClient(aws: WarehouseFulfillmentConfig["aws"]): SQSClient {
  const endpoint = aws.endpoint?.trim()
  return new SQSClient({
    region: aws.region,
    ...(endpoint
      ? {
          endpoint,
        }
      : {}),
    credentials:
      aws.accessKeyId && aws.secretAccessKey
        ? { accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey }
        : undefined,
  })
}

/** キュー URL の末尾が `.fifo` なら FIFO キューとみなす */
export function isFifoQueueUrl(queueUrl: string): boolean {
  const last = queueUrl.split("/").pop() ?? ""
  return last.endsWith(".fifo")
}

function fifoDeduplicationId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * 失敗時は指数バックオフで再試行し、最大 {@link SQS_SEND_MAX_ATTEMPTS} 回まで JSON を送信する。
 * FIFO キューでは `MessageGroupId`（注文単位）と `MessageDeduplicationId` を付与する。
 */
export async function sendJsonMessageWithBackoff(params: {
  client: SQSClient
  queueUrl: string
  body: Record<string, unknown>
  /** FIFO 用。順序保証のため注文 ID を渡す */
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
