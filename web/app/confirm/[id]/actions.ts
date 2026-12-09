"use server"

import { revalidatePath } from "next/cache"

import { requireOwner } from "@/lib/auth/session"
import { dbConfirmStore } from "@/lib/mcp/confirm"

/** The owner approves or declines an MCP client's request to open the car. */
export async function decideConfirmation(form: FormData): Promise<void> {
  const id = String(form.get("id") ?? "")
  await requireOwner(`/confirm/${encodeURIComponent(id)}`)
  const approve = form.get("decision") === "approve"
  const done = await dbConfirmStore.decide(id, approve, new Date())
  if (done)
    console.info(`[mcp] confirmation ${approve ? "approved" : "declined"}`)
  revalidatePath(`/confirm/${id}`)
}
