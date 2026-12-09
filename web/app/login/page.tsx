import { isAuthorizeQuery } from "@kaperkunde/mcp/next"

import { LoginForm } from "@/components/login-form"
import { queryString } from "@/lib/auth/query"

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const query = queryString(params)
  // Sent here by the OAuth authorize step: an app is connecting over MCP.
  const oauthQuery = isAuthorizeQuery(query) ? query : null
  const next = typeof params.next === "string" ? params.next : null
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-6">
      <h1 className="text-2xl font-bold">badcam</h1>
      {oauthQuery ? (
        <p className="text-muted-foreground">
          An app is asking to connect to your badcam. Sign in to see what it
          asks for; nothing is shared until you approve.
        </p>
      ) : null}
      <LoginForm oauthQuery={oauthQuery} next={next} />
    </main>
  )
}
