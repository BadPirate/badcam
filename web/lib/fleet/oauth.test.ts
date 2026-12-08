import { describe, expect, it } from "vitest"

import { completeCallback } from "./callback"
import { secretBox } from "./config"
import {
  authorizeUrl,
  exchangeCode,
  getAccessToken,
  newState,
  partnerToken,
  saveTokens,
  stateMatches,
  type TokenStore,
} from "./oauth"
import { memoryStore, scriptedFetch, SOURCE, TESLA } from "./testing"

const box = secretBox(SOURCE)
const NOW = new Date("2026-12-08T10:00:00Z")

describe("authorize URL and state", () => {
  it("carries the scopes, redirect and state", () => {
    const url = new URL(authorizeUrl(TESLA, "st4te"))
    expect(url.origin + url.pathname).toBe(
      "https://auth.tesla.com/oauth2/v3/authorize",
    )
    expect(url.searchParams.get("client_id")).toBe("client-id-1")
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://badcam.example.com/api/tesla/callback",
    )
    expect(url.searchParams.get("scope")).toBe(
      "openid offline_access vehicle_device_data vehicle_location vehicle_cmds vehicle_charging_cmds",
    )
    expect(url.searchParams.get("state")).toBe("st4te")
    expect(url.searchParams.get("response_type")).toBe("code")
  })

  it("accepts only the state it issued", () => {
    const s = newState()
    expect(s.length).toBeGreaterThan(20)
    expect(newState()).not.toBe(s)
    expect(stateMatches(s, s)).toBe(true)
    expect(stateMatches(s, "other")).toBe(false)
    expect(stateMatches(s, null)).toBe(false)
    expect(stateMatches(undefined, "x")).toBe(false)
    expect(stateMatches("", "")).toBe(false)
  })
})

describe("callback", () => {
  const args = (over: {
    store: TokenStore
    fetcher: typeof fetch
    cookieState?: string
  }) => ({
    params: new URLSearchParams({ code: "the-code", state: "good" }),
    tesla: TESLA,
    source: SOURCE,
    store: over.store,
    fetcher: over.fetcher,
    cookieState: "cookieState" in over ? over.cookieState : "good",
  })

  it("rejects a wrong or missing state without calling Tesla", async () => {
    const { store } = memoryStore()
    const { fetcher, calls } = scriptedFetch([])
    for (const cookieState of ["bad", undefined]) {
      const r = await completeCallback(args({ store, fetcher, cookieState }))
      expect(r.ok).toBe(false)
    }
    expect(calls).toHaveLength(0)
  })

  it("exchanges the code and stores sealed tokens", async () => {
    const mem = memoryStore()
    const { fetcher, calls } = scriptedFetch([
      [
        200,
        { access_token: "acc-1", refresh_token: "ref-1", expires_in: 28800 },
      ],
    ])
    const r = await completeCallback(args({ store: mem.store, fetcher }))
    expect(r).toEqual({ ok: true })
    const form = new URLSearchParams(String(calls[0].init.body))
    expect(form.get("grant_type")).toBe("authorization_code")
    expect(form.get("code")).toBe("the-code")
    expect(form.get("audience")).toBe(
      "https://fleet-api.prd.eu.vn.cloud.tesla.com",
    )
    expect(form.get("client_secret")).toBe("client-secret-1")
    expect(mem.row.accessTokenSealed).not.toContain("acc-1")
    expect(box.open(mem.row.refreshTokenSealed!)).toBe("ref-1")
  })

  it("records when the account was connected, also over an existing row", async () => {
    const mem = memoryStore({ refreshTokenSealed: null })
    const { fetcher } = scriptedFetch([
      [
        200,
        { access_token: "acc-1", refresh_token: "ref-1", expires_in: 28800 },
      ],
    ])
    const now = new Date("2026-12-08T19:41:00Z")
    const r = await completeCallback({
      ...args({ store: mem.store, fetcher }),
      now,
    })
    expect(r).toEqual({ ok: true })
    expect(mem.saves).toHaveLength(1)
    expect(mem.saves[0].connectedAt).toEqual(now)
  })

  it("reports a Tesla error without echoing secrets", async () => {
    const mem = memoryStore()
    const { fetcher } = scriptedFetch([
      [
        400,
        {
          error: "invalid_grant",
          error_description: "bad the-code client-secret-1",
        },
      ],
    ])
    const r = await completeCallback(args({ store: mem.store, fetcher }))
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain("client-secret-1")
    expect(JSON.stringify(r)).not.toContain("the-code")
  })
})

describe("token refresh and rotation", () => {
  async function seeded(expiresInMs: number) {
    const mem = memoryStore()
    await saveTokens(mem.store, SOURCE, {
      accessToken: "acc-old",
      refreshToken: "ref-old",
      expiresAt: new Date(NOW.getTime() + expiresInMs),
      scope: "openid",
    })
    mem.saves.length = 0
    return mem
  }
  const deps = (
    mem: ReturnType<typeof memoryStore>,
    fetcher: typeof fetch,
  ) => ({
    store: mem.store,
    tesla: TESLA,
    source: SOURCE,
    fetcher,
    now: () => NOW,
  })

  it("uses an unexpired token without calling Tesla", async () => {
    const mem = await seeded(3_600_000)
    const { fetcher, calls } = scriptedFetch([])
    expect(await getAccessToken(deps(mem, fetcher))).toBe("acc-old")
    expect(calls).toHaveLength(0)
  })

  it("refreshes an expired token and persists the rotated refresh token", async () => {
    const mem = await seeded(10_000) // inside the 60 s skew
    const { fetcher, calls } = scriptedFetch([
      [
        200,
        {
          access_token: "acc-new",
          refresh_token: "ref-new",
          expires_in: 28800,
        },
      ],
    ])
    expect(await getAccessToken(deps(mem, fetcher))).toBe("acc-new")
    const form = new URLSearchParams(String(calls[0].init.body))
    expect(form.get("grant_type")).toBe("refresh_token")
    expect(form.get("refresh_token")).toBe("ref-old")
    expect(mem.saves).toHaveLength(1)
    expect(box.open(mem.row.refreshTokenSealed!)).toBe("ref-new")
    expect(box.open(mem.row.accessTokenSealed!)).toBe("acc-new")
    expect(mem.row.tokenExpiresAt!.getTime()).toBe(NOW.getTime() + 28_800_000)
    // a refresh is not a new connection
    expect(mem.saves[0].connectedAt).toBeUndefined()
    // the next call uses the stored token, no second refresh
    expect(await getAccessToken(deps(mem, fetcher))).toBe("acc-new")
    expect(calls).toHaveLength(1)
  })

  it("keeps the old refresh token when Tesla returns none", async () => {
    const mem = await seeded(-1000)
    const { fetcher } = scriptedFetch([
      [200, { access_token: "a2", expires_in: 100 }],
    ])
    await getAccessToken(deps(mem, fetcher))
    expect(box.open(mem.row.refreshTokenSealed!)).toBe("ref-old")
  })

  it("shares one refresh between concurrent callers", async () => {
    const mem = await seeded(-1000)
    const { fetcher, calls } = scriptedFetch([
      [
        200,
        { access_token: "acc-new", refresh_token: "ref-new", expires_in: 100 },
      ],
    ])
    const d = deps(mem, fetcher)
    const [a, b] = await Promise.all([getAccessToken(d), getAccessToken(d)])
    expect([a, b]).toEqual(["acc-new", "acc-new"])
    expect(calls).toHaveLength(1)
  })

  it("does not store anything when the refresh fails", async () => {
    const mem = await seeded(-1000)
    const { fetcher } = scriptedFetch([[401, { error: "login_required" }]])
    await expect(getAccessToken(deps(mem, fetcher))).rejects.toMatchObject({
      kind: "unauthorized",
    })
    expect(mem.saves).toHaveLength(0)
  })

  it("says so when not connected", async () => {
    const mem = memoryStore()
    await expect(
      getAccessToken(deps(mem, scriptedFetch([]).fetcher)),
    ).rejects.toMatchObject({ kind: "not_connected" })
  })
})

describe("partner and code tokens", () => {
  it("asks for a client_credentials token for the region audience", async () => {
    const { fetcher, calls } = scriptedFetch([
      [200, { access_token: "partner" }],
    ])
    expect(await partnerToken(TESLA, fetcher)).toBe("partner")
    expect(calls[0].url).toBe(
      "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token",
    )
    const form = new URLSearchParams(String(calls[0].init.body))
    expect(form.get("grant_type")).toBe("client_credentials")
    expect(form.get("audience")).toBe(TESLA.baseUrl)
  })

  it("rejects an odd token response", async () => {
    const { fetcher } = scriptedFetch([[200, { nope: 1 }]])
    await expect(exchangeCode(TESLA, "c", fetcher)).rejects.toThrow(
      /unexpected/,
    )
  })
})
