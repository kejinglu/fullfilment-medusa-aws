import { SendMessageCommand } from "@aws-sdk/client-sqs"
import type { SQSClient } from "@aws-sdk/client-sqs"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  SQS_SEND_MAX_ATTEMPTS,
  isFifoQueueUrl,
  sendJsonMessageWithBackoff,
} from "./sqs-client"

describe("sqs-client", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("isFifoQueueUrl detects .fifo suffix", () => {
    expect(isFifoQueueUrl("https://sqs.us-east-1.amazonaws.com/123/standard")).toBe(false)
    expect(isFifoQueueUrl("https://sqs.us-east-1.amazonaws.com/123/my-queue.fifo")).toBe(true)
  })

  it("includes FIFO attributes for .fifo queues", async () => {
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

  it("omits FIFO attributes for standard queues", async () => {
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

  it("retries up to SQS_SEND_MAX_ATTEMPTS with exponential backoff delays", async () => {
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

  it("throws after max attempts (real timers for sleep)", async () => {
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
