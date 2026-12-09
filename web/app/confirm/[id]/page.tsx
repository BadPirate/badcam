import { Button } from "@kaperkunde/ui/button"

import { requireOwner } from "@/lib/auth/session"
import { db } from "@/lib/db"
import { maskVin } from "@/lib/fleet/errors"
import { ageText } from "@/lib/fleet/summary"
import {
  ACTION_WORDS,
  dbConfirmStore,
  isExpired,
  type ConfirmAction,
} from "@/lib/mcp/confirm"
import { decideConfirmation } from "./actions"

export const dynamic = "force-dynamic"

const STATUS_WORDS: Record<string, string> = {
  approved:
    "Approved. The app sends the command when it checks back (within ten minutes).",
  declined: "Declined. Nothing was sent to the car.",
  used: "Approved and used: the app has sent the command to the car. The app has the car's answer.",
}

export default async function ConfirmPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  await requireOwner(`/confirm/${encodeURIComponent(id)}`)
  const request = await dbConfirmStore.get(id)
  const vehicle = request
    ? await db.teslaVehicle.findUnique({ where: { id: request.vehicleId } })
    : null
  const now = new Date()
  const action =
    ACTION_WORDS[request?.action as ConfirmAction] ?? "Open the car"

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-6 py-10">
      <h1 className="text-2xl font-bold">badcam</h1>
      {!request ? (
        <p className="text-muted-foreground">
          There is no such request. Ask the app to try again.
        </p>
      ) : (
        <>
          <section className="flex flex-col gap-2 rounded-card border border-border bg-card p-4">
            <h2 className="text-lg font-semibold">{action}?</h2>
            <p>
              <span className="text-muted-foreground">Car: </span>
              {vehicle?.displayName ?? "Vehicle"}{" "}
              {vehicle ? (
                <span className="text-muted-foreground">
                  {maskVin(vehicle.vin)}
                </span>
              ) : null}
            </p>
            <p>
              <span className="text-muted-foreground">Asked by: </span>
              {request.clientName ?? request.clientId}, through MCP,{" "}
              {ageText(request.createdAt, now)}
            </p>
          </section>
          {request.status === "pending" && !isExpired(request, now) ? (
            <form action={decideConfirmation} className="flex flex-wrap gap-3">
              <input type="hidden" name="id" value={request.id} />
              <Button
                type="submit"
                name="decision"
                value="approve"
                variant="destructive"
                size="lg"
              >
                {action}
              </Button>
              <Button
                type="submit"
                name="decision"
                value="decline"
                variant="outline"
                size="lg"
              >
                Decline
              </Button>
            </form>
          ) : (
            <p className="text-muted-foreground" role="status">
              {isExpired(request, now)
                ? "This request lapsed. Ask the app to try again."
                : (STATUS_WORDS[request.status] ?? request.status)}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Only approve a request you just made. Disconnect apps you do not
            recognise under Settings.
          </p>
        </>
      )}
    </main>
  )
}
