// What the MCP tools read of badcam itself: the Pi's last ping and the recent
// events, shaped for an assistant. Reads only.
import { db } from "../db"
import { formatCarTime } from "../format"
import { ageText } from "../fleet/summary"
import { GIB } from "../storage/disk"

export type DeviceRow = {
  name: string
  lastSeenAt: Date | null
  lastStatus: string | null
}

export const EVENT_KINDS = {
  sentry: "SENTRY",
  saved: "SAVED",
  recent: "RECENT",
} as const
export type EventKindFilter = keyof typeof EVENT_KINDS

export type EventRow = {
  id: string
  kind: string
  startedAt: Date
  endedAt: Date | null
  durationSec: number | null
  city: string | null
  reason: string | null
  camera: string | null
  starred: boolean
  uploadComplete: boolean
  stitchStatus: string
  stitchError: string | null
  hasPoster: boolean
}

export type BadcamReader = {
  devices(): Promise<DeviceRow[]>
  events(query: {
    kind?: EventKindFilter
    starredOnly?: boolean
    limit: number
  }): Promise<EventRow[]>
}

export const dbBadcamReader: BadcamReader = {
  devices: () =>
    db.device.findMany({
      where: { revokedAt: null },
      orderBy: { createdAt: "asc" },
      select: { name: true, lastSeenAt: true, lastStatus: true },
    }),
  events: ({ kind, starredOnly, limit }) =>
    db.event.findMany({
      where: {
        deletedAt: null,
        ...(kind ? { kind: EVENT_KINDS[kind] } : {}),
        ...(starredOnly ? { starred: true } : {}),
      },
      orderBy: { startedAt: "desc" },
      take: limit,
      select: {
        id: true,
        kind: true,
        startedAt: true,
        endedAt: true,
        durationSec: true,
        city: true,
        reason: true,
        camera: true,
        starred: true,
        uploadComplete: true,
        stitchStatus: true,
        stitchError: true,
        hasPoster: true,
      },
    }),
}

type Json = Record<string, unknown>
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null
const bool = (v: unknown) => (typeof v === "boolean" ? v : null)
const str = (v: unknown) => (typeof v === "string" && v ? v : null)

function parse(text: string | null): Json {
  try {
    const value: unknown = text ? JSON.parse(text) : null
    return value && typeof value === "object" ? (value as Json) : {}
  } catch {
    return {}
  }
}

/** A device as the Pi last reported it. */
export function deviceStatus(row: DeviceRow, now: Date = new Date()) {
  const s = parse(row.lastStatus)
  const free = num(s.free_bytes)
  return {
    name: row.name,
    last_seen: row.lastSeenAt?.toISOString() ?? null,
    last_seen_ago: ageText(row.lastSeenAt, now),
    state: str(s.state),
    version: str(s.version),
    car_power: bool(s.car_power),
    usb_stuck: bool(s.usb_stuck),
    battery_v: num(s.battery_v),
    input_v: num(s.vin_v),
    card_free_gb: free === null ? null : Math.round((free / GIB) * 10) / 10,
    pending_files: num(s.pending_files),
  }
}

const STITCH_WORDS: Record<string, string> = {
  PENDING: "waiting for the rest of the upload",
  QUEUED: "queued for stitching",
  RUNNING: "stitching",
  DONE: "ready to watch",
  FAILED: "stitching failed",
}

/** An event as a list item, with its page on this site. */
export function eventItem(row: EventRow, siteUrl: string) {
  return {
    id: row.id,
    kind: row.kind.toLowerCase(),
    started: formatCarTime(row.startedAt),
    ended: row.endedAt ? formatCarTime(row.endedAt) : null,
    duration_sec: row.durationSec,
    city: row.city,
    reason: row.reason?.replaceAll("_", " ") ?? null,
    camera: row.camera,
    starred: row.starred,
    upload: row.uploadComplete ? "complete" : "in progress",
    stitch: STITCH_WORDS[row.stitchStatus] ?? row.stitchStatus.toLowerCase(),
    ...(row.stitchStatus === "FAILED" && row.stitchError
      ? { stitch_error: row.stitchError.slice(0, 300) }
      : {}),
    url: `${siteUrl}/events/${encodeURIComponent(row.id)}`,
  }
}
