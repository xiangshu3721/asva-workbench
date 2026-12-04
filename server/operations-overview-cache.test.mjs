import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearOperationsOverviewCacheForTesting, fetchOperationsOverview, fetchOperationsOverviewCached } from './operations-overview.mjs'

const overview = (range) => ({
  schema_version: 'operations.v1',
  generated_at: '2026-12-03T04:00:00.000Z',
  timezone: 'Asia/Shanghai',
  range: { key: range, timezone: 'Asia/Shanghai', start_at: '2026-12-03T00:00:00+08:00', end_at: '2026-12-04T00:00:00+08:00' },
  metrics: {
    active_anonymous_visitors: 0,
    valid_chat_sessions: 0,
    average_effective_turns: 0,
    average_effective_interaction_seconds: 0,
    successful_booking_visitors: 0,
    chat_attributed_booking_visitors: 0,
    human_booking_conversion_rate: 0,
  },
  profiles: { first_use_visitors: 0, returning_visitors: 0, primary_concern_categories: [] },
})

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

afterEach(() => {
  clearOperationsOverviewCacheForTesting()
  vi.restoreAllMocks()
})

describe('operations overview upstream cache', () => {
  it('caches successful zero data and keeps ranges isolated', async () => {
    const fetchImpl = vi.fn(async (url) => {
      const range = new URL(url).searchParams.get('range')
      return response(200, overview(range))
    })
    const config = { baseUrl: 'http://upstream.test', token: 'server-only', fetchImpl }

    const first = await fetchOperationsOverviewCached('today', config)
    const repeated = await fetchOperationsOverviewCached('today', config)
    const otherRange = await fetchOperationsOverviewCached('7d', config)

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(first.overview.metrics.valid_chat_sessions).toBe(0)
    expect(first.overview.cache_info.state).toBe('FRESH')
    expect(repeated.cacheHit).toBe(true)
    expect(otherRange.overview.range.key).toBe('7d')
  })

  it('coalesces concurrent requests for one range', async () => {
    let resolveUpstream
    const fetchImpl = vi.fn(() => new Promise((resolve) => { resolveUpstream = () => resolve(response(200, overview('30d'))) }))
    const config = { baseUrl: 'http://upstream.test', token: 'server-only', fetchImpl }
    const first = fetchOperationsOverviewCached('30d', config)
    const second = fetchOperationsOverviewCached('30d', config)
    resolveUpstream()
    const results = await Promise.all([first, second])

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(results[0].overview.range.key).toBe('30d')
    expect(results[1].coalesced).toBe(true)
  })

  it('serves a marked stale result after an expired cache cannot refresh', async () => {
    let clock = 0
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(200, overview('7d')))
      .mockResolvedValueOnce(response(500, { code: 'UPSTREAM_ERROR' }))
    const config = { baseUrl: 'http://upstream.test', token: 'server-only', fetchImpl }
    await fetchOperationsOverviewCached('7d', config, { ttlMs: 10, now: () => clock })
    clock = 11
    const stale = await fetchOperationsOverviewCached('7d', config, { ttlMs: 10, now: () => clock })

    expect(stale.stale).toBe(true)
    expect(stale.overview.cache_info.state).toBe('STALE')
    expect(stale.overview.metrics.valid_chat_sessions).toBe(0)
    expect(stale.staleReason).toBe('JIEYOU_OPERATIONS_UNAVAILABLE')
  })

  it('reports an upstream timeout distinctly instead of returning zero data', async () => {
    const fetchImpl = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))

    await expect(fetchOperationsOverview('7d', { baseUrl: 'http://upstream.test', token: 'server-only', fetchImpl, timeoutMs: 5 })).rejects.toMatchObject({ code: 'JIEYOU_OPERATIONS_TIMEOUT', status: 504 })
  })
})
