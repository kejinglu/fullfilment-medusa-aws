import { describe, expect, it } from "vitest"

import { publicObjectUrl } from "./s3-client"

describe("s3-client publicObjectUrl（公開オブジェクト URL）", () => {
  it("カスタムエンドポイント時は path-style URL（LocalStack）", () => {
    expect(
      publicObjectUrl("my-bucket", "us-east-1", "labels/2026/01/a_b.pdf", "http://localhost:4566")
    ).toBe("http://localhost:4566/my-bucket/labels/2026/01/a_b.pdf")
  })

  it("エンドポイント未指定時は AWS 仮想ホスト形式の URL", () => {
    expect(publicObjectUrl("b", "eu-west-1", "k/x.pdf")).toBe(
      "https://b.s3.eu-west-1.amazonaws.com/k/x.pdf"
    )
  })
})
