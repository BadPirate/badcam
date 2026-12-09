import { Badge } from "@kaperkunde/ui/badge"
import { Button } from "@kaperkunde/ui/button"
import { CopyableValue } from "@kaperkunde/ui/copy-button"

import {
  disconnectApp,
  setClientConfirm,
} from "@/app/(app)/settings/mcp-actions"
import { siteMcpUrls } from "@/lib/auth/oauth"
import { formatCarTime } from "@/lib/format"
import { listConnections } from "@/lib/mcp/connections"
import { SCOPE } from "@/lib/mcp/scopes"

/** Settings > MCP server: the address to give a client, and who is connected. */
export async function McpSettings() {
  const urls = siteMcpUrls()
  const connections = urls ? await listConnections().catch(() => []) : []
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">MCP server</h2>
      {!urls ? (
        <p className="text-sm text-muted-foreground">
          Set <code>PUBLIC_URL</code> to turn on the MCP server.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Add this address to an MCP client (Claude, a gateway). It signs in
            here with your password and asks what it may do.
          </p>
          <CopyableValue value={urls.resource} />
          <h3 className="font-medium">Connected apps</h3>
          {connections.length === 0 ? (
            <p className="text-sm text-muted-foreground">None.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {connections.map((c) => (
                <li
                  key={c.clientId}
                  className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-card p-3"
                >
                  <span className="font-medium">{c.name}</span>
                  <span className="text-sm text-muted-foreground">
                    since {formatCarTime(c.since)} UTC
                  </span>
                  <span className="flex w-full flex-wrap gap-1">
                    {c.scopes.map((scope) => (
                      <Badge
                        key={scope}
                        variant={
                          scope === SCOPE.vehicleUnlock
                            ? "destructive"
                            : "secondary"
                        }
                      >
                        {scope}
                      </Badge>
                    ))}
                  </span>
                  {c.scopes.includes(SCOPE.vehicleUnlock) && (
                    <form
                      action={setClientConfirm}
                      className="flex w-full flex-col gap-1"
                    >
                      <input type="hidden" name="clientId" value={c.clientId} />
                      <input
                        type="hidden"
                        name="requireConfirm"
                        value={c.requireConfirm ? "false" : "true"}
                      />
                      <span className="text-sm">
                        Ask me on this site before unlock, trunk or frunk:{" "}
                        <strong>{c.requireConfirm ? "On" : "Off"}</strong>
                      </span>
                      <span className="text-sm text-muted-foreground">
                        Turning it off leaves approval to the connected app.
                      </span>
                      <Button type="submit" variant="secondary" size="lg">
                        {c.requireConfirm ? "Turn off" : "Turn on"}
                      </Button>
                    </form>
                  )}
                  <form action={disconnectApp}>
                    <input type="hidden" name="clientId" value={c.clientId} />
                    <Button type="submit" variant="destructive-soft" size="lg">
                      Disconnect
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
