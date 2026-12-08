"use client"

import { useState, useTransition } from "react"
import { Button } from "@kaperkunde/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@kaperkunde/ui/dialog"
import { Input } from "@kaperkunde/ui/input"

import {
  refreshData,
  sendCommand,
  wake,
  type ActionState,
} from "@/app/(app)/vehicles/actions"
import type { CommandInput } from "@/lib/fleet/client"

type Pending = { label: string; input: CommandInput } | null

export function VehicleControls({
  id,
  chargeLimit,
  driverTemp,
  sentry,
}: {
  id: string
  chargeLimit: number | null
  driverTemp: number | null
  sentry: boolean | null
}) {
  const [result, setResult] = useState<ActionState | null>(null)
  const [busy, start] = useTransition()
  const [confirming, setConfirming] = useState<Pending>(null)
  const [limit, setLimit] = useState(String(chargeLimit ?? 80))
  const [temp, setTemp] = useState(String(driverTemp ?? 21))

  const run = (fn: () => Promise<ActionState>) =>
    start(async () => setResult(await fn()))
  const cmd = (input: CommandInput, confirmed = false) =>
    run(() => sendCommand(id, input, confirmed))
  const btn = (label: string, input: CommandInput) => (
    <Button
      key={label}
      type="button"
      variant="outline"
      size="lg"
      disabled={busy}
      onClick={() => cmd(input)}
    >
      {label}
    </Button>
  )
  const sensitive = (label: string, input: CommandInput) => (
    <Button
      key={label}
      type="button"
      variant="destructive-soft"
      size="lg"
      disabled={busy}
      onClick={() => setConfirming({ label, input })}
    >
      {label}
    </Button>
  )

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="lg"
          disabled={busy}
          onClick={() => run(() => refreshData(id))}
        >
          Refresh data
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="lg"
          disabled={busy}
          onClick={() => run(() => wake(id))}
        >
          Wake
        </Button>
        {busy ? <span className="self-center text-sm">Working…</span> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {btn("Lock", { command: "door_lock" })}
        {sensitive("Unlock", { command: "door_unlock" })}
        {btn("Climate on", { command: "auto_conditioning_start" })}
        {btn("Climate off", { command: "auto_conditioning_stop" })}
        {btn("Start charging", { command: "charge_start" })}
        {btn("Stop charging", { command: "charge_stop" })}
        {btn(sentry ? "Sentry off" : "Sentry on", {
          command: "set_sentry_mode",
          on: !sentry,
        })}
        {sensitive("Open frunk", { command: "actuate_trunk", which: "front" })}
        {sensitive("Open trunk", { command: "actuate_trunk", which: "rear" })}
        {btn("Honk", { command: "honk_horn" })}
        {btn("Flash lights", { command: "flash_lights" })}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Temperature (°C)
          <Input
            type="number"
            min={15}
            max={28}
            step={0.5}
            value={temp}
            onChange={(e) => setTemp(e.target.value)}
            className="w-28"
          />
        </label>
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={busy}
          onClick={() =>
            cmd({ command: "set_temps", driverTemp: Number(temp) })
          }
        >
          Set temperature
        </Button>
        <label className="flex flex-col gap-1 text-sm">
          Charge limit (%)
          <Input
            type="number"
            min={50}
            max={100}
            step={1}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            className="w-28"
          />
        </label>
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={busy}
          onClick={() =>
            cmd({ command: "set_charge_limit", percent: Number(limit) })
          }
        >
          Set charge limit
        </Button>
      </div>
      {result ? (
        <p
          role="status"
          className={result.ok ? "text-sm" : "text-sm text-destructive"}
        >
          {result.message}
        </p>
      ) : null}
      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null)
        }}
      >
        <DialogContent>
          <DialogTitle>{confirming?.label}?</DialogTitle>
          <DialogDescription>
            This is sent to the car straight away.
          </DialogDescription>
          <DialogFooter>
            <DialogClose
              render={<Button variant="secondary" size="lg" type="button" />}
            >
              Cancel
            </DialogClose>
            <Button
              type="button"
              variant="destructive-soft"
              size="lg"
              onClick={() => {
                const input = confirming?.input
                setConfirming(null)
                if (input) cmd(input, true)
              }}
            >
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
