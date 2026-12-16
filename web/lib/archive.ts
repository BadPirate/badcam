// RecentClips kept on the Pi (BadcamArchive): the device reports an index and one
// thumbnail per hour; the owner may ask for the full hour; the device uploads it
// through the normal file path. The device side is POST /api/v1/archive.
import { mkdir, rename, writeFile } from "node:fs/promises"
import path from "node:path"

import { db } from "./db"
import type { ArchiveState } from "./generated/prisma/client"
import { stitchedDir } from "./storage/layout"
import { eventKeyTime } from "./tesla/paths"

export const MAX_HOURS_PER_REPORT = 20
export const MAX_PRESENT = 5000
export const MAX_THUMBNAIL_BYTES = 200_000

const HOUR_RE = /^\d{4}-\d{2}-\d{2}_\d{2}$/
const MINUTE_RE = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/
const CAMERA_RE = /^[a-z0-9_]{1,32}$/

export type ArchiveHourReport = {
  key: string
  firstMinute: string
  lastMinute: string
  cameras: string[]
  clips: number
  bytes: number
  thumbnail: Buffer | null
}

export type ArchiveReport = {
  /** Every hour still on the device; null when the device did not say. */
  present: string[] | null
  hours: ArchiveHourReport[]
}

const isInt = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max

/** Validates the body of POST /api/v1/archive; null = bad request. */
export function parseArchiveReport(
  body: Record<string, unknown> | null,
): ArchiveReport | null {
  if (!body) return null
  let present: string[] | null = null
  if (body.present !== undefined) {
    if (
      !Array.isArray(body.present) ||
      body.present.length > MAX_PRESENT ||
      !body.present.every((k) => typeof k === "string" && HOUR_RE.test(k))
    )
      return null
    present = body.present as string[]
  }
  const rawHours = body.hours ?? []
  if (!Array.isArray(rawHours) || rawHours.length > MAX_HOURS_PER_REPORT)
    return null
  const hours: ArchiveHourReport[] = []
  for (const raw of rawHours) {
    const h = raw as Record<string, unknown> | null
    if (!h || typeof h !== "object") return null
    const { key, first_minute: first, last_minute: last } = h
    if (typeof key !== "string" || !HOUR_RE.test(key)) return null
    if (typeof first !== "string" || !MINUTE_RE.test(first)) return null
    if (typeof last !== "string" || !MINUTE_RE.test(last)) return null
    if (!first.startsWith(key) || !last.startsWith(key) || first > last)
      return null
    const cameras = h.cameras
    if (
      !Array.isArray(cameras) ||
      cameras.length > 8 ||
      !cameras.every((c) => typeof c === "string" && CAMERA_RE.test(c))
    )
      return null
    if (!isInt(h.clips, 100_000) || !isInt(h.bytes, 2 ** 50)) return null
    let thumbnail: Buffer | null = null
    if (h.thumbnail !== undefined && h.thumbnail !== null) {
      if (
        typeof h.thumbnail !== "string" ||
        h.thumbnail.length > MAX_THUMBNAIL_BYTES * 1.4
      )
        return null
      const bytes = Buffer.from(h.thumbnail, "base64")
      if (
        bytes.length === 0 ||
        bytes.length > MAX_THUMBNAIL_BYTES ||
        !(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
      )
        return null
      thumbnail = bytes
    }
    hours.push({
      key,
      firstMinute: first,
      lastMinute: last,
      cameras: cameras as string[],
      clips: h.clips,
      bytes: h.bytes,
      thumbnail,
    })
  }
  return { present, hours }
}

async function storeThumbnail(eventId: string, jpeg: Buffer): Promise<void> {
  const dir = stitchedDir(eventId)
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, "poster.jpg.part")
  await writeFile(tmp, jpeg)
  await rename(tmp, path.join(dir, "poster.jpg"))
}

/**
 * Applies a device report. Returns the hours the server has recorded (the device
 * stops resending them) and the hours the owner asked to have uploaded.
 */
export async function applyArchiveReport(
  deviceId: string,
  report: ArchiveReport,
): Promise<{ known: string[]; request: string[] }> {
  const known: string[] = []
  for (const hour of report.hours) {
    const where = {
      deviceId_kind_key: { deviceId, kind: "RECENT" as const, key: hour.key },
    }
    const existing = await db.event.findUnique({ where })
    // A tombstone (owner deleted it) or files already on the server: nothing to track.
    if (existing && (existing.deletedAt || existing.archiveState === null)) {
      known.push(hour.key)
      continue
    }
    const first = eventKeyTime(hour.firstMinute)
    const last = eventKeyTime(hour.lastMinute)
    if (!first || !last) continue
    const meta = {
      startedAt: first,
      endedAt: new Date(last.getTime() + 60_000),
      archiveBytes: BigInt(hour.bytes),
      archiveCameras: hour.cameras.join(","),
      archiveClips: hour.clips,
    }
    const event = existing
      ? await db.event.update({
          where: { id: existing.id },
          data: {
            ...meta,
            ...(existing.archiveState === "PURGED"
              ? { archiveState: "ON_DEVICE" as const }
              : {}),
          },
        })
      : await db.event.create({
          data: {
            deviceId,
            kind: "RECENT",
            key: hour.key,
            archiveState: "ON_DEVICE",
            ...meta,
          },
        })
    if (hour.thumbnail) {
      await storeThumbnail(event.id, hour.thumbnail)
      if (!event.hasPoster)
        await db.event.update({
          where: { id: event.id },
          data: { hasPoster: true },
        })
    }
    known.push(hour.key)
  }

  if (report.present) {
    // Hours the device no longer has; hours it still has come back to life.
    await db.event.updateMany({
      where: {
        deviceId,
        kind: "RECENT",
        deletedAt: null,
        archiveState: { in: ["ON_DEVICE", "REQUESTED"] },
        key: { notIn: report.present },
      },
      data: { archiveState: "PURGED" },
    })
    if (report.present.length > 0)
      await db.event.updateMany({
        where: {
          deviceId,
          kind: "RECENT",
          deletedAt: null,
          archiveState: "PURGED",
          key: { in: report.present },
        },
        data: { archiveState: "ON_DEVICE" },
      })
  }

  const requested = await db.event.findMany({
    where: {
      deviceId,
      kind: "RECENT",
      deletedAt: null,
      archiveState: "REQUESTED",
    },
    select: { key: true },
    orderBy: { key: "desc" },
  })
  return { known, request: requested.map((e) => e.key) }
}

/**
 * The owner asks for the hour to be uploaded at the next connection (`wanted`)
 * or takes the request back. Only hours that are on the device qualify.
 */
export async function setArchiveRequested(
  eventId: string,
  wanted: boolean,
): Promise<boolean> {
  const event = await db.event.findUnique({ where: { id: eventId } })
  if (!event || event.deletedAt || event.kind !== "RECENT") return false
  const from: ArchiveState = wanted ? "ON_DEVICE" : "REQUESTED"
  if (event.archiveState !== from) return false
  const done = await db.event.updateMany({
    where: { id: eventId, archiveState: from },
    data: wanted
      ? { archiveState: "REQUESTED", uploadRequestedAt: new Date() }
      : { archiveState: "ON_DEVICE", uploadRequestedAt: null },
  })
  return done.count === 1
}

export type ArchiveView = {
  label: string
  variant: "secondary" | "warning" | "default" | "destructive"
  note: string
  action: "request" | "cancel" | null
}

/** What the owner sees for an event that may still be on the device. */
export function archiveView(state: ArchiveState | null): ArchiveView | null {
  switch (state) {
    case "ON_DEVICE":
      return {
        label: "on device",
        variant: "secondary",
        note: "This hour is on the device and has not been uploaded.",
        action: "request",
      }
    case "REQUESTED":
      return {
        label: "upload requested",
        variant: "warning",
        note: "The device uploads this hour the next time the car connects.",
        action: "cancel",
      }
    case "PURGED":
      return {
        label: "gone from device",
        variant: "destructive",
        note: "This hour is no longer on the device.",
        action: null,
      }
    default:
      return null
  }
}
