// The Fleet API client: authenticated requests, vehicle list and data, wake,
// and a command client over a swappable transport. A pre-2021 Model X takes
// plain REST commands (RestCommandTransport). A newer car needs signed
// commands: add a transport that sends the same call to tesla-http-proxy
// (same paths and bodies, different base URL) and pass it to commandClient.
import { redact } from "@kaperkunde/security"

import { FleetError, maskVin } from "./errors"
import { getAccessToken, type Fetch, type TokenDeps } from "./oauth"

export type ApiDeps = TokenDeps & { baseUrl: string }

export const SIGNED_MESSAGE =
  "This car requires signed commands (Tesla Vehicle Command Protocol). The REST commands used here do not work for it; a tesla-http-proxy transport and a paired virtual key are needed."

type Json = Record<string, unknown>

/**
 * 421: the Tesla account lives in another region than the one set here. That
 * is the account's region, not where the car is (a US account with a car in
 * the Netherlands is NA). Tesla names the right base URL in the error.
 */
function wrongRegion(text: string): FleetError {
  const match = /fleet-api\.prd\.([a-z]+)\.vn\.cloud\.tesla\.com/i.exec(text)
  const region = match ? match[1].toUpperCase() : null
  const which = region ? `the ${region} region` : "another region"
  const set = region ? `set Region to ${region}` : "change Region"
  return new FleetError(
    "wrong_region",
    421,
    `Your Tesla account is in ${which}. In Settings, ${set}, press Register with Tesla, then Reconnect Tesla account.`,
  )
}

/** Maps a failed Fleet API answer to an error with a message fit to show. */
export function mapError(
  status: number,
  body: unknown,
  what: string,
): FleetError {
  const text =
    typeof body === "string"
      ? body
      : body && typeof body === "object"
        ? String((body as Json).error ?? (body as Json).message ?? "")
        : ""
  const lower = text.toLowerCase()
  if (status === 408)
    return new FleetError(
      "asleep",
      status,
      "The car is asleep or offline. Press Wake and try again.",
    )
  if (status === 401)
    return new FleetError(
      "unauthorized",
      status,
      "Tesla refused the access token. Connect the account again in Settings.",
    )
  if (
    lower.includes("command protocol") ||
    lower.includes("signed command") ||
    lower.includes("vehicle-command")
  )
    return new FleetError("signed_required", status, SIGNED_MESSAGE)
  if (status === 403)
    return new FleetError(
      "forbidden",
      status,
      "Tesla refused this (403). Check the granted scopes and that the account owns the car.",
    )
  if (status === 421) return wrongRegion(text)
  if (status === 429)
    return new FleetError(
      "rate_limited",
      status,
      "Tesla's rate limit was hit. Wait a minute.",
    )
  if (status === 404)
    return new FleetError("not_found", status, `${what}: not found.`)
  return new FleetError(
    "other",
    status,
    `${what} failed (HTTP ${status}${text ? `: ${text.slice(0, 160)}` : ""}).`,
  )
}

/** One authenticated call; a 401 refreshes the token once and retries. */
export async function apiCall(
  deps: ApiDeps,
  method: "GET" | "POST",
  path: string,
  options: { body?: Json; query?: Record<string, string>; what: string },
): Promise<unknown> {
  const fetcher: Fetch = deps.fetcher ?? fetch
  const url = new URL(path, deps.baseUrl)
  for (const [k, v] of Object.entries(options.query ?? {}))
    url.searchParams.set(k, v)
  for (const attempt of [0, 1]) {
    const token = await getAccessToken(deps, attempt === 1)
    let res: Response
    try {
      res = await fetcher(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(options.body ? { "content-type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        cache: "no-store",
      })
    } catch {
      throw new FleetError("network", 0, "Could not reach Tesla.")
    }
    if (res.status === 401 && attempt === 0) continue
    const raw = await res.text()
    let body: unknown = raw
    try {
      body = JSON.parse(raw)
    } catch {
      // keep the text
    }
    if (!res.ok) {
      const err = mapError(res.status, body, options.what)
      throw new FleetError(err.kind, err.status, redact(err.message, [token]))
    }
    return body
  }
  throw new FleetError("unauthorized", 401, "Tesla refused the access token.")
}

export type VehicleListItem = {
  vin: string
  displayName: string | null
  state: string | null
}

/** Lists the account's vehicles. This call does not wake the car. */
export async function listVehicles(deps: ApiDeps): Promise<VehicleListItem[]> {
  const body = (await apiCall(deps, "GET", "/api/1/vehicles", {
    what: "Listing vehicles",
  })) as Json
  const rows = Array.isArray(body.response) ? (body.response as Json[]) : []
  return rows
    .filter((r) => typeof r.vin === "string")
    .map((r) => ({
      vin: r.vin as string,
      displayName: typeof r.display_name === "string" ? r.display_name : null,
      state: typeof r.state === "string" ? r.state : null,
    }))
}

export const DATA_ENDPOINTS = [
  "charge_state",
  "climate_state",
  "drive_state",
  "vehicle_state",
  "location_data",
] as const

/** A live vehicle_data call. An asleep car answers 408 (asleep); it is never woken here. */
export async function vehicleData(deps: ApiDeps, vin: string): Promise<Json> {
  const body = (await apiCall(
    deps,
    "GET",
    `/api/1/vehicles/${encodeURIComponent(vin)}/vehicle_data`,
    {
      query: { endpoints: DATA_ENDPOINTS.join(";") },
      what: "Reading vehicle data",
    },
  )) as Json
  const response = body.response
  if (!response || typeof response !== "object")
    throw new FleetError("other", 200, "Tesla returned no vehicle data.")
  return response as Json
}

/** The explicit wake. Costs more than a command; only the Wake button calls it. */
export async function wakeVehicle(
  deps: ApiDeps,
  vin: string,
): Promise<string | null> {
  const body = (await apiCall(
    deps,
    "POST",
    `/api/1/vehicles/${encodeURIComponent(vin)}/wake_up`,
    { what: "Waking the car" },
  )) as Json
  const r = body.response as Json | undefined
  return r && typeof r.state === "string" ? r.state : null
}

// ---------------------------------------------------------------- commands

export type CommandName =
  | "door_lock"
  | "door_unlock"
  | "auto_conditioning_start"
  | "auto_conditioning_stop"
  | "set_temps"
  | "set_charge_limit"
  | "charge_start"
  | "charge_stop"
  | "set_sentry_mode"
  | "actuate_trunk"
  | "honk_horn"
  | "flash_lights"

/** Commands that must be confirmed by the owner before they are sent. */
export const CONFIRM_COMMANDS: readonly CommandName[] = [
  "door_unlock",
  "actuate_trunk",
]

export type CommandResult = { ok: boolean; reason: string }

export type CommandTransport = {
  send(vin: string, command: CommandName, body: Json): Promise<CommandResult>
}

export function restTransport(deps: ApiDeps): CommandTransport {
  return {
    async send(vin, command, body) {
      const res = (await apiCall(
        deps,
        "POST",
        `/api/1/vehicles/${encodeURIComponent(vin)}/command/${command}`,
        { body, what: `Command ${command} for ${maskVin(vin)}` },
      )) as Json
      const r = (res.response ?? {}) as Json
      return {
        ok: r.result === true,
        reason: typeof r.reason === "string" ? r.reason : "",
      }
    },
  }
}

export type CommandInput =
  | {
      command:
        | "door_lock"
        | "door_unlock"
        | "auto_conditioning_start"
        | "auto_conditioning_stop"
        | "charge_start"
        | "charge_stop"
        | "honk_horn"
        | "flash_lights"
    }
  | { command: "set_temps"; driverTemp: number; passengerTemp?: number }
  | { command: "set_charge_limit"; percent: number }
  | { command: "set_sentry_mode"; on: boolean }
  | { command: "actuate_trunk"; which: "front" | "rear" }

export function commandBody(input: CommandInput): Json {
  switch (input.command) {
    case "set_temps":
      return {
        driver_temp: input.driverTemp,
        passenger_temp: input.passengerTemp ?? input.driverTemp,
      }
    case "set_charge_limit":
      return { percent: input.percent }
    case "set_sentry_mode":
      return { on: input.on }
    case "actuate_trunk":
      return { which_trunk: input.which }
    default:
      return {}
  }
}

/** Range checks the car would enforce anyway; null when valid. */
export function validateCommand(input: CommandInput): string | null {
  if (input.command === "set_temps") {
    for (const t of [input.driverTemp, input.passengerTemp ?? input.driverTemp])
      if (!Number.isFinite(t) || t < 15 || t > 28)
        return "Temperature must be between 15 and 28 °C."
  }
  if (input.command === "set_charge_limit") {
    if (
      !Number.isInteger(input.percent) ||
      input.percent < 50 ||
      input.percent > 100
    )
      return "Charge limit must be a whole number from 50 to 100."
  }
  return null
}

export function commandClient(transport: CommandTransport) {
  return {
    async run(
      vin: string,
      input: CommandInput,
      options: { confirmed?: boolean } = {},
    ): Promise<CommandResult> {
      if (CONFIRM_COMMANDS.includes(input.command) && !options.confirmed)
        throw new FleetError(
          "other",
          0,
          "This command needs to be confirmed first.",
        )
      const invalid = validateCommand(input)
      if (invalid) throw new FleetError("other", 0, invalid)
      return transport.send(vin, input.command, commandBody(input))
    },
  }
}
