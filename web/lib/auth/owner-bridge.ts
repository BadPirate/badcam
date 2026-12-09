// The bridge between badcam's one owner login and Better Auth, which is only
// here as the OAuth 2.1 server for MCP clients.
//
// Better Auth wants a signed-in user at the authorize step. badcam has no
// accounts: one owner, one password (OWNER_PASSWORD). So Better Auth holds
// exactly one user, the owner, with no password of its own and no way to sign
// up or sign in over HTTP. The login page checks OWNER_PASSWORD as it always
// has (same form, same rate limit) and then calls this plugin's server-only
// endpoint, which creates the owner user on first use and starts a Better
// Auth session for it. The endpoint has no URL: only server code that has
// already checked the password can reach it.
import type { BetterAuthPlugin } from "better-auth"
import { createAuthEndpoint } from "better-auth/api"
import { setSessionCookie } from "better-auth/cookies"
import * as z from "zod"

/** The owner's Better Auth user. Not a mailbox: nothing is ever sent to it. */
export const OWNER_EMAIL = "owner@badcam.invalid"
export const OWNER_NAME = "badcam owner"

export const ownerBridge = () =>
  ({
    id: "badcam-owner",
    endpoints: {
      /**
       * Starts a Better Auth session for the owner. Call only after checking
       * OWNER_PASSWORD. With `oauth_query` (the signed query the authorize
       * step sent the login page), the OAuth provider's hook carries the
       * authorization on and the answer is `{ redirect: true, url }`.
       */
      signInOwner: createAuthEndpoint.serverOnly(
        {
          method: "POST",
          body: z.object({ oauth_query: z.string().optional() }),
        },
        async (ctx) => {
          const adapter = ctx.context.internalAdapter
          const user =
            (await adapter.findUserByEmail(OWNER_EMAIL))?.user ??
            (await adapter.createUser(
              { email: OWNER_EMAIL, name: OWNER_NAME, emailVerified: true },
              { method: "badcam-owner" },
            ))
          const session = await adapter.createSession(user.id)
          await setSessionCookie(ctx, { session, user })
          return ctx.json({ redirect: false })
        },
      ),
    },
  }) satisfies BetterAuthPlugin
