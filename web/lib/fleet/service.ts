// What the Vehicles page and the MCP tools do with a car, in one place: the
// same Tesla client, the same cached rows, the same rate limits (20 commands
// and 3 wakes a minute, shared by both) and the same errors.
import { checkRateLimit } from "@kaperkunde/security"

import { db } from "../db"
import {
  commandClient,
  listVehicles,
  restTransport,
  vehicleData,
  wakeVehicle,
  type ApiDeps,
  type CommandInput,
  type CommandResult,
} from "./client"
import { FleetError, maskVin } from "./errors"
import { apiDeps } from "./store"

export const COMMAND_LIMIT = { max: 20, windowMs: 60_000 }
export const WAKE_LIMIT = { max: 3, windowMs: 60_000 }

export type VehicleRow = {
  id: string
  vin: string
  displayName: string | null
  state: string | null
  stateAt: Date | null
  dataJson: string | null
  dataAt: Date | null
}

export type VehicleStore = {
  list(): Promise<VehicleRow[]>
  get(id: string): Promise<VehicleRow | null>
  saveListed(
    items: { vin: string; displayName: string | null; state: string | null }[],
    at: Date,
  ): Promise<void>
  saveData(id: string, json: string, at: Date): Promise<void>
  saveState(id: string, state: string, at: Date): Promise<void>
}

export const dbVehicleStore: VehicleStore = {
  list: () => db.teslaVehicle.findMany({ orderBy: { createdAt: "asc" } }),
  get: (id) => db.teslaVehicle.findUnique({ where: { id } }),
  async saveListed(items, at) {
    for (const v of items) {
      await db.teslaVehicle.upsert({
        where: { vin: v.vin },
        create: {
          vin: v.vin,
          displayName: v.displayName,
          state: v.state,
          stateAt: at,
        },
        update: { displayName: v.displayName, state: v.state, stateAt: at },
      })
    }
  },
  async saveData(id, json, at) {
    await db.teslaVehicle.update({
      where: { id },
      data: { dataJson: json, dataAt: at, state: "online", stateAt: at },
    })
  },
  async saveState(id, state, at) {
    await db.teslaVehicle.update({
      where: { id },
      data: { state, stateAt: at },
    })
  },
}

export type VehicleServiceDeps = {
  store?: VehicleStore
  api?: () => Promise<ApiDeps>
  rateLimit?: typeof checkRateLimit
  now?: () => Date
}

const SLOW_DOWN = "Slow down: wait a minute."

export function vehicleService({
  store = dbVehicleStore,
  api = apiDeps,
  rateLimit = checkRateLimit,
  now = () => new Date(),
}: VehicleServiceDeps = {}) {
  async function row(id: string): Promise<VehicleRow> {
    const found = await store.get(id)
    if (!found) throw new FleetError("not_found", 404, "Unknown vehicle.")
    return found
  }

  return {
    store,

    /** The list call: names and state only, does not wake any car. */
    async refreshList(): Promise<number> {
      const items = await listVehicles(await api())
      await store.saveListed(items, now())
      return items.length
    },

    /** One vehicle_data call; an asleep car is recorded as asleep, never woken. */
    async refreshData(id: string): Promise<VehicleRow> {
      const vehicle = await row(id)
      try {
        const data = await vehicleData(await api(), vehicle.vin)
        await store.saveData(id, JSON.stringify(data), now())
      } catch (error) {
        if (error instanceof FleetError && error.kind === "asleep")
          await store.saveState(id, "asleep", now()).catch(() => undefined)
        throw error
      }
      return row(id)
    },

    async wake(id: string): Promise<string | null> {
      if (!rateLimit("tesla:wake:*", WAKE_LIMIT).allowed)
        throw new FleetError("rate_limited", 429, SLOW_DOWN)
      const vehicle = await row(id)
      const state = await wakeVehicle(await api(), vehicle.vin)
      if (state) await store.saveState(id, state, now())
      return state
    },

    async command(
      id: string,
      input: CommandInput,
      options: { confirmed?: boolean; via?: string } = {},
    ): Promise<CommandResult> {
      if (!rateLimit("tesla:cmd:*", COMMAND_LIMIT).allowed)
        throw new FleetError("rate_limited", 429, SLOW_DOWN)
      const vehicle = await row(id)
      const client = commandClient(restTransport(await api()))
      const result = await client.run(vehicle.vin, input, options)
      console.error(
        `[tesla] command ${input.command} for ${maskVin(vehicle.vin)}${options.via ? ` via ${options.via}` : ""}: ${result.ok ? "ok" : "refused"}`,
      )
      return result
    },
  }
}

export type VehicleService = ReturnType<typeof vehicleService>
