// Fakes for the MCP tests: one owner, one car, a scripted Tesla, in-memory
// confirmations, and a few events and a device.
import { saveTokens } from "../fleet/oauth"
import { vehicleService, type VehicleRow } from "../fleet/service"
import { memoryStore, scriptedFetch, SOURCE, TESLA } from "../fleet/testing"
import type { BadcamReader, DeviceRow, EventRow } from "./badcam"
import { CONFIRM_TTL_MS, type Confirmation, type ConfirmStore } from "./confirm"
import { MCP_SCOPES } from "./scopes"
import { memoryClientSettings } from "./settings"
import type { McpApp, McpCaller } from "./tools"

export const NOW = new Date("2026-12-09T12:00:00Z")
export const VIN = "5YJXCAE20GFABCDEF"

export const VEHICLE_DATA = {
  charge_state: {
    battery_level: 64,
    battery_range: 150,
    charge_limit_soc: 80,
    charging_state: "Disconnected",
  },
  climate_state: { is_climate_on: false, inside_temp: 12.5 },
  drive_state: { latitude: 52.37, longitude: 4.9, heading: 90 },
  vehicle_state: { locked: true, sentry_mode: true, vehicle_name: "Bolt" },
}

export const vehicleRow = (over: Partial<VehicleRow> = {}): VehicleRow => ({
  id: "veh1",
  vin: VIN,
  displayName: "Model X",
  state: "online",
  stateAt: new Date(NOW.getTime() - 60_000),
  dataJson: JSON.stringify(VEHICLE_DATA),
  dataAt: new Date(NOW.getTime() - 3 * 3600_000),
  ...over,
})

export const ownerCaller = (
  scopes: Iterable<string> = MCP_SCOPES,
): McpCaller => ({
  userId: "owner-user",
  clientId: "client-1",
  clientName: "Test client",
  scopes: new Set(scopes),
})

export function memoryConfirmStore() {
  const rows = new Map<string, Confirmation>()
  let n = 0
  const store: ConfirmStore = {
    async create({ clientId, clientName, action, vehicleId, now }) {
      const row: Confirmation = {
        id: `conf${++n}`,
        clientId,
        clientName,
        action,
        vehicleId,
        status: "pending",
        createdAt: now,
        expiresAt: new Date(now.getTime() + CONFIRM_TTL_MS),
        decidedAt: null,
        usedAt: null,
      }
      rows.set(row.id, row)
      return { ...row }
    },
    get: async (id) => {
      const row = rows.get(id)
      return row ? { ...row } : null
    },
    async decide(id, approve, now) {
      const row = rows.get(id)
      if (!row || row.status !== "pending" || row.expiresAt <= now) return false
      row.status = approve ? "approved" : "declined"
      row.decidedAt = now
      return true
    },
    async use(id, now) {
      const row = rows.get(id)
      if (!row || row.status !== "approved") return false
      row.status = "used"
      row.usedAt = now
      return true
    },
  }
  return { store, rows }
}

export const DEVICE: DeviceRow = {
  name: "pi-zero",
  lastSeenAt: new Date(NOW.getTime() - 5 * 60_000),
  lastStatus: JSON.stringify({
    state: "RECORDING",
    version: "2.0.0",
    car_power: true,
    usb_stuck: false,
    battery_v: 4.05,
    vin_v: 5.1,
    free_bytes: 12 * 1024 ** 3,
    pending_files: 3,
  }),
}

export const EVENT: EventRow = {
  id: "ev1",
  kind: "SENTRY",
  startedAt: new Date("2026-12-08T22:14:05Z"),
  endedAt: new Date("2026-12-08T22:24:05Z"),
  durationSec: 600,
  city: "Amsterdam",
  reason: "sentry_aware_object_detection",
  camera: "front",
  starred: false,
  uploadComplete: true,
  stitchStatus: "DONE",
  stitchError: null,
  hasPoster: true,
}

/** An app for tool runs, with Tesla answering from `answers` in order. */
export function fakeApp({
  caller = ownerCaller(),
  answers = [],
  vehicles = [vehicleRow()],
  devices = [DEVICE],
  events = [EVENT],
}: {
  caller?: McpCaller
  answers?: [number, unknown][]
  vehicles?: VehicleRow[]
  devices?: DeviceRow[]
  events?: EventRow[]
} = {}) {
  const rows = new Map(vehicles.map((v) => [v.id, { ...v }]))
  const tesla = scriptedFetch(answers)
  const tokens = memoryStore()
  let tokensSaved = false
  const counts = new Map<string, number>()
  const confirmations = memoryConfirmStore()
  const settings = memoryClientSettings()
  const badcam: BadcamReader = {
    devices: async () => devices,
    events: async ({ kind, starredOnly, limit }) =>
      events
        .filter((e) => !kind || e.kind === kind.toUpperCase())
        .filter((e) => !starredOnly || e.starred)
        .slice(0, limit),
  }
  const app: McpApp = {
    caller,
    siteUrl: "https://badcam.test",
    now: () => NOW,
    ownerWaitMs: 30,
    badcam,
    confirmations: confirmations.store,
    settings: settings.store,
    vehicles: vehicleService({
      now: () => NOW,
      rateLimit: (key, { max }) => {
        const n = (counts.get(key) ?? 0) + 1
        counts.set(key, n)
        return { allowed: n <= max, retryAfterMs: 60_000 }
      },
      async api() {
        if (!tokensSaved) {
          tokensSaved = true
          await saveTokens(tokens.store, SOURCE, {
            accessToken: "tesla-access",
            refreshToken: "tesla-refresh",
            expiresAt: new Date(Date.now() + 3_600_000),
            scope: "openid vehicle_cmds",
          })
        }
        return {
          store: tokens.store,
          tesla: TESLA,
          source: SOURCE,
          fetcher: tesla.fetcher,
          baseUrl: TESLA.baseUrl,
        }
      },
      store: {
        list: async () => [...rows.values()].map((r) => ({ ...r })),
        get: async (id) => {
          const row = rows.get(id)
          return row ? { ...row } : null
        },
        async saveListed(items, at) {
          for (const item of items) {
            const found = [...rows.values()].find((r) => r.vin === item.vin)
            if (found)
              Object.assign(found, {
                displayName: item.displayName,
                state: item.state,
                stateAt: at,
              })
            else
              rows.set(`veh${rows.size + 1}`, {
                id: `veh${rows.size + 1}`,
                vin: item.vin,
                displayName: item.displayName,
                state: item.state,
                stateAt: at,
                dataJson: null,
                dataAt: null,
              })
          }
        },
        async saveData(id, json, at) {
          Object.assign(rows.get(id)!, {
            dataJson: json,
            dataAt: at,
            state: "online",
            stateAt: at,
          })
        },
        async saveState(id, state, at) {
          Object.assign(rows.get(id)!, { state, stateAt: at })
        },
      },
    }),
  }
  return { app, calls: tesla.calls, rows, confirmations, settings }
}
