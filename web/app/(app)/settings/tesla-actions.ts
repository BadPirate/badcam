"use server"

import { revalidatePath } from "next/cache"

import { requireOwner } from "@/lib/auth/session"
import { regionFrom, secretBox } from "@/lib/fleet/config"
import { generateKeyPair } from "@/lib/fleet/keys"
import { registerPartner } from "@/lib/fleet/partner"
import { FleetError } from "@/lib/fleet/errors"
import {
  getStored,
  loadTesla,
  patchStored,
  tokenStore,
} from "@/lib/fleet/store"

export type TeslaState = {
  errors: Record<string, string>
  message: string | null
}

export async function saveTeslaSettings(
  _: TeslaState,
  form: FormData,
): Promise<TeslaState> {
  await requireOwner()
  const clientId = String(form.get("clientId") ?? "").trim()
  const secret = String(form.get("clientSecret") ?? "")
  const regionText = String(form.get("region") ?? "").trim()
  const errors: Record<string, string> = {}
  if (clientId.length > 255 || /\s/.test(clientId))
    errors.clientId = "Enter the client id from developer.tesla.com."
  if (regionText && !regionFrom(regionText)) errors.region = "Choose EU or NA."
  if (secret.length > 1000) errors.clientSecret = "That secret is too long."
  const sealed =
    secret === ""
      ? undefined
      : secretBox(process.env).configured()
        ? secretBox(process.env).seal(secret)
        : null
  if (sealed === null)
    errors.clientSecret =
      "SETTINGS_SECRET_KEY is not set, so a secret cannot be stored."
  if (Object.keys(errors).length > 0) return { errors, message: null }
  await patchStored({
    clientId: clientId || null,
    region: regionText || null,
    ...(form.get("clearClientSecret") === "on"
      ? { clientSecretSealed: null }
      : sealed
        ? { clientSecretSealed: sealed }
        : {}),
  })
  revalidatePath("/settings")
  return { errors: {}, message: "Saved." }
}

export async function generateTeslaKey(): Promise<TeslaState> {
  await requireOwner()
  try {
    const pair = generateKeyPair(process.env)
    await patchStored({ ...pair, keyCreatedAt: new Date() })
    revalidatePath("/settings")
    return {
      errors: {},
      message: "New key pair created. Register with Tesla again.",
    }
  } catch (error) {
    return { errors: { key: (error as Error).message }, message: null }
  }
}

export async function registerWithTesla(): Promise<TeslaState> {
  await requireOwner()
  try {
    // Tesla fetches the public key while registering, so it must exist first.
    if (!(await getStored())?.publicKeyPem) {
      await patchStored({
        ...generateKeyPair(process.env),
        keyCreatedAt: new Date(),
      })
    }
    const result = await registerPartner(await loadTesla())
    await patchStored({
      partnerDomain: result.domain,
      partnerRegisteredAt: new Date(),
    })
    revalidatePath("/settings")
    return { errors: {}, message: result.message }
  } catch (error) {
    return {
      errors: {
        register:
          error instanceof FleetError ? error.message : "Registration failed.",
      },
      message: null,
    }
  }
}

export async function disconnectTesla(): Promise<void> {
  await requireOwner()
  await tokenStore.clear()
  revalidatePath("/settings")
  revalidatePath("/vehicles")
}
