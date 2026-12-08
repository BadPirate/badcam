import { getStored } from "@/lib/fleet/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Public on purpose: Tesla fetches this without signing in. It serves only the
// public half of the EC prime256v1 key, never anything sealed.
export async function GET() {
  const row = await getStored()
  if (!row?.publicKeyPem) return new Response("not found\n", { status: 404 })
  return new Response(row.publicKeyPem, {
    headers: {
      "content-type": "application/x-pem-file; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  })
}
