"use client"

import { useState, useTransition } from "react"
import { Button } from "@kaperkunde/ui/button"

import { refreshVehicles, type ActionState } from "./actions"

export function RefreshList() {
  const [result, setResult] = useState<ActionState | null>(null)
  const [busy, start] = useTransition()
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        size="lg"
        disabled={busy}
        onClick={() => start(async () => setResult(await refreshVehicles()))}
      >
        {busy ? "Loading…" : "Refresh vehicle list"}
      </Button>
      {result ? (
        <p
          role="status"
          className={result.ok ? "text-sm" : "text-sm text-destructive"}
        >
          {result.message}
        </p>
      ) : null}
    </div>
  )
}
