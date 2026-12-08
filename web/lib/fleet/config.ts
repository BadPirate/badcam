// Pure: merges the TESLA_* environment with the admin overrides stored in the
// database, and derives the URLs Tesla needs from PUBLIC_URL. Nothing here
// touches the database or the network, and nothing returns a secret to a
// caller that renders it.
import { createSecretBox } from "@kaperkunde/security"

import { publicUrlFrom } from "../env"

export const SECRET_KEY_VARIABLE = "SETTINGS_SECRET_KEY"
export const SECRET_LABEL = "badcam:tesla"

export const AUTH_HOST = "https://auth.tesla.com"
/** Token calls go here in every region. */
export const TOKEN_URL =
  "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token"

export const REGIONS = {
  eu: "https://fleet-api.prd.eu.vn.cloud.tesla.com",
  na: "https://fleet-api.prd.na.vn.cloud.tesla.com",
} as const
export type Region = keyof typeof REGIONS

export const SCOPES = [
  "openid",
  "offline_access",
  "vehicle_device_data",
  "vehicle_location",
  "vehicle_cmds",
  "vehicle_charging_cmds",
] as const

export const CALLBACK_PATH = "/api/tesla/callback"
export const PUBLIC_KEY_PATH =
  "/.well-known/appspecific/com.tesla.3p.public-key.pem"

export type Source = Record<string, string | undefined>

export const secretBox = (source: Source) =>
  createSecretBox({
    keyVariable: SECRET_KEY_VARIABLE,
    label: SECRET_LABEL,
    env: source,
  })

export function regionFrom(value: string | null | undefined): Region | null {
  const v = value?.trim().toLowerCase()
  return v === "eu" || v === "na" ? v : null
}

/** What the admin stored; null means "use the environment". */
export type TeslaOverrides = {
  clientId: string | null
  clientSecretSealed: string | null
  region: string | null
}

export type SecretState = "env" | "custom" | "unset" | "unreadable"

export type EffectiveTesla = {
  clientId: string
  /** Never render it. Empty when unset or unreadable. */
  clientSecret: string
  region: Region
  baseUrl: string
  /** Hostname of PUBLIC_URL, or "" when it is unset. */
  domain: string
  /** PUBLIC_URL's origin without a trailing slash, or "". */
  siteUrl: string
  redirectUri: string
  publicKeyUrl: string
  sources: {
    clientId: "env" | "custom" | "unset"
    region: "env" | "custom" | "default"
  }
  secret: SecretState
  keyConfigured: boolean
  /** Client id and secret are both present. */
  configured: boolean
}

const clean = (v: string | null | undefined) => v?.trim() || undefined

export function resolveTesla(
  source: Source,
  overrides: TeslaOverrides,
): EffectiveTesla {
  const box = secretBox(source)
  const customId = clean(overrides.clientId)
  const envId = clean(source.TESLA_CLIENT_ID)
  const clientId = customId ?? envId ?? ""

  let clientSecret = ""
  let secret: SecretState = "unset"
  if (overrides.clientSecretSealed) {
    try {
      clientSecret = box.open(overrides.clientSecretSealed)
      secret = "custom"
    } catch {
      secret = "unreadable"
    }
  } else if (clean(source.TESLA_CLIENT_SECRET)) {
    clientSecret = source.TESLA_CLIENT_SECRET!.trim()
    secret = "env"
  }

  const customRegion = regionFrom(overrides.region)
  const envRegion = regionFrom(source.TESLA_REGION)
  const region = customRegion ?? envRegion ?? "eu"

  const siteUrl = publicUrlFrom(source.PUBLIC_URL)
  let domain = ""
  if (siteUrl) domain = new URL(siteUrl).hostname

  return {
    clientId,
    clientSecret,
    region,
    baseUrl: REGIONS[region],
    domain,
    siteUrl,
    redirectUri: siteUrl ? `${new URL(siteUrl).origin}${CALLBACK_PATH}` : "",
    publicKeyUrl: domain ? `${new URL(siteUrl).origin}${PUBLIC_KEY_PATH}` : "",
    sources: {
      clientId: customId ? "custom" : envId ? "env" : "unset",
      region: customRegion ? "custom" : envRegion ? "env" : "default",
    },
    secret,
    keyConfigured: box.configured(),
    configured: Boolean(clientId && clientSecret),
  }
}
