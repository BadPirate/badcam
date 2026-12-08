"use client"

import { useActionState } from "react"
import { CopyableValue } from "@kaperkunde/ui/copy-button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Checkbox, Input, Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"

import {
  generateTeslaKey,
  registerWithTesla,
  saveTeslaSettings,
  type TeslaState,
} from "@/app/(app)/settings/tesla-actions"
import type { EffectiveTesla } from "@/lib/fleet/config"

const EMPTY: TeslaState = { errors: {}, message: null }

const SECRET_TEXT = {
  env: "set (from env)",
  custom: "set (custom)",
  unset: "not set",
  unreadable: "set, but unreadable: the secret key changed. Enter it again.",
} as const

export function TeslaSettingsForm({
  tesla,
}: {
  tesla: Pick<
    EffectiveTesla,
    "clientId" | "region" | "sources" | "secret" | "keyConfigured"
  >
}) {
  const [state, action] = useActionState<TeslaState, FormData>(
    saveTeslaSettings,
    EMPTY,
  )
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field
        label="Client id"
        htmlFor="clientId"
        hint={`Currently ${tesla.sources.clientId === "custom" ? "a custom value" : tesla.sources.clientId === "env" ? "from the environment (TESLA_CLIENT_ID)" : "not set"}. Empty uses the environment value.`}
        error={state.errors.clientId}
      >
        <Input
          id="clientId"
          name="clientId"
          defaultValue={
            tesla.sources.clientId === "custom" ? tesla.clientId : ""
          }
          placeholder={tesla.sources.clientId === "env" ? tesla.clientId : ""}
          autoComplete="off"
        />
      </Field>
      <Field
        label="Client secret"
        htmlFor="clientSecret"
        hint={
          tesla.keyConfigured
            ? `Status: ${SECRET_TEXT[tesla.secret]}. Never shown; leave empty to keep it.`
            : `Status: ${SECRET_TEXT[tesla.secret]}. Storing a secret here is disabled: set SETTINGS_SECRET_KEY (openssl rand -base64 32).`
        }
        error={state.errors.clientSecret}
      >
        <Input
          id="clientSecret"
          name="clientSecret"
          type="password"
          autoComplete="new-password"
          disabled={!tesla.keyConfigured}
        />
      </Field>
      {tesla.secret === "custom" || tesla.secret === "unreadable" ? (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="clearClientSecret" />
          Remove the custom secret and use the environment value
        </label>
      ) : null}
      <Field
        label="Region"
        htmlFor="region"
        hint={`Currently ${tesla.region.toUpperCase()} (${tesla.sources.region}). The Tesla account's region, not the car's: an account made in the US is NA even with the car in Europe. After changing it, Register and Reconnect.`}
        error={state.errors.region}
      >
        <Select
          // Remount on a saved change: the form reset after Save would
          // otherwise show the old default while a new region is stored.
          key={`${tesla.sources.region}:${tesla.region}`}
          id="region"
          name="region"
          defaultValue={tesla.sources.region === "custom" ? tesla.region : ""}
        >
          <option value="">Use the environment value (default EU)</option>
          <option value="eu">EU</option>
          <option value="na">NA</option>
        </Select>
      </Field>
      <FormNote message={state.message} />
      <SubmitButton size="lg" pendingText="Saving…">
        Save Tesla settings
      </SubmitButton>
    </form>
  )
}

export function TeslaKeyForm({ hasKey }: { hasKey: boolean }) {
  const [state, action] = useActionState<TeslaState, FormData>(
    () => generateTeslaKey(),
    EMPTY,
  )
  return (
    <form action={action} className="flex flex-col gap-2">
      <FormError error={state.errors.key} />
      <FormNote message={state.message} />
      <SubmitButton size="lg" variant="outline" pendingText="Generating…">
        {hasKey ? "Replace key pair" : "Generate key pair"}
      </SubmitButton>
    </form>
  )
}

export function TeslaRegisterForm() {
  const [state, action] = useActionState<TeslaState, FormData>(
    () => registerWithTesla(),
    EMPTY,
  )
  return (
    <form action={action} className="flex flex-col gap-2">
      <FormError error={state.errors.register} />
      <FormNote message={state.message} />
      <SubmitButton size="lg" variant="outline" pendingText="Registering…">
        Register with Tesla
      </SubmitButton>
    </form>
  )
}

export function Copyable({ value }: { value: string }) {
  return <CopyableValue value={value} />
}
