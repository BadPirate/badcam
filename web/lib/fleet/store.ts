// The database side of the Tesla integration.
import { db } from "../db"
import { resolveTesla, type EffectiveTesla } from "./config"
import type { TokenDeps, TokenRow, TokenStore } from "./oauth"
import type { ApiDeps } from "./client"

const ID = "singleton"

export async function getStored() {
  return db.teslaSettings.findUnique({ where: { id: ID } })
}

export async function patchStored(
  data: Partial<{
    clientId: string | null
    clientSecretSealed: string | null
    region: string | null
    publicKeyPem: string | null
    privateKeySealed: string | null
    keyCreatedAt: Date | null
    partnerDomain: string | null
    partnerRegisteredAt: Date | null
    connectedAt: Date | null
  }>,
): Promise<void> {
  await db.teslaSettings.upsert({
    where: { id: ID },
    create: { id: ID, ...data },
    update: data,
  })
}

export async function loadTesla(
  source: Record<string, string | undefined> = process.env,
): Promise<EffectiveTesla> {
  const row = await getStored()
  return resolveTesla(source, {
    clientId: row?.clientId ?? null,
    clientSecretSealed: row?.clientSecretSealed ?? null,
    region: row?.region ?? null,
  })
}

export const tokenStore: TokenStore = {
  async read(): Promise<TokenRow> {
    const row = await getStored()
    return {
      accessTokenSealed: row?.accessTokenSealed ?? null,
      refreshTokenSealed: row?.refreshTokenSealed ?? null,
      tokenExpiresAt: row?.tokenExpiresAt ?? null,
      tokenScope: row?.tokenScope ?? null,
    }
  },
  async save(row) {
    await db.teslaSettings.upsert({
      where: { id: ID },
      // The settings row usually exists already (Save creates it), so the
      // callback's connectedAt must go into the update too.
      create: { id: ID, ...row, connectedAt: row.connectedAt ?? new Date() },
      update: row,
    })
  },
  async clear() {
    await db.teslaSettings.updateMany({
      where: { id: ID },
      data: {
        accessTokenSealed: null,
        refreshTokenSealed: null,
        tokenExpiresAt: null,
        tokenScope: null,
        connectedAt: null,
      },
    })
  },
}

export async function apiDeps(): Promise<ApiDeps & TokenDeps> {
  const tesla = await loadTesla()
  return {
    store: tokenStore,
    tesla,
    source: process.env,
    baseUrl: tesla.baseUrl,
  }
}
