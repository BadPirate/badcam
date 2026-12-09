// The OAuth discovery documents at the site root, public and with CORS:
// Better Auth serves them through its handler, discoveryRoute adds CORS.
import { discoveryRoute } from "@kaperkunde/auth/preset"

import { getOAuthServer } from "./oauth"

const route = discoveryRoute(async (request) => {
  const server = getOAuthServer()
  if (!server) return new Response("Not found", { status: 404 })
  return server.handler(request)
})

export const discoveryGET = route.GET
export const discoveryOPTIONS = route.OPTIONS
