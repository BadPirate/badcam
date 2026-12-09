// The /mcp route: who is asking (a signed access token for this resource,
// from a client the owner still allows), rate limits, the scope each called
// tool needs, then one stateless MCP server for the request with only the
// tools the connection may use.
import {
  bearerChallenge,
  calledToolNames,
  mcpAuthError,
  MCP_CORS_HEADERS,
  withCors,
  type McpUrls,
} from "@kaperkunde/auth"
import { metaKeys, registerTools, type CallLine } from "@kaperkunde/mcp"
import {
  createBearerVerifier,
  createDoor,
  jwksVerifier,
  noStore,
  type BearerIdentity,
} from "@kaperkunde/mcp/next"
import { OWNER_LINK_RULE } from "@kaperkunde/mcp/owner"
import { statelessMcp } from "@kaperkunde/mcp/stateless"
import { checkRateLimit } from "@kaperkunde/security"
import { McpServer } from "@modelcontextprotocol/server"

import { FleetError } from "../fleet/errors"
import { MCP_SCOPES, OAUTH_SCOPES } from "./scopes"
import { TOOL_SCOPES, toolsFor, type McpApp, type McpCaller } from "./tools"

export const SERVER_INFO = { name: "badcam", version: "2.0.0" }

export const INSTRUCTIONS = `badcam is one person's Tesla dashcam archive and car remote. Everything here acts for that owner only.
- Vehicle tools never wake the car, except wake_vehicle. get_vehicle_data answers the cached copy with its age; pass refresh to ask Tesla for fresh data while the car is awake.
- unlock_vehicle, open_trunk and open_frunk may need the owner's approval on badcam each time: then the first call answers with a link; otherwise they just run. ${OWNER_LINK_RULE} If you were given a link, once they say they approved, call the tool again with the confirmation id it gave.
- Event times are car-local, as the car wrote them.`

const meta = metaKeys("badcam")

/** One MCP server for one request, with the tools this connection may use. */
export function mcpServerFor(app: McpApp): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS })
  registerTools(server, toolsFor(app.caller.scopes), {
    app,
    meta,
    expectedError: (error) =>
      error instanceof FleetError
        ? { message: error.message, code: error.kind }
        : undefined,
    // The tool's name, outcome and time; never its arguments or answer.
    log: (line: CallLine) =>
      console.info(
        `[mcp] ${line.tool} ${line.ok ? "ok" : `failed (${line.code ?? "error"})`} ${line.ms}ms`,
      ),
  })
  return server
}

export type McpRouteDeps = {
  urls: Pick<McpUrls, "resourceMetadataUrl">
  verifyBearer: (
    header: string | undefined,
  ) => Promise<BearerIdentity | undefined>
  /** The owner behind a verified identity, or a refusal for anyone else. */
  resolveCaller: (
    identity: BearerIdentity,
  ) => Promise<
    { ok: true; caller: McpCaller } | { ok: false; message: string } | undefined
  >
  appFor: (caller: McpCaller) => McpApp
  rateLimit?: typeof checkRateLimit
}

const preflight = () =>
  new Response(null, { status: 204, headers: MCP_CORS_HEADERS })

export function mcpRoute(deps: McpRouteDeps) {
  const door = createDoor<McpCaller>({
    verifyBearer: deps.verifyBearer,
    resolve: async (identity) => {
      const found = await deps.resolveCaller(identity)
      if (!found) return undefined
      return found.ok
        ? { ok: true, caller: found.caller, rateKey: identity.userId }
        : { ok: false, status: 403, message: found.message }
    },
    resourceMetadataUrl: deps.urls.resourceMetadataUrl,
    scopes: OAUTH_SCOPES,
    rateLimit: (key, limit) => (deps.rateLimit ?? checkRateLimit)(key, limit),
  })
  const handler = statelessMcp<McpApp>({
    serverFor: mcpServerFor,
    onError: () => console.error("[mcp] protocol error"),
  })

  return async function handle(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return preflight()
    const admitted = await door.admitWeb(request)
    if ("response" in admitted) return withCors(admitted.response)
    const { caller } = admitted

    // A call of a tool this connection was not granted: ask the client to
    // come back with the scope (RFC 6750 step-up), rather than "unknown tool".
    const missing = new Set<string>()
    for (const name of await calledToolNames(request)) {
      const scope = TOOL_SCOPES.get(name)
      if (scope && !caller.scopes.has(scope)) missing.add(scope)
    }
    if (missing.size > 0) {
      const wanted = MCP_SCOPES.filter(
        (scope) => caller.scopes.has(scope) || missing.has(scope),
      )
      return noStore(
        mcpAuthError({
          status: 403,
          message: `This connection was not given ${[...missing].join(", ")}.`,
          challenge: bearerChallenge({
            urls: deps.urls,
            scopes: [...wanted, "offline_access"],
            error: "insufficient_scope",
          }),
        }),
      )
    }

    return withCors(noStore(await handler(request, deps.appFor(caller))))
  }
}

/** A bearer verifier against the OAuth server's own keys and live consents. */
export function bearerVerifier({
  urls,
  jwks,
  loadConsent,
}: {
  urls: Pick<McpUrls, "issuer" | "resource">
  jwks: () => Promise<{ keys: unknown[] }>
  loadConsent: (userId: string, clientId: string) => Promise<unknown | null>
}) {
  return createBearerVerifier({
    verifyToken: jwksVerifier({
      jwks,
      issuer: urls.issuer,
      audience: urls.resource,
    }),
    loadConsent,
  })
}
