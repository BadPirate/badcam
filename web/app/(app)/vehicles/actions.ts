"use server"

import { revalidatePath } from "next/cache"
import { checkRateLimit } from "@kaperkunde/security"

import { requireOwner } from "@/lib/auth/session"
import { db } from "@/lib/db"
import {
  commandClient,
  listVehicles,
  restTransport,
  vehicleData,
  wakeVehicle,
  type CommandInput,
} from "@/lib/fleet/client"
import { FleetError, maskVin } from "@/lib/fleet/errors"
import { apiDeps } from "@/lib/fleet/store"

export type ActionState = { ok: boolean; message: string }

const fail = (error: unknown): ActionState => {
  if (error instanceof FleetError) return { ok: false, message: error.message }
  console.error("[tesla] unexpected error")
  return { ok: false, message: "Something went wrong." }
}

async function vehicleVin(id: string): Promise<string> {
  const row = await db.teslaVehicle.findUnique({ where: { id } })
  if (!row) throw new FleetError("not_found", 404, "Unknown vehicle.")
  return row.vin
}

/** The list call: names and state only, does not wake any car. */
export async function refreshVehicles(): Promise<ActionState> {
  await requireOwner()
  try {
    const items = await listVehicles(await apiDeps())
    const now = new Date()
    for (const v of items) {
      await db.teslaVehicle.upsert({
        where: { vin: v.vin },
        create: {
          vin: v.vin,
          displayName: v.displayName,
          state: v.state,
          stateAt: now,
        },
        update: { displayName: v.displayName, state: v.state, stateAt: now },
      })
    }
    revalidatePath("/vehicles")
    return { ok: true, message: `${items.length} vehicle(s).` }
  } catch (error) {
    return fail(error)
  }
}

export async function refreshData(id: string): Promise<ActionState> {
  await requireOwner()
  try {
    const vin = await vehicleVin(id)
    const data = await vehicleData(await apiDeps(), vin)
    await db.teslaVehicle.update({
      where: { id },
      data: {
        dataJson: JSON.stringify(data),
        dataAt: new Date(),
        state: "online",
        stateAt: new Date(),
      },
    })
    revalidatePath("/vehicles")
    return { ok: true, message: "Data refreshed." }
  } catch (error) {
    if (error instanceof FleetError && error.kind === "asleep") {
      await db.teslaVehicle
        .update({
          where: { id },
          data: { state: "asleep", stateAt: new Date() },
        })
        .catch(() => undefined)
      revalidatePath("/vehicles")
    }
    return fail(error)
  }
}

export async function wake(id: string): Promise<ActionState> {
  await requireOwner()
  const limit = checkRateLimit("tesla:wake:*", { max: 3, windowMs: 60_000 })
  if (!limit.allowed) return { ok: false, message: "Slow down: wait a minute." }
  try {
    const vin = await vehicleVin(id)
    const state = await wakeVehicle(await apiDeps(), vin)
    if (state)
      await db.teslaVehicle.update({
        where: { id },
        data: { state, stateAt: new Date() },
      })
    revalidatePath("/vehicles")
    return {
      ok: true,
      message: `Wake sent (${state ?? "state unknown"}). It can take a few seconds; then Refresh data.`,
    }
  } catch (error) {
    return fail(error)
  }
}

export async function sendCommand(
  id: string,
  input: CommandInput,
  confirmed: boolean,
): Promise<ActionState> {
  await requireOwner()
  const limit = checkRateLimit("tesla:cmd:*", { max: 20, windowMs: 60_000 })
  if (!limit.allowed) return { ok: false, message: "Slow down: wait a minute." }
  try {
    const vin = await vehicleVin(id)
    const client = commandClient(restTransport(await apiDeps()))
    const result = await client.run(vin, input, { confirmed })
    console.error(
      `[tesla] command ${input.command} for ${maskVin(vin)}: ${result.ok ? "ok" : "refused"}`,
    )
    return result.ok
      ? { ok: true, message: `${input.command}: done.` }
      : {
          ok: false,
          message: `${input.command}: the car said no${result.reason ? ` (${result.reason})` : ""}.`,
        }
  } catch (error) {
    return fail(error)
  }
}
