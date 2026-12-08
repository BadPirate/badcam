import { describe, expect, it } from "vitest"

import {
  apiCall,
  commandClient,
  listVehicles,
  restTransport,
  vehicleData,
  wakeVehicle,
  type ApiDeps,
} from "./client"
import { maskVin } from "./errors"
import { registerPartner } from "./partner"
import { saveTokens } from "./oauth"
import { memoryStore, scriptedFetch, SOURCE, TESLA } from "./testing"

const VIN = "5YJXCAE20GFABCDEF"

async function deps(answers: [number, unknown][]) {
  const mem = memoryStore()
  await saveTokens(mem.store, SOURCE, {
    accessToken: "acc-secret",
    refreshToken: "ref-secret",
    expiresAt: new Date(Date.now() + 3_600_000),
    scope: "openid",
  })
  const f = scriptedFetch(answers)
  const d: ApiDeps = {
    store: mem.store,
    tesla: TESLA,
    source: SOURCE,
    fetcher: f.fetcher,
    baseUrl: TESLA.baseUrl,
  }
  return { d, ...f, mem }
}

describe("command client", () => {
  it("sends door_lock as an authenticated POST to the EU base", async () => {
    const { d, calls } = await deps([
      [200, { response: { result: true, reason: "" } }],
    ])
    const r = await commandClient(restTransport(d)).run(VIN, {
      command: "door_lock",
    })
    expect(r).toEqual({ ok: true, reason: "" })
    expect(calls[0].url).toBe(
      `https://fleet-api.prd.eu.vn.cloud.tesla.com/api/1/vehicles/${VIN}/command/door_lock`,
    )
    expect(calls[0].init.method).toBe("POST")
    expect(
      (calls[0].init.headers as Record<string, string>).authorization,
    ).toBe("Bearer acc-secret")
  })

  it("builds the bodies", async () => {
    const { d, calls } = await deps([
      [200, { response: { result: true } }],
      [200, { response: { result: true } }],
      [200, { response: { result: true } }],
      [200, { response: { result: true } }],
    ])
    const c = commandClient(restTransport(d))
    await c.run(VIN, { command: "set_temps", driverTemp: 21.5 })
    await c.run(VIN, { command: "set_charge_limit", percent: 80 })
    await c.run(VIN, { command: "set_sentry_mode", on: true })
    await c.run(
      VIN,
      { command: "actuate_trunk", which: "front" },
      { confirmed: true },
    )
    const bodies = calls.map((x) => JSON.parse(String(x.init.body)))
    expect(bodies).toEqual([
      { driver_temp: 21.5, passenger_temp: 21.5 },
      { percent: 80 },
      { on: true },
      { which_trunk: "front" },
    ])
  })

  it("requires confirmation for unlock and trunks, and range-checks values", async () => {
    const { d, calls } = await deps([])
    const c = commandClient(restTransport(d))
    await expect(c.run(VIN, { command: "door_unlock" })).rejects.toThrow(
      /confirm/,
    )
    await expect(
      c.run(VIN, { command: "actuate_trunk", which: "rear" }),
    ).rejects.toThrow(/confirm/)
    await expect(
      c.run(VIN, { command: "set_charge_limit", percent: 20 }),
    ).rejects.toThrow(/50 to 100/)
    await expect(
      c.run(VIN, { command: "set_temps", driverTemp: 40 }),
    ).rejects.toThrow(/15 and 28/)
    expect(calls).toHaveLength(0)
  })

  it("returns the car's refusal reason", async () => {
    const { d } = await deps([
      [200, { response: { result: false, reason: "already_set" } }],
    ])
    const r = await commandClient(restTransport(d)).run(VIN, {
      command: "charge_start",
    })
    expect(r).toEqual({ ok: false, reason: "already_set" })
  })

  it("maps 408 to asleep", async () => {
    const { d } = await deps([
      [408, { error: 'vehicle unavailable: {:error=>"vehicle unavailable:"}' }],
    ])
    await expect(
      commandClient(restTransport(d)).run(VIN, { command: "honk_horn" }),
    ).rejects.toMatchObject({ kind: "asleep", status: 408 })
  })

  it("maps the protocol-required 403 to signed_required with a clear message", async () => {
    const { d } = await deps([
      [
        403,
        {
          error:
            "Tesla Vehicle Command Protocol required, please refer to the documentation here: https://github.com/teslamotors/vehicle-command",
        },
      ],
    ])
    const err = await commandClient(restTransport(d))
      .run(VIN, { command: "door_lock" })
      .catch((e) => e)
    expect(err.kind).toBe("signed_required")
    expect(err.message).toMatch(/signed commands/)
  })

  it("maps a plain 403 to forbidden and 429 to rate_limited", async () => {
    const { d } = await deps([
      [403, { error: "forbidden" }],
      [429, {}],
    ])
    const c = commandClient(restTransport(d))
    await expect(c.run(VIN, { command: "door_lock" })).rejects.toMatchObject({
      kind: "forbidden",
    })
    await expect(c.run(VIN, { command: "door_lock" })).rejects.toMatchObject({
      kind: "rate_limited",
    })
  })

  it("on 401 refreshes once and retries, then reports unauthorized", async () => {
    const { d, calls, mem } = await deps([
      [401, { error: "token expired" }],
      [200, { access_token: "acc-2", refresh_token: "ref-2", expires_in: 100 }],
      [200, { response: { result: true } }],
    ])
    const r = await commandClient(restTransport(d)).run(VIN, {
      command: "door_lock",
    })
    expect(r.ok).toBe(true)
    expect(calls).toHaveLength(3)
    expect(
      (calls[2].init.headers as Record<string, string>).authorization,
    ).toBe("Bearer acc-2")
    expect(mem.saves.length).toBeGreaterThan(1)

    const again = await deps([
      [401, {}],
      [200, { access_token: "a", refresh_token: "r", expires_in: 100 }],
      [401, {}],
    ])
    await expect(
      commandClient(restTransport(again.d)).run(VIN, { command: "door_lock" }),
    ).rejects.toMatchObject({ kind: "unauthorized" })
  })

  it("never puts the token or full VIN in an error message", async () => {
    const { d } = await deps([[500, "oops acc-secret"]])
    const err = await commandClient(restTransport(d))
      .run(VIN, { command: "door_lock" })
      .catch((e) => e)
    expect(err.message).not.toContain("acc-secret")
    expect(err.message).not.toContain(VIN)
    expect(maskVin(VIN)).toBe("…CDEF")
  })
})

describe("data calls", () => {
  it("lists vehicles with their state", async () => {
    const { d, calls } = await deps([
      [
        200,
        {
          response: [
            { vin: VIN, display_name: "Gaans", state: "asleep" },
            { id: 1 },
          ],
        },
      ],
    ])
    expect(await listVehicles(d)).toEqual([
      { vin: VIN, displayName: "Gaans", state: "asleep" },
    ])
    expect(calls[0].init.method).toBe("GET")
    expect(calls[0].url).toMatch(/\/api\/1\/vehicles$/)
  })

  it("asks vehicle_data for the needed endpoints and surfaces asleep", async () => {
    const { d, calls } = await deps([
      [200, { response: { charge_state: {} } }],
      [408, { error: "vehicle unavailable" }],
    ])
    expect(await vehicleData(d, VIN)).toEqual({ charge_state: {} })
    const u = new URL(calls[0].url)
    expect(u.pathname).toBe(`/api/1/vehicles/${VIN}/vehicle_data`)
    expect(u.searchParams.get("endpoints")).toBe(
      "charge_state;climate_state;drive_state;vehicle_state;location_data",
    )
    await expect(vehicleData(d, VIN)).rejects.toMatchObject({ kind: "asleep" })
  })

  it("wake is a POST to wake_up", async () => {
    const { d, calls } = await deps([[200, { response: { state: "online" } }]])
    expect(await wakeVehicle(d, VIN)).toBe("online")
    expect(calls[0].url).toMatch(/\/wake_up$/)
    expect(calls[0].init.method).toBe("POST")
  })

  it("maps 421 (account in another region) to wrong_region naming the region", async () => {
    const { d } = await deps([
      [
        421,
        {
          error:
            "user out of region, use base URL: https://fleet-api.prd.na.vn.cloud.tesla.com, see https://developer.tesla.com/docs/fleet-api/getting-started/regions-countries",
        },
      ],
      [421, {}],
    ])
    const err = await listVehicles(d).catch((e) => e)
    expect(err).toMatchObject({ kind: "wrong_region", status: 421 })
    expect(err.message).toMatch(/set Region to NA/)
    expect(err.message).toMatch(/Register with Tesla/)
    const bare = await listVehicles(d).catch((e) => e)
    expect(bare.kind).toBe("wrong_region")
    expect(bare.message).toMatch(/another region/)
  })

  it("apiCall maps 404", async () => {
    const { d } = await deps([[404, {}]])
    await expect(
      apiCall(d, "GET", "/api/1/x", { what: "X" }),
    ).rejects.toMatchObject({
      kind: "not_found",
    })
  })
})

describe("partner registration", () => {
  it("gets a partner token then posts the domain", async () => {
    const { fetcher, calls } = scriptedFetch([
      [200, { access_token: "partner-tok" }],
      [200, { response: {} }],
    ])
    const r = await registerPartner(TESLA, fetcher)
    expect(r.domain).toBe("badcam.example.com")
    expect(calls[1].url).toBe(
      "https://fleet-api.prd.eu.vn.cloud.tesla.com/api/1/partner_accounts",
    )
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      domain: "badcam.example.com",
    })
    expect(
      (calls[1].init.headers as Record<string, string>).authorization,
    ).toBe("Bearer partner-tok")
  })

  it("shows Tesla's failure and the key URL", async () => {
    const { fetcher } = scriptedFetch([
      [200, { access_token: "partner-tok" }],
      [412, { error: "public key not found" }],
    ])
    const err = await registerPartner(TESLA, fetcher).catch((e) => e)
    expect(err.message).toContain(
      "/.well-known/appspecific/com.tesla.3p.public-key.pem",
    )
    expect(err.message).not.toContain("partner-tok")
  })
})
