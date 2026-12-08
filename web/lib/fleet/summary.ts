// Turns the cached vehicle_data JSON into the values the page shows, in km,
// °C and bar. Tesla reports distances in miles and pressures in bar.
const KM_PER_MILE = 1.609344

type Json = Record<string, unknown>
const obj = (v: unknown): Json =>
  v && typeof v === "object" ? (v as Json) : {}
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null)
const str = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null
const km = (miles: unknown): number | null => {
  const n = num(miles)
  return n === null ? null : Math.round(n * KM_PER_MILE * 10) / 10
}

export type Summary = {
  battery: {
    level: number | null
    rangeKm: number | null
    chargeLimit: number | null
    chargingState: string | null
    chargerPowerKw: number | null
    minutesToFull: number | null
    portOpen: boolean | null
  }
  climate: {
    on: boolean | null
    insideC: number | null
    outsideC: number | null
    driverSetC: number | null
    passengerSetC: number | null
  }
  location: {
    lat: number
    lon: number
    mapUrl: string
    heading: number | null
  } | null
  vehicle: {
    locked: boolean | null
    sentry: boolean | null
    odometerKm: number | null
    software: string | null
    name: string | null
    open: string[]
  }
  tires: {
    fl: number | null
    fr: number | null
    rl: number | null
    rr: number | null
  }
  shift: string | null
}

export function summarize(data: unknown): Summary {
  const d = obj(data)
  const c = obj(d.charge_state)
  const cl = obj(d.climate_state)
  const dr = obj(d.drive_state)
  const v = obj(d.vehicle_state)
  const lat = num(dr.latitude)
  const lon = num(dr.longitude)
  const open: string[] = []
  const doors: [string, string][] = [
    ["df", "front left door"],
    ["pf", "front right door"],
    ["dr", "rear left door"],
    ["pr", "rear right door"],
    ["ft", "front trunk"],
    ["rt", "rear trunk"],
  ]
  for (const [k, label] of doors)
    if (num(v[k]) && num(v[k])! > 0) open.push(label)
  const bar = (x: unknown) => {
    const n = num(x)
    return n === null ? null : Math.round(n * 100) / 100
  }
  return {
    battery: {
      level: num(c.battery_level),
      rangeKm: km(c.battery_range ?? c.ideal_battery_range),
      chargeLimit: num(c.charge_limit_soc),
      chargingState: str(c.charging_state),
      chargerPowerKw: num(c.charger_power),
      minutesToFull: num(c.minutes_to_full_charge),
      portOpen: bool(c.charge_port_door_open),
    },
    climate: {
      on: bool(cl.is_climate_on),
      insideC: num(cl.inside_temp),
      outsideC: num(cl.outside_temp),
      driverSetC: num(cl.driver_temp_setting),
      passengerSetC: num(cl.passenger_temp_setting),
    },
    location:
      lat !== null && lon !== null
        ? {
            lat,
            lon,
            heading: num(dr.heading),
            mapUrl: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`,
          }
        : null,
    vehicle: {
      locked: bool(v.locked),
      sentry: bool(v.sentry_mode),
      odometerKm: km(v.odometer),
      software: str(v.car_version)?.split(" ")[0] ?? null,
      name: str(v.vehicle_name),
      open,
    },
    tires: {
      fl: bar(v.tpms_pressure_fl),
      fr: bar(v.tpms_pressure_fr),
      rl: bar(v.tpms_pressure_rl),
      rr: bar(v.tpms_pressure_rr),
    },
    shift: str(dr.shift_state),
  }
}

/** "5 minutes ago" style age, for a cache timestamp. */
export function ageText(at: Date | null, now: Date = new Date()): string {
  if (!at) return "never"
  const s = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000))
  if (s < 60) return "just now"
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}
