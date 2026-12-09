"use server"

import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"
import { oauthRedirectFrom } from "@kaperkunde/auth/forms"
import { isAuthorizeQuery, resumeAuthorizeUrl } from "@kaperkunde/mcp/next"
import {
  checkRateLimit,
  clientIpFromHeaders,
  matchesSecret,
  refundRateLimit,
  safeCallbackUrl,
} from "@kaperkunde/security"

import { getOAuthServer } from "@/lib/auth/oauth"
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  createSessionToken,
} from "@/lib/auth/session"
import { getEnv } from "@/lib/env"

export type LoginState = { error: string | null }

export async function login(
  _: LoginState,
  form: FormData,
): Promise<LoginState> {
  const requestHeaders = await headers()
  const ip = clientIpFromHeaders(requestHeaders)
  const key = `login:${ip}`
  const limit = checkRateLimit(key, { max: 5, windowMs: 900_000 })
  if (!limit.allowed) {
    return {
      error: `Too many attempts. Try again in ${Math.ceil(limit.retryAfterMs / 60_000)} minutes.`,
    }
  }

  const env = getEnv()
  const password = String(form.get("password") ?? "")
  if (!matchesSecret(password, env.ownerPassword))
    return { error: "Wrong password." }

  refundRateLimit(key)
  const jar = await cookies()
  jar.set(SESSION_COOKIE, createSessionToken(env.sessionSecret), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_SECONDS,
  })

  // Signing in for an app that is connecting over MCP: the password is
  // checked, so start the owner's OAuth session and carry the authorization on.
  const oauthQuery = String(form.get("oauth_query") ?? "")
  const server = getOAuthServer()
  if (oauthQuery && isAuthorizeQuery(oauthQuery) && server) {
    let next: string | null
    try {
      const data = await server.api.signInOwner({
        body: { oauth_query: oauthQuery },
        headers: requestHeaders,
      })
      next = oauthRedirectFrom(data) ?? resumeAuthorizeUrl(oauthQuery) ?? null
    } catch {
      console.error("[mcp] could not continue an authorization after sign-in")
      return {
        error:
          "This request to connect an app has expired. Go back to the app and connect again.",
      }
    }
    redirect(next ?? "/")
  }

  redirect(safeCallbackUrl(String(form.get("next") ?? ""), "/"))
}

export async function logout(): Promise<void> {
  const jar = await cookies()
  jar.delete(SESSION_COOKIE)
  redirect("/login")
}
