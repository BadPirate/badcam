import { beforeEach, describe, expect, it, vi } from "vitest"

const stored = vi.hoisted(() => ({
  row: null as null | { publicKeyPem: string | null },
}))
vi.mock("@/lib/fleet/store", () => ({ getStored: async () => stored.row }))

import { GET } from "./route"

describe("public key route", () => {
  beforeEach(() => {
    stored.row = null
  })

  it("serves the PEM without any auth", async () => {
    stored.row = {
      publicKeyPem:
        "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n",
    }
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/x-pem-file")
    expect(await res.text()).toContain("BEGIN PUBLIC KEY")
  })

  it("is 404 before a key exists, and never generates one", async () => {
    expect((await GET()).status).toBe(404)
    stored.row = { publicKeyPem: null }
    expect((await GET()).status).toBe(404)
  })
})
