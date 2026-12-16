// An in-memory stand-in for the few `db.event` calls the archive code makes.
type Row = Record<string, unknown> & { id: string }
type Cond = unknown

function matches(row: Row, where: Record<string, Cond>): boolean {
  return Object.entries(where).every(([field, cond]) => {
    if (field === "deviceId_kind_key") {
      const c = cond as Record<string, unknown>
      return (
        row.deviceId === c.deviceId && row.kind === c.kind && row.key === c.key
      )
    }
    const value = row[field] ?? null
    if (cond !== null && typeof cond === "object") {
      const c = cond as { in?: unknown[]; notIn?: unknown[] }
      if (c.in) return c.in.includes(value)
      if (c.notIn) return !c.notIn.includes(value)
    }
    return value === cond
  })
}

export function memoryEvents() {
  const rows = new Map<string, Row>()
  let seq = 0
  const find = (where: Record<string, Cond>) =>
    [...rows.values()].find((r) => matches(r, where)) ?? null
  const api = {
    findUnique: async ({ where }: { where: Record<string, Cond> }) =>
      find(where),
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row: Row = {
        id: `e${++seq}`,
        deletedAt: null,
        archiveState: null,
        hasPoster: false,
        uploadRequestedAt: null,
        ...data,
      }
      rows.set(row.id, row)
      return row
    },
    update: async ({
      where,
      data,
    }: {
      where: Record<string, Cond>
      data: Record<string, unknown>
    }) => {
      const row = find(where)
      if (!row) throw new Error("not found")
      Object.assign(row, data)
      return row
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, Cond>
      data: Record<string, unknown>
    }) => {
      const hit = [...rows.values()].filter((r) => matches(r, where))
      for (const r of hit) Object.assign(r, data)
      return { count: hit.length }
    },
    findMany: async ({ where }: { where: Record<string, Cond> }) =>
      [...rows.values()].filter((r) => matches(r, where)),
  }
  return { rows, api }
}
