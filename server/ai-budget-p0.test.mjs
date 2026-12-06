import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CloudBaseAiBudgetGuard, operationIdForSalesUnderstanding, operationIdForUnderstanding } from './ai-budget-guard.mjs'

function memoryRpc() {
  const docs = new Map([['control', { mode: 'ENABLED', used: 0, active: 0 }]])
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body).request
    if (body.action === 'status') {
      const item = [...docs.values()].find((doc) => doc.kind === 'RESERVATION' && (doc.requestId === body.requestId || doc.operationId === body.operationId))
      return { ok: true, status: 200, json: async () => item ? { found: true, ...item } : { found: false } }
    }
    if (body.action === 'set_control') {
      docs.set('control', { ...docs.get('control'), mode: body.mode })
      return { ok: true, status: 200, json: async () => docs.get('control') }
    }
    if (body.action === 'control') return { ok: true, status: 200, json: async () => docs.get('control') }
    if (body.action === 'reclaim_expired') {
      const now = Date.parse(body.now)
      let reclaimed = 0
      for (const [id, item] of docs) {
        if (item.kind !== 'RESERVATION' || !['RESERVED', 'ATTEMPTED'].includes(item.status) || Date.parse(item.expiresAt) > now) continue
        docs.set(id, { ...item, status: 'FAILED', reclaimedAt: body.now, uncertain: false })
        docs.set('control', { ...docs.get('control'), active: Math.max(0, docs.get('control').active - 1) })
        reclaimed += 1
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, reclaimed }) }
    }
    if (body.action === 'reserve') {
      const existing = docs.get(body.reservationId)
      if (existing) return { ok: true, status: 200, json: async () => ({ duplicate: true, state: existing.status, reservation: existing }) }
      const control = docs.get('control')
      if (control.active >= body.maxConcurrent) return { ok: false, status: 429, json: async () => ({ error: { code: 'ON_DEMAND_AI_CONCURRENCY_REACHED', status: 429 } }) }
      if (control.used >= body.dailyLimit) return { ok: false, status: 429, json: async () => ({ error: { code: 'ON_DEMAND_AI_DAILY_LIMIT_REACHED', status: 429 } }) }
      const reservation = { kind: 'RESERVATION', _id: body.reservationId, operationId: body.operationId, requestId: body.requestId, day: body.day, status: 'RESERVED', expiresAt: new Date(Date.parse(body.now) + body.leaseSeconds * 1000).toISOString() }
      docs.set(body.reservationId, reservation)
      docs.set('control', { ...control, used: control.used + 1, active: control.active + 1 })
      return { ok: true, status: 200, json: async () => ({ duplicate: false, reservation }) }
    }
    const reservation = body.reservation
    const current = docs.get(reservation._id)
    if (!current) return { ok: false, status: 503, json: async () => ({ error: { code: 'AI_BUDGET_RESERVATION_UNKNOWN', status: 503 } }) }
    if (body.action === 'mark_attempted') {
      docs.set(current._id, { ...current, status: 'ATTEMPTED' })
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (body.action === 'complete') {
      if (body.uncertain) {
        docs.set(current._id, { ...current, status: 'ATTEMPTED', uncertain: true })
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      docs.set(current._id, { ...current, status: body.status })
      if (body.releaseActive) docs.set('control', { ...docs.get('control'), active: Math.max(0, docs.get('control').active - 1) })
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: false, status: 400, json: async () => ({ error: { code: 'UNSUPPORTED', status: 400 } }) }
  }
  return { fetchImpl, docs }
}

function guard(shared) {
  return new CloudBaseAiBudgetGuard({ table: 'asva_ai_budget_v1', rpcBaseUrl: 'https://rpc.test', apiKey: 'test', fetchImpl: shared.fetchImpl })
}

function request(operationId, requestId, sourceId = 'customer:CUS-1') {
  return { operationId, requestId, sourceId, sourceVersion: 'fingerprint-1', actorId: 'STAFF-1', dailyLimit: 10, maxConcurrent: 3, leaseSeconds: 60 }
}

describe('ASVA P0 request-scoped AI budget guard', () => {
  it('keeps a retry of one request idempotent while a new request id gets a new operation', async () => {
    const shared = memoryRpc(); const budget = guard(shared)
    const operationA = operationIdForUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'fp', promptVersion: 'v1', requestId: 'REQ-A' })
    const operationB = operationIdForUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'fp', promptVersion: 'v1', requestId: 'REQ-B' })
    expect(operationA).toBe(operationIdForUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'fp', promptVersion: 'v1', requestId: 'REQ-A' }))
    expect(operationA).not.toBe(operationB)
    const first = await budget.reserve(request(operationA, 'REQ-A'))
    const retry = await budget.reserve(request(operationA, 'REQ-A'))
    expect(first.duplicate).toBe(false)
    expect(retry).toMatchObject({ duplicate: true, state: 'RESERVED' })
  })

  it('allows a new request after a successful or definite failed request', async () => {
    const shared = memoryRpc(); const budget = guard(shared)
    const first = await budget.reserve(request('op-success', 'REQ-S'))
    await budget.markAttempted(first.reservation)
    await budget.complete(first.reservation, { status: 'SUCCEEDED' })
    const next = await budget.reserve(request('op-next', 'REQ-N'))
    await budget.markAttempted(next.reservation)
    await budget.complete(next.reservation, { status: 'FAILED', releaseActive: true })
    const afterFailure = await budget.reserve(request('op-after-failure', 'REQ-AF'))
    expect(afterFailure.duplicate).toBe(false)
  })

  it('keeps an unknown model result active until lease recovery and does not refund daily usage', async () => {
    const shared = memoryRpc(); const budget = guard(shared)
    const item = await budget.reserve({ ...request('op-unknown', 'REQ-U'), maxConcurrent: 1, dailyLimit: 1, leaseSeconds: 60 })
    await budget.markAttempted(item.reservation)
    await budget.complete(item.reservation, { status: 'FAILED', releaseActive: false, uncertain: true })
    expect(shared.docs.get('control')).toMatchObject({ used: 1, active: 1 })
    await expect(budget.reserve({ ...request('op-blocked', 'REQ-B'), maxConcurrent: 1, dailyLimit: 1 })).rejects.toMatchObject({ code: 'ON_DEMAND_AI_CONCURRENCY_REACHED' })
    await budget.reclaimExpired(new Date(Date.now() + 61_000).toISOString())
    expect(shared.docs.get('control')).toMatchObject({ used: 1, active: 0 })
  })

  it('supports three independent customer/view tasks within the shared concurrency limit', async () => {
    const shared = memoryRpc(); const budget = guard(shared)
    const first = await budget.reserve(request('op-c1', 'REQ-C1', 'customer:CUS-1'))
    const second = await budget.reserve(request('op-c2', 'REQ-C2', 'customer:CUS-2'))
    const third = await budget.reserve({ ...request('op-c3', 'REQ-C3', 'customer:CUS-3'), sourceId: 'customer:CUS-3:sales' })
    expect(first.duplicate).toBe(false)
    expect(second.duplicate).toBe(false)
    expect(third.duplicate).toBe(false)
    expect(shared.docs.get('control').active).toBe(3)
    await expect(budget.reserve(request('op-c4', 'REQ-C4', 'customer:CUS-4'))).rejects.toMatchObject({ code: 'ON_DEMAND_AI_CONCURRENCY_REACHED' })
  })

  it('allocates separate request-scoped reservations for all three customer views', async () => {
    const shared = memoryRpc(); const budget = guard(shared)
    const oneLine = operationIdForUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'one-line-fp', promptVersion: 'one-line-v1', requestId: 'REQ-ONE-LINE' })
    const consultation = operationIdForUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'consultation-fp', promptVersion: 'consultation-v1', requestId: 'REQ-CONSULTATION' })
    const sales = operationIdForSalesUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'sales-fp', promptVersion: 'sales-v1', requestId: 'REQ-SALES' })
    const reservations = await Promise.all([
      budget.reserve(request(oneLine, 'REQ-ONE-LINE', 'customer:CUS-1:one-line')),
      budget.reserve(request(consultation, 'REQ-CONSULTATION', 'customer:CUS-1:consultation')),
      budget.reserve(request(sales, 'REQ-SALES', 'customer:CUS-1:sales')),
    ])
    expect(new Set(reservations.map((item) => item.reservation.requestId))).toEqual(new Set(['REQ-ONE-LINE', 'REQ-CONSULTATION', 'REQ-SALES']))
    expect(new Set(reservations.map((item) => item.reservation.operationId)).size).toBe(3)
  })

  it('keeps SQL status distinctions and lease recovery rules explicit', () => {
    const sql = readFileSync(new URL('../cloudbase/migrations/20261205120000_asva_ai_budget_p0_request_leases.sql', import.meta.url), 'utf8')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS request_id')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS expires_at')
    expect(sql).toContain("status IN ('RESERVED', 'ATTEMPTED')")
    expect(sql).toContain("reservation_row.status = 'FAILED' AND NOT reservation_row.uncertain_result")
    expect(sql).toContain('reclaimed_at')
    expect(sql).toContain('AI_BUDGET_LEGACY_ACTIVE_MISMATCH')
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS asva_ai_budget_v1_request_id_idx")
    expect(sql).toContain("source_id = request->>'sourceId'")
    expect(sql).toContain("action_name IN ('status', 'reclaim_expired', 'reserve')")
    expect(sql).toContain("used = used_today + 1")
    expect(sql).toContain('active >= 0 AND active <= 3')
    expect(sql).toContain("LEAST(COALESCE((request->>'maxConcurrent')::integer, 0), 3)")
    expect(sql).not.toContain('used = 0')
  })

  it('keeps sales operation ids independent from consultation operation ids', () => {
    expect(operationIdForSalesUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'fp', promptVersion: 'v1', requestId: 'REQ-1' })).not.toBe(operationIdForUnderstanding({ customerId: 'CUS-1', inputFingerprint: 'fp', promptVersion: 'v1', requestId: 'REQ-1' }))
  })
})
