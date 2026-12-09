// Better Auth as the OAuth 2.1 server for badcam's MCP connector: discovery,
// open dynamic client registration and client metadata documents, PKCE S256,
// code and refresh grants, an hour's signed access tokens bound to /mcp. The
// owner signs in with the badcam password (owner-bridge.ts) and approves the
// client on /oauth/consent.
import { createHmac } from "node:crypto"

import { mcpAuthPreset } from "@kaperkunde/auth/preset"
import { mcpUrls, type McpUrls } from "@kaperkunde/auth"
import { betterAuth, type BetterAuthOptions } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { nextCookies } from "better-auth/next-js"

import { db } from "../db"
import { getEnv } from "../env"
import { OAUTH_SCOPES } from "../mcp/scopes"
import { ownerBridge } from "./owner-bridge"

export const LOGIN_PAGE = "/login"
export const CONSENT_PAGE = "/oauth/consent"

/**
 * The MCP addresses for a site, or null when PUBLIC_URL is not set: the issuer
 * is the site origin and the resource `${origin}/mcp`, byte for byte, so they
 * cannot be guessed from a request's Host header.
 */
export function siteMcpUrls(
  source: Record<string, string | undefined> = process.env,
): McpUrls | null {
  const publicUrl = getEnv(source).publicUrl
  if (!publicUrl) return null
  return mcpUrls({ siteUrl: new URL(publicUrl).origin })
}

/**
 * Better Auth's secret, derived from SESSION_SECRET so a self-hosted install
 * needs no new setting. It signs the authorize query and the session cookie
 * and encrypts the JWT signing keys at rest.
 */
export function oauthSecret(sessionSecret: string): string {
  return createHmac("sha256", sessionSecret)
    .update("badcam-oauth-server")
    .digest("base64url")
}

export function createOAuthServer({
  urls,
  secret,
  database,
}: {
  urls: Pick<McpUrls, "issuer" | "resource">
  secret: string
  database: BetterAuthOptions["database"]
}) {
  return betterAuth({
    ...mcpAuthPreset({
      urls,
      scopes: OAUTH_SCOPES,
      loginPage: LOGIN_PAGE,
      consentPage: CONSENT_PAGE,
      // nextCookies last: it copies the session cookie into a server action's response.
      extraPlugins: [ownerBridge(), nextCookies()] as const,
    }),
    appName: "badcam",
    baseURL: urls.issuer,
    basePath: "/api/auth",
    secret,
    database,
    trustedOrigins: [urls.issuer],
    telemetry: { enabled: false },
    // The session exists only to carry the owner from the login page through
    // consent; MCP clients hold tokens, not sessions.
    session: { expiresIn: 60 * 60, updateAge: 60 * 60 },
    advanced: {
      cookiePrefix: "badcam_oauth",
      useSecureCookies: urls.issuer.startsWith("https://"),
    },
    logger: { disabled: process.env.NODE_ENV === "test" },
  })
}

export type OAuthServer = ReturnType<typeof createOAuthServer>

let held: { key: string; server: OAuthServer } | undefined

/**
 * The app's OAuth server, made on first use (never at build time), or null
 * when PUBLIC_URL is not set and MCP is therefore off.
 */
export function getOAuthServer(): OAuthServer | null {
  const urls = siteMcpUrls()
  if (!urls) return null
  const secret = oauthSecret(getEnv().sessionSecret)
  const key = `${urls.issuer}\n${secret}`
  if (held?.key !== key) {
    held = {
      key,
      server: createOAuthServer({
        urls,
        secret,
        database: prismaAdapter(db, { provider: "mysql" }),
      }),
    }
  }
  return held.server
}
