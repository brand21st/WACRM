/**
 * Test helper: a small in-memory stand-in for the Supabase query
 * builder, with real filtering so routing / tenant-isolation tests
 * exercise actual row selection instead of canned responses.
 *
 * Supports: select (incl. `alias:table(*)` and `table!inner(cols)`
 * embeds resolved through `<singular>_id`), eq / neq / in / is / like
 * (with dotted `table.col` filters on embeds), order, limit, single,
 * maybeSingle, insert, update, upsert (onConflict + ignoreDuplicates),
 * delete, count/head, rpc. Not imported by app code.
 */

type Row = Record<string, unknown>
type Filter = (row: Row) => boolean

let seq = 0
function newId(table: string): string {
  seq += 1
  return `${table}-${seq}`
}

function fkFor(relation: string): string {
  return `${relation.replace(/s$/, '')}_id`
}

function get(row: Row, path: string): unknown {
  if (!path.includes('.')) return row[path]
  const [rel, col] = path.split('.')
  const nested = row[rel] as Row | null | undefined
  return nested ? nested[col] : undefined
}

export interface MemoryDb {
  tables: Record<string, Row[]>
  from(table: string): unknown
  rpc(name: string, args?: Row): Promise<{ data: null; error: null }>
  rpcCalls: { name: string; args?: Row }[]
}

export function createMemoryDb(seed: Record<string, Row[]> = {}): MemoryDb {
  const tables: Record<string, Row[]> = {}
  for (const [k, rows] of Object.entries(seed)) tables[k] = rows.map((r) => ({ ...r }))
  const rpcCalls: { name: string; args?: Row }[] = []

  function rowsOf(table: string): Row[] {
    if (!tables[table]) tables[table] = []
    return tables[table]
  }

  function builder(table: string) {
    let mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
    let embeds: { alias: string; relation: string; inner: boolean }[] = []
    const filters: Filter[] = []
    let limitN: number | null = null
    let order: { col: string; asc: boolean } | null = null
    let single: 'single' | 'maybe' | null = null
    let head = false
    let wantCount = false
    let returning = false
    let payload: Row[] = []
    let patch: Row = {}
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {}

    function parseSelect(cols: string) {
      embeds = []
      const re = /(?:(\w+):)?(\w+)(!inner)?\(([^)]*)\)/g
      let m: RegExpExecArray | null
      while ((m = re.exec(cols))) {
        embeds.push({ alias: m[1] ?? m[2], relation: m[2], inner: Boolean(m[3]) })
      }
    }

    function withEmbeds(row: Row): Row {
      if (embeds.length === 0) return row
      const out: Row = { ...row }
      for (const e of embeds) {
        const fk = row[fkFor(e.relation)] ?? row[`${e.alias}_id`]
        out[e.alias] = rowsOf(e.relation).find((r) => r.id === fk) ?? null
      }
      return out
    }

    function matching(): Row[] {
      let rows = rowsOf(table).map((r) => ({ raw: r, view: withEmbeds(r) }))
      rows = rows.filter(({ view }) =>
        embeds.every((e) => !e.inner || view[e.alias] != null),
      )
      rows = rows.filter(({ view }) => filters.every((f) => f(view)))
      if (order) {
        const { col, asc } = order
        rows.sort((a, b) => {
          const av = String(a.view[col] ?? '')
          const bv = String(b.view[col] ?? '')
          return asc ? av.localeCompare(bv) : bv.localeCompare(av)
        })
      }
      if (limitN != null) rows = rows.slice(0, limitN)
      return rows.map((r) => r.raw)
    }

    function execute(): { data: unknown; error: unknown; count?: number } {
      if (mode === 'insert') {
        const inserted = payload.map((r) => {
          const row = { id: newId(table), created_at: new Date().toISOString(), ...r }
          rowsOf(table).push(row)
          return row
        })
        return finish(inserted)
      }
      if (mode === 'upsert') {
        const keys = (upsertOpts.onConflict ?? 'id').split(',').map((k) => k.trim())
        const out: Row[] = []
        for (const r of payload) {
          const existing = rowsOf(table).find((x) => keys.every((k) => x[k] === r[k]))
          if (existing) {
            if (!upsertOpts.ignoreDuplicates) {
              Object.assign(existing, r)
              out.push(existing)
            }
          } else {
            const row = { id: newId(table), ...r }
            rowsOf(table).push(row)
            out.push(row)
          }
        }
        return finish(out)
      }
      if (mode === 'update') {
        const hit = matching()
        for (const r of hit) Object.assign(r, patch)
        return finish(hit)
      }
      if (mode === 'delete') {
        const hit = new Set(matching())
        tables[table] = rowsOf(table).filter((r) => !hit.has(r))
        return finish([...hit])
      }
      const rows = matching().map(withEmbeds)
      if (head) return { data: null, error: null, count: rows.length }
      return finish(rows, wantCount ? rows.length : undefined)
    }

    function finish(rows: Row[], count?: number) {
      const data = mode === 'select' || returning ? rows.map((r) => ({ ...r })) : null
      if (single) {
        if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } }
        if (rows.length === 0) {
          return single === 'single'
            ? { data: null, error: { code: 'PGRST116', message: 'no rows' } }
            : { data: null, error: null }
        }
        return { data: data ? data[0] : null, error: null }
      }
      return { data, error: null, count }
    }

    const api: Record<string, unknown> = {
      select(cols = '*', opts?: { head?: boolean; count?: string }) {
        if (mode === 'select') parseSelect(cols)
        else returning = true
        head = Boolean(opts?.head)
        wantCount = Boolean(opts?.count)
        return api
      },
      insert(rows: Row | Row[]) {
        mode = 'insert'
        payload = Array.isArray(rows) ? rows : [rows]
        return api
      },
      upsert(rows: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
        mode = 'upsert'
        payload = Array.isArray(rows) ? rows : [rows]
        upsertOpts = opts ?? {}
        return api
      },
      update(p: Row) {
        mode = 'update'
        patch = p
        return api
      },
      delete() {
        mode = 'delete'
        return api
      },
      eq(col: string, v: unknown) {
        filters.push((r) => get(r, col) === v)
        return api
      },
      neq(col: string, v: unknown) {
        filters.push((r) => get(r, col) !== v)
        return api
      },
      in(col: string, vs: unknown[]) {
        filters.push((r) => vs.includes(get(r, col)))
        return api
      },
      is(col: string, v: unknown) {
        filters.push((r) => (get(r, col) ?? null) === v)
        return api
      },
      like(col: string, pattern: string) {
        const suffix = pattern.replace(/^%/, '')
        filters.push((r) => String(get(r, col) ?? '').endsWith(suffix))
        return api
      },
      not() {
        return api
      },
      order(col: string, opts?: { ascending?: boolean }) {
        order = { col, asc: opts?.ascending !== false }
        return api
      },
      limit(n: number) {
        limitN = n
        return api
      },
      single() {
        single = 'single'
        return api
      },
      maybeSingle() {
        single = 'maybe'
        return api
      },
      then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
        return Promise.resolve()
          .then(execute)
          .then(onFulfilled, onRejected)
      },
    }
    return api
  }

  return {
    tables,
    from: (table: string) => builder(table),
    rpc: async (name: string, args?: Row) => {
      rpcCalls.push({ name, args })
      return { data: null, error: null }
    },
    rpcCalls,
  }
}
