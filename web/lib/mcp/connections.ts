// The MCP clients the owner has connected, for Settings, and Disconnect.
import { parseScopeList } from "@kaperkunde/auth"

import { db } from "../db"
import { dbClientSettings } from "./settings"

export type Connection = {
  clientId: string
  name: string
  scopes: string[]
  since: Date
  /** Whether badcam asks the owner before unlock, trunk and frunk. */
  requireConfirm: boolean
}

export async function listConnections(): Promise<Connection[]> {
  const rows = await db.oauthConsent.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      clientId: true,
      scopes: true,
      createdAt: true,
      oauthclient: { select: { name: true } },
    },
  })
  const settings = await dbClientSettings.requireConfirmFor(
    rows.map((r) => r.clientId),
  )
  return rows.map((row) => ({
    clientId: row.clientId,
    name: row.oauthclient.name?.trim() || row.clientId,
    scopes: parseScopeList(row.scopes),
    since: row.createdAt,
    requireConfirm: settings.get(row.clientId) ?? true,
  }))
}

/**
 * Takes a client's access away at once: its consent (checked on every /mcp
 * request, so its live access tokens stop working), its refresh tokens,
 * its open confirmation requests and its settings. The client stays registered; connecting it
 * again asks the owner afresh.
 */
export async function disconnect(clientId: string): Promise<void> {
  await db.$transaction([
    db.oauthConsent.deleteMany({ where: { clientId } }),
    db.oauthAccessToken.deleteMany({ where: { clientId } }),
    db.oauthRefreshToken.deleteMany({ where: { clientId } }),
    db.mcpConfirmation.deleteMany({ where: { clientId } }),
    db.mcpClientSetting.deleteMany({ where: { clientId } }),
  ])
}
