// Better Auth, as the OAuth 2.1 server for MCP clients: /api/auth/oauth2/*
// (authorize, token, register, consent, revoke) and /api/auth/jwks.
import { getOAuthServer } from "@/lib/auth/oauth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function handle(request: Request): Promise<Response> {
  const server = getOAuthServer()
  if (!server) return new Response("Not found", { status: 404 })
  return server.handler(request)
}

export { handle as GET, handle as POST }
