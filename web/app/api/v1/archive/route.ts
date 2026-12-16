import { deviceOr401, readJson } from "@/lib/api"
import { applyArchiveReport, parseArchiveReport } from "@/lib/archive"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * The device reports the RecentClips hours it keeps (index + thumbnail) and the
 * hours still present; the answer lists the hours the owner asked for.
 *
 * Body: { present?: ["2026-11-20_18"], hours?: [{ key, first_minute, last_minute,
 *   cameras: ["front"], clips, bytes, thumbnail?: <base64 JPEG> }] }
 * 200: { ok: true, known: [keys recorded], request: [keys to upload now] }
 */
export async function POST(request: Request) {
  const auth = await deviceOr401(request)
  if ("response" in auth) return auth.response

  const report = parseArchiveReport(await readJson(request))
  if (!report) return Response.json({ error: "bad_request" }, { status: 400 })

  const { known, request: wanted } = await applyArchiveReport(
    auth.device.id,
    report,
  )
  return Response.json({ ok: true, known, request: wanted })
}
