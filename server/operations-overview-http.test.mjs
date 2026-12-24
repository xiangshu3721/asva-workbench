import http from 'node:http'
import { once } from 'node:events'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearOperationsOverviewCacheForTesting } from './operations-overview.mjs'

const state = vi.hoisted(() => ({ status: 200, body: '', requests: [] }))
const overview = () => ({
  schema_version: 'operations.v1',
  generated_at: '2026-12-03T00:00:00.000Z',
  timezone: 'Asia/Shanghai',
  range: { key: '30d', timezone: 'Asia/Shanghai', start_at: '2026-11-04T00:00:00+08:00', end_at: '2026-12-04T00:00:00+08:00' },
  metrics: {
    active_anonymous_visitors: 4,
    valid_chat_sessions: 5,
    average_effective_turns: 2.4,
    average_effective_interaction_seconds: 96,
    successful_booking_visitors: 2,
    chat_attributed_booking_visitors: 1,
    human_booking_conversion_rate: 25,
  },
  profiles: { first_use_visitors: 3, returning_visitors: 1, primary_concern_categories: [{ code: 'CAREER', sessions: 3, share: 60 }] },
})

class SyntheticRepository {
  async staff(staffId) {
    return { id: staffId, name: staffId === 'ADMIN-OPS' ? 'Synthetic Admin' : 'Synthetic Mentor', permissionRole: staffId === 'ADMIN-OPS' ? 'ADMIN' : 'MENTOR', status: 'ACTIVE', loginEnabled: true }
  }

  async validateSession() { throw Object.assign(new Error('session not used in synthetic HTTP test'), { code: 'AUTH_REQUIRED', status: 401 }) }
}

vi.mock('./repository.mjs', () => ({ SyntheticRepository, FeishuRepository: SyntheticRepository }))

const upstream = http.createServer((request, response) => {
  state.requests.push({ path: request.url, authorization: request.headers.authorization })
  response.writeHead(state.status, { 'Content-Type': 'application/json' })
  response.end(state.body)
})
upstream.listen(0, '127.0.0.1')
await once(upstream, 'listening')
const upstreamAddress = upstream.address()

process.env.APP_ENV = 'mock'
process.env.ASVA_ENVIRONMENT = 'mock'
process.env.DATA_MODE = 'mock'
process.env.HOST = '127.0.0.1'
process.env.PORT = '0'
process.env.ASVA_FRONTEND_ORIGIN = 'https://xiangshu3721.github.io'
process.env.JIEYOU_OPERATIONS_API_BASE_URL = `http://127.0.0.1:${typeof upstreamAddress === 'object' && upstreamAddress ? upstreamAddress.port : 0}`
process.env.JIEYOU_OPERATIONS_API_TOKEN = 'server-only-operations-token'
state.body = JSON.stringify(overview())

const { server } = await import('./index.mjs?operations-overview-http-test')
if (!server.listening) await once(server, 'listening')
const address = server.address()
const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`

async function request(path, staffId) {
  const headers = { Origin: 'https://xiangshu3721.github.io' }
  if (staffId) headers['X-Staff-Id'] = staffId
  const response = await fetch(`${baseUrl}${path}`, { headers })
  const payload = await response.json()
  return { response, payload }
}

beforeEach(() => { clearOperationsOverviewCacheForTesting(); state.status = 200; state.body = JSON.stringify(overview()); state.requests.length = 0 })
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  await new Promise((resolve) => upstream.close(resolve))
})

describe('ASVA server proxy for Jieyou operations overview', () => {
  it('requires an ASVA admin and keeps the operations token server-side', async () => {
    const result = await request('/api/admin/operations/overview?range=30d', 'ADMIN-OPS')
    expect(result.response.status).toBe(200)
    expect(result.payload).toMatchObject({ schema_version: 'operations.v1', metrics: { active_anonymous_visitors: 4, human_booking_conversion_rate: 25 }, profiles: { first_use_visitors: 3, returning_visitors: 1, primary_concern_categories: [{ code: 'CAREER', sessions: 3, share: 60 }] } })
    expect(state.requests).toEqual([{ path: '/api/admin/operations/overview?range=30d', authorization: 'Bearer server-only-operations-token' }])
    expect(JSON.stringify(result.payload)).not.toContain('server-only-operations-token')
  })

  it('does not let a mentor reach the upstream operations endpoint', async () => {
    const result = await request('/api/admin/operations/overview?range=7d', 'MENTOR-OPS')
    expect(result.response.status).toBe(403)
    expect(result.payload.code).toBe('ADMIN_REQUIRED')
    expect(state.requests).toHaveLength(0)
  })

  it('returns a truthful error instead of zero-filled data when upstream fails or changes schema', async () => {
    state.status = 503
    state.body = JSON.stringify({ code: 'OPERATIONS_DISABLED' })
    const unavailable = await request('/api/admin/operations/overview?range=today', 'ADMIN-OPS')
    expect(unavailable.response.status).toBe(502)
    expect(unavailable.payload.code).toBe('JIEYOU_OPERATIONS_UNAVAILABLE')
    expect(unavailable.payload).not.toHaveProperty('metrics')

    state.status = 200
    state.body = JSON.stringify({ ...overview(), schema_version: 'operations.v0' })
    const invalid = await request('/api/admin/operations/overview?range=today', 'ADMIN-OPS')
    expect(invalid.response.status).toBe(502)
    expect(invalid.payload.code).toBe('JIEYOU_OPERATIONS_INVALID_RESPONSE')
    expect(invalid.payload).not.toHaveProperty('metrics')
  })

  it('passes through valid V2 funnel metrics and rejects malformed funnel payloads', async () => {
    state.body = JSON.stringify({
      ...overview(),
      funnel: {
        card_drawn_visitors: 14,
        quiz_completed_visitors: 5,
        mirror_viewed_visitors: 6,
        booking_cta_shown_visitors: 7,
        booking_cta_clicked_visitors: 4,
      },
    })
    const okResult = await request('/api/admin/operations/overview?range=7d', 'ADMIN-OPS')
    expect(okResult.response.status).toBe(200)
    expect(okResult.payload.funnel).toEqual({
      card_drawn_visitors: 14,
      quiz_completed_visitors: 5,
      mirror_viewed_visitors: 6,
      booking_cta_shown_visitors: 7,
      booking_cta_clicked_visitors: 4,
    })

    clearOperationsOverviewCacheForTesting()
    state.body = JSON.stringify({
      ...overview(),
      funnel: { card_drawn_visitors: -1 },
    })
    const badResult = await request('/api/admin/operations/overview?range=7d', 'ADMIN-OPS')
    expect(badResult.response.status).toBe(502)
    expect(badResult.payload.code).toBe('JIEYOU_OPERATIONS_INVALID_RESPONSE')
  })
})
