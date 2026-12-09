import { beforeEach, describe, expect, it, vi } from "vitest"

import { memoryClientSettings } from "@/lib/mcp/settings"

const state = vi.hoisted(() => ({ owner: false }))
const memory = vi.hoisted(() => ({ current: null as unknown }))

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
vi.mock("@/lib/auth/session", () => ({
  requireOwner: async () => {
    if (!state.owner) throw new Error("redirect:/login")
  },
}))
vi.mock("@/lib/mcp/connections", () => ({ disconnect: async () => {} }))
vi.mock("@/lib/mcp/settings", async (original) => {
  const real = await original<typeof import("@/lib/mcp/settings")>()
  const mem = real.memoryClientSettings()
  memory.current = mem
  return { ...real, dbClientSettings: mem.store }
})

import { setClientConfirm } from "./mcp-actions"

const form = (data: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(data)) f.set(k, v)
  return f
}

describe("setClientConfirm", () => {
  const rows = () =>
    (memory.current as ReturnType<typeof memoryClientSettings>).rows
  beforeEach(() => {
    state.owner = false
    rows().clear()
  })

  it("sends anyone but the owner away and changes nothing", async () => {
    await expect(
      setClientConfirm(form({ clientId: "c1", requireConfirm: "false" })),
    ).rejects.toThrow("redirect:/login")
    expect(rows().size).toBe(0)
  })

  it("saves the owner's choice for that client only", async () => {
    state.owner = true
    await setClientConfirm(form({ clientId: "c1", requireConfirm: "false" }))
    expect(rows().get("c1")).toBe(false)
    expect(rows().has("c2")).toBe(false)
    await setClientConfirm(form({ clientId: "c1", requireConfirm: "true" }))
    expect(rows().get("c1")).toBe(true)
  })

  it("ignores a call with no client", async () => {
    state.owner = true
    await setClientConfirm(form({ requireConfirm: "false" }))
    expect(rows().size).toBe(0)
  })
})
