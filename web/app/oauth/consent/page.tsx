import { redirect } from "next/navigation"
import { Button } from "@kaperkunde/ui/button"
import {
  consentRequest,
  describeScopes,
  isAuthorizeQuery,
  webAddress,
} from "@kaperkunde/mcp/next"

import { getOAuthServer } from "@/lib/auth/oauth"
import { queryString } from "@/lib/auth/query"
import { isOwner } from "@/lib/auth/session"
import { db } from "@/lib/db"
import { SCOPE, SCOPE_INFO } from "@/lib/mcp/scopes"
import { decideConsent } from "./actions"

export const dynamic = "force-dynamic"

function host(value: string | null): string | null {
  try {
    return value ? new URL(value).host : null
  } catch {
    return null
  }
}

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = queryString(await searchParams)
  const request = consentRequest(query)
  if (!getOAuthServer() || !request || !isAuthorizeQuery(query)) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 px-6">
        <h1 className="text-2xl font-bold">badcam</h1>
        <p className="text-muted-foreground">
          This request to connect an app has expired or is not complete. Go back
          to the app and connect again.
        </p>
      </main>
    )
  }
  if (!(await isOwner())) redirect(`/login?${query}`)

  const client = await db.oauthClient.findUnique({
    where: { clientId: request.clientId },
    select: { name: true, uri: true },
  })
  const name = client?.name?.trim() || request.clientId
  const site = webAddress(client?.uri)
  const returnsTo = host(new URLSearchParams(query).get("redirect_uri"))
  const scopes = describeScopes(request.scopes, SCOPE_INFO)

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-6 py-10">
      <h1 className="text-2xl font-bold">Connect {name} to badcam?</h1>
      <p className="text-muted-foreground">
        {site ? (
          <>
            <a className="underline" href={site} rel="noreferrer">
              {name}
            </a>{" "}
          </>
        ) : (
          `${name} `
        )}
        wants to use badcam&apos;s MCP server on your behalf
        {returnsTo ? `, and will get its access at ${returnsTo}` : ""}. Untick
        anything you do not want it to have. You can disconnect it at any time
        under Settings.
      </p>
      <form action={decideConsent} className="flex flex-col gap-4">
        <input type="hidden" name="oauth_query" value={query} />
        <ul className="flex flex-col gap-3">
          {scopes.map((s) => (
            <li key={s.scope}>
              <label className="flex gap-3 rounded-card border border-border bg-card p-3">
                <input
                  type="checkbox"
                  name="scope"
                  value={s.scope}
                  defaultChecked
                  className="mt-1 size-4"
                />
                <span className="flex flex-col gap-1">
                  <span className="font-medium">
                    {s.label}
                    {s.scope === SCOPE.vehicleUnlock ? (
                      <span className="ml-2 text-sm text-destructive">
                        opens the car
                      </span>
                    ) : null}
                  </span>
                  {s.caption ? (
                    <span className="text-sm text-muted-foreground">
                      {s.caption}
                    </span>
                  ) : null}
                  <code className="text-xs text-muted-foreground">
                    {s.scope}
                  </code>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" name="decision" value="approve" size="lg">
            Approve
          </Button>
          <Button
            type="submit"
            name="decision"
            value="deny"
            variant="outline"
            size="lg"
          >
            Deny
          </Button>
        </div>
      </form>
    </main>
  )
}
