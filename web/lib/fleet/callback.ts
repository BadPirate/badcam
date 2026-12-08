import type { EffectiveTesla, Source } from "./config"
import { FleetError } from "./errors"
import {
  exchangeCode,
  saveTokens,
  stateMatches,
  type Fetch,
  type TokenStore,
} from "./oauth"

export type CallbackResult = { ok: true } | { ok: false; error: string }

/**
 * The OAuth callback: checks the state against the one in the cookie, then
 * exchanges the code and stores the sealed tokens. The caller has already
 * checked that this is the signed-in owner.
 */
export async function completeCallback(args: {
  params: URLSearchParams
  cookieState: string | null | undefined
  tesla: EffectiveTesla
  store: TokenStore
  source: Source
  fetcher?: Fetch
  now?: Date
}): Promise<CallbackResult> {
  const { params, tesla } = args
  if (!stateMatches(args.cookieState, params.get("state")))
    return { ok: false, error: "The sign-in state did not match. Start again." }
  const denied = params.get("error")
  if (denied)
    return {
      ok: false,
      error: `Tesla returned an error: ${denied.slice(0, 60).replace(/[^\w .-]/g, "")}.`,
    }
  const code = params.get("code")
  if (!code) return { ok: false, error: "Tesla sent no authorization code." }
  if (!tesla.configured || !tesla.redirectUri)
    return { ok: false, error: "Client id, secret and PUBLIC_URL must be set." }
  try {
    const now = args.now ?? new Date()
    const tokens = await exchangeCode(tesla, code, args.fetcher, now)
    await saveTokens(args.store, args.source, tokens, now)
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof FleetError ? error.message : "Connecting failed.",
    }
  }
}
