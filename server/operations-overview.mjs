const OPERATIONS_RANGES = new Set(['today', '7d', '30d'])
const METRIC_FIELDS = [
  'active_anonymous_visitors',
  'valid_chat_sessions',
  'average_effective_turns',
  'average_effective_interaction_seconds',
  'successful_booking_visitors',
  'chat_attributed_booking_visitors',
  'human_booking_conversion_rate',
]
const PROFILE_FIELDS = ['first_use_visitors', 'returning_visitors']
const FUNNEL_FIELDS = [
  'card_drawn_visitors',
  'quiz_completed_visitors',
  'mirror_viewed_visitors',
  'booking_cta_shown_visitors',
  'booking_cta_clicked_visitors',
]
export const OPERATIONS_CACHE_TTL_MS = 90_000
export const OPERATIONS_UPSTREAM_TIMEOUT_MS = 12_000
const operationsCache = new Map()
const operationsInflight = new Map()

export class OperationsOverviewError extends Error {
  constructor(message, code, status = 502, options = {}) {
    super(message, options)
    this.name = 'OperationsOverviewError'
    this.code = code
    this.status = status
    this.upstreamStatus = options.upstreamStatus || null
    this.upstreamDurationMs = options.upstreamDurationMs || null
  }
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

export function validateOperationsOverview(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OperationsOverviewError('运营概览返回格式无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  if (value.schema_version !== 'operations.v1') throw new OperationsOverviewError('运营概览版本不受支持', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  const metrics = value.metrics
  const profiles = value.profiles
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics) || !profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
    throw new OperationsOverviewError('运营概览字段不完整', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  }
  for (const field of METRIC_FIELDS) if (!isFiniteNumber(metrics[field]) || metrics[field] < 0) throw new OperationsOverviewError('运营概览指标无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  if (metrics.human_booking_conversion_rate > 100) throw new OperationsOverviewError('运营概览转化率无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  for (const field of PROFILE_FIELDS) if (!isNonNegativeInteger(profiles[field])) throw new OperationsOverviewError('运营概览画像无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  if (!Array.isArray(profiles.primary_concern_categories)) throw new OperationsOverviewError('运营概览类别无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
  for (const category of profiles.primary_concern_categories) {
    if (!category || typeof category.code !== 'string' || !isNonNegativeInteger(category.sessions) || !isFiniteNumber(category.share) || category.share < 0 || category.share > 100) {
      throw new OperationsOverviewError('运营概览类别无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
    }
  }
  if (value.funnel !== undefined && value.funnel !== null) {
    if (typeof value.funnel !== 'object' || Array.isArray(value.funnel)) {
      throw new OperationsOverviewError('运营概览漏斗格式无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
    }
    for (const field of FUNNEL_FIELDS) {
      if (!isNonNegativeInteger(value.funnel[field])) {
        throw new OperationsOverviewError('运营概览漏斗指标无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE')
      }
    }
  }
  return value
}

export async function fetchOperationsOverview(range, { baseUrl, token, fetchImpl = globalThis.fetch, timeoutMs = OPERATIONS_UPSTREAM_TIMEOUT_MS } = {}) {
  if (!OPERATIONS_RANGES.has(range)) throw new OperationsOverviewError('运营概览时间范围无效', 'INVALID_OPERATIONS_RANGE', 400)
  if (!baseUrl || !token) throw new OperationsOverviewError('解忧小屋运营接口未配置', 'JIEYOU_OPERATIONS_NOT_CONFIGURED', 503)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  const upstreamStartedAt = performance.now()
  let upstreamStatus = null
  try {
    const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, '')}/api/admin/operations/overview?range=${encodeURIComponent(range)}`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
    upstreamStatus = response.status
    if (!response.ok) throw new OperationsOverviewError('解忧小屋运营数据暂时无法获取', 'JIEYOU_OPERATIONS_UNAVAILABLE', 502, { upstreamStatus: response.status })
    let payload
    try { payload = await response.json() } catch (error) { throw new OperationsOverviewError('运营概览返回格式无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE', 502, { cause: error }) }
    return validateOperationsOverview(payload)
  } catch (error) {
    const upstreamDurationMs = Math.round(performance.now() - upstreamStartedAt)
    if (error instanceof OperationsOverviewError) {
      if (!error.upstreamStatus) error.upstreamStatus = upstreamStatus
      if (!error.upstreamDurationMs) error.upstreamDurationMs = upstreamDurationMs
      throw error
    }
    if (error?.name === 'AbortError') throw new OperationsOverviewError('解忧小屋运营数据读取超时', 'JIEYOU_OPERATIONS_TIMEOUT', 504, { cause: error, upstreamDurationMs })
    throw new OperationsOverviewError('解忧小屋运营数据暂时无法获取', 'JIEYOU_OPERATIONS_UNAVAILABLE', 502, { cause: error, upstreamDurationMs })
  } finally {
    clearTimeout(timeout)
  }
}

function cacheKey(range, baseUrl) {
  return `${String(baseUrl).replace(/\/$/, '')}:${range}`
}

function isoTime(value) {
  return new Date(value).toISOString()
}

function withCacheInfo(overview, cacheInfo) {
  return { ...overview, cache_info: cacheInfo }
}

export function clearOperationsOverviewCacheForTesting() {
  operationsCache.clear()
  operationsInflight.clear()
}

export async function fetchOperationsOverviewCached(range, config = {}, options = {}) {
  const { ttlMs = OPERATIONS_CACHE_TTL_MS, timeoutMs = OPERATIONS_UPSTREAM_TIMEOUT_MS, now = () => Date.now() } = options
  const key = cacheKey(range, config.baseUrl)
  const current = operationsCache.get(key)
  const currentAgeMs = current ? now() - current.cachedAt : Infinity
  if (current && currentAgeMs >= 0 && currentAgeMs < ttlMs) {
    const servedAt = now()
    return {
      overview: withCacheInfo(current.overview, { state: 'FRESH', cached_at: isoTime(current.cachedAt), served_at: isoTime(servedAt) }),
      cacheHit: true,
      upstreamMs: 0,
      upstreamStatus: null,
      stale: false,
    }
  }
  const existing = operationsInflight.get(key)
  if (existing) return { ...(await existing), coalesced: true }
  const upstreamStartedAt = now()
  const request = fetchOperationsOverview(range, { ...config, timeoutMs }).then((overview) => {
    const cachedAt = now()
    operationsCache.set(key, { overview, cachedAt })
    return {
      overview: withCacheInfo(overview, { state: 'FRESH', cached_at: isoTime(cachedAt), served_at: isoTime(cachedAt) }),
      cacheHit: false,
      upstreamMs: Math.max(0, Math.round(now() - upstreamStartedAt)),
      upstreamStatus: 200,
      stale: false,
    }
  }).catch((error) => {
    if (!current) throw error
    const servedAt = now()
    return {
      overview: withCacheInfo(current.overview, { state: 'STALE', cached_at: isoTime(current.cachedAt), served_at: isoTime(servedAt), stale_reason: error.code || 'JIEYOU_OPERATIONS_UNAVAILABLE' }),
      cacheHit: false,
      upstreamMs: error.upstreamDurationMs || Math.max(0, Math.round(now() - upstreamStartedAt)),
      upstreamStatus: error.upstreamStatus || null,
      stale: true,
      staleReason: error.code || 'JIEYOU_OPERATIONS_UNAVAILABLE',
    }
  })
  operationsInflight.set(key, request)
  try {
    return await request
  } finally {
    if (operationsInflight.get(key) === request) operationsInflight.delete(key)
  }
}
