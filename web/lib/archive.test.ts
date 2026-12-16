import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

import { memoryEvents } from "./archive-testing"

const mem = vi.hoisted(() => ({ current: null as unknown }))
const dir = vi.hoisted(() => ({ root: "" }))

vi.mock("./db", () => ({
  db: {
    event: new Proxy(
      {},
      {
        get: (_t, name: string) =>
          (
            mem.current as {
              api: Record<string, (...a: unknown[]) => unknown>
            }
          ).api[name],
      },
    ),
  },
}))
vi.mock("./storage/layout", () => ({
  stitchedDir: (id: string) => `${dir.root}/stitched/${id}`,
}))

import {
  applyArchiveReport,
  archiveView,
  parseArchiveReport,
  setArchiveRequested,
} from "./archive"

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const hour = (key = "2026-11-20_18", extra: Record<string, unknown> = {}) => ({
  key,
  first_minute: `${key}-05-00`,
  last_minute: `${key}-42-00`,
  cameras: ["front", "back"],
  clips: 76,
  bytes: 2_000_000_000,
  thumbnail: JPEG.toString("base64"),
  ...extra,
})

let events: ReturnType<typeof memoryEvents>
beforeEach(async () => {
  events = memoryEvents()
  mem.current = events
  dir.root = await mkdtemp(path.join(tmpdir(), "badcam-archive-"))
})
afterAll(async () => {
  if (dir.root) await rm(dir.root, { recursive: true, force: true })
})

describe("parseArchiveReport", () => {
  it("accepts a report with a thumbnail and the present list", () => {
    const r = parseArchiveReport({
      present: ["2026-11-20_18"],
      hours: [hour()],
    })
    expect(r?.present).toEqual(["2026-11-20_18"])
    expect(r?.hours[0]).toMatchObject({
      key: "2026-11-20_18",
      cameras: ["front", "back"],
      clips: 76,
    })
    expect(r?.hours[0]?.thumbnail?.equals(JPEG)).toBe(true)
  })

  it("accepts metadata only (no ffmpeg on the device)", () => {
    const r = parseArchiveReport({
      hours: [hour("2026-11-20_18", { thumbnail: undefined })],
    })
    expect(r?.hours[0]?.thumbnail).toBeNull()
    expect(r?.present).toBeNull()
  })

  it.each([
    ["not an object", null],
    ["bad key", { hours: [hour("2026-11-20")] }],
    [
      "minute outside the hour",
      {
        hours: [hour("2026-11-20_18", { last_minute: "2026-11-20_19-00-00" })],
      },
    ],
    [
      "reversed minutes",
      {
        hours: [hour("2026-11-20_18", { first_minute: "2026-11-20_18-50-00" })],
      },
    ],
    ["bad camera", { hours: [hour("2026-11-20_18", { cameras: ["../x"] })] }],
    ["negative bytes", { hours: [hour("2026-11-20_18", { bytes: -1 })] }],
    [
      "not a jpeg",
      {
        hours: [
          hour("2026-11-20_18", {
            thumbnail: Buffer.from("hello").toString("base64"),
          }),
        ],
      },
    ],
    [
      "oversized thumbnail",
      {
        hours: [
          hour("2026-11-20_18", {
            thumbnail: Buffer.concat([JPEG, Buffer.alloc(250_000)]).toString(
              "base64",
            ),
          }),
        ],
      },
    ],
    ["present with a bad key", { present: ["nope"] }],
    ["too many hours", { hours: Array.from({ length: 21 }, () => hour()) }],
  ])("rejects %s", (_name, body) => {
    expect(
      parseArchiveReport(body as Record<string, unknown> | null),
    ).toBeNull()
  })
})

describe("applyArchiveReport", () => {
  const report = (body: Record<string, unknown>) => {
    const parsed = parseArchiveReport(body)
    if (!parsed) throw new Error("bad test report")
    return parsed
  }

  it("creates an on-device RECENT event with its thumbnail", async () => {
    const out = await applyArchiveReport(
      "dev1",
      report({ present: ["2026-11-20_18"], hours: [hour()] }),
    )
    expect(out).toEqual({ known: ["2026-11-20_18"], request: [] })
    const [row] = [...events.rows.values()]
    expect(row).toMatchObject({
      deviceId: "dev1",
      kind: "RECENT",
      key: "2026-11-20_18",
      archiveState: "ON_DEVICE",
      archiveCameras: "front,back",
      archiveClips: 76,
      archiveBytes: BigInt(2_000_000_000),
      hasPoster: true,
    })
    expect((row?.startedAt as Date).toISOString()).toBe(
      "2026-11-20T18:05:00.000Z",
    )
    expect((row?.endedAt as Date).toISOString()).toBe(
      "2026-11-20T18:43:00.000Z",
    )
    const jpg = await readFile(`${dir.root}/stitched/${row?.id}/poster.jpg`)
    expect(jpg.equals(JPEG)).toBe(true)
  })

  it("answers with the hours the owner asked for, only for this device", async () => {
    await applyArchiveReport(
      "dev1",
      report({ hours: [hour(), hour("2026-11-20_19")] }),
    )
    await applyArchiveReport("dev2", report({ hours: [hour()] }))
    for (const r of events.rows.values())
      if (r.key === "2026-11-20_19" || r.deviceId === "dev2")
        await setArchiveRequested(r.id, true)
    const out = await applyArchiveReport(
      "dev1",
      report({ present: ["2026-11-20_18", "2026-11-20_19"] }),
    )
    expect(out.request).toEqual(["2026-11-20_19"])
  })

  it("marks hours missing from the present list as purged, and revives them", async () => {
    await applyArchiveReport(
      "dev1",
      report({ hours: [hour(), hour("2026-11-20_19")] }),
    )
    await applyArchiveReport("dev1", report({ present: ["2026-11-20_19"] }))
    const states = () =>
      Object.fromEntries(
        [...events.rows.values()].map((r) => [r.key, r.archiveState]),
      )
    expect(states()).toEqual({
      "2026-11-20_18": "PURGED",
      "2026-11-20_19": "ON_DEVICE",
    })
    await applyArchiveReport(
      "dev1",
      report({ present: ["2026-11-20_18", "2026-11-20_19"] }),
    )
    expect(states()["2026-11-20_18"]).toBe("ON_DEVICE")
  })

  it("purges a requested hour the device lost, so it is no longer asked for", async () => {
    await applyArchiveReport("dev1", report({ hours: [hour()] }))
    const id = [...events.rows.values()][0]!.id
    await setArchiveRequested(id, true)
    const out = await applyArchiveReport("dev1", report({ present: [] }))
    expect(out.request).toEqual([])
    expect(events.rows.get(id)?.archiveState).toBe("PURGED")
  })

  it("does not touch uploaded or deleted events, and does not touch state without a present list", async () => {
    await applyArchiveReport(
      "dev1",
      report({ hours: [hour(), hour("2026-11-20_19")] }),
    )
    const [a, b] = [...events.rows.values()]
    a!.archiveState = null // uploaded
    b!.deletedAt = new Date() // owner deleted it
    const out = await applyArchiveReport(
      "dev1",
      report({ hours: [hour(), hour("2026-11-20_19")] }),
    )
    expect(out.known).toEqual(["2026-11-20_18", "2026-11-20_19"])
    expect(a!.archiveState).toBeNull()
    expect(b!.archiveState).toBe("ON_DEVICE")
    await applyArchiveReport("dev1", report({ hours: [] }))
    expect(b!.archiveState).toBe("ON_DEVICE")
  })

  it("updates the metadata of a known hour", async () => {
    await applyArchiveReport("dev1", report({ hours: [hour()] }))
    await applyArchiveReport(
      "dev1",
      report({
        hours: [hour("2026-11-20_18", { clips: 80, thumbnail: undefined })],
      }),
    )
    expect([...events.rows.values()]).toHaveLength(1)
    expect([...events.rows.values()][0]?.archiveClips).toBe(80)
  })
})

describe("setArchiveRequested", () => {
  const seed = (state: string | null, extra: Record<string, unknown> = {}) =>
    events.api.create({
      data: {
        deviceId: "d",
        kind: "RECENT",
        key: "2026-11-20_18",
        archiveState: state,
        ...extra,
      },
    })

  it("requests an on-device hour and cancels it again", async () => {
    const e = await seed("ON_DEVICE")
    expect(await setArchiveRequested(e.id, true)).toBe(true)
    expect(e).toMatchObject({ archiveState: "REQUESTED" })
    expect(e.uploadRequestedAt).toBeInstanceOf(Date)
    expect(await setArchiveRequested(e.id, true)).toBe(false) // already requested
    expect(await setArchiveRequested(e.id, false)).toBe(true)
    expect(e).toMatchObject({
      archiveState: "ON_DEVICE",
      uploadRequestedAt: null,
    })
  })

  it.each([["PURGED"], [null]])("refuses a hour in state %s", async (state) => {
    const e = await seed(state)
    expect(await setArchiveRequested(e.id, true)).toBe(false)
    expect(e.archiveState).toBe(state)
  })

  it("refuses deleted, unknown and non-RECENT events", async () => {
    const gone = await seed("ON_DEVICE", { deletedAt: new Date() })
    expect(await setArchiveRequested(gone.id, true)).toBe(false)
    expect(await setArchiveRequested("missing", true)).toBe(false)
    const sentry = await events.api.create({
      data: {
        deviceId: "d",
        kind: "SENTRY",
        key: "k",
        archiveState: "ON_DEVICE",
      },
    })
    expect(await setArchiveRequested(sentry.id, true)).toBe(false)
  })
})

describe("archiveView", () => {
  it("maps each state to what the owner sees", () => {
    expect(archiveView(null)).toBeNull()
    expect(archiveView("ON_DEVICE")).toMatchObject({
      action: "request",
      label: "on device",
    })
    expect(archiveView("REQUESTED")).toMatchObject({
      action: "cancel",
      label: "upload requested",
    })
    expect(archiveView("PURGED")).toMatchObject({ action: null })
    expect(archiveView("PURGED")?.note).toContain("no longer on the device")
  })
})
