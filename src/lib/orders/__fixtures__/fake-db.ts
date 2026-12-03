/**
 * Tiny in-memory stand-in for the Supabase query builder, covering
 * the subset the order services use. Test-only.
 */

type Row = Record<string, unknown>
type Filter = (row: Row) => boolean

let idSeq = 0
const newId = () => `id-${++idSeq}`

class Query {
  private filters: Filter[] = []
  private orderBy: { col: string; asc: boolean } | null = null
  private max: number | null = null
  private mode: 'select' | 'update' | 'insert' | 'upsert' = 'select'
  private patch: Row | null = null
  private rows: Row[] = []
  private returning = false
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {}

  constructor(private readonly db: FakeDb, private readonly table: string) {}

  select() {
    this.returning = this.mode !== 'select'
    return this
  }
  insert(rows: Row | Row[]) {
    this.mode = 'insert'
    this.rows = Array.isArray(rows) ? rows : [rows]
    return this
  }
  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.mode = 'upsert'
    this.rows = Array.isArray(rows) ? rows : [rows]
    this.upsertOpts = opts
    return this
  }
  update(patch: Row) {
    this.mode = 'update'
    this.patch = patch
    return this
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => r[col] === v)
    return this
  }
  neq(col: string, v: unknown) {
    this.filters.push((r) => r[col] !== v)
    return this
  }
  in(col: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(r[col]))
    return this
  }
  is(col: string, v: unknown) {
    this.filters.push((r) => (r[col] ?? null) === v)
    return this
  }
  not(col: string, op: string, v: unknown) {
    if (op === 'is') this.filters.push((r) => (r[col] ?? null) !== v)
    return this
  }
  lt(col: string, v: number | string) {
    this.filters.push((r) => (r[col] as number | string) < v)
    return this
  }
  lte(col: string, v: number | string) {
    this.filters.push((r) => (r[col] as number | string) <= v)
    return this
  }
  order(col: string, opts: { ascending?: boolean } = {}) {
    this.orderBy = { col, asc: opts.ascending !== false }
    return this
  }
  limit(n: number) {
    this.max = n
    return this
  }
  async maybeSingle() {
    const { data, error } = this.run()
    return { data: (data as Row[] | null)?.[0] ?? null, error }
  }
  async single() {
    const { data, error } = this.run()
    const row = (data as Row[] | null)?.[0] ?? null
    return { data: row, error: error ?? (row ? null : { code: 'PGRST116' }) }
  }
  then<T>(resolve: (v: { data: unknown; error: unknown }) => T) {
    return Promise.resolve(this.run()).then(resolve)
  }

  private matches(row: Row) {
    return this.filters.every((f) => f(row))
  }

  private run(): { data: Row[] | null; error: { code: string } | null } {
    const table = this.db.table(this.table)
    if (this.mode === 'insert' || this.mode === 'upsert') {
      const out: Row[] = []
      for (const input of this.rows) {
        const row: Row = { id: newId(), ...input }
        const conflictCols =
          this.mode === 'upsert' && this.upsertOpts.onConflict
            ? this.upsertOpts.onConflict.split(',')
            : this.db.uniques[this.table] ?? []
        const clash = conflictCols.length
          ? table.find((r) => conflictCols.every((c) => r[c] === row[c]))
          : undefined
        if (clash) {
          if (this.mode === 'insert') return { data: null, error: { code: '23505' } }
          if (this.upsertOpts.ignoreDuplicates) continue
          Object.assign(clash, input)
          out.push(clash)
          continue
        }
        table.push(row)
        out.push(row)
      }
      return { data: out, error: null }
    }
    let hit = table.filter((r) => this.matches(r))
    if (this.mode === 'update') {
      for (const r of hit) Object.assign(r, this.patch)
      return { data: this.returning ? hit.map((r) => ({ ...r })) : null, error: null }
    }
    if (this.orderBy) {
      const { col, asc } = this.orderBy
      hit = [...hit].sort((a, b) =>
        (a[col] as number) < (b[col] as number) ? (asc ? -1 : 1) : (a[col] as number) > (b[col] as number) ? (asc ? 1 : -1) : 0,
      )
    }
    if (this.max != null) hit = hit.slice(0, this.max)
    return { data: hit.map((r) => ({ ...r })), error: null }
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {}
  /** Unique column sets per table (for 23505 on insert). */
  uniques: Record<string, string[]> = {
    commerce_order_addresses: ['order_id', 'version'],
  }

  table(name: string): Row[] {
    this.tables[name] ??= []
    return this.tables[name]
  }

  seed(name: string, rows: Row[]) {
    this.table(name).push(...rows.map((r) => ({ ...r })))
    return this
  }

  from(name: string) {
    return new Query(this, name)
  }
}
