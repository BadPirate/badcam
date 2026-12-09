// The MCP server: https://<site>/mcp, Streamable HTTP, stateless, OAuth 2.1.
import { withCors } from "@kaperkunde/auth"

import { liveMcpRoute } from "@/lib/mcp/live"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function handle(request: Request): Promise<Response> {
  const route = liveMcpRoute()
  if (!route)
    return withCors(
      Response.json(
        {
          jsonrpc: "2.0",
          error: {
            code: -32000,
            message: "MCP is off on this badcam: its PUBLIC_URL is not set.",
          },
          id: null,
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      ),
    )
  return route(request)
}

export { handle as DELETE, handle as GET, handle as OPTIONS, handle as POST }
