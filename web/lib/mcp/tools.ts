// The MCP tools: what a connected assistant can read and do, each with the
// scope it needs and all four annotations. Tesla calls go through the same
// service as the Vehicles page (lib/fleet/service.ts): the same rate limits,
// the same error words (asleep, wrong region, signed commands required).
import {
  annotationsFor,
  defineTool,
  needsOwner,
  ok,
  toolError,
  type Outcome,
  type Tool,
  type ToolContext,
} from "@kaperkunde/mcp"
import { linkLastText, waitForOwner } from "@kaperkunde/mcp/owner"
import * as z from "zod"

import type { CommandInput } from "../fleet/client"
import { FleetError, maskVin } from "../fleet/errors"
import type { VehicleRow, VehicleService } from "../fleet/service"
import { ageText, summarize } from "../fleet/summary"
import {
  deviceStatus,
  eventItem,
  EVENT_KINDS,
  type BadcamReader,
  type EventKindFilter,
} from "./badcam"
import {
  ACTION_WORDS,
  isExpired,
  type ConfirmAction,
  type ConfirmStore,
} from "./confirm"
import { SCOPE, type McpScope } from "./scopes"
import type { ClientSettingStore } from "./settings"

/** Who is calling: the owner, through one connected client. */
export type McpCaller = {
  userId: string
  clientId: string
  clientName: string | null
  scopes: ReadonlySet<string>
}

/** What every tool run is handed as ctx.app. */
export type McpApp = {
  caller: McpCaller
  siteUrl: string
  vehicles: VehicleService
  badcam: BadcamReader
  confirmations: ConfirmStore
  settings: ClientSettingStore
  now?: () => Date
  /** How long a check on a confirmation holds the call; OWNER_WAIT_MS. */
  ownerWaitMs?: number
}

type Ctx = ToolContext<McpApp>
type BadcamTool = Tool<McpApp> & { scope: McpScope }

const now = (app: McpApp) => app.now?.() ?? new Date()

function scoped<I extends z.ZodObject>(
  scope: McpScope,
  spec: Parameters<typeof defineTool<I, McpApp>>[0],
): BadcamTool {
  const tool = defineTool<I, McpApp>({
    ...spec,
    run: (args, ctx) =>
      ctx.app.caller.scopes.has(scope)
        ? spec.run(args, ctx)
        : Promise.resolve(
            toolError(
              `This connection was not given ${scope}. Disconnect and connect again to grant it.`,
              { code: "insufficient_scope" },
            ),
          ),
  })
  return Object.assign(tool, { scope })
}

// ------------------------------------------------------------------ inputs

const vehicleId = z
  .string()
  .min(1)
  .max(191)
  .optional()
  .describe(
    "The vehicle's id from list_vehicles. Leave it out when the account has one car.",
  )

const confirmation = z
  .string()
  .min(1)
  .max(64)
  .optional()
  .describe(
    "The id of the owner's confirmation this call asked for earlier. Leave it out on the first call.",
  )

const onOff = (what: string) =>
  z.boolean().describe(`true to turn ${what} on, false to turn it off.`)

// ----------------------------------------------------------------- helpers

function vehicleView(row: VehicleRow, at: Date) {
  return {
    id: row.id,
    name: row.displayName ?? summarize(parseData(row.dataJson)).vehicle.name,
    vin: maskVin(row.vin),
    state: row.state,
    state_age: ageText(row.stateAt, at),
    data_age: ageText(row.dataAt, at),
  }
}

function parseData(text: string | null): unknown {
  try {
    return text ? JSON.parse(text) : null
  } catch {
    return null
  }
}

/** The car a call means, or the refusal that says which to pick. */
async function pickVehicle(
  app: McpApp,
  id: string | undefined,
): Promise<VehicleRow | Outcome> {
  if (id) {
    const row = await app.vehicles.store.get(id)
    return (
      row ??
      toolError("There is no vehicle with that id.", {
        code: "not_found",
        hint: "Call list_vehicles for the ids.",
      })
    )
  }
  const rows = await app.vehicles.store.list()
  if (rows.length === 1) return rows[0]
  if (rows.length === 0)
    return toolError("No vehicles are known yet.", {
      code: "not_found",
      hint: "Call list_vehicles with refresh: true to fetch them from Tesla.",
    })
  return toolError("There are several vehicles: say which one.", {
    code: "validation",
    hint: "Pass vehicle_id from list_vehicles.",
  })
}

const isOutcome = (value: VehicleRow | Outcome): value is Outcome =>
  "type" in value

async function command(
  app: McpApp,
  vehicle: VehicleRow,
  input: CommandInput,
  done: string,
  options: { confirmed?: boolean } = {},
): Promise<Outcome> {
  const result = await app.vehicles.command(vehicle.id, input, {
    ...options,
    via: "mcp",
  })
  return result.ok
    ? ok({ done: true, vehicle: vehicle.displayName, message: done })
    : toolError(
        `The car said no${result.reason ? ` (${result.reason})` : ""}.`,
        { code: "car_refused" },
      )
}

/**
 * The owner's OK, then the command. When the owner has turned badcam's
 * confirmation off for this client, the command runs at once: the scope was
 * already checked and approval is left to the connected app. Otherwise the first call files a request and hands
 * back its link; a call with the request's id waits a while for the owner's
 * answer, then sends the command once.
 */
async function withOwnerOk(
  ctx: Ctx,
  action: ConfirmAction,
  vehicle: VehicleRow,
  confirmationId: string | undefined,
  run: () => Promise<Outcome>,
): Promise<Outcome> {
  const { app } = ctx
  if (!(await app.settings.requireConfirm(app.caller.clientId))) return run()
  const words = ACTION_WORDS[action].toLowerCase()
  const name = vehicle.displayName ?? "the car"
  const ask = (id: string, again: boolean) => {
    const url = `${app.siteUrl}/confirm/${encodeURIComponent(id)}`
    const label = `Approve: ${ACTION_WORDS[action]}`
    return needsOwner(
      { kind: "needs_owner", reason: "confirm", url, label, request: id },
      `${again ? "The owner has not answered yet." : `To ${words} (${name}), the owner must approve it on badcam first.`} Ask them to open the link and approve, then call this tool again with confirmation: "${id}". The request lapses ten minutes after it was made.\n\n${linkLastText(url, label)}`,
    )
  }

  if (!confirmationId) {
    const request = await app.confirmations.create({
      clientId: app.caller.clientId,
      clientName: app.caller.clientName,
      action,
      vehicleId: vehicle.id,
      now: now(app),
    })
    console.info(`[mcp] confirmation asked for ${action}`)
    return ask(request.id, false)
  }

  const found = await app.confirmations.get(confirmationId)
  if (
    !found ||
    found.clientId !== app.caller.clientId ||
    found.action !== action ||
    found.vehicleId !== vehicle.id
  )
    return toolError("That confirmation is not for this request.", {
      code: "validation",
      hint: "Call again without confirmation to ask the owner afresh.",
    })

  const settled = await waitForOwner(
    async () => {
      const row = await app.confirmations.get(confirmationId)
      return row && (row.status !== "pending" || isExpired(row, now(app)))
        ? row
        : null
    },
    { signal: ctx.signal, ...(app.ownerWaitMs ? { ms: app.ownerWaitMs } : {}) },
  )
  if (!settled) return ask(confirmationId, true)
  if (isExpired(settled, now(app)))
    return toolError("The owner did not answer in time.", {
      code: "confirmation_expired",
      hint: "Call again without confirmation to ask again.",
    })
  if (settled.status === "declined")
    return toolError("The owner declined.", { code: "declined" })
  if (settled.status === "used")
    return toolError("That confirmation was already used.", {
      code: "confirmation_used",
      hint: "Call again without confirmation to ask again.",
    })
  if (!(await app.confirmations.use(confirmationId, now(app))))
    return toolError("That confirmation was already used.", {
      code: "confirmation_used",
      hint: "Call again without confirmation to ask again.",
    })
  return run()
}

// ------------------------------------------------------------------- reads

const listVehicles = scoped(SCOPE.vehicleRead, {
  name: "list_vehicles",
  title: "List vehicles",
  description:
    "Use this when you need the owner's Tesla vehicles, their ids for the other vehicle tools, and whether each is online or asleep. Reads the list badcam keeps; with refresh it asks Tesla for the list first, which never wakes a car.",
  input: z.object({
    refresh: z
      .boolean()
      .optional()
      .describe(
        "true to fetch the list from Tesla first (one billed call; does not wake the car). Default false.",
      ),
  }),
  annotations: annotationsFor({ write: false, openWorld: true }),
  async run({ refresh }, { app }) {
    if (refresh) await app.vehicles.refreshList()
    const at = now(app)
    const rows = await app.vehicles.store.list()
    return ok({
      vehicles: rows.map((row) => vehicleView(row, at)),
      ...(rows.length === 0 && !refresh
        ? { note: "No vehicles known yet: call again with refresh: true." }
        : {}),
    })
  },
})

const getVehicleData = scoped(SCOPE.vehicleRead, {
  name: "get_vehicle_data",
  title: "Get vehicle data",
  description:
    "Use this when you need a Tesla's battery, range, charging, climate, lock, Sentry, doors, tires or location. Answers the cached copy with its age; with refresh it asks Tesla for fresh data first, which works only while the car is awake and never wakes it.",
  input: z.object({
    vehicle_id: vehicleId,
    refresh: z
      .boolean()
      .optional()
      .describe(
        "true to ask Tesla for fresh data first (one billed call). An asleep car is not woken: the answer says so and keeps the cached copy. Default false.",
      ),
  }),
  annotations: annotationsFor({ write: false, openWorld: true }),
  async run({ vehicle_id, refresh }, { app }) {
    let vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    let asleep = vehicle.state === "asleep" || vehicle.state === "offline"
    let note: string | undefined
    if (refresh) {
      try {
        vehicle = await app.vehicles.refreshData(vehicle.id)
        asleep = false
      } catch (error) {
        if (!(error instanceof FleetError && error.kind === "asleep"))
          throw error
        asleep = true
        vehicle = (await app.vehicles.store.get(vehicle.id)) ?? vehicle
        note =
          "The car is asleep or offline, so Tesla sent no fresh data and it was not woken. This is the cached copy. To get fresh data, call wake_vehicle (a costlier call), wait half a minute, then refresh again."
      }
    }
    const at = now(app)
    const data = parseData(vehicle.dataJson)
    if (!data && !note)
      note = refresh
        ? "Tesla sent no data."
        : "No data cached yet: call again with refresh: true."
    return ok({
      vehicle: vehicleView(vehicle, at),
      asleep,
      refreshed: Boolean(refresh) && !asleep,
      data_at: vehicle.dataAt?.toISOString() ?? null,
      data_age: ageText(vehicle.dataAt, at),
      data_age_seconds: vehicle.dataAt
        ? Math.max(
            0,
            Math.round((at.getTime() - vehicle.dataAt.getTime()) / 1000),
          )
        : null,
      ...(note ? { note } : {}),
      data: data ? summarize(data) : null,
    })
  },
})

const getDeviceStatus = scoped(SCOPE.badcamRead, {
  name: "get_device_status",
  title: "Get badcam device status",
  description:
    "Use this when you need to know whether the badcam Pi in the car is working: when it last pinged the site, its battery and input voltage, free card space, whether the USB link to the car is stuck, and its state.",
  input: z.object({}),
  annotations: annotationsFor({ write: false }),
  async run(_args, { app }) {
    const at = now(app)
    const devices = await app.badcam.devices()
    return ok({
      devices: devices.map((row) => deviceStatus(row, at)),
      ...(devices.length === 0
        ? { note: "No device has been added under Settings yet." }
        : {}),
    })
  },
})

const listEvents = scoped(SCOPE.badcamRead, {
  name: "list_events",
  title: "List recent events",
  description:
    "Use this when you need the recent Sentry or dashcam events badcam received: when and where each happened, why it was recorded, whether its upload is complete and its video stitched, and a link to watch it on the site. Newest first.",
  input: z.object({
    kind: z
      .enum(Object.keys(EVENT_KINDS) as [EventKindFilter, ...EventKindFilter[]])
      .optional()
      .describe(
        "Only this kind: sentry (Sentry mode), saved (saved by the driver) or recent (rolling dashcam hours). Default all.",
      ),
    starred_only: z
      .boolean()
      .optional()
      .describe("true for starred events only. Default false."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("How many events, 1 to 50. Default 10."),
  }),
  annotations: annotationsFor({ write: false }),
  async run({ kind, starred_only, limit }, { app }) {
    const rows = await app.badcam.events({
      kind,
      starredOnly: starred_only,
      limit: limit ?? 10,
    })
    return ok({
      times: "Car-local time, as the car wrote it.",
      events: rows.map((row) => eventItem(row, app.siteUrl)),
    })
  },
})

// --------------------------------------------------- writes, not destructive

const write = (idempotent = true) =>
  annotationsFor({ write: true, idempotent, openWorld: true })

const wakeVehicle = scoped(SCOPE.vehicleCommand, {
  name: "wake_vehicle",
  title: "Wake the car",
  description:
    "Use this when a Tesla is asleep and you need fresh data or a command to reach it. A costlier call than others; the car takes up to half a minute to come online. Limited to 3 a minute.",
  input: z.object({ vehicle_id: vehicleId }),
  annotations: write(),
  async run({ vehicle_id }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    const state = await app.vehicles.wake(vehicle.id)
    return ok({
      done: true,
      state,
      message: `Wake sent; the car reports ${state ?? "an unknown state"}. Give it up to half a minute, then call get_vehicle_data with refresh: true.`,
    })
  },
})

const setClimate = scoped(SCOPE.vehicleCommand, {
  name: "set_climate",
  title: "Climate on or off",
  description:
    "Use this when the owner wants the car's climate (heating or cooling) switched on or off.",
  input: z.object({ vehicle_id: vehicleId, on: onOff("climate") }),
  annotations: write(),
  async run({ vehicle_id, on }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(
      app,
      vehicle,
      {
        command: on ? "auto_conditioning_start" : "auto_conditioning_stop",
      },
      on ? "Climate on." : "Climate off.",
    )
  },
})

const setTemperature = scoped(SCOPE.vehicleCommand, {
  name: "set_temperature",
  title: "Set the temperature",
  description:
    "Use this when the owner wants the cabin temperature set, in degrees Celsius, for the driver and optionally the passenger.",
  input: z.object({
    vehicle_id: vehicleId,
    driver_c: z.number().min(15).max(28).describe("Driver side, 15 to 28 °C."),
    passenger_c: z
      .number()
      .min(15)
      .max(28)
      .optional()
      .describe("Passenger side, 15 to 28 °C. Default the driver's."),
  }),
  annotations: write(),
  async run({ vehicle_id, driver_c, passenger_c }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(
      app,
      vehicle,
      {
        command: "set_temps",
        driverTemp: driver_c,
        passengerTemp: passenger_c,
      },
      `Temperature set to ${driver_c} °C${passenger_c !== undefined ? ` and ${passenger_c} °C` : ""}.`,
    )
  },
})

const setChargeLimit = scoped(SCOPE.vehicleCommand, {
  name: "set_charge_limit",
  title: "Set the charge limit",
  description:
    "Use this when the owner wants the battery's charge limit changed, as a percentage from 50 to 100.",
  input: z.object({
    vehicle_id: vehicleId,
    percent: z
      .number()
      .int()
      .min(50)
      .max(100)
      .describe("The new limit, 50 to 100 percent."),
  }),
  annotations: write(),
  async run({ vehicle_id, percent }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(
      app,
      vehicle,
      { command: "set_charge_limit", percent },
      `Charge limit set to ${percent}%.`,
    )
  },
})

const setCharging = scoped(SCOPE.vehicleCommand, {
  name: "set_charging",
  title: "Start or stop charging",
  description:
    "Use this when the owner wants charging started or stopped while the car is plugged in.",
  input: z.object({
    vehicle_id: vehicleId,
    on: z.boolean().describe("true to start charging, false to stop."),
  }),
  annotations: write(),
  async run({ vehicle_id, on }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(
      app,
      vehicle,
      { command: on ? "charge_start" : "charge_stop" },
      on ? "Charging started." : "Charging stopped.",
    )
  },
})

const setSentryMode = scoped(SCOPE.vehicleCommand, {
  name: "set_sentry_mode",
  title: "Sentry mode on or off",
  description:
    "Use this when the owner wants Sentry mode, the car's parked surveillance that badcam records, switched on or off.",
  input: z.object({ vehicle_id: vehicleId, on: onOff("Sentry mode") }),
  annotations: write(),
  async run({ vehicle_id, on }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(
      app,
      vehicle,
      { command: "set_sentry_mode", on },
      on ? "Sentry mode on." : "Sentry mode off.",
    )
  },
})

const lockVehicle = scoped(SCOPE.vehicleCommand, {
  name: "lock_vehicle",
  title: "Lock the car",
  description: "Use this when the owner wants the car locked.",
  input: z.object({ vehicle_id: vehicleId }),
  annotations: write(),
  async run({ vehicle_id }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(app, vehicle, { command: "door_lock" }, "Locked.")
  },
})

// ------------------------------------------------------------- destructive

const destructive = annotationsFor({
  write: true,
  destructive: true,
  idempotent: false,
  openWorld: true,
})

const unlockVehicle = scoped(SCOPE.vehicleUnlock, {
  name: "unlock_vehicle",
  title: "Unlock the car",
  description:
    "Use this when the owner wants the car unlocked. The owner may have to approve each unlock on badcam first: then the first call answers with a link for them, and a second call with the confirmation id unlocks once they have approved. If the answer is not a link, it has already been done.",
  input: z.object({ vehicle_id: vehicleId, confirmation }),
  annotations: destructive,
  async run({ vehicle_id, confirmation: id }, ctx) {
    const vehicle = await pickVehicle(ctx.app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return withOwnerOk(ctx, "unlock", vehicle, id, () =>
      command(ctx.app, vehicle, { command: "door_unlock" }, "Unlocked.", {
        confirmed: true,
      }),
    )
  },
})

const openTrunk = scoped(SCOPE.vehicleUnlock, {
  name: "open_trunk",
  title: "Open the trunk",
  description:
    "Use this when the owner wants the rear trunk opened. On a car with a powered trunk the same command closes an open trunk. The owner may have to approve it on badcam first: then the first call answers with a link for them, and a second call with the confirmation id opens it once they have approved. If the answer is not a link, it has already been done.",
  input: z.object({ vehicle_id: vehicleId, confirmation }),
  annotations: destructive,
  async run({ vehicle_id, confirmation: id }, ctx) {
    const vehicle = await pickVehicle(ctx.app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return withOwnerOk(ctx, "open_trunk", vehicle, id, () =>
      command(
        ctx.app,
        vehicle,
        { command: "actuate_trunk", which: "rear" },
        "Trunk opened (or closed, on a powered trunk that was open).",
        { confirmed: true },
      ),
    )
  },
})

const openFrunk = scoped(SCOPE.vehicleUnlock, {
  name: "open_frunk",
  title: "Open the frunk",
  description:
    "Use this when the owner wants the front trunk (frunk) opened. It cannot be closed remotely. The owner may have to approve it on badcam first: then the first call answers with a link for them, and a second call with the confirmation id opens it once they have approved. If the answer is not a link, it has already been done.",
  input: z.object({ vehicle_id: vehicleId, confirmation }),
  annotations: destructive,
  async run({ vehicle_id, confirmation: id }, ctx) {
    const vehicle = await pickVehicle(ctx.app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return withOwnerOk(ctx, "open_frunk", vehicle, id, () =>
      command(
        ctx.app,
        vehicle,
        { command: "actuate_trunk", which: "front" },
        "Frunk opened.",
        { confirmed: true },
      ),
    )
  },
})

const honkHorn = scoped(SCOPE.vehicleCommand, {
  name: "honk_horn",
  title: "Honk the horn",
  description:
    "Use this when the owner wants the car to honk, for example to find it. It is heard by everyone nearby.",
  input: z.object({ vehicle_id: vehicleId }),
  annotations: destructive,
  async run({ vehicle_id }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(app, vehicle, { command: "honk_horn" }, "Honked.")
  },
})

const flashLights = scoped(SCOPE.vehicleCommand, {
  name: "flash_lights",
  title: "Flash the lights",
  description:
    "Use this when the owner wants the car to flash its lights, for example to find it in a car park.",
  input: z.object({ vehicle_id: vehicleId }),
  annotations: destructive,
  async run({ vehicle_id }, { app }) {
    const vehicle = await pickVehicle(app, vehicle_id)
    if (isOutcome(vehicle)) return vehicle
    return command(app, vehicle, { command: "flash_lights" }, "Lights flashed.")
  },
})

export const TOOLS: readonly BadcamTool[] = [
  listVehicles,
  getVehicleData,
  getDeviceStatus,
  listEvents,
  wakeVehicle,
  setClimate,
  setTemperature,
  setChargeLimit,
  setCharging,
  setSentryMode,
  lockVehicle,
  unlockVehicle,
  openTrunk,
  openFrunk,
  honkHorn,
  flashLights,
]

/** The scope each tool needs, by name. */
export const TOOL_SCOPES: ReadonlyMap<string, McpScope> = new Map(
  TOOLS.map((tool) => [tool.name, tool.scope]),
)

/** The tools a connection with these scopes may see and call. */
export const toolsFor = (scopes: ReadonlySet<string>) =>
  TOOLS.filter((tool) => scopes.has(tool.scope))
