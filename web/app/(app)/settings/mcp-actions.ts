"use server"

import { revalidatePath } from "next/cache"

import { requireOwner } from "@/lib/auth/session"
import { disconnect } from "@/lib/mcp/connections"

export async function disconnectApp(form: FormData): Promise<void> {
  await requireOwner()
  const clientId = String(form.get("clientId") ?? "")
  if (!clientId) return
  await disconnect(clientId)
  console.info("[mcp] client disconnected")
  revalidatePath("/settings")
}
