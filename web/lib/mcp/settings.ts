// Per-client MCP settings. Today one: whether badcam asks the owner to approve
// unlock, trunk and frunk on this site first. Default for a client with no
// row: yes.
import { db } from "../db"

export type ClientSettingStore = {
  /** Whether badcam's own confirmation is required for this client. */
  requireConfirm(clientId: string): Promise<boolean>
  setRequireConfirm(clientId: string, value: boolean): Promise<void>
  /** The setting for each of these clients, in one read. */
  requireConfirmFor(clientIds: string[]): Promise<Map<string, boolean>>
}

export const dbClientSettings: ClientSettingStore = {
  async requireConfirm(clientId) {
    const row = await db.mcpClientSetting.findUnique({
      where: { clientId },
      select: { requireConfirm: true },
    })
    return row?.requireConfirm ?? true
  },
  async setRequireConfirm(clientId, value) {
    await db.mcpClientSetting.upsert({
      where: { clientId },
      create: { clientId, requireConfirm: value },
      update: { requireConfirm: value },
    })
  },
  async requireConfirmFor(clientIds) {
    const rows = await db.mcpClientSetting.findMany({
      where: { clientId: { in: clientIds } },
      select: { clientId: true, requireConfirm: true },
    })
    const found = new Map(rows.map((r) => [r.clientId, r.requireConfirm]))
    return new Map(clientIds.map((id) => [id, found.get(id) ?? true]))
  },
}

export function memoryClientSettings() {
  const rows = new Map<string, boolean>()
  const store: ClientSettingStore = {
    requireConfirm: async (id) => rows.get(id) ?? true,
    setRequireConfirm: async (id, value) => void rows.set(id, value),
    requireConfirmFor: async (ids) =>
      new Map(ids.map((id) => [id, rows.get(id) ?? true])),
  }
  return { store, rows }
}
