// The owner's OK for the tools that open the car (unlock, trunk, frunk). A
// tool call files a request and answers with a link; the owner opens it on
// this site (signed in) and approves or declines; the tool, called again with
// the request's id, waits a while for that answer and then sends the command
// once. A request belongs to one client, one action and one car, is good
// once, and lapses after ten minutes.
import { randomBytes } from "node:crypto"

import { db } from "../db"

export const CONFIRM_ACTIONS = ["unlock", "open_trunk", "open_frunk"] as const
export type ConfirmAction = (typeof CONFIRM_ACTIONS)[number]

export const CONFIRM_TTL_MS = 10 * 60_000

export const ACTION_WORDS: Record<ConfirmAction, string> = {
  unlock: "Unlock the car",
  open_trunk: "Open the trunk",
  open_frunk: "Open the frunk",
}

export type ConfirmStatus = "pending" | "approved" | "declined" | "used"

export type Confirmation = {
  id: string
  clientId: string
  clientName: string | null
  action: string
  vehicleId: string
  status: string
  createdAt: Date
  expiresAt: Date
  decidedAt: Date | null
  usedAt: Date | null
}

export type ConfirmStore = {
  create(input: {
    clientId: string
    clientName: string | null
    action: ConfirmAction
    vehicleId: string
    now: Date
  }): Promise<Confirmation>
  get(id: string): Promise<Confirmation | null>
  /** Approve or decline a pending, unexpired request. False when it was not. */
  decide(id: string, approve: boolean, now: Date): Promise<boolean>
  /** Spend an approved request. False when it was not approved, or already spent. */
  use(id: string, now: Date): Promise<boolean>
}

export const newConfirmationId = () => randomBytes(24).toString("base64url")

export const isExpired = (c: Confirmation, now: Date) =>
  c.status === "pending" && c.expiresAt.getTime() <= now.getTime()

export const dbConfirmStore: ConfirmStore = {
  create: ({ clientId, clientName, action, vehicleId, now }) =>
    db.mcpConfirmation.create({
      data: {
        id: newConfirmationId(),
        clientId,
        clientName: clientName?.slice(0, 255) ?? null,
        action,
        vehicleId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + CONFIRM_TTL_MS),
      },
    }),
  get: (id) => db.mcpConfirmation.findUnique({ where: { id } }),
  async decide(id, approve, now) {
    const { count } = await db.mcpConfirmation.updateMany({
      where: { id, status: "pending", expiresAt: { gt: now } },
      data: { status: approve ? "approved" : "declined", decidedAt: now },
    })
    return count === 1
  },
  async use(id, now) {
    const { count } = await db.mcpConfirmation.updateMany({
      where: { id, status: "approved" },
      data: { status: "used", usedAt: now },
    })
    return count === 1
  },
}

/** Pending requests older than a day are of no use to anyone. */
export async function pruneConfirmations(now: Date = new Date()) {
  await db.mcpConfirmation.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 24 * 3600_000) } },
  })
}
