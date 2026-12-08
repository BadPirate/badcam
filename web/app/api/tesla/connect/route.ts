import { NextResponse } from "next/server"

import { isOwnerRequest } from "@/lib/auth/session"
import {
  authorizeUrl,
  newState,
  STATE_COOKIE,
  STATE_SECONDS,
} from "@/lib/fleet/oauth"
import { loadTesla } from "@/lib/fleet/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  if (!isOwnerRequest(request))
    return NextResponse.redirect(new URL("/login", request.url))
  const tesla = await loadTesla()
  const back = (tesla.siteUrl || new URL(request.url).origin) + "/settings"
  if (!tesla.configured || !tesla.redirectUri)
    return NextResponse.redirect(
      `${back}?tesla_error=${encodeURIComponent("Set the client id, secret and PUBLIC_URL first.")}`,
    )
  const state = newState()
  const response = NextResponse.redirect(authorizeUrl(tesla, state))
  response.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/tesla",
    maxAge: STATE_SECONDS,
  })
  return response
}
