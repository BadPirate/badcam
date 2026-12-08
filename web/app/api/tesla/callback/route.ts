import { NextResponse } from "next/server"

import { isOwnerRequest } from "@/lib/auth/session"
import { completeCallback } from "@/lib/fleet/callback"
import { STATE_COOKIE } from "@/lib/fleet/oauth"
import { loadTesla, tokenStore } from "@/lib/fleet/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  if (!isOwnerRequest(request))
    return NextResponse.redirect(new URL("/login", request.url))
  const tesla = await loadTesla()
  const origin = tesla.siteUrl || new URL(request.url).origin
  const cookieState = (request.headers.get("cookie") ?? "")
    .split(/;\s*/)
    .find((c) => c.startsWith(`${STATE_COOKIE}=`))
    ?.slice(STATE_COOKIE.length + 1)
  const result = await completeCallback({
    params: new URL(request.url).searchParams,
    cookieState,
    tesla,
    store: tokenStore,
    source: process.env,
  })
  const target = result.ok
    ? `${origin}/vehicles`
    : `${origin}/settings?tesla_error=${encodeURIComponent(result.error)}`
  const response = NextResponse.redirect(target)
  response.cookies.delete({ name: STATE_COOKIE, path: "/api/tesla" })
  return response
}
