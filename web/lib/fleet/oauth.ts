// OAuth with Tesla: authorize URL, state, code exchange, and refresh with the
// rotating refresh token. Pure of Next and of the database: the token store
// and fetch are passed in, so tests run with fakes.
import { randomBytes } from "node:crypto"
import { redact, safeEqual } from "@kaperkunde/security"

import {
  AUTH_HOST,
  SCOPES,
  TOKEN_URL,
  secretBox,
  type EffectiveTesla,
  type Source,
} from "./config"
import { FleetError } from "./errors"

export type Fetch = typeof fetch

export const STATE_COOKIE = "badcam_tesla_state"
export const STATE_SECONDS = 600

export const newState = () => randomBytes(24).toString("base64url")

/** Whether the state in the callback is the one we issued. */
export function stateMatches(
  expected: string | null | undefined,
  given: string | null | undefined,
): boolean {
  if (!expected || !given) return false
  return safeEqual(given, expected)
}

export function authorizeUrl(tesla: EffectiveTesla, state: string): string {
  const url = new URL(`${AUTH_HOST}/oauth2/v3/authorize`)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("client_id", tesla.clientId)
  url.searchParams.set("redirect_uri", tesla.redirectUri)
  url.searchParams.set("scope", SCOPES.join(" "))
  url.searchParams.set("state", state)
  url.searchParams.set("prompt_missing_scopes", "true")
  return url.toString()
}

/** What is kept of a token response, sealed where it is stored. */
export type Tokens = {
  accessToken: string
  refreshToken: string
  expiresAt: Date
  scope: string
}

export type TokenRow = {
  accessTokenSealed: string | null
  refreshTokenSealed: string | null
  tokenExpiresAt: Date | null
  tokenScope: string | null
  /** Set only when the owner granted access (the callback), not on a refresh. */
  connectedAt?: Date
}

export type TokenStore = {
  read(): Promise<TokenRow>
  /** Replaces the stored tokens, and connectedAt when the row carries it. */
  save(row: TokenRow): Promise<void>
  clear(): Promise<void>
}

async function postToken(
  fetcher: Fetch,
  form: Record<string, string>,
  secrets: string[],
): Promise<Record<string, unknown>> {
  let res: Response
  try {
    res = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      cache: "no-store",
    })
  } catch {
    throw new FleetError("network", 0, "Could not reach Tesla.")
  }
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const code =
      typeof body.error === "string" ? body.error : `HTTP ${res.status}`
    const detail =
      typeof body.error_description === "string"
        ? `: ${body.error_description}`
        : ""
    const kind =
      res.status === 401 ||
      body.error === "login_required" ||
      body.error === "invalid_grant"
        ? "unauthorized"
        : "other"
    throw new FleetError(
      kind,
      res.status,
      redact(`Tesla token request failed (${code}${detail}).`, secrets),
    )
  }
  return body
}

function toTokens(
  body: Record<string, unknown>,
  now: Date,
  previousRefresh?: string,
): Tokens {
  const accessToken =
    typeof body.access_token === "string" ? body.access_token : ""
  const refreshToken =
    typeof body.refresh_token === "string"
      ? body.refresh_token
      : (previousRefresh ?? "")
  const seconds = Number(body.expires_in)
  if (!accessToken || !refreshToken || !Number.isFinite(seconds))
    throw new FleetError(
      "other",
      200,
      "Tesla returned an unexpected token response.",
    )
  return {
    accessToken,
    refreshToken,
    expiresAt: new Date(now.getTime() + seconds * 1000),
    scope: typeof body.scope === "string" ? body.scope : SCOPES.join(" "),
  }
}

export async function exchangeCode(
  tesla: EffectiveTesla,
  code: string,
  fetcher: Fetch = fetch,
  now = new Date(),
): Promise<Tokens> {
  const body = await postToken(
    fetcher,
    {
      grant_type: "authorization_code",
      client_id: tesla.clientId,
      client_secret: tesla.clientSecret,
      code,
      audience: tesla.baseUrl,
      redirect_uri: tesla.redirectUri,
    },
    [tesla.clientSecret, code],
  )
  return toTokens(body, now)
}

export async function refreshTokens(
  tesla: EffectiveTesla,
  refreshToken: string,
  fetcher: Fetch = fetch,
  now = new Date(),
): Promise<Tokens> {
  const body = await postToken(
    fetcher,
    {
      grant_type: "refresh_token",
      client_id: tesla.clientId,
      refresh_token: refreshToken,
    },
    [tesla.clientSecret, refreshToken],
  )
  return toTokens(body, now, refreshToken)
}

/** The partner (client_credentials) token, used only to register the domain. */
export async function partnerToken(
  tesla: EffectiveTesla,
  fetcher: Fetch = fetch,
): Promise<string> {
  const body = await postToken(
    fetcher,
    {
      grant_type: "client_credentials",
      client_id: tesla.clientId,
      client_secret: tesla.clientSecret,
      audience: tesla.baseUrl,
      scope: SCOPES.filter((s) => s !== "offline_access").join(" "),
    },
    [tesla.clientSecret],
  )
  if (typeof body.access_token !== "string")
    throw new FleetError("other", 200, "Tesla returned no partner token.")
  return body.access_token
}

export async function saveTokens(
  store: TokenStore,
  source: Source,
  tokens: Tokens,
  connectedAt?: Date,
): Promise<void> {
  const box = secretBox(source)
  await store.save({
    accessTokenSealed: box.seal(tokens.accessToken),
    refreshTokenSealed: box.seal(tokens.refreshToken),
    tokenExpiresAt: tokens.expiresAt,
    tokenScope: tokens.scope,
    ...(connectedAt ? { connectedAt } : {}),
  })
}

const SKEW_MS = 60_000
let inflight: Promise<string> | null = null

export type TokenDeps = {
  store: TokenStore
  tesla: EffectiveTesla
  source: Source
  fetcher?: Fetch
  now?: () => Date
}

/**
 * A valid access token. Refresh tokens are single use, so the rotated one is
 * persisted before the new access token is handed out, and concurrent callers
 * in this process share one refresh. `force` refreshes even if unexpired (a
 * 401 from the API).
 */
export function getAccessToken(
  deps: TokenDeps,
  force = false,
): Promise<string> {
  if (inflight) return inflight
  const run = doGetAccessToken(deps, force).finally(() => {
    inflight = null
  })
  inflight = run
  return run
}

async function doGetAccessToken(
  deps: TokenDeps,
  force: boolean,
): Promise<string> {
  const { store, tesla, source } = deps
  const now = deps.now ?? (() => new Date())
  const box = secretBox(source)
  const row = await store.read()
  if (!row.refreshTokenSealed)
    throw new FleetError(
      "not_connected",
      0,
      "Tesla is not connected. Connect the account in Settings.",
    )
  if (
    !force &&
    row.accessTokenSealed &&
    row.tokenExpiresAt &&
    row.tokenExpiresAt.getTime() - SKEW_MS > now().getTime()
  ) {
    try {
      return box.open(row.accessTokenSealed)
    } catch {
      // fall through and refresh
    }
  }
  if (!tesla.clientId)
    throw new FleetError(
      "not_configured",
      0,
      "Tesla client id is not configured.",
    )
  let refresh: string
  try {
    refresh = box.open(row.refreshTokenSealed)
  } catch {
    throw new FleetError(
      "unauthorized",
      0,
      "The stored Tesla tokens cannot be read (the secret key changed). Connect the account again.",
    )
  }
  const tokens = await refreshTokens(
    tesla,
    refresh,
    deps.fetcher ?? fetch,
    now(),
  )
  await saveTokens(store, source, tokens)
  return tokens.accessToken
}
