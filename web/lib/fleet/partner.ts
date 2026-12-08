import { redact } from "@kaperkunde/security"

import { mapError } from "./client"
import type { EffectiveTesla } from "./config"
import { FleetError } from "./errors"
import { partnerToken, type Fetch } from "./oauth"

export type RegisterResult = { domain: string; message: string }

/** client_credentials token, then POST /api/1/partner_accounts for the site's own domain. */
export async function registerPartner(
  tesla: EffectiveTesla,
  fetcher: Fetch = fetch,
): Promise<RegisterResult> {
  if (!tesla.configured)
    throw new FleetError(
      "not_configured",
      0,
      "Set the Tesla client id and secret first.",
    )
  if (!tesla.domain)
    throw new FleetError(
      "not_configured",
      0,
      "PUBLIC_URL is not set, so the domain is unknown.",
    )
  const token = await partnerToken(tesla, fetcher)
  let res: Response
  try {
    res = await fetcher(new URL("/api/1/partner_accounts", tesla.baseUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ domain: tesla.domain }),
      cache: "no-store",
    })
  } catch {
    throw new FleetError("network", 0, "Could not reach Tesla.")
  }
  const raw = await res.text()
  let body: unknown = raw
  try {
    body = JSON.parse(raw)
  } catch {
    // keep text
  }
  if (!res.ok) {
    const err = mapError(res.status, body, "Registering the domain")
    throw new FleetError(
      err.kind,
      err.status,
      redact(
        `${err.message} Tesla must be able to fetch ${tesla.publicKeyUrl}.`,
        [token],
      ),
    )
  }
  return {
    domain: tesla.domain,
    message: `Registered ${tesla.domain} in region ${tesla.region.toUpperCase()}.`,
  }
}
