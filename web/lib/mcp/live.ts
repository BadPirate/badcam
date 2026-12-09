// The MCP route as the app runs it: the OAuth server's keys, the consent rows,
// the owner check and the real services. Null while PUBLIC_URL is unset.
import { OWNER_EMAIL } from "../auth/owner-bridge"
import { getOAuthServer, siteMcpUrls, type OAuthServer } from "../auth/oauth"
import { db } from "../db"
import { vehicleService } from "../fleet/service"
import { dbBadcamReader } from "./badcam"
import { dbConfirmStore } from "./confirm"
import { dbClientSettings } from "./settings"
import { bearerVerifier, mcpRoute } from "./server"

/** The scopes the owner still allows a client, or null once disconnected. */
export async function loadConsent(
  userId: string,
  clientId: string,
): Promise<string | null> {
  const row = await db.oauthConsent.findFirst({
    where: { userId, clientId },
    orderBy: { updatedAt: "desc" },
    select: { scopes: true },
  })
  return row?.scopes ?? null
}

let held: { server: OAuthServer; route: ReturnType<typeof mcpRoute> } | null =
  null

export function liveMcpRoute(): ReturnType<typeof mcpRoute> | null {
  const server = getOAuthServer()
  const urls = siteMcpUrls()
  if (!server || !urls) return null
  if (held?.server === server) return held.route
  const route = mcpRoute({
    urls,
    verifyBearer: bearerVerifier({
      urls,
      jwks: async () => (await server.api.getJwks()) as { keys: unknown[] },
      loadConsent,
    }),
    async resolveCaller({ userId, clientId, scopes }) {
      const user = await db.user.findUnique({
        where: { id: userId },
        select: { email: true },
      })
      if (!user) return undefined
      if (user.email !== OWNER_EMAIL)
        return { ok: false, message: "Only this badcam's owner can use it." }
      const client = await db.oauthClient.findUnique({
        where: { clientId },
        select: { name: true, disabled: true },
      })
      if (!client || client.disabled) return undefined
      return {
        ok: true,
        caller: { userId, clientId, clientName: client.name, scopes },
      }
    },
    appFor: (caller) => ({
      caller,
      siteUrl: urls.issuer,
      vehicles: vehicleService(),
      badcam: dbBadcamReader,
      confirmations: dbConfirmStore,
      settings: dbClientSettings,
    }),
  })
  held = { server, route }
  return route
}
