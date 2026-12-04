/**
 * Stable product ids for catalog test fixtures.
 *
 * They must be real UUIDs: `getProductById` rejects anything else before
 * it queries (Postgres would raise 22P02 on a non-UUID id), so readable
 * ids like `p-red` silently resolve to "product not found".
 *
 * Test-only. Nothing in production code imports this module.
 */
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

export const PID = {
  red: uuid(1),
  navy: uuid(2),
  gold: uuid(3),
  b: uuid(4),
  cheap: uuid(5),
  blue: uuid(6),
  oos: uuid(7),
  cam: uuid(8),
  wallet: uuid(9),
  tee: uuid(10),
  nail: uuid(11),
  kitchen: uuid(12),
  teddy: uuid(13),
  draft: uuid(14),
} as const
