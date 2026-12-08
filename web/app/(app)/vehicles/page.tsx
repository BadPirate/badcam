import { Badge } from "@kaperkunde/ui/badge"
import { PageColumn, PageHeader } from "@kaperkunde/ui/page"

import { VehicleControls } from "@/components/vehicle-controls"
import { db } from "@/lib/db"
import { maskVin } from "@/lib/fleet/errors"
import { getStored } from "@/lib/fleet/store"
import { ageText, summarize } from "@/lib/fleet/summary"
import { RefreshList } from "./refresh-list"

export const dynamic = "force-dynamic"

const fmt = (n: number | null, unit: string, digits = 1) =>
  n === null ? "–" : `${Number(n.toFixed(digits))} ${unit}`
const yes = (b: boolean | null, a: string, c: string) =>
  b === null ? "–" : b ? a : c

export default async function VehiclesPage() {
  const [settings, vehicles] = await Promise.all([
    getStored(),
    db.teslaVehicle.findMany({ orderBy: { createdAt: "asc" } }).catch(() => []),
  ])
  const connected = Boolean(settings?.refreshTokenSealed)

  return (
    <PageColumn width="narrow">
      <PageHeader title="Vehicles" />
      {!connected ? (
        <p className="text-muted-foreground">
          Tesla is not connected. Set it up under{" "}
          <a className="underline" href="/settings">
            Settings
          </a>
          .
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Nothing here polls Tesla. Each button is one billed call; the list
            does not wake the car, only Wake does.
          </p>
          <RefreshList />
        </>
      )}
      {vehicles.map((v) => {
        const s = summarize(v.dataJson ? safeParse(v.dataJson) : null)
        const asleep = v.state === "asleep" || v.state === "offline"
        return (
          <section
            key={v.id}
            className="flex flex-col gap-3 rounded-card border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">
                {v.displayName ?? s.vehicle.name ?? "Vehicle"}
              </h2>
              <span className="text-sm text-muted-foreground">
                {maskVin(v.vin)}
              </span>
              <Badge variant={asleep ? "warning" : "default"}>
                {v.state ?? "unknown"}
              </Badge>
              <span className="text-xs text-muted-foreground">
                state {ageText(v.stateAt)}
              </span>
            </div>
            {asleep ? (
              <p className="text-sm">
                The car is {v.state}. Data below is the last cached copy; press
                Wake (billed) before refreshing or sending commands.
              </p>
            ) : null}
            {v.dataJson ? (
              <>
                <p className="text-xs text-muted-foreground">
                  Data from {ageText(v.dataAt)}
                  {v.dataAt
                    ? ` (${v.dataAt.toISOString().slice(0, 16).replace("T", " ")} UTC)`
                    : ""}
                </p>
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  <Row
                    k="Battery"
                    v={`${fmt(s.battery.level, "%", 0)} (limit ${fmt(s.battery.chargeLimit, "%", 0)})`}
                  />
                  <Row k="Range" v={fmt(s.battery.rangeKm, "km", 0)} />
                  <Row
                    k="Charging"
                    v={`${s.battery.chargingState ?? "–"}${s.battery.chargerPowerKw ? `, ${s.battery.chargerPowerKw} kW` : ""}${s.battery.minutesToFull ? `, ${s.battery.minutesToFull} min left` : ""}`}
                  />
                  <Row
                    k="Charge port"
                    v={yes(s.battery.portOpen, "open", "closed")}
                  />
                  <Row
                    k="Climate"
                    v={`${yes(s.climate.on, "on", "off")}, inside ${fmt(s.climate.insideC, "°C")}, outside ${fmt(s.climate.outsideC, "°C")}`}
                  />
                  <Row
                    k="Set temperature"
                    v={fmt(s.climate.driverSetC, "°C")}
                  />
                  <Row k="Locked" v={yes(s.vehicle.locked, "yes", "no")} />
                  <Row k="Sentry" v={yes(s.vehicle.sentry, "on", "off")} />
                  <Row k="Odometer" v={fmt(s.vehicle.odometerKm, "km", 0)} />
                  <Row k="Software" v={s.vehicle.software ?? "–"} />
                  <Row
                    k="Open"
                    v={
                      s.vehicle.open.length
                        ? s.vehicle.open.join(", ")
                        : "nothing"
                    }
                  />
                  <Row k="Gear" v={s.shift ?? "P / unknown"} />
                  <Row
                    k="Tire pressure (bar)"
                    v={`FL ${s.tires.fl ?? "–"} · FR ${s.tires.fr ?? "–"} · RL ${s.tires.rl ?? "–"} · RR ${s.tires.rr ?? "–"}`}
                  />
                  <Row
                    k="Location"
                    v={
                      s.location ? (
                        <a
                          className="underline"
                          href={s.location.mapUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {s.location.lat.toFixed(4)},{" "}
                          {s.location.lon.toFixed(4)} (OpenStreetMap)
                        </a>
                      ) : (
                        "–"
                      )
                    }
                  />
                </dl>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                No data yet. Press Refresh data.
              </p>
            )}
            {connected ? (
              <VehicleControls
                id={v.id}
                chargeLimit={s.battery.chargeLimit}
                driverTemp={s.climate.driverSetC}
                sentry={s.vehicle.sentry}
              />
            ) : null}
          </section>
        )
      })}
    </PageColumn>
  )
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="text-muted-foreground">{k}</dt>
      <dd>{v}</dd>
    </div>
  )
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
