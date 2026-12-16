import { beforeEach, describe, expect, it, vi } from "vitest"

import { memoryEvents } from "@/lib/archive-testing"

const mem = vi.hoisted(() => ({ current: null as unknown }))

vi.mock("@/lib/api", async (original) => {
  const real = await original<typeof import("@/lib/api")>()
  return {
    ...real,
    deviceOr401: async () => ({ device: { id: "dev1" } }),
  }
})
vi.mock("@/lib/stitch/queue", () => ({ drain: async () => {} }))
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

import { POST } from "./route"

const post = (body: unknown) =>
  POST(
    new Request("http://x/api/v1/events/complete", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  )

describe("POST /api/v1/events/complete", () => {
  let events: ReturnType<typeof memoryEvents>
  beforeEach(() => {
    events = memoryEvents()
    mem.current = events
  })

  it("completes an archived RecentClips hour and queues the stitch", async () => {
    const e = await events.api.create({
      data: {
        deviceId: "dev1",
        kind: "RECENT",
        key: "2026-11-20_18",
        archiveState: "REQUESTED",
        stitchStatus: "PENDING",
      },
    })
    const res = await post({
      kind: "RecentClips",
      event: "2026-11-20_18",
      files: 4,
    })
    expect(res.status).toBe(200)
    expect(e).toMatchObject({
      uploadComplete: true,
      archiveState: null,
      stitchStatus: "QUEUED",
    })
  })

  it("keeps the old contract: Sentry keys are minute precise, RecentClips hours are not", async () => {
    expect(
      (await post({ kind: "SentryClips", event: "2026-11-20_18", files: 1 }))
        .status,
    ).toBe(400)
    expect(
      (
        await post({
          kind: "RecentClips",
          event: "2026-11-20_18-00-00",
          files: 1,
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await post({
          kind: "SentryClips",
          event: "2026-11-20_18-00-00",
          files: 1,
        })
      ).status,
    ).toBe(404)
    expect(
      (await post({ kind: "RecentClips", event: "2026-11-20_18", files: 1 }))
        .status,
    ).toBe(404)
  })
})
