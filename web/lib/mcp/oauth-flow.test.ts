// The whole connect flow, against Better Auth on an in-memory database: the
// discovery documents, the bearer challenge, dynamic registration, authorize
// with PKCE, the owner bridge at login, consent, the token, and /mcp with it.
import { createHash, randomBytes } from "node:crypto"

import { mcpUrls } from "@kaperkunde/auth"
import { discoveryRoute } from "@kaperkunde/auth/preset"
import { parseScopeList } from "@kaperkunde/auth"
import { memoryAdapter } from "better-auth/adapters/memory"
import { beforeAll, describe, expect, it } from "vitest"

import { createOAuthServer } from "../auth/oauth"
import { OWNER_EMAIL } from "../auth/owner-bridge"
import { bearerVerifier, mcpRoute } from "./server"
import type { McpApp, McpCaller } from "./tools"
import { fakeApp } from "./testing"

const SITE = "https://badcam.test"
const urls = mcpUrls({ siteUrl: SITE })
const REDIRECT = "https://client.test/callback"

type Row = Record<string, unknown>
const tables: Record<string, Row[]> = Object.fromEntries(
  [
    "user",
    "session",
    "account",
    "verification",
    "jwks",
    "oauthClient",
    "oauthResource",
    "oauthClientResource",
    "oauthRefreshToken",
    "oauthAccessToken",
    "oauthConsent",
    "oauthClientAssertion",
  ].map((name) => [name, []]),
)

const server = createOAuthServer({
  urls,
  secret: "test-secret-test-secret-test-secret-test-s",
  database: memoryAdapter(tables),
})
const discovery = discoveryRoute(server.handler)

const loadConsent = async (userId: string, clientId: string) =>
  (tables.oauthConsent.find(
    (row) => row.userId === userId && row.clientId === clientId,
  )?.scopes as string | undefined) ?? null

const route = mcpRoute({
  urls,
  verifyBearer: bearerVerifier({
    urls,
    jwks: async () => (await server.api.getJwks()) as { keys: unknown[] },
    loadConsent,
  }),
  async resolveCaller({ userId, clientId, scopes }) {
    const user = tables.user.find((row) => row.id === userId)
    if (!user) return undefined
    if (user.email !== OWNER_EMAIL) return { ok: false, message: "Not you." }
    const client = tables.oauthClient.find((row) => row.clientId === clientId)
    return {
      ok: true,
      caller: {
        userId,
        clientId,
        clientName: (client?.name as string) ?? null,
        scopes,
      },
    }
  },
  appFor: (caller: McpCaller): McpApp => fakeApp({ caller }).app,
})

const rpc = (body: unknown, token?: string) =>
  route(
    new Request(`${SITE}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  )

const call = (name: string, args: Record<string, unknown> = {}, id = 9) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
})

const queryOf = (location: string) => new URL(location, SITE).search.slice(1)

/** Runs register, authorize, login, consent and token for these scopes. */
async function connect(scope: string, grant?: string) {
  const registered = await server.handler(
    new Request(`${SITE}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test client",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  )
  expect(registered.status).toBe(201)
  const { client_id: clientId } = (await registered.json()) as {
    client_id: string
  }

  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const authorize = new URL(`${SITE}/api/auth/oauth2/authorize`)
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope,
    state: "st4te",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: urls.resource,
  }))
    authorize.searchParams.set(k, v)
  const toLogin = await server.handler(new Request(authorize))
  const loginAt = new URL(toLogin.headers.get("location") ?? "", SITE)
  expect(loginAt.pathname).toBe("/login")

  // The login page has checked OWNER_PASSWORD; the bridge starts the session.
  const signedIn = await server.api.signInOwner({
    body: { oauth_query: queryOf(loginAt.toString()) },
    headers: new Headers({ accept: "application/json" }),
    returnHeaders: true,
  })
  const cookie = (signedIn.headers.get("set-cookie") ?? "")
    .split(/,(?=\s*\w+=)/)
    .map((part) => part.split(";")[0].trim())
    .join("; ")
  const toConsent = signedIn.response as { redirect: boolean; url: string }
  expect(toConsent.redirect).toBe(true)
  const consentAt = new URL(toConsent.url, SITE)
  expect(consentAt.pathname).toBe("/oauth/consent")

  const consented = (await server.api.oauth2Consent({
    body: {
      accept: true,
      ...(grant ? { scope: grant } : {}),
      oauth_query: queryOf(consentAt.toString()),
    },
    headers: new Headers({ cookie }),
  })) as { url: string }
  const back = new URL(consented.url)
  expect(back.origin + back.pathname).toBe(REDIRECT)
  expect(back.searchParams.get("state")).toBe("st4te")

  const token = await server.handler(
    new Request(`${SITE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: verifier,
        resource: urls.resource,
      }),
    }),
  )
  expect(token.status).toBe(200)
  const tokens = (await token.json()) as {
    access_token: string
    refresh_token?: string
    scope: string
  }
  return { clientId, ...tokens }
}

describe("discovery", () => {
  it("serves the authorization server metadata at the root, with CORS", async () => {
    const res = await discovery.GET(
      new Request(`${SITE}/.well-known/oauth-authorization-server`),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    const doc = await res.json()
    expect(doc.issuer).toBe(SITE)
    expect(doc.authorization_endpoint).toBe(`${SITE}/api/auth/oauth2/authorize`)
    expect(doc.token_endpoint).toBe(`${SITE}/api/auth/oauth2/token`)
    expect(doc.registration_endpoint).toBe(`${SITE}/api/auth/oauth2/register`)
    expect(doc.code_challenge_methods_supported).toEqual(["S256"])
    expect(doc.grant_types_supported).toEqual(
      expect.arrayContaining(["authorization_code", "refresh_token"]),
    )
    expect(doc.scopes_supported).toEqual(
      expect.arrayContaining(["vehicle:unlock", "offline_access"]),
    )
  })

  it("serves the protected resource metadata for /mcp, byte for byte", async () => {
    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]) {
      const res = await discovery.GET(new Request(`${SITE}${path}`))
      expect(res.status).toBe(200)
      const doc = await res.json()
      expect(doc.resource).toBe(`${SITE}/mcp`)
      expect(doc.authorization_servers).toEqual([SITE])
      expect(doc.scopes_supported).toEqual([
        "badcam:read",
        "vehicle:read",
        "vehicle:command",
        "vehicle:unlock",
      ])
    }
  })

  it("answers a preflight", () => {
    expect(discovery.OPTIONS().status).toBe(204)
  })
})

describe("/mcp without a token", () => {
  it("answers 401 with the challenge that starts sign-in", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    expect(res.status).toBe(401)
    const challenge = res.headers.get("www-authenticate") ?? ""
    expect(challenge).toContain(
      `resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp"`,
    )
    expect(challenge).toContain(
      'scope="badcam:read vehicle:read vehicle:command vehicle:unlock offline_access"',
    )
    expect(res.headers.get("access-control-expose-headers")).toContain(
      "WWW-Authenticate",
    )
  })

  it("refuses a made-up token as invalid_token", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "x")
    expect(res.status).toBe(401)
    expect(res.headers.get("www-authenticate")).toContain(
      'error="invalid_token"',
    )
  })

  it("answers a CORS preflight", async () => {
    const res = await route(new Request(`${SITE}/mcp`, { method: "OPTIONS" }))
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-headers")).toContain(
      "Authorization",
    )
  })
})

describe("connecting a client", () => {
  let session: Awaited<ReturnType<typeof connect>>

  beforeAll(async () => {
    session = await connect(
      "badcam:read vehicle:read vehicle:command vehicle:unlock offline_access",
      "badcam:read vehicle:read offline_access",
    )
  })

  it("issues a signed access token for /mcp and a refresh token, with only the scopes approved", () => {
    expect(session.access_token.split(".")).toHaveLength(3)
    expect(session.refresh_token).toBeTruthy()
    expect(parseScopeList(session.scope).sort()).toEqual([
      "badcam:read",
      "offline_access",
      "vehicle:read",
    ])
    expect(tables.user).toHaveLength(1)
    expect(tables.user[0].email).toBe(OWNER_EMAIL)
  })

  it("lists only the tools the approved scopes allow", async () => {
    const res = await rpc(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      session.access_token,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const names = ((await res.json()).result.tools as { name: string }[])
      .map((t) => t.name)
      .sort()
    expect(names).toEqual([
      "get_device_status",
      "get_vehicle_data",
      "list_events",
      "list_vehicles",
    ])
  })

  it("runs a read tool", async () => {
    const res = await rpc(call("list_vehicles"), session.access_token)
    const body = await res.json()
    expect(body.result.isError).toBeUndefined()
    expect(body.result.content[0].text).toContain("Model X")
  })

  it("asks for the scope (403 insufficient_scope) before a command or unlock", async () => {
    for (const [tool, scope] of [
      ["lock_vehicle", "vehicle:command"],
      ["honk_horn", "vehicle:command"],
      ["unlock_vehicle", "vehicle:unlock"],
      ["open_frunk", "vehicle:unlock"],
    ]) {
      const res = await rpc(call(tool), session.access_token)
      expect(res.status).toBe(403)
      const challenge = res.headers.get("www-authenticate") ?? ""
      expect(challenge).toContain('error="insufficient_scope"')
      expect(challenge).toContain(
        `scope="badcam:read vehicle:read ${scope} offline_access"`,
      )
    }
  })

  it("stops working at once when the owner disconnects the client", async () => {
    const index = tables.oauthConsent.findIndex(
      (row) => row.clientId === session.clientId,
    )
    const [consent] = tables.oauthConsent.splice(index, 1)
    try {
      const res = await rpc(
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
        session.access_token,
      )
      expect(res.status).toBe(401)
    } finally {
      tables.oauthConsent.push(consent)
    }
  })

  it("refreshes the access token", async () => {
    const res = await server.handler(
      new Request(`${SITE}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: session.refresh_token ?? "",
          client_id: session.clientId,
          resource: urls.resource,
        }),
      }),
    )
    expect(res.status).toBe(200)
    const fresh = (await res.json()) as { access_token: string }
    const list = await rpc(
      { jsonrpc: "2.0", id: 4, method: "tools/list" },
      fresh.access_token,
    )
    expect(list.status).toBe(200)
  })
})
