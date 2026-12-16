import { registerTools } from "@kaperkunde/mcp"
import { statelessMcp } from "@kaperkunde/mcp/stateless"
import {
  catalogueProblems,
  markedExactly,
  USE_THIS_WHEN,
} from "@kaperkunde/mcp/testing"
import { McpServer } from "@modelcontextprotocol/server"
import { describe, expect, it } from "vitest"

import { SCOPE } from "./scopes"
import { INSTRUCTIONS, mcpServerFor } from "./server"
import { fakeApp, NOW, ownerCaller, vehicleRow } from "./testing"
import { TOOL_SCOPES, TOOLS, toolsFor, type McpApp } from "./tools"

type Result = {
  content: { type: string; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  _meta?: Record<string, { code: string }>
}

let id = 0
async function rpc(
  serverFor: (app: McpApp) => McpServer,
  app: McpApp,
  method: string,
  params: Record<string, unknown>,
) {
  const handler = statelessMcp<McpApp>({ serverFor })
  const res = await handler(
    new Request("https://badcam.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    }),
    app,
  )
  return (await res.json()) as { result: unknown; error?: unknown }
}

const callTool = async (
  app: McpApp,
  name: string,
  args: Record<string, unknown> = {},
  serverFor = mcpServerFor,
) =>
  (await rpc(serverFor, app, "tools/call", { name, arguments: args }))
    .result as Result

/** The answer's JSON, for a tool that answers a value. */
const value = (result: Result) =>
  JSON.parse(result.content.at(-1)!.text) as Record<string, unknown>
const code = (result: Result) => result._meta?.["badcam/error"]?.code

const TESLA_OK = [200, { response: { result: true, reason: "" } }] as [
  number,
  unknown,
]

describe("the catalogue", () => {
  it("keeps the house rules: Use this when, all four annotations, closed and described inputs, bounded integers", () => {
    expect(
      catalogueProblems(TOOLS, {
        descriptionStarts: USE_THIS_WHEN,
        boundedIntegers: true,
      }),
    ).toEqual([])
  })

  it("marks exactly the reads read-only and exactly the risky writes destructive", () => {
    expect(
      markedExactly(TOOLS, "readOnlyHint", [
        "list_vehicles",
        "get_vehicle_data",
        "get_device_status",
        "list_events",
      ]),
    ).toEqual([])
    expect(
      markedExactly(TOOLS, "destructiveHint", [
        "unlock_vehicle",
        "open_trunk",
        "open_frunk",
        "honk_horn",
        "flash_lights",
      ]),
    ).toEqual([])
  })

  it("puts each tool behind its scope", () => {
    expect(Object.fromEntries(TOOL_SCOPES)).toEqual({
      list_vehicles: SCOPE.vehicleRead,
      get_vehicle_data: SCOPE.vehicleRead,
      get_device_status: SCOPE.badcamRead,
      list_events: SCOPE.badcamRead,
      wake_vehicle: SCOPE.vehicleCommand,
      set_climate: SCOPE.vehicleCommand,
      set_temperature: SCOPE.vehicleCommand,
      set_charge_limit: SCOPE.vehicleCommand,
      set_charging: SCOPE.vehicleCommand,
      set_sentry_mode: SCOPE.vehicleCommand,
      lock_vehicle: SCOPE.vehicleCommand,
      honk_horn: SCOPE.vehicleCommand,
      flash_lights: SCOPE.vehicleCommand,
      unlock_vehicle: SCOPE.vehicleUnlock,
      open_trunk: SCOPE.vehicleUnlock,
      open_frunk: SCOPE.vehicleUnlock,
    })
  })

  it("lists only the tools a connection's scopes allow", async () => {
    const { app } = fakeApp({ caller: ownerCaller([SCOPE.badcamRead]) })
    const listed = (await rpc(mcpServerFor, app, "tools/list", {})).result as {
      tools: { name: string; annotations: unknown }[]
    }
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "get_device_status",
      "list_events",
    ])
    expect(toolsFor(new Set())).toEqual([])
    expect(INSTRUCTIONS).toContain("confirmation id")
  })

  it("refuses every tool inside its run without the scope, even if it were listed", async () => {
    const { app, calls } = fakeApp({ caller: ownerCaller([]) })
    const everything = (a: McpApp) => {
      const server = new McpServer({ name: "t", version: "1" })
      registerTools(server, TOOLS, {
        app: a,
        meta: { error: "badcam/error", notes: "badcam/notes" },
      })
      return server
    }
    for (const tool of TOOLS) {
      const args =
        tool.name === "set_temperature"
          ? { driver_c: 20 }
          : tool.name === "set_charge_limit"
            ? { percent: 80 }
            : ["set_climate", "set_charging", "set_sentry_mode"].includes(
                  tool.name,
                )
              ? { on: true }
              : {}
      const result = await callTool(app, tool.name, args, everything)
      expect(result.isError, tool.name).toBe(true)
      expect(code(result), tool.name).toBe("insufficient_scope")
    }
    expect(calls).toHaveLength(0)
  })
})

describe("read tools", () => {
  it("list_vehicles answers the cached list without calling Tesla, VIN masked", async () => {
    const { app, calls } = fakeApp()
    const result = value(await callTool(app, "list_vehicles"))
    expect(result.vehicles).toEqual([
      {
        id: "veh1",
        name: "Model X",
        vin: "…CDEF",
        state: "online",
        state_age: "1 min ago",
        data_age: "3 h ago",
      },
    ])
    expect(calls).toHaveLength(0)
  })

  it("list_vehicles with refresh asks Tesla for the list, which does not wake", async () => {
    const { app, calls } = fakeApp({
      answers: [
        [
          200,
          {
            response: [
              {
                vin: "5YJXCAE20GFABCDEF",
                display_name: "Bolt",
                state: "asleep",
              },
            ],
          },
        ],
      ],
    })
    const result = value(
      await callTool(app, "list_vehicles", { refresh: true }),
    )
    expect(calls.map((c) => [c.init.method, new URL(c.url).pathname])).toEqual([
      ["GET", "/api/1/vehicles"],
    ])
    expect(result.vehicles).toMatchObject([{ name: "Bolt", state: "asleep" }])
  })

  it("get_vehicle_data answers the cached copy with its age", async () => {
    const { app, calls } = fakeApp()
    const result = value(await callTool(app, "get_vehicle_data"))
    expect(result).toMatchObject({
      asleep: false,
      refreshed: false,
      data_age: "3 h ago",
      data_age_seconds: 3 * 3600,
      data: {
        battery: { level: 64, chargeLimit: 80 },
        vehicle: { locked: true, sentry: true },
      },
    })
    expect(calls).toHaveLength(0)
  })

  it("get_vehicle_data with refresh reads vehicle_data", async () => {
    const { app, calls } = fakeApp({
      answers: [
        [
          200,
          {
            response: {
              charge_state: { battery_level: 91 },
              vehicle_state: { locked: false },
            },
          },
        ],
      ],
    })
    const result = value(
      await callTool(app, "get_vehicle_data", { refresh: true }),
    )
    expect(new URL(calls[0].url).pathname).toBe(
      "/api/1/vehicles/5YJXCAE20GFABCDEF/vehicle_data",
    )
    expect(result).toMatchObject({
      refreshed: true,
      asleep: false,
      data_age: "just now",
      data: { battery: { level: 91 }, vehicle: { locked: false } },
    })
  })

  it("get_vehicle_data says when the car is asleep, keeps the cached copy and does not wake it", async () => {
    const { app, calls, rows } = fakeApp({
      answers: [[408, { error: "vehicle unavailable" }]],
    })
    const result = value(
      await callTool(app, "get_vehicle_data", { refresh: true }),
    )
    expect(result).toMatchObject({
      asleep: true,
      refreshed: false,
      data: { battery: { level: 64 } },
    })
    expect(String(result.note)).toContain("asleep")
    expect(calls).toHaveLength(1)
    expect(calls[0].url).not.toContain("wake_up")
    expect(rows.get("veh1")?.state).toBe("asleep")
  })

  it("get_vehicle_data asks which car when there are several", async () => {
    const { app } = fakeApp({
      vehicles: [vehicleRow(), vehicleRow({ id: "veh2", vin: "X2" })],
    })
    const result = await callTool(app, "get_vehicle_data")
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("several vehicles")
    const chosen = value(
      await callTool(app, "get_vehicle_data", { vehicle_id: "veh2" }),
    )
    expect(chosen.vehicle).toMatchObject({ id: "veh2" })
  })

  it("get_device_status answers the Pi's last ping", async () => {
    const { app } = fakeApp()
    expect(value(await callTool(app, "get_device_status"))).toEqual({
      devices: [
        {
          name: "pi-zero",
          last_seen: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
          last_seen_ago: "5 min ago",
          state: "RECORDING",
          version: "2.0.0",
          car_power: true,
          usb_stuck: false,
          battery_v: 4.05,
          input_v: 5.1,
          card_free_gb: 12,
          pending_files: 3,
        },
      ],
    })
  })

  it("list_events answers events with their status and a link to the site", async () => {
    const { app } = fakeApp()
    const result = value(
      await callTool(app, "list_events", { kind: "sentry", limit: 5 }),
    )
    expect(result.events).toEqual([
      {
        id: "ev1",
        kind: "sentry",
        started: "2026-12-08 22:14:05",
        ended: "2026-12-08 22:24:05",
        duration_sec: 600,
        city: "Amsterdam",
        reason: "sentry aware object detection",
        camera: "front",
        starred: false,
        upload: "complete",
        stitch: "ready to watch",
        url: "https://badcam.test/events/ev1",
      },
    ])
    expect(
      value(await callTool(app, "list_events", { kind: "saved" })).events,
    ).toEqual([])
  })

  it("refuses arguments that do not fit, before anything runs", async () => {
    const { app } = fakeApp()
    const result = await callTool(app, "list_events", { limit: 500 })
    expect(code(result)).toBe("invalid_arguments")
    const unknown = await callTool(app, "list_vehicles", { wake: true })
    expect(code(unknown)).toBe("invalid_arguments")
  })
})

describe("commands", () => {
  const cases: [string, Record<string, unknown>, string, unknown][] = [
    ["set_climate", { on: true }, "auto_conditioning_start", {}],
    ["set_climate", { on: false }, "auto_conditioning_stop", {}],
    [
      "set_temperature",
      { driver_c: 21.5 },
      "set_temps",
      { driver_temp: 21.5, passenger_temp: 21.5 },
    ],
    ["set_charge_limit", { percent: 90 }, "set_charge_limit", { percent: 90 }],
    ["set_charging", { on: true }, "charge_start", {}],
    ["set_charging", { on: false }, "charge_stop", {}],
    ["set_sentry_mode", { on: false }, "set_sentry_mode", { on: false }],
    ["lock_vehicle", {}, "door_lock", {}],
    ["honk_horn", {}, "honk_horn", {}],
    ["flash_lights", {}, "flash_lights", {}],
  ]

  it.each(cases)("%s %j sends %s", async (tool, args, command, body) => {
    const { app, calls } = fakeApp({ answers: [TESLA_OK] })
    const result = await callTool(app, tool, args)
    expect(result.isError).toBeUndefined()
    expect(value(result)).toMatchObject({ done: true })
    expect(calls).toHaveLength(1)
    expect(calls[0].init.method).toBe("POST")
    expect(new URL(calls[0].url).pathname).toBe(
      `/api/1/vehicles/5YJXCAE20GFABCDEF/command/${command}`,
    )
    expect(JSON.parse(String(calls[0].init.body))).toEqual(body)
  })

  it("wake_vehicle wakes the car and records its state", async () => {
    const { app, calls, rows } = fakeApp({
      answers: [[200, { response: { state: "online" } }]],
      vehicles: [vehicleRow({ state: "asleep" })],
    })
    const result = value(await callTool(app, "wake_vehicle"))
    expect(result).toMatchObject({ done: true, state: "online" })
    expect(new URL(calls[0].url).pathname).toBe(
      "/api/1/vehicles/5YJXCAE20GFABCDEF/wake_up",
    )
    expect(rows.get("veh1")?.state).toBe("online")
  })

  it("reports the car's refusal, a wrong region and a car that needs signed commands", async () => {
    const { app } = fakeApp({
      answers: [
        [200, { response: { result: false, reason: "is_charging" } }],
        [
          421,
          {
            error:
              "user out of region, use base URL: https://fleet-api.prd.na.vn.cloud.tesla.com",
          },
        ],
        [
          403,
          { error: "Tesla Vehicle Command Protocol required, please refer" },
        ],
        [408, { error: "vehicle unavailable" }],
      ],
    })
    const refused = await callTool(app, "set_charging", { on: false })
    expect(code(refused)).toBe("car_refused")
    expect(refused.content[0].text).toContain("is_charging")
    const region = await callTool(app, "lock_vehicle")
    expect(code(region)).toBe("wrong_region")
    expect(region.content[0].text).toContain("NA region")
    const signed = await callTool(app, "lock_vehicle")
    expect(code(signed)).toBe("signed_required")
    const asleep = await callTool(app, "lock_vehicle")
    expect(code(asleep)).toBe("asleep")
  })

  it("keeps the site's command rate limit", async () => {
    const { app } = fakeApp({
      answers: Array.from({ length: 20 }, () => TESLA_OK),
    })
    for (let i = 0; i < 20; i++)
      expect((await callTool(app, "lock_vehicle")).isError).toBeUndefined()
    const limited = await callTool(app, "lock_vehicle")
    expect(code(limited)).toBe("rate_limited")
  })

  it("refuses values out of range before anything is sent", async () => {
    const { app, calls } = fakeApp()
    expect(code(await callTool(app, "set_charge_limit", { percent: 40 }))).toBe(
      "invalid_arguments",
    )
    expect(code(await callTool(app, "set_temperature", { driver_c: 35 }))).toBe(
      "invalid_arguments",
    )
    expect(calls).toHaveLength(0)
  })
})

describe("opening the car needs the owner's OK", () => {
  it("unlock asks the owner first, then unlocks once after approval", async () => {
    const { app, calls, confirmations } = fakeApp({ answers: [TESLA_OK] })
    const asked = await callTool(app, "unlock_vehicle")
    expect(asked.isError).toBeUndefined()
    expect(asked.structuredContent).toMatchObject({
      kind: "needs_owner",
      reason: "confirm",
      url: "https://badcam.test/confirm/conf1",
      request: "conf1",
    })
    expect(asked.content.at(-1)!.text.trim().split("\n").at(-1)).toBe(
      "[Approve: Unlock the car](https://badcam.test/confirm/conf1)",
    )
    expect(calls).toHaveLength(0)

    // Still waiting: the check holds a while, then asks again.
    const waiting = await callTool(app, "unlock_vehicle", {
      confirmation: "conf1",
    })
    expect(waiting.structuredContent).toMatchObject({ kind: "needs_owner" })
    expect(calls).toHaveLength(0)

    await confirmations.store.decide("conf1", true, NOW)
    const done = await callTool(app, "unlock_vehicle", {
      confirmation: "conf1",
    })
    expect(value(done)).toMatchObject({ done: true, message: "Unlocked." })
    expect(new URL(calls[0].url).pathname).toBe(
      "/api/1/vehicles/5YJXCAE20GFABCDEF/command/door_unlock",
    )

    const again = await callTool(app, "unlock_vehicle", {
      confirmation: "conf1",
    })
    expect(code(again)).toBe("confirmation_used")
    expect(calls).toHaveLength(1)
  })

  it("sends nothing when the owner declines", async () => {
    const { app, calls, confirmations } = fakeApp()
    await callTool(app, "open_frunk")
    await confirmations.store.decide("conf1", false, NOW)
    const result = await callTool(app, "open_frunk", { confirmation: "conf1" })
    expect(code(result)).toBe("declined")
    expect(calls).toHaveLength(0)
  })

  it("holds a confirmation to its client, action and car", async () => {
    const { app, calls, confirmations } = fakeApp()
    await callTool(app, "open_frunk")
    await confirmations.store.decide("conf1", true, NOW)
    const other = await callTool(app, "unlock_vehicle", {
      confirmation: "conf1",
    })
    expect(code(other)).toBe("validation")
    const stranger = fakeApp({
      caller: { ...ownerCaller(), clientId: "client-2" },
    })
    stranger.confirmations.rows.set(
      "conf1",
      (await confirmations.store.get("conf1"))!,
    )
    expect(
      code(
        await callTool(stranger.app, "open_frunk", { confirmation: "conf1" }),
      ),
    ).toBe("validation")
    expect(calls).toHaveLength(0)
  })

  it("lapses after ten minutes", async () => {
    const { app, calls, confirmations } = fakeApp()
    await callTool(app, "unlock_vehicle")
    confirmations.rows.get("conf1")!.expiresAt = new Date(NOW.getTime() - 1)
    const result = await callTool(app, "unlock_vehicle", {
      confirmation: "conf1",
    })
    expect(code(result)).toBe("confirmation_expired")
    expect(calls).toHaveLength(0)
  })

  it.each([
    ["open_trunk", "rear"],
    ["open_frunk", "front"],
  ])("%s opens the %s trunk after approval", async (tool, which) => {
    const { app, calls, confirmations } = fakeApp({ answers: [TESLA_OK] })
    await callTool(app, tool)
    await confirmations.store.decide("conf1", true, NOW)
    expect(
      (await callTool(app, tool, { confirmation: "conf1" })).isError,
    ).toBeUndefined()
    expect(new URL(calls[0].url).pathname).toContain("/command/actuate_trunk")
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      which_trunk: which,
    })
  })
})

describe("badcam's confirmation is set per client", () => {
  const TOOLS_THAT_ASK = [
    ["unlock_vehicle", "door_unlock"],
    ["open_trunk", "actuate_trunk"],
    ["open_frunk", "actuate_trunk"],
  ] as const

  it("is required when no setting was ever saved", async () => {
    const { app, calls } = fakeApp()
    const result = await callTool(app, "unlock_vehicle")
    expect(result.structuredContent).toMatchObject({ reason: "confirm" })
    expect(calls).toHaveLength(0)
  })

  it.each(TOOLS_THAT_ASK)(
    "%s runs at once, without a link, when it is off",
    async (tool, path) => {
      const { app, calls, settings, confirmations } = fakeApp({
        answers: [TESLA_OK],
      })
      await settings.store.setRequireConfirm("client-1", false)
      const result = await callTool(app, tool)
      expect(result.isError).toBeUndefined()
      expect(value(result)).toMatchObject({ done: true })
      expect(new URL(calls[0].url).pathname).toContain(`/command/${path}`)
      expect(confirmations.rows.size).toBe(0)
    },
  )

  it("still needs the vehicle:unlock scope when it is off", async () => {
    const { app, calls, settings } = fakeApp({
      caller: ownerCaller([SCOPE.vehicleCommand]),
    })
    await settings.store.setRequireConfirm("client-1", false)
    const everything = (a: McpApp) => {
      const server = new McpServer({ name: "t", version: "1" })
      registerTools(server, TOOLS, {
        app: a,
        meta: { error: "badcam/error", notes: "badcam/notes" },
      })
      return server
    }
    for (const [tool] of TOOLS_THAT_ASK) {
      const result = await callTool(app, tool, {}, everything)
      expect(code(result)).toBe("insufficient_scope")
    }
    expect(calls).toHaveLength(0)
  })

  it("applies to one client only", async () => {
    const a = fakeApp({ answers: [TESLA_OK] })
    await a.settings.store.setRequireConfirm("client-1", false)
    const other = ownerCaller()
    const b = fakeApp({ caller: { ...other, clientId: "client-2" } })
    // Same settings store, as in production: one table for every client.
    b.app.settings = a.app.settings
    const result = await callTool(b.app, "unlock_vehicle")
    expect(result.structuredContent).toMatchObject({ reason: "confirm" })
    expect(b.calls).toHaveLength(0)
    expect((await callTool(a.app, "unlock_vehicle")).isError).toBeUndefined()
  })

  it("turns on again", async () => {
    const { app, settings } = fakeApp()
    await settings.store.setRequireConfirm("client-1", false)
    await settings.store.setRequireConfirm("client-1", true)
    const result = await callTool(app, "open_trunk")
    expect(result.structuredContent).toMatchObject({ reason: "confirm" })
  })

  it("leaves honk and flash as they were", async () => {
    const { app, calls, settings } = fakeApp({ answers: [TESLA_OK] })
    await settings.store.setRequireConfirm("client-1", false)
    expect((await callTool(app, "honk_horn")).isError).toBeUndefined()
    expect(calls).toHaveLength(1)
  })

  it("does not warn about the confirmation up front", () => {
    expect(INSTRUCTIONS).toContain(
      "answers with a link, the owner must approve",
    )
    expect(INSTRUCTIONS).not.toContain("may need the owner's approval")
    for (const tool of TOOLS.filter((t) =>
      ["unlock_vehicle", "open_trunk", "open_frunk"].includes(t.name),
    ))
      expect(tool.description).not.toMatch(/approve/)
  })
})
