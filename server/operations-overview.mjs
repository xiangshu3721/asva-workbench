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

export class OperationsOverviewError extends Error {
  constructor(message, code, status = 502, options = {}) {
    super(message, options)
    this.name = 'OperationsOverviewError'
    this.code = code
    this.status = status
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
  return value
}

export async function fetchOperationsOverview(range, { baseUrl, token, fetchImpl = globalThis.fetch, timeoutMs = 8_000 } = {}) {
  if (!OPERATIONS_RANGES.has(range)) throw new OperationsOverviewError('运营概览时间范围无效', 'INVALID_OPERATIONS_RANGE', 400)
  if (!baseUrl || !token) throw new OperationsOverviewError('解忧小屋运营接口未配置', 'JIEYOU_OPERATIONS_NOT_CONFIGURED', 503)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, '')}/api/admin/operations/overview?range=${encodeURIComponent(range)}`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
    if (!response.ok) throw new OperationsOverviewError('解忧小屋运营数据暂时无法获取', 'JIEYOU_OPERATIONS_UNAVAILABLE')
    let payload
    try { payload = await response.json() } catch (error) { throw new OperationsOverviewError('运营概览返回格式无效', 'JIEYOU_OPERATIONS_INVALID_RESPONSE', 502, { cause: error }) }
    return validateOperationsOverview(payload)
  } catch (error) {
    if (error instanceof OperationsOverviewError) throw error
    throw new OperationsOverviewError('解忧小屋运营数据暂时无法获取', 'JIEYOU_OPERATIONS_UNAVAILABLE', 502, { cause: error })
  } finally {
    clearTimeout(timeout)
  }
}
