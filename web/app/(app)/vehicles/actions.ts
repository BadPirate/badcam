"use server"

import { revalidatePath } from "next/cache"

import { requireOwner } from "@/lib/auth/session"
import { type CommandInput } from "@/lib/fleet/client"
import { FleetError } from "@/lib/fleet/errors"
import { vehicleService } from "@/lib/fleet/service"

export type ActionState = { ok: boolean; message: string }

const fail = (error: unknown): ActionState => {
  if (error instanceof FleetError) return { ok: false, message: error.message }
  console.error("[tesla] unexpected error")
  return { ok: false, message: "Something went wrong." }
}

/** The list call: names and state only, does not wake any car. */
export async function refreshVehicles(): Promise<ActionState> {
  await requireOwner()
  try {
    const count = await vehicleService().refreshList()
    revalidatePath("/vehicles")
    return { ok: true, message: `${count} vehicle(s).` }
  } catch (error) {
    return fail(error)
  }
}

export async function refreshData(id: string): Promise<ActionState> {
  await requireOwner()
  try {
    await vehicleService().refreshData(id)
    revalidatePath("/vehicles")
    return { ok: true, message: "Data refreshed." }
  } catch (error) {
    if (error instanceof FleetError && error.kind === "asleep")
      revalidatePath("/vehicles")
    return fail(error)
  }
}

export async function wake(id: string): Promise<ActionState> {
  await requireOwner()
  try {
    const state = await vehicleService().wake(id)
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
  try {
    const result = await vehicleService().command(id, input, { confirmed })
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
