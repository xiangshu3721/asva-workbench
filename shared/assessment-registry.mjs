// Single source of truth for supported assessment capabilities.
// H5 share support means that the source actually emits an H5 report URL,
// not merely that the assessment itself has an H5 questionnaire.
const definitions = [
  ['star', '职业六芒星', true, 'star-hexagram'],
  ['scl90', 'SCL-90 症状自评量表', true, 'scl90-bars'],
  ['pdq4', 'PDQ-4+ 人格筛查', true, 'pdq-scales'],
  ['ecr', 'ECR 成人依恋', false, 'ecr-quadrant'],
  ['holland', '霍兰德职业兴趣', true, 'holland-radar'],
  ['loves5', '爱的5种语言', true, 'loves5-bars'],
  ['zhenai', '珍爱金字塔', true, 'zhenai-pyramid'],
  ['root', '寻根之旅', false, 'root-radar'],
  ['gcd', '个人充电', false, 'gcd-battery-radar'],
  ['sefs', '主观体验地图', true, 'sefs-radar'],
  ['sensmap', '心力地图', true, 'sensmap-radar'],
  ['juying', '巨婴测评', false, 'juying-bars'],
  ['beattie-emotional-health', '情绪健康测试', true, 'beattie-gauge'],
  ['beattie-anger', '愤怒测试', true, 'beattie-gauge'],
  ['beattie-fear', '恐惧测试', true, 'beattie-gauge'],
  ['beattie-drama', '戏剧化与不幸成瘾测试', true, 'beattie-gauge'],
  ['beattie-guilt', '内疚测试', true, 'beattie-gauge'],
  ['beattie-grief', '悲痛与失落测试', true, 'beattie-gauge'],
]

export const ASSESSMENT_REGISTRY = Object.freeze(Object.fromEntries(definitions.map(([id, name, h5Share, visualization]) => [id, Object.freeze({
  id,
  name,
  h5Share,
  adapter: id,
  visualization,
  aiSummary: true,
})])))

export const ASSESSMENT_DISPLAY_PAYLOAD_VERSION = 'v1.4.1'
export const ASSESSMENT_IDS = Object.freeze(definitions.map(([id]) => id))
export const ASSESSMENT_DISPLAY_NAMES = Object.freeze(Object.fromEntries(definitions.map(([id, name]) => [id, name])))
export const H5_CAPABLE_ASSESSMENT_IDS = new Set(definitions.filter(([, , h5Share]) => h5Share).map(([id]) => id))

export function getAssessmentDefinition(assessmentId) {
  return ASSESSMENT_REGISTRY[assessmentId] || null
}

export function hasH5ShareCapability(assessmentId) {
  return Boolean(ASSESSMENT_REGISTRY[assessmentId]?.h5Share)
}

const PLACEHOLDER_LABELS = new Set(['', '-', '—', '未确定', '未分类', '未知', '暂无', '评估完成', '筛查完成'])

export function hasValidAssessmentResult(preview) {
  if (!preview || typeof preview !== 'object') return false
  const payload = preview.displayPayload
  if (Array.isArray(payload?.rows) && payload.rows.some((item) => item && Number.isFinite(item.score))) return true
  if (Array.isArray(payload?.items) && payload.items.some((item) => item && Number.isFinite(item.score))) return true
  if (Array.isArray(payload?.subScales) && payload.subScales.some((item) => item && Number.isFinite(item.score))) return true
  if (Array.isArray(payload?.radarAxes) && payload.radarAxes.some((item) => item && Number.isFinite(item.score))) return true
  // These score-driven instruments cannot be considered valid from a prose
  // label alone; that would let a missing score masquerade as "normal".
  if (['scl90', 'pdq4', 'loves5', 'zhenai', 'gcd', 'sefs', 'sensmap'].includes(preview.assessmentId)) return false
  const metrics = Array.isArray(preview.keyMetrics) ? preview.keyMetrics : []
  const hasNumericMetric = metrics.some((metric) => Array.isArray(metric?.labels) && metric.labels.some((label) => /^-?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?$/.test(String(label ?? '').trim())))
  if (hasNumericMetric) return true
  return metrics.some((metric) => Array.isArray(metric?.labels) && metric.labels.some((label) => {
    const text = String(label ?? '').trim()
    return !PLACEHOLDER_LABELS.has(text)
  }))
}
