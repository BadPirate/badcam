// What a connected MCP client may do, in the owner's words. Pure: the consent
// page, Settings, the MCP route and the OAuth server all read these.
import type { ScopeInfo } from "@kaperkunde/mcp/next"

export const SCOPE = {
  badcamRead: "badcam:read",
  vehicleRead: "vehicle:read",
  vehicleCommand: "vehicle:command",
  vehicleUnlock: "vehicle:unlock",
} as const

export type McpScope = (typeof SCOPE)[keyof typeof SCOPE]

/** The scopes the MCP server knows, in the order the consent page lists them. */
export const MCP_SCOPES: readonly McpScope[] = [
  SCOPE.badcamRead,
  SCOPE.vehicleRead,
  SCOPE.vehicleCommand,
  SCOPE.vehicleUnlock,
]

/**
 * What the OAuth server offers: the MCP scopes and offline_access, without
 * which a client gets no refresh token and has to sign in again every hour.
 */
export const OAUTH_SCOPES: readonly string[] = [...MCP_SCOPES, "offline_access"]

export const SCOPE_INFO: readonly ScopeInfo[] = [
  {
    scope: SCOPE.badcamRead,
    label: "See your badcam footage and device",
    caption:
      "Recent Sentry and dashcam events with their upload and stitch status and links to this site, and the Pi's last ping: battery, card space, USB link, last seen.",
  },
  {
    scope: SCOPE.vehicleRead,
    label: "Read your Tesla's data",
    caption:
      "The vehicle list and the last vehicle data (battery, charging, climate, lock and Sentry state, location). It may ask Tesla for fresh data, but never wakes the car to do so.",
  },
  {
    scope: SCOPE.vehicleCommand,
    label: "Send everyday commands to your Tesla",
    caption:
      "Wake it, climate on or off, set the temperature, set the charge limit, start or stop charging, Sentry on or off, lock, honk and flash the lights.",
  },
  {
    scope: SCOPE.vehicleUnlock,
    label: "Unlock your Tesla and open the trunk or frunk",
    caption:
      "By default you confirm on this site first: the app gets a link and nothing opens until you approve it. You can change this per app under Settings.",
  },
  {
    scope: "offline_access",
    label: "Stay connected",
    caption:
      "Keep access without asking you to sign in every hour, until you disconnect the app under Settings.",
  },
]
