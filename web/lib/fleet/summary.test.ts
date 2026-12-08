import { describe, expect, it } from "vitest"

import { ageText, summarize } from "./summary"

describe("summarize", () => {
  it("converts miles to km and keeps bar and °C", () => {
    const s = summarize({
      charge_state: {
        battery_level: 71,
        battery_range: 100,
        charge_limit_soc: 80,
      },
      drive_state: { latitude: 52.1, longitude: 5.1 },
      vehicle_state: {
        odometer: 1000,
        tpms_pressure_fl: 2.9,
        df: 1,
        locked: true,
      },
    })
    expect(s.battery).toMatchObject({
      level: 71,
      rangeKm: 160.9,
      chargeLimit: 80,
    })
    expect(s.vehicle.odometerKm).toBe(1609.3)
    expect(s.tires.fl).toBe(2.9)
    expect(s.vehicle.open).toEqual(["front left door"])
    expect(s.location?.mapUrl).toContain("openstreetmap.org")
  })

  it("copes with nothing", () => {
    expect(summarize(null).battery.level).toBeNull()
    expect(summarize(null).location).toBeNull()
  })

  it("words the age", () => {
    const now = new Date("2026-12-08T12:00:00Z")
    expect(ageText(null, now)).toBe("never")
    expect(ageText(new Date("2026-12-08T11:30:00Z"), now)).toBe("30 min ago")
    expect(ageText(new Date("2026-12-08T09:00:00Z"), now)).toBe("3 h ago")
  })
})
