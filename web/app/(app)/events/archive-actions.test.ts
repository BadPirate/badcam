import { beforeEach, describe, expect, it, vi } from "vitest"

import { memoryEvents } from "@/lib/archive-testing"

const state = vi.hoisted(() => ({ owner: false }))
const mem = vi.hoisted(() => ({ current: null as unknown }))

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
vi.mock("next/navigation", () => ({ redirect: () => {} }))
vi.mock("@/lib/auth/session", () => ({
  requireOwner: async () => {
    if (!state.owner) throw new Error("redirect:/login")
  },
}))
vi.mock("@/lib/retention/run", () => ({ deleteEvent: async () => {} }))
vi.mock("@/lib/stitch/queue", () => ({
  drain: async () => {},
  resetStitched: async () => {},
}))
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

import { cancelArchiveUpload, requestArchiveUpload } from "./actions"

describe("archive upload request actions", () => {
  let id: string
  beforeEach(async () => {
    state.owner = false
    const events = memoryEvents()
    mem.current = events
    id = (
      await events.api.create({
        data: {
          deviceId: "d",
          kind: "RECENT",
          key: "2026-11-20_18",
          archiveState: "ON_DEVICE",
        },
      })
    ).id
  })
  const row = () =>
    (mem.current as ReturnType<typeof memoryEvents>).rows.get(id)

  it("sends anyone but the owner away and changes nothing", async () => {
    await expect(requestArchiveUpload(id)).rejects.toThrow("redirect:/login")
    expect(row()?.archiveState).toBe("ON_DEVICE")
    row()!.archiveState = "REQUESTED"
    await expect(cancelArchiveUpload(id)).rejects.toThrow("redirect:/login")
    expect(row()?.archiveState).toBe("REQUESTED")
  })

  it("lets the owner request and cancel", async () => {
    state.owner = true
    await requestArchiveUpload(id)
    expect(row()?.archiveState).toBe("REQUESTED")
    await cancelArchiveUpload(id)
    expect(row()?.archiveState).toBe("ON_DEVICE")
  })

  it("ignores an hour the device no longer has", async () => {
    state.owner = true
    row()!.archiveState = "PURGED"
    await requestArchiveUpload(id)
    expect(row()?.archiveState).toBe("PURGED")
  })
})
