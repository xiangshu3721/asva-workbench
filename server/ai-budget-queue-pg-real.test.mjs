// Real PostgreSQL 16 integration tests for the durable AI budget queue.
// Opt in only in an isolated non-production database after applying the three
// budget migrations in order. No model/provider requests are made by this suite.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import pg from 'pg'

const { Pool } = pg
const enabled = process.env.RUN_ASVA_AI_BUDGET_PG_TESTS === 'true'
const real = enabled ? describe : describe.skip
const database = process.env.ASVA_AI_BUDGET_PG_DATABASE || 'asva_ai_budget_test'
const user = process.env.ASVA_AI_BUDGET_PG_USER || 'postgres'
const host = process.env.PGHOST || '127.0.0.1'
const port = Number(process.env.PGPORT || 5432)
const password = process.env.PGPASSWORD || ''
const day = '2026-12-09'
const now = '2026-12-09T00:00:00.000Z'
let pool

const reservationId = (operationId) => 'op:' + crypto.createHash('sha256').update(operationId).digest('hex')

async function rpc(functionName, action, payload = {}) {
  if (!['asva_ai_budget_guard', 'asva_ai_budget_guard_queue'].includes(functionName)) {
    throw new Error('Unsupported AI budget RPC function.')
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE service_role')
    await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: 'service_role' })])
    const body = JSON.stringify({ action, table: 'asva_ai_budget_v1', ...payload })
    const result = await client.query('SELECT public.' + functionName + '($1::jsonb) AS result', [body])
    await client.query('COMMIT')
    return result.rows[0].result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

async function setMode(mode) {
  return rpc('asva_ai_budget_guard', 'set_control', { mode, actorId: 'pg-test-admin', now })
}

function task(operationId, { maxConcurrent = 2, dailyLimit = 20, sourceVersion = 'version:' + operationId } = {}) {
  return {
    operationId,
    reservationId: reservationId(operationId),
    sourceId: 'source:' + operationId,
    sourceVersion,
    actorId: 'pg-test-admin',
    day,
    now,
    dailyLimit,
    maxConcurrent,
  }
}

async function reserve(operationId, options = {}) {
  const result = await rpc('asva_ai_budget_guard', 'reserve', task(operationId, options))
  expect(result.error).toBeUndefined()
  expect(result.reservation).toBeTruthy()
  return result.reservation
}

async function enqueue(operationId, options = {}) {
  const result = await rpc('asva_ai_budget_guard_queue', 'enqueue', task(operationId, options))
  expect(result.error).toBeUndefined()
  expect(result.reservation).toBeTruthy()
  return result
}

async function claim(reservation, { maxConcurrent = 2, dailyLimit = 20, at = now } = {}) {
  return rpc('asva_ai_budget_guard_queue', 'claim', {
    reservation,
    now: at,
    dailyLimit,
    maxConcurrent,
  })
}

async function markAttempted(reservation) {
  const result = await rpc('asva_ai_budget_guard', 'mark_attempted', { reservation, now })
  expect(result.error).toBeUndefined()
  return result
}

async function complete(reservation, { status = 'SUCCEEDED', releaseActive = true } = {}) {
  const result = await rpc('asva_ai_budget_guard', 'complete', {
    reservation,
    status,
    releaseActive,
    inputTokens: 11,
    outputTokens: 17,
    now,
  })
  expect(result.error).toBeUndefined()
  return result
}

async function activeCount() {
  const result = await pool.query("SELECT active FROM public.asva_ai_budget_v1 WHERE id = 'control'")
  return result.rows[0].active
}

real('Real PostgreSQL 16 AI budget queue', () => {
  beforeAll(async () => {
    pool = new Pool({ database, user, host, port, password })
    await pool.query('SELECT 1')
  })

  afterAll(async () => {
    await pool?.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM public.asva_ai_budget_v1 WHERE id <> 'control'")
    await pool.query("UPDATE public.asva_ai_budget_v1 SET mode = 'ENABLED', quota_day = NULL, used = 0, active = 0, active_operation_id = NULL WHERE id = 'control'")
  })

  it('supports two concurrent reservations through ATTEMPTED and completion', async () => {
    const [first, second] = await Promise.all([
      reserve('pg-concurrent-a', { maxConcurrent: 2 }),
      reserve('pg-concurrent-b', { maxConcurrent: 2 }),
    ])
    expect(first.status).toBe('RESERVED')
    expect(second.status).toBe('RESERVED')
    await markAttempted(first)
    await markAttempted(second)
    expect(await activeCount()).toBe(2)
    await complete(first)
    expect(await activeCount()).toBe(1)
    await complete(second)
    expect(await activeCount()).toBe(0)

    const stats = await rpc('asva_ai_budget_guard_queue', 'daily_stats', { day, now })
    expect(stats.used).toBe(2)
    expect(stats.successCount).toBe(2)
    expect(stats.activeCount).toBe(0)
  })

  it('keeps a third task queued until a concurrency slot is released', async () => {
    const first = await reserve('pg-queue-a', { maxConcurrent: 2 })
    const second = await reserve('pg-queue-b', { maxConcurrent: 2 })
    await markAttempted(first)
    await markAttempted(second)

    const queued = await enqueue('pg-queue-c', { maxConcurrent: 2 })
    expect(queued.reservation.status).toBe('QUEUED')
    const blocked = await claim(queued.reservation, { maxConcurrent: 2 })
    expect(blocked.queued).toBe(true)
    expect(blocked.reservation.status).toBe('QUEUED')

    await complete(first)
    const claimed = await claim(queued.reservation, { maxConcurrent: 2 })
    expect(claimed.reservation.status).toBe('RESERVED')
    await markAttempted(claimed.reservation)
    await complete(second)
    await complete(claimed.reservation)
    expect(await activeCount()).toBe(0)
  })

  it('blocks queued claims while paused and resumes them after re-enable', async () => {
    const first = await reserve('pg-pause-a', { maxConcurrent: 1 })
    await markAttempted(first)
    const queued = await enqueue('pg-pause-b', { maxConcurrent: 1 })

    await setMode('PAUSED')
    const paused = await claim(queued.reservation, { maxConcurrent: 1 })
    expect(paused.error?.code).toBe('AI_BUDGET_EMERGENCY_PAUSED')

    await setMode('ENABLED')
    await complete(first)
    const resumed = await claim(queued.reservation, { maxConcurrent: 1 })
    expect(resumed.reservation.status).toBe('RESERVED')
    await markAttempted(resumed.reservation)
    await complete(resumed.reservation)
  })

  it('deduplicates the same operation and rejects changed operation payloads', async () => {
    const first = await enqueue('pg-idempotent-op')
    const duplicate = await enqueue('pg-idempotent-op')
    expect(first.duplicate).toBe(false)
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.reservation._id).toBe(first.reservation._id)

    const conflict = await rpc('asva_ai_budget_guard_queue', 'enqueue', task('pg-idempotent-op', { sourceVersion: 'changed-version' }))
    expect(conflict.error?.code).toBe('AI_BUDGET_OPERATION_CONFLICT')
  })

  it('does not requeue an expired ATTEMPTED request with an ambiguous provider outcome', async () => {
    const reservation = await reserve('pg-expired-attempted', { maxConcurrent: 1 })
    await markAttempted(reservation)

    const recovered = await rpc('asva_ai_budget_guard_queue', 'recover_expired', {
      reservation,
      now: '2026-12-09T00:10:00.000Z',
      leaseSeconds: 150,
    })
    expect(recovered.recovered).toBe(false)
    expect(recovered.ambiguous).toBe(true)
    expect(recovered.reservation.status).toBe('ATTEMPTED')

    const row = await pool.query('SELECT status FROM public.asva_ai_budget_v1 WHERE id = $1', [reservation._id])
    expect(row.rows[0].status).toBe('ATTEMPTED')
    expect(await activeCount()).toBe(1)
  })

  it('atomically grants only one of two concurrent claims when one slot is available', async () => {
    const first = await enqueue('pg-claim-race-a', { maxConcurrent: 1 })
    const second = await enqueue('pg-claim-race-b', { maxConcurrent: 1 })

    const results = await Promise.all([
      claim(first.reservation, { maxConcurrent: 1 }),
      claim(second.reservation, { maxConcurrent: 1 }),
    ])
    const claimed = results.filter((item) => item.reservation?.status === 'RESERVED')
    const waiting = results.filter((item) => item.reservation?.status === 'QUEUED')
    expect(claimed).toHaveLength(1)
    expect(waiting).toHaveLength(1)

    await markAttempted(claimed[0].reservation)
    await complete(claimed[0].reservation)
    const next = waiting[0] === results[0] ? first : second
    const resumed = await claim(next.reservation, { maxConcurrent: 1 })
    expect(resumed.reservation.status).toBe('RESERVED')
    await markAttempted(resumed.reservation)
    await complete(resumed.reservation)
    expect(await activeCount()).toBe(0)
  })
})
