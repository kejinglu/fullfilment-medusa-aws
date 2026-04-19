#!/bin/bash
# LocalStack ready フック: ラベル用 S3 バケットと FIFO キューを作成
set -euo pipefail

BUCKET="${LOCALSTACK_S3_BUCKET:-medusa-labels}"
QUEUE="${LOCALSTACK_SQS_QUEUE:-fulfillment-events.fifo}"

awslocal s3 mb "s3://${BUCKET}" 2>/dev/null || true

awslocal sqs create-queue \
  --queue-name "${QUEUE}" \
  --attributes '{"FifoQueue":"true","ContentBasedDeduplication":"false"}' 2>/dev/null || true

echo "[localstack-init] S3 バケット: ${BUCKET}"
echo "[localstack-init] SQS キュー: ${QUEUE}"
echo "[localstack-init] キュー URL（.env の SQS_FULFILLMENT_QUEUE_URL に設定）:"
awslocal sqs get-queue-url --queue-name "${QUEUE}" --output text
