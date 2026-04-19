# Fulfillment Medusa AWS

Medusa.js v2 向けの**カスタムフルフィルメントプロバイダー**（倉庫想定）。重量ティア送料、S3 ラベル、SQS イベント、ストア向けラベル URL API を含みます。

## 前提

- Node.js 20 以上  
- npm  
- 実際の Medusa アプリでは `@medusajs/framework` v2（本リポジトリでは `peerDependencies`）

本リポジトリ単体ではフルフィルメントモジュールと API ルートのソースのみです。**動作確認は Medusa バックエンドプロジェクトにこの `src` を組み込んだうえで**行います。

## セットアップ（このパッケージ／モジュール）

```bash
npm install
cp .env.example .env
# .env に AWS とバケット・キュー URL を記入（下記「環境変数」参照）
```

```bash
npm run typecheck
npm run build
```

## テスト

```bash
npm run test        # CI 向け（1 回）
npm run test:watch  # ウォッチ
```

Vitest で 2A（送料・検証・プロバイダー）、2B（ラベル／S3）、2C（SQS）、ユーティリティをカバーしています。

## Medusa への組み込み

1. **`medusa-config.ts`**（または同等の設定）で `@medusajs/medusa/fulfillment` の **`providers`** に本モジュールを追加する。例はリポジトリ内の `medusa-config.ts` を参照。
2. **`src/api`** 一式を Medusa プロジェクトの API ルート（通常はプロジェクトルートの `src/api`）に置くか、パスを合わせる。`middlewares.ts` と `store/fulfillments/[id]/label/route.ts` が 2D 用です。
3. バックエンド起動は各 Medusa プロジェクトの手順に従う（例: `npx medusa develop`）。

## 機能とファイルの対応

| 区分 | 内容 |
|------|------|
| **2A** | `WarehouseFulfillmentProviderService`（`service.ts`）— ティア送料、`shipment-helpers.ts`、`types.ts`。`index.ts` で `ModuleProvider(Modules.FULFILLMENT, …)` 登録。 |
| **2B** | フルフィルメント作成時に**テキストベース**のラベルを生成し、S3 キー `labels/{year}/{month}/{order_id}_{fulfillment_id}.pdf`（UTC）で保存。`fulfillment.data` に `label_s3_key` / `label_s3_object_url` 等。`getLabelUrl()` で 15 分の署名付き GET URL。`utils/s3-client.ts` / `utils/label-generator.ts`。 |
| **2C** | 作成・キャンセル時に SQS へ JSON（`FulfillmentEventPayload`）。キュー URL が空なら送信スキップ。`.fifo` キューでは `MessageGroupId`（注文 ID）と `MessageDeduplicationId`。送信は最大 3 回・指数バックオフ。`utils/sqs-client.ts`。 |
| **2D** | `GET /store/fulfillments/:id/label` — 認証済み**顧客**のみ。注文の `customer_id` とログイン顧客が一致し、かつ当該フルフィルメントの `data.label_s3_key` がある場合に署名付き URL を JSON で返す。`src/api/middlewares.ts` + `src/api/store/fulfillments/[id]/label/route.ts`。 |

### ストア APIの呼び方

- **URL:** `GET /store/fulfillments/{fulfillment_id}/label`
- **認証:** 顧客の **セッション** または **Bearer（JWT）**（`middlewares.ts` の `authenticate("customer", ["session", "bearer"], …)`）。
- **成功レスポンス例:** `{ "url": "<署名付き URL>", "expires_in_seconds": 900 }`
- **前提:** フルフィルメントの `data` に、プロバイダーが書き込む **`warehouse_event_order_id`**（注文 ID）と **`label_s3_key`** があること。倉庫プロバイダー経由のフルフィルメントを想定。

### エンドポイントのエラー

- **401** — 未ログイン／トークン不正（ミドルウェア）  
- **403** — 注文の所有者ではない、または customer 以外
- **404** — フルフィルメントなし、ラベルなし、注文リンクなし  

## 環境変数

`.env.example` と同一の名前を、**Medusa プロセスが読み込む環境**（`.env` など）に設定してください。

| 変数 | 用途 |
|------|------|
| `AWS_REGION` | AWS リージョン（未設定時は `us-east-1`） |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | S3・SQS 用（LocalStack では `test` / `test` で可） |
| `AWS_ENDPOINT_URL` | 任意。例: `http://localhost:4566`（LocalStack 時）。設定時は S3 が path-style、クライアントがこのエンドポイントを使用。 |
| `S3_LABEL_BUCKET` | ラベルオブジェクト用バケット（2B・2D で必須） |
| `SQS_FULFILLMENT_QUEUE_URL` | フルフィルメントイベント用キュー URL（空なら 2C は送信しない） |

`medusa-config.ts` の `modules[].options.aws` に `process.env.…` を渡す構成と揃えてください。

## LocalStack（任意・PDF ボーナス）

`docker-compose.yml` と **`Dockerfile.localstack`** で **S3 と SQS** 用の LocalStack イメージをビルドし、AWS 実アカウントなしで 2B / 2C を試せます。Init スクリプトはビルド時に **COPY** されます。

### 1. 起動

リポジトリを clone または開き、**`docker-compose.yml` があるディレクトリ**に移動します。

```bash
cd fullfilment-medusa-aws
docker compose build
docker compose up -d
```

初回起動後、イメージ内の `01-resources.sh` が **バケット `medusa-labels`** と **FIFO キュー `fulfillment-events.fifo`** を作成します（名前は `docker-compose.yml` の環境変数で変更可）。

### 2. キュー URL を確認

```bash
docker compose exec localstack awslocal sqs get-queue-url \
  --queue-name fulfillment-events.fifo \
  --output text
```

表示された URL を `.env` の **`SQS_FULFILLMENT_QUEUE_URL`** にそのまま貼り付けます。

### 3. Medusa 用 `.env` の例（LocalStack）

```env
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=test
AWS_SECRET_ACCESS_KEY=test
AWS_ENDPOINT_URL=http://localhost:4566
S3_LABEL_BUCKET=medusa-labels
SQS_FULFILLMENT_QUEUE_URL=<上記 awslocal get-queue-url の出力>
```

`AWS_ENDPOINT_URL` をセットすると、プロバイダー内の S3/SQS クライアントが LocalStack に向きます（`medusa-config.ts` の `aws.endpoint` 経由）。**ストアのラベル API（2D）**も同じ変数を読みます。

### 4. 停止

```bash
docker compose down
```

データをコンテナ内だけに留めたい場合は上記で十分です。永続化が必要なら LocalStack のボリューム設定を公式ドキュメントに従って追加してください。
