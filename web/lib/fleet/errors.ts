export type FleetErrorKind =
  | "not_configured"
  | "not_connected"
  | "unauthorized" // 401: token refused, connect again
  | "forbidden" // 403: missing scope or vehicle not shared
  | "signed_required" // the car wants the Vehicle Command Protocol
  | "asleep" // 408: asleep or offline, needs an explicit wake
  | "rate_limited" // 429
  | "wrong_region" // 421: the account lives in another Fleet API region
  | "not_found"
  | "network"
  | "other"

/** An error whose message is safe to show and to log (no tokens, no full VIN). */
export class FleetError extends Error {
  constructor(
    readonly kind: FleetErrorKind,
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "FleetError"
  }
}

export const maskVin = (vin: string) =>
  vin.length > 4 ? `…${vin.slice(-4)}` : "…"
