"use server"

import { revalidatePath } from "next/cache"

import { requireOwner } from "@/lib/auth/session"
import { disconnect } from "@/lib/mcp/connections"
import { dbClientSettings } from "@/lib/mcp/settings"

export async function disconnectApp(form: FormData): Promise<void> {
  await requireOwner()
  const clientId = String(form.get("clientId") ?? "")
  if (!clientId) return
  await disconnect(clientId)
  console.info("[mcp] client disconnected")
  revalidatePath("/settings")
}

/** Turns badcam's own confirmation for unlock, trunk and frunk on or off for one client. */
export async function setClientConfirm(form: FormData): Promise<void> {
  await requireOwner()
  const clientId = String(form.get("clientId") ?? "")
  if (!clientId) return
  await dbClientSettings.setRequireConfirm(
    clientId,
    form.get("requireConfirm") === "true",
  )
  console.info("[mcp] client confirmation setting changed")
  revalidatePath("/settings")
}
