// Fakes for the Fleet tests: an in-memory token store and a scripted fetch.
import { resolveTesla } from "./config"
import type { TokenRow, TokenStore } from "./oauth"

export const KEY = Buffer.alloc(32, 9).toString("base64")
export const SOURCE = {
  SETTINGS_SECRET_KEY: KEY,
  TESLA_CLIENT_ID: "client-id-1",
  TESLA_CLIENT_SECRET: "client-secret-1",
  PUBLIC_URL: "https://badcam.example.com",
}
export const TESLA = resolveTesla(SOURCE, {
  clientId: null,
  clientSecretSealed: null,
  region: null,
})

export function memoryStore(initial?: Partial<TokenRow>) {
  let row: TokenRow = {
    accessTokenSealed: null,
    refreshTokenSealed: null,
    tokenExpiresAt: null,
    tokenScope: null,
    ...initial,
  }
  const saves: TokenRow[] = []
  const store: TokenStore = {
    read: async () => row,
    save: async (r) => {
      row = r
      saves.push(r)
    },
    clear: async () => {
      row = {
        accessTokenSealed: null,
        refreshTokenSealed: null,
        tokenExpiresAt: null,
        tokenScope: null,
      }
    },
  }
  return {
    store,
    saves,
    get row() {
      return row
    },
  }
}

export type Call = { url: string; init: RequestInit }

/** A fetch that answers from a queue of [status, body] and records calls. */
export function scriptedFetch(answers: [number, unknown][]) {
  const calls: Call[] = []
  const queue = [...answers]
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    calls.push({ url: String(input), init })
    const next = queue.shift()
    if (!next) throw new Error("unexpected fetch")
    const [status, body] = next
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      {
        status,
      },
    )
  }) as typeof fetch
  return { fetcher, calls }
}
