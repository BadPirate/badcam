"use server"

import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { oauthRedirectFrom } from "@kaperkunde/auth/forms"
import { isAuthorizeQuery } from "@kaperkunde/mcp/next"

import { getOAuthServer } from "@/lib/auth/oauth"
import { isOwner } from "@/lib/auth/session"
import { OAUTH_SCOPES } from "@/lib/mcp/scopes"

/** The owner's answer on the consent page, handed to the OAuth server. */
export async function decideConsent(form: FormData): Promise<void> {
  const oauthQuery = String(form.get("oauth_query") ?? "")
  const server = getOAuthServer()
  if (!server || !isAuthorizeQuery(oauthQuery)) redirect("/")
  if (!(await isOwner())) redirect(`/login?${oauthQuery}`)

  const accept = form.get("decision") === "approve"
  const asked = new Set(
    (new URLSearchParams(oauthQuery).get("scope") ?? "").split(" "),
  )
  const granted = form
    .getAll("scope")
    .map(String)
    .filter((scope) => OAUTH_SCOPES.includes(scope) && asked.has(scope))

  let next: string | null = null
  try {
    const data = await server.api.oauth2Consent({
      body: {
        accept: accept && granted.length > 0,
        ...(accept && granted.length > 0 ? { scope: granted.join(" ") } : {}),
        oauth_query: oauthQuery,
      },
      headers: await headers(),
    })
    next = oauthRedirectFrom(data)
  } catch {
    console.error("[mcp] consent could not be recorded")
  }
  if (!next) redirect("/oauth/consent?expired=1")
  console.info(`[mcp] consent ${accept ? "given" : "refused"}`)
  redirect(next)
}
