import { SendMessageCommand } from "@aws-sdk/client-sqs"
import type { SQSClient } from "@aws-sdk/client-sqs"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  SQS_SEND_MAX_ATTEMPTS,
  isFifoQueueUrl,
  sendJsonMessageWithBackoff,
} from "./sqs-client"

describe("sqs-client（SQS 送信ユーティリティ）", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("isFifoQueueUrl が .fifo 接尾辞を判定する", () => {
    expect(isFifoQueueUrl("https://sqs.us-east-1.amazonaws.com/123/standard")).toBe(false)
    expect(isFifoQueueUrl("https://sqs.us-east-1.amazonaws.com/123/my-queue.fifo")).toBe(true)
  })

  it("FIFO キューでは MessageGroupId 等を付与する", async () => {
    const send = vi.fn().mockResolvedValue({})
    const client = { send } as unknown as SQSClient
    await sendJsonMessageWithBackoff({
      client,
      queueUrl: "https://sqs.us-east-1.amazonaws.com/000/orders.fifo",
      body: { a: 1 },
      messageGroupId: "order-99",
    })
    const cmd = send.mock.calls[0][0] as SendMessageCommand
    expect(cmd.input.MessageGroupId).toBe("order-99")
    expect(cmd.input.MessageDeduplicationId).toEqual(expect.any(String))
  })

  it("標準キューでは FIFO 用属性を付けない", async () => {
    const send = vi.fn().mockResolvedValue({})
    const client = { send } as unknown as SQSClient
    await sendJsonMessageWithBackoff({
      client,
      queueUrl: "https://sqs.us-east-1.amazonaws.com/000/standard",
      body: { a: 1 },
      messageGroupId: "order-99",
    })
    const cmd = send.mock.calls[0][0] as SendMessageCommand
    expect(cmd.input.MessageGroupId).toBeUndefined()
    expect(cmd.input.MessageDeduplicationId).toBeUndefined()
  })

  it("指数バックオフで最大 SQS_SEND_MAX_ATTEMPTS 回までリトライする", async () => {
    vi.useFakeTimers()
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail-1"))
      .mockRejectedValueOnce(new Error("fail-2"))
      .mockResolvedValueOnce({})
    const client = { send } as unknown as SQSClient

    const p = sendJsonMessageWithBackoff({
      client,
      queueUrl: "https://sqs.us-east-1.amazonaws.com/000/std",
      body: { x: 1 },
    })

    await vi.runAllTimersAsync()
    await expect(p).resolves.toBeUndefined()
    expect(send).toHaveBeenCalledTimes(SQS_SEND_MAX_ATTEMPTS)
  })

  it("最大試行後は失敗する（実タイマーで sleep）", async () => {
    const send = vi.fn().mockRejectedValue(new Error("always"))
    const client = { send } as unknown as SQSClient

    await expect(
      sendJsonMessageWithBackoff({
        client,
        queueUrl: "https://sqs.us-east-1.amazonaws.com/000/std",
        body: { x: 1 },
      })
    ).rejects.toThrow("always")
    expect(send).toHaveBeenCalledTimes(SQS_SEND_MAX_ATTEMPTS)
  })
})
