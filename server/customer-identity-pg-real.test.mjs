// Real PostgreSQL identity-guard integration tests.
// Opt in only with RUN_ASVA_IDENTITY_PG_TESTS=true after applying the
// non-production identity migrations to the configured test database.

import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest'
import pg from 'pg'

const { Pool } = pg
const enabled = process.env.RUN_ASVA_IDENTITY_PG_TESTS === 'true'
const real = enabled ? describe : describe.skip
const database = process.env.ASVA_IDENTITY_PG_DATABASE || 'asva_identity_test'
const user = process.env.ASVA_IDENTITY_PG_USER || process.env.USER || 'postgres'
let pool

async function rpc(action, payload = {}) {
  const result = await pool.query('SELECT public.asva_customer_identity_guard($1::jsonb)', [JSON.stringify({ action, table: 'asva_customer_identity_v1', ...payload })])
  return result.rows[0].asva_customer_identity_guard
}

real('Real PostgreSQL customer identity guard', () => {
  beforeAll(async () => {
    pool = new Pool({ database, user })
    await pool.query('SELECT 1')
  })

  afterAll(async () => {
    await pool?.end()
  })

  beforeEach(async () => {
    await pool.query('DELETE FROM public.asva_customer_identity_v1')
  })

  it('allows only one concurrent claim for one identity key', async () => {
    const [first, second] = await Promise.all([
      rpc('claim', { operationId: 'pg-op-a', customerId: 'pg-customer-a', actorId: 'pg-actor-a', keys: [{ type: 'phone', hash: 'pg-phone-1' }], now: '2026-12-08T00:00:00Z' }),
      rpc('claim', { operationId: 'pg-op-b', customerId: 'pg-customer-b', actorId: 'pg-actor-b', keys: [{ type: 'phone', hash: 'pg-phone-1' }], now: '2026-12-08T00:00:00Z' }),
    ])
    expect([first.status, second.status].filter((status) => status === 'CLAIMED')).toHaveLength(1)
    expect([first.status, second.status].some((status) => ['DUPLICATE', 'CONFLICT'].includes(status))).toBe(true)
  })

  it('rejects operation reuse with a different contact set', async () => {
    await expect(rpc('claim', { operationId: 'pg-op-reuse', customerId: 'pg-customer', actorId: 'pg-actor', keys: [{ type: 'phone', hash: 'pg-phone-1' }], now: '2026-12-08T00:00:00Z' })).resolves.toMatchObject({ status: 'CLAIMED' })
    await expect(rpc('claim', { operationId: 'pg-op-reuse', customerId: 'pg-customer', actorId: 'pg-actor', keys: [{ type: 'phone', hash: 'pg-phone-2' }], now: '2026-12-08T00:00:01Z' })).resolves.toMatchObject({ status: 'OPERATION_CONFLICT' })
  })

  it('commits a new contact and releases only the old customer contact', async () => {
    await rpc('claim', { operationId: 'pg-create', customerId: 'pg-customer', actorId: 'pg-actor', keys: [{ type: 'phone', hash: 'pg-phone-old' }], now: '2026-12-08T00:00:00Z' })
    await rpc('commit', { operationId: 'pg-create', customerId: 'pg-customer', actorId: 'pg-actor', retainKeys: [{ type: 'phone', hash: 'pg-phone-old' }], now: '2026-12-08T00:00:01Z' })
    await rpc('claim', { operationId: 'pg-update', customerId: 'pg-customer', actorId: 'pg-actor', keys: [{ type: 'phone', hash: 'pg-phone-new' }], now: '2026-12-08T00:00:02Z' })
    await rpc('commit', { operationId: 'pg-update', customerId: 'pg-customer', actorId: 'pg-actor', retainKeys: [{ type: 'phone', hash: 'pg-phone-new' }], releaseCustomerContacts: true, now: '2026-12-08T00:00:03Z' })
    const rows = await pool.query('SELECT identity_hash, status FROM public.asva_customer_identity_v1 WHERE customer_id = $1 ORDER BY identity_hash', ['pg-customer'])
    expect(rows.rows).toEqual([{ identity_hash: 'pg-phone-new', status: 'COMMITTED' }])
  })
})
