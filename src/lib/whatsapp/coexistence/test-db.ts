/**
 * Test helper: a chainable fake Supabase client. Every query chain
 * records its operations and resolves through `resolve(table, ops)`.
 * Not imported by app code.
 */
export interface FakeOp {
  method: string
  args: unknown[]
}

export interface FakeCall {
  table: string
  ops: FakeOp[]
}

export type FakeResolver = (
  table: string,
  ops: FakeOp[],
) => { data?: unknown; error?: unknown; count?: number }

export function opArgs(call: FakeCall, method: string): unknown[] | undefined {
  return call.ops.find((op) => op.method === method)?.args
}

export function hasOp(call: FakeCall, method: string): boolean {
  return call.ops.some((op) => op.method === method)
}

export function createFakeDb(resolve: FakeResolver) {
  const calls: FakeCall[] = []

  function chain(call: FakeCall): unknown {
    const proxy: unknown = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            const result = resolve(call.table, call.ops)
            const settled = {
              data: result.data ?? null,
              error: result.error ?? null,
              count: result.count,
            }
            return (onFulfilled: (v: unknown) => unknown) =>
              Promise.resolve(settled).then(onFulfilled)
          }
          return (...args: unknown[]) => {
            call.ops.push({ method: String(prop), args })
            return proxy
          }
        },
      },
    )
    return proxy
  }

  const db = {
    from(table: string) {
      const call: FakeCall = { table, ops: [] }
      calls.push(call)
      return chain(call)
    },
  }

  return { db, calls }
}
