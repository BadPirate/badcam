import { beforeEach, describe, expect, it, vi } from "vitest"

import { memoryEvents } from "@/lib/archive-testing"

const mem = vi.hoisted(() => ({ current: null as unknown }))

vi.mock("@/lib/api", async (original) => {
  const real = await original<typeof import("@/lib/api")>()
  return {
    ...real,
    deviceOr401: async (request: Request) =>
      request.headers.get("authorization") === "Bearer good"
        ? { device: { id: "dev1" } }
        : { response: real.unauthorized() },
  }
})
vi.mock("@/lib/db", () => ({
  db: {
    event: new Proxy(
      {},
      {
        get: (_t, name: string) =>
          (mem.current as { api: Record<string, unknown> }).api[name],
      },
    ),
  },
}))
vi.mock("@/lib/storage/layout", () => ({
  stitchedDir: () => `${process.env.TMPDIR ?? "/tmp"}/badcam-route-test`,
}))

import { POST } from "./route"

const post = (body: unknown, auth = "Bearer good") =>
  POST(
    new Request("http://x/api/v1/archive", {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

describe("POST /api/v1/archive", () => {
  beforeEach(() => {
    mem.current = memoryEvents()
  })

  it("needs a device token", async () => {
    expect((await post({ hours: [] }, "Bearer nope")).status).toBe(401)
  })

  it("rejects a malformed report", async () => {
    expect((await post({ hours: [{ key: "x" }] })).status).toBe(400)
    expect((await post("nope")).status).toBe(400)
  })

  it("records the index (metadata only) and answers with the requested hours", async () => {
    const hours = [
      {
        key: "2026-11-20_18",
        first_minute: "2026-11-20_18-00-00",
        last_minute: "2026-11-20_18-30-00",
        cameras: ["front"],
        clips: 31,
        bytes: 1000,
      },
    ]
    const first = await post({ present: ["2026-11-20_18"], hours })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({
      ok: true,
      known: ["2026-11-20_18"],
      request: [],
    })
    const rows = (mem.current as ReturnType<typeof memoryEvents>).rows
    const [row] = [...rows.values()]
    row!.archiveState = "REQUESTED"
    const second = await post({ present: ["2026-11-20_18"] })
    expect(await second.json()).toEqual({
      ok: true,
      known: [],
      request: ["2026-11-20_18"],
    })
  })
})
