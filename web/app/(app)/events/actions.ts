"use server"

import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"

import { requireOwner } from "@/lib/auth/session"
import { setArchiveRequested } from "@/lib/archive"
import { db } from "@/lib/db"
import { deleteEvent } from "@/lib/retention/run"
import { drain, resetStitched } from "@/lib/stitch/queue"

export async function toggleStar(eventId: string): Promise<void> {
  await requireOwner()
  const e = await db.event.findUnique({ where: { id: eventId } })
  if (!e || e.deletedAt) return
  await db.event.update({
    where: { id: eventId },
    data: { starred: !e.starred },
  })
  revalidatePath(`/events/${eventId}`)
}

export async function removeEvent(eventId: string): Promise<void> {
  await requireOwner()
  const e = await db.event.findUnique({ where: { id: eventId } })
  if (e && !e.deletedAt) await deleteEvent(e)
  redirect("/")
}

export async function restitch(eventId: string): Promise<void> {
  await requireOwner()
  const e = await db.event.findUnique({ where: { id: eventId } })
  if (!e || e.deletedAt || e.originalsDeletedAt) return
  if (e.stitchStatus === "RUNNING") return
  await resetStitched(eventId)
  await db.event.update({
    where: { id: eventId },
    data: {
      stitchStatus: "QUEUED",
      uploadComplete: true,
      stitchError: null,
      hasPoster: false,
      hasHighlight: false,
    },
  })
  void drain()
  revalidatePath(`/events/${eventId}`)
}

/** Ask the device to upload an archived RecentClips hour at its next connection. */
export async function requestArchiveUpload(eventId: string): Promise<void> {
  await requireOwner()
  await setArchiveRequested(eventId, true)
  revalidatePath(`/events/${eventId}`)
  revalidatePath("/")
}

/** Take the request back: the hour stays on the device. */
export async function cancelArchiveUpload(eventId: string): Promise<void> {
  await requireOwner()
  await setArchiveRequested(eventId, false)
  revalidatePath(`/events/${eventId}`)
  revalidatePath("/")
}
