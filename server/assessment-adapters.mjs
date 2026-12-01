// V1.1: Unified assessment adapter registry
// Each assessment type registers its own parser for preview generation

import { normalizeStarReportPreview } from '../shared/assessment-import-star-contract.mjs'
import { ASSESSMENT_DISPLAY_PAYLOAD_VERSION, getAssessmentDefinition } from '../shared/assessment-registry.mjs'

/**
 * Adapter registry - maps assessmentId to its specific adapter
 * Each adapter must implement:
 * - parsePreview(report): generates safe preview for mentor confirmation
 * - keyMetrics(report): extracts core metrics for card display
 * - headline(report): generates one-line summary
 */
const adapterRegistry = new Map()

/**
 * Register an assessment adapter
 */
export function registerAssessmentAdapter(assessmentId, adapter) {
  if (!assessmentId || typeof assessmentId !== 'string') {
    throw new Error('assessmentId must be a non-empty string')
  }
  if (!adapter || typeof adapter.parsePreview !== 'function') {
    throw new Error('adapter must implement parsePreview function')
  }
  const normalize = (report) => {
    const root = report && typeof report === 'object' ? report : {}
    const candidates = [
      root.reportContent?.viewModel,
      root.reportContent?.result,
      root.result?.viewModel,
      root.result?.score,
      root.extensionData?.score,
      root.extensionData?.result?.score,
      root.dimensions,
      root.score,
      root.viewModel,
      root.result,
    ]
    const score = Object.assign({}, ...candidates.slice().reverse().filter((value) => value && typeof value === 'object' && !Array.isArray(value)))
    return {
      ...root,
      score,
      viewModel: { ...score, ...(root.viewModel || {}), ...(root.reportContent?.viewModel || {}) },
      result: root.result && typeof root.result === 'object' ? { ...root.result, ...score } : score,
      reportContent: { ...(root.reportContent || {}), viewModel: { ...score, ...(root.viewModel || {}), ...(root.reportContent?.viewModel || {}) } },
    }
  }
  const wrapped = {
    ...adapter,
    parsePreview(report) {
      const result = adapter.parsePreview(normalize(report))
      if (!result || typeof result !== 'object') throw new Error('ASSESSMENT_RESULT_MISSING')
      const definition = getAssessmentDefinition(assessmentId)
      if (definition && !result.displayPayload) {
        result.displayPayload = buildDisplayPayload(assessmentId, normalize(report), result, definition.visualization)
      }
      result.keyMetrics = safeMetrics(result.keyMetrics)
      result.assessmentName = displayText(result.assessmentName)
      result.headline = displayText(result.headline)
      result.summary = displayText(result.summary)
      result.caution = displayText(result.caution)
      if (result.displayPayload && typeof result.displayPayload === 'object') {
        const payload = result.displayPayload
        for (const key of ['headline', 'band', 'primary', 'level', 'interpretation']) {
          if (payload[key] != null) payload[key] = displayText(payload[key])
        }
        if (Array.isArray(payload.keyMetrics)) payload.keyMetrics = safeMetrics(payload.keyMetrics)
        if (Array.isArray(payload.items)) payload.items = payload.items.map((item) => ({ ...item, name: displayText(item?.name) }))
      }
      result.displayPayloadVersion = ASSESSMENT_DISPLAY_PAYLOAD_VERSION
      return result
    },
  }
  if (typeof adapter.keyMetrics === 'function') wrapped.keyMetrics = (report) => safeMetrics(adapter.keyMetrics(normalize(report)))
  if (typeof adapter.headline === 'function') wrapped.headline = (report) => displayText(adapter.headline(normalize(report)))
  adapterRegistry.set(assessmentId, wrapped)
}

function safeMetrics(metrics) {
  return Array.isArray(metrics) ? metrics.filter((metric) => metric && typeof metric === 'object').map((metric) => ({
    ...metric,
    id: displayText(metric.id),
    name: displayText(metric.name),
    labels: Array.isArray(metric.labels) ? metric.labels.map((label) => displayText(label)).filter(Boolean) : [],
  })) : []
}

const dimensionNames = {
  F: '身体感受', R: '关系感受', E: '情绪感受', M: '思维感受',
  body: '身体', emotion: '情绪', mind: '思维', spirit: '精神',
  A: '自我价值', B: '亲密关系', C: '家庭关系', D: '社交关系', E2: '职业成就', F2: '身心健康',
  RIA: '现实型', R: '关系感受', I: '研究型', A2: '艺术型', S: '社会型', E3: '企业型', C2: '常规型',
}

function finiteAssessmentNumber(value) {
  if (value && typeof value === 'object') value = value.mean ?? value.score ?? value.value ?? value.average ?? value.avg
  if (typeof value === 'string' && !value.trim()) return null
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN
  return Number.isFinite(number) ? number : null
}

function firstDisplayText(...values) {
  for (const value of values) {
    const text = displayText(value)
    if (text) return text
  }
  return ''
}

const ROOT_MODULES = Object.freeze([
  ['subjectivity', '主体性', '#8b5cf6'],
  ['emotion', '情感力', '#3b82f6'],
  ['relationship', '关系力', '#22a06b'],
  ['value', '价值力', '#f59e0b'],
])
const ROOT_ABILITIES = Object.freeze([
  ['self_awareness', '自我认知'], ['autonomy_boundary', '自主边界'],
  ['emotion_awareness', '情绪觉察'], ['emotional_independence', '情感独立'],
  ['listening_understanding', '倾听理解'], ['gentle_expression', '柔和表达'],
  ['self_worth', '自我价值感'], ['value_realization', '价值实现力'],
])

function rootGroupValues(candidates, definition) {
  const allowed = new Set(definition.map(([id]) => id))
  const values = new Map()
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue
    const entries = Array.isArray(candidate)
      ? candidate.map((item) => [item?.id || item?.moduleId || item?.abilityId || item?.dimensionId || item?.key, item])
      : Object.entries(candidate)
    for (const [rawId, raw] of entries) {
      const id = String(rawId || '').trim()
      if (!allowed.has(id) || values.has(id)) continue
      const item = raw && typeof raw === 'object' ? raw : { score: raw }
      const score = finiteAssessmentNumber(item.score ?? item.mean ?? item.value ?? item.total ?? item.percentage)
      if (score == null) continue
      values.set(id, { id, score, maxScore: 100, levelLabel: firstDisplayText(item.levelLabel, item.level_label, item.level?.label, item.level?.name, item.level), color: definition.find(([key]) => key === id)?.[2] })
    }
  }
  return definition.flatMap(([id, name, color]) => {
    const value = values.get(id)
    return value ? [{ ...value, name, color }] : []
  })
}

function resolveRootValues(report) {
  const view = report.reportContent?.viewModel || report.viewModel || {}
  const extension = report.extensionData?.score || {}
  const modules = rootGroupValues([view.modules, view.moduleScores, extension.moduleScores, report.dimensions], ROOT_MODULES)
  const abilities = rootGroupValues([view.abilities, view.dimensionScores, extension.dimensionScores, report.dimensions], ROOT_ABILITIES)
  return { modules, abilities }
}

function ecrSources(report) {
  return [
    report.reportContent?.viewModel,
    report.viewModel,
    report.result?.viewModel,
    report.result,
    report.score,
    report.extensionData?.score,
    report.reportContent,
    report,
  ].filter((source) => source && typeof source === 'object')
}

function ecrDimensionValue(report, keys, ids) {
  for (const source of ecrSources(report)) {
    for (const key of keys) {
      if (source[key] != null) {
        const value = finiteAssessmentNumber(source[key])
        if (value != null) return value
      }
    }
    const dimensions = source.dimensions
    const entries = Array.isArray(dimensions) ? dimensions : dimensions && typeof dimensions === 'object' ? Object.entries(dimensions).map(([id, item]) => ({ id, ...(item && typeof item === 'object' ? item : { mean: item }) })) : []
    const match = entries.find((item) => ids.includes(String(item?.id || item?.code || item?.key || '').toLowerCase()))
    if (match) {
      const value = finiteAssessmentNumber(match.mean ?? match.score ?? match.value ?? match)
      if (value != null) return value
    }
  }
  return null
}

function ecrDisplayData(report) {
  const view = report.reportContent?.viewModel || report.result?.viewModel || report.viewModel || report.score || {}
  const result = report.result || view.result || {}
  const avoidance = ecrDimensionValue(report, ['avoidance', 'avoidanceMean', 'avoidance_mean'], ['avoidance', 'attachment_avoidance', '回避', '回避维度'])
  const anxiety = ecrDimensionValue(report, ['anxiety', 'anxietyMean', 'anxiety_mean'], ['anxiety', 'attachment_anxiety', '焦虑', '焦虑维度'])
  const typeName = firstDisplayText(
    view.type?.name, report.result?.type?.name, report.extensionData?.score?.type?.name,
    view.attachmentType, view.attachment_type, view.attachmentStyle, view.typeName,
    report.result?.attachmentType, report.extensionData?.score?.attachmentType,
  )
  const resultLabel = firstDisplayText(view.result?.label, result.label, report.result?.result?.label, report.extensionData?.score?.result?.label)
  const attachmentType = typeName || resultLabel
  const interpretation = firstDisplayText(
    view.interpretation, view.explanation, view.analysis, view.description,
    result.interpretation, result.explanation, result.analysis,
    report.reportContent?.interpretation, report.extensionData?.score?.interpretation,
  )
  const parallel = displayList(view.parallelResults ?? view.parallel_results ?? result.parallelResults ?? result.parallel_results)
  const discriminantType = firstDisplayText(view.discriminantType, view.discriminant_type, view.judgmentType, view.judgementType, result.discriminantType, result.discriminant_type)
  const quadrantResult = firstDisplayText(view.quadrantResult, view.quadrant_result, view.fourQuadrantResult, view.attachmentQuadrant, view.quadrant, result.quadrantResult, result.quadrant_result, result.quadrant)
  return { avoidance, anxiety, attachmentType, resultLabel, interpretation, parallel, discriminantType, quadrantResult }
}

function pdqData(report) {
  const view = report.reportContent?.viewModel || report.viewModel || report.result?.viewModel || report.score || report.result || {}
  const extension = report.extensionData?.score || {}
  const sources = [view, report.result, extension, report]
  let scales = []
  for (const source of sources) {
    const candidate = source?.scales || source?.dimensions
    if (Array.isArray(candidate) && candidate.length) { scales = candidate; break }
  }
  if (!scales.length && Array.isArray(report.dimensions)) scales = report.dimensions
  let positiveScales = []
  for (const source of sources) {
    const candidate = source?.positiveScales ?? source?.positive_scales
    if (Array.isArray(candidate)) { positiveScales = candidate; break }
  }
  const positiveIds = new Set(positiveScales.map((item) => String(typeof item === 'object' ? item.id || item.code || item.key || item.name || item.label || '' : item).trim().toLowerCase()).filter(Boolean))
  const scaleResults = scales.map((item) => {
    const key = String(item?.id || item?.code || item?.key || item?.name || '').trim().toLowerCase()
    const isPositive = typeof item?.positive === 'boolean' ? item.positive : positiveIds.has(key) ? true : null
    return { ...item, positive: isPositive, name: displayText(item?.name || item?.label || item?.id || item?.code || item?.key), score: finiteAssessmentNumber(item?.score ?? item?.mean ?? item?.value), maxScore: finiteAssessmentNumber(item?.maxScore ?? item?.max ?? item?.maximum), cutoff: finiteAssessmentNumber(item?.cutoff ?? item?.threshold) }
  })
  const positiveNames = []
  for (const item of positiveScales) {
    const name = displayText(item?.name || item?.label || item?.id || item?.code || item?.key || item)
    if (name && !positiveNames.includes(name)) positiveNames.push(name)
  }
  for (const item of scaleResults) if (item.positive && item.name && !positiveNames.includes(item.name)) positiveNames.push(item.name)
  const countRaw = sources.map((source) => finiteAssessmentNumber(source?.positiveCount ?? source?.positive_count)).find((value) => value != null)
  const positiveCount = positiveNames.length ? positiveNames.length : countRaw
  const verdict = firstDisplayText(view.verdict, view.result?.verdict, view.result?.label, report.result?.verdict, report.result?.label, extension.verdict)
  const screenedTypes = sources.flatMap((source) => Array.isArray(source?.screenedTypes) ? source.screenedTypes : Array.isArray(source?.screened_types) ? source.screened_types : [])[0] || []
  const anyPositive = positiveNames.length > 0 || (positiveCount != null && positiveCount > 0) || scaleResults.some((item) => item.positive)
  const everyScaleKnown = scaleResults.length >= 12 && scaleResults.every((item) => typeof item.positive === 'boolean')
  const explicitlyNegative = verdict && /未达|阴性|无阳性|未发现|不符合/.test(verdict)
  const completeNegative = !anyPositive && (explicitlyNegative || (positiveCount === 0 && everyScaleKnown) || (positiveCount == null && everyScaleKnown))
  const resolvedCount = positiveCount ?? (anyPositive ? positiveNames.length : completeNegative ? 0 : null)
  return { scales: scaleResults, positiveNames, positiveCount: resolvedCount, verdict, screenedTypes, anyPositive, completeNegative }
}

const HOLLAND_DIMENSIONS = Object.freeze({ R: '现实型', I: '研究型', A: '艺术型', S: '社会型', E: '企业型', C: '常规型' })
const HOLLAND_ORDER = Object.keys(HOLLAND_DIMENSIONS)

function displayText(value, fallback = '') {
  if (value == null) return fallback
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map((item) => displayText(item)).filter(Boolean).join('、') || fallback
  if (typeof value === 'object') {
    for (const key of ['name', 'label', 'text', 'title', 'id', 'code', 'value', 'description']) {
      const text = displayText(value[key])
      if (text) return text
    }
  }
  return fallback
}

function displayList(value) {
  if (value == null) return []
  if (Array.isArray(value)) return value.map((item) => displayText(item)).filter(Boolean)
  if (typeof value === 'object') return Object.entries(value).map(([name, detail]) => {
    const text = displayText(detail)
    return text && text !== name ? `${name}：${text}` : (text || name)
  }).filter(Boolean)
  return [displayText(value)].filter(Boolean)
}

function hollandCodeList(...candidates) {
  for (const candidate of candidates) {
    if (candidate == null) continue
    const values = Array.isArray(candidate) ? candidate : typeof candidate === 'string' ? candidate.replace(/[^RIASEC]/gi, '').split('') : [candidate]
    const codes = values.map((value) => {
      const code = typeof value === 'object' && value ? value.code || value.id || value.key || value.dimension : value
      return String(code || '').toUpperCase()
    }).filter((code) => HOLLAND_DIMENSIONS[code])
    if (codes.length) return [...new Set(codes)]
  }
  return []
}

function buildDisplayPayload(id, report, preview, kind) {
  const score = report.score || report.viewModel || {}
  const view = report.reportContent?.viewModel || score
  const numeric = (value) => value === null || value === undefined || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null)
  const asItems = (value, fallbackNames = []) => {
    if (Array.isArray(value)) return value.map((item, index) => {
      const name = item?.name || item?.label || item?.title || item?.id || item?.key || fallbackNames[index] || ''
      const rawScore = item?.score ?? item?.mean ?? item?.value ?? item?.point
      const maxScore = item?.maxScore ?? item?.max ?? item?.maximum ?? null
      return { name: displayText(name), score: numeric(rawScore), maxScore: numeric(maxScore), threshold: numeric(item?.cutoff), positive: typeof item?.positive === 'boolean' ? item.positive : null }
    }).filter((item) => item.name && item.score != null)
    if (value && typeof value === 'object') return Object.entries(value).map(([key, raw]) => {
      const item = raw && typeof raw === 'object' ? raw : { score: raw }
      const name = item.name || item.label || dimensionNames[key] || key
      const rawScore = item.score ?? item.mean ?? item.value ?? item.point
      const maxScore = item.maxScore ?? item.max ?? item.maximum ?? null
      return { name: displayText(name), score: numeric(rawScore), maxScore: numeric(maxScore), threshold: numeric(item.cutoff), positive: typeof item.positive === 'boolean' ? item.positive : null }
    }).filter((item) => item.name && item.score != null)
    return []
  }
  const byId = {
    scl90: [view.factors, view.dimensions, report.dimensions],
    pdq4: [view.scales, view.dimensions, report.dimensions],
    ecr: [view.dimensions, report.dimensions],
    holland: [view.dimensions, view.scores, report.dimensions],
    zhenai: [view.dimensions, report.dimensions, view.dims],
    root: [view.dimensions, report.dimensions],
    gcd: [view.dims, view.dimensions, report.dimensions],
    sensmap: [view.dimensions, report.dimensions],
    juying: [view.dimensions, view.factors, view.scores, report.dimensions],
  }[id] || []
  let items = []
  for (const candidate of byId) {
    items = asItems(candidate)
    if (items.length) break
  }
  if (id === 'ecr') {
    const ecr = ecrDisplayData(report)
    items = [
      { name: '依恋回避', score: ecr.avoidance, minScore: 1, maxScore: 7 },
      { name: '依恋焦虑', score: ecr.anxiety, minScore: 1, maxScore: 7 },
    ].filter((item) => item.score != null)
  }
  if (id === 'pdq4') {
    const pdq = pdqData(report)
    items = pdq.scales.filter((item) => item.score != null).map((item) => ({
      id: item.id, name: item.name, score: item.score, maxScore: item.maxScore, threshold: item.cutoff, positive: item.positive,
    }))
  }
  if (id === 'zhenai') {
    const zhenaiNames = { A: '允许接纳', B: '自聚性', C: '有序性', D: '积极性', E: '平和性', F: '理解与边界' }
    const zhenaiOrder = ['A', 'B', 'C', 'D', 'E', 'F']
    const sourceScores = view.scores || score.scores
    if (sourceScores && typeof sourceScores === 'object' && !Array.isArray(sourceScores)) {
      const fromScores = zhenaiOrder.map((key) => ({ name: zhenaiNames[key], score: numeric(sourceScores[key]), maxScore: 100 }))
        .filter((item) => item.score != null)
      if (fromScores.length) items = fromScores
    }
    items = items.map((item, index) => ({ ...item, maxScore: item.maxScore ?? 100, name: item.name || zhenaiNames[zhenaiOrder[index]] || item.name }))
  }
  if (id === 'scl90') items = items.map((item) => ({ ...item, maxScore: item.maxScore ?? 5 }))
  if (id === 'pdq4') items = items.map((item) => ({ ...item, maxScore: item.maxScore ?? 7 }))
  if (id === 'sensmap') {
    const order = ['F', 'R', 'E', 'M']
    const idOf = (item) => item.id || item.key || ({ '身体感受': 'F', '关系感受': 'R', '情绪感受': 'E', '思维感受': 'M' })[item.name]
    items = items.map((item) => ({ ...item, maxScore: item.maxScore ?? 100, _order: order.indexOf(idOf(item)) }))
      .sort((a, b) => (a._order < 0 ? 99 : a._order) - (b._order < 0 ? 99 : b._order))
      .map(({ _order, ...item }) => item)
  }
  let hollandCode = ''
  let hollandTopDimensions = []
  if (id === 'holland') {
    const rawScores = [report.dimensions, report.reportContent?.dimensions, view.dimensions, view.scores?.dimensions, view.scores, view.score, report.extensionData?.score?.dimensions, report.extensionData?.score?.scores, report.extensionData?.score]
    let byCode = new Map()
    for (const candidate of rawScores) {
      if (!candidate || typeof candidate !== 'object') continue
      const entries = Array.isArray(candidate)
        ? candidate.map((item) => [item?.id || item?.code || item?.key || item?.name, item])
        : Object.entries(candidate)
      const parsed = new Map()
      for (const [rawCode, raw] of entries) {
        const item = raw && typeof raw === 'object' ? raw : { score: raw }
        const code = String(item.id || item.code || item.key || rawCode || '').toUpperCase()
        const value = numeric(item.score ?? item.mean ?? item.value ?? item.point)
        if (HOLLAND_DIMENSIONS[code] && value != null) parsed.set(code, { score: value, maxScore: 100 })
      }
      if (parsed.size) { byCode = parsed; break }
    }
    items = HOLLAND_ORDER.filter((code) => byCode.has(code)).map((code) => ({
      ...byCode.get(code), name: HOLLAND_DIMENSIONS[code], maxScore: 100,
    }))
    hollandTopDimensions = hollandCodeList(view.top_dimensions, view.topDimensions, report.top_dimensions, report.extensionData?.score?.top_dimensions, view.ranking, report.ranking)
    hollandCode = hollandCodeList(view.holland_code, view.hollandCode, view.hollandCodes, report.holland_code, report.extensionData?.score?.holland_code, hollandTopDimensions).join('')
    if (!hollandTopDimensions.length) hollandTopDimensions = hollandCodeList(view.ranking, view.top_dimensions, view.topDimensions, view.holland_code, view.hollandCode, view.hollandCodes)
  }
  if (id === 'gcd' && !items.length) items = asItems(view.dims)
  const total = view.total ?? view.score ?? score.total ?? score.score
  const rawBand = view.band ?? score.band ?? report.result?.band ?? report.band
  const band = displayText(rawBand?.name ?? rawBand?.label ?? rawBand?.text ?? rawBand?.title) || displayText(rawBand?.id) || displayText(rawBand)
  const psychologicalFeatures = id === 'juying' ? displayList(view.psychologicalFeatures ?? view.psychological_features ?? view.psychologicalTraits ?? view.psychological_traits ?? view.psychology ?? view.psychologicalCharacteristics ?? report.reportContent?.psychologicalFeatures ?? report.result?.psychologicalFeatures ?? report.psychologicalFeatures) : []
  const behavioralFeatures = id === 'juying' ? displayList(view.behavioralFeatures ?? view.behavioral_features ?? view.behavioralTraits ?? view.behavioral_traits ?? view.behavior ?? view.behavioralCharacteristics ?? report.reportContent?.behavioralFeatures ?? report.result?.behavioralFeatures ?? report.behavioralFeatures) : []
  const interpretation = id === 'juying' ? displayText(view.coreInterpretation ?? view.core_interpretation ?? view.originalInterpretation ?? view.interpretation ?? view.analysis ?? report.reportContent?.coreInterpretation ?? report.result?.coreInterpretation ?? report.coreInterpretation) : ''
  const ecr = id === 'ecr' ? ecrDisplayData(report) : null
  return {
    kind,
    items,
    keyMetrics: Array.isArray(preview.keyMetrics) ? preview.keyMetrics.map((metric) => ({ ...metric, name: displayText(metric?.name), labels: Array.isArray(metric?.labels) ? metric.labels.map((label) => displayText(label)).filter(Boolean) : [] })) : [],
    headline: displayText(preview.headline),
    total: numeric(total),
    totalMax: numeric(view.maxPossible ?? view.max),
    band,
    psychologicalFeatures,
    behavioralFeatures,
    interpretation,
    hollandCode,
    hollandTopDimensions,
    ...(ecr ? { ecrResultLabel: ecr.resultLabel, ecrInterpretation: ecr.interpretation, ecrParallelResults: ecr.parallel, ecrDiscriminantType: ecr.discriminantType, ecrQuadrantResult: ecr.quadrantResult } : {}),
    primary: displayText(view.attachmentType || view.primary),
    colors: { scl90: '#4d7d68', pdq4: '#8d5361', ecr: '#875b65', holland: '#354b78', zhenai: '#597d77', root: '#426957', gcd: '#2f684f', sensmap: '#557d70', juying: '#41648a' }[id] || '#52745d',
  }
}

/**
 * Get adapter for a specific assessment
 */
export function getAssessmentAdapter(assessmentId) {
  return adapterRegistry.get(assessmentId) || null
}

/**
 * Check if an assessment is supported
 */
export function isAssessmentSupported(assessmentId) {
  return adapterRegistry.has(assessmentId)
}

/**
 * List all supported assessments
 */
export function listSupportedAssessments() {
  return Array.from(adapterRegistry.keys())
}

// ============ Built-in Adapters ============

/**
 * Star (职业六芒星) adapter - already implemented
 */
registerAssessmentAdapter('star', {
  parsePreview(report) {
    const base = normalizeStarReportPreview(report, report.reportId)
    // V1.3: Add displayPayload for enhanced card visualization
    const content = report.reportContent || report
    const keywords = Array.isArray(content.keywords) ? content.keywords.slice(0, 8) : []
    const drive = (base.keyMetrics.find(m => m.name === '底层动力') || {}).labels || []
    const pursue = (base.keyMetrics.find(m => m.name === '现实追求') || {}).labels || []
    base.displayPayload = {
      kind: 'star-hexagram',
      drive: { label: '底层动力', words: drive },
      pursue: { label: '现实追求', words: pursue },
      keywords,
      headline: base.headline,
    }
    return base
  },
  
  keyMetrics(report) {
    // Extract drive and pursue words
    const content = report.reportContent || report
    const drive = content.driveWords || []
    const pursue = content.pursueWords || []
    
    return [
      {
        name: '底层动力',
        labels: drive.slice(0, 3)
      },
      {
        name: '现实追求',
        labels: pursue.slice(0, 3)
      }
    ]
  },
  
  headline(report) {
    const content = report.reportContent || report
    const keywords = content.keywords || []
    return keywords.length > 0 
      ? `核心关键词:${keywords.slice(0, 5).join('、')}`
      : ''
  }
})

/**
 * SCL-90 (症状自评量表) adapter
 */
registerAssessmentAdapter('scl90', {
  parsePreview(report) {
    // Extract core SCL-90 metrics
    const score = report.score || report.viewModel || {}
    const gsi = score.gsi ?? null
    const total = score.total ?? null
    const positiveCount = score.positiveCount ?? null
    
    return {
      reportId: report.reportId,
      assessmentId: 'scl90',
      assessmentName: 'SCL-90 症状自评量表',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        ...(total != null ? [{ name: '总分', labels: [String(total)] }] : []),
        ...(positiveCount != null ? [{ name: '阳性项目', labels: [String(positiveCount)] }] : []),
      ],
      headline: gsi != null 
        ? `总症状指数(GSI): ${Number(gsi).toFixed(2)}`
        : '',
      summary: buildScl90Summary(score),
      caution: score.crisis ? '存在危机信号,请优先关注' : ''
    }
  },
  
  keyMetrics(report) {
    const score = report.score || report.viewModel || {}
    return [
      ...(score.total != null ? [{ name: '总分', labels: [String(score.total)] }] : []),
      ...(score.positiveCount != null ? [{ name: '阳性项目', labels: [String(score.positiveCount)] }] : []),
    ]
  },
  
  headline(report) {
    const score = report.score || report.viewModel || {}
    const positive = score.positive
    if (positive === true) return '筛查阳性,建议关注'
    if (positive === false) return '筛查阴性'
    return ''
  }
})

function buildScl90Summary(score) {
  const factors = score.factors || []
  if (factors.length < 9 || !factors.every((factor) => factor?.score !== null && factor?.score !== undefined && factor?.score !== '' && Number.isFinite(Number(factor.score)))) return ''
  
  const topFactors = factors
    .filter(f => f.score != null && f.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
  
  if (topFactors.length === 0) return '各因子分均在正常范围内'
  
  return `偏重维度: ${topFactors.map(f => f.name).join('、')}`
}

/**
 * PDQ-4+ (人格筛查) adapter
 */
registerAssessmentAdapter('pdq4', {
  parsePreview(report) {
    const data = pdqData(report)
    const screenedTypes = data.screenedTypes.map(displayText).filter(Boolean)
    const positiveNames = data.positiveNames.length ? data.positiveNames : screenedTypes
    const verdict = data.verdict
    const conclusion = verdict || (data.anyPositive ? `达到筛查界值 ${data.positiveCount ?? positiveNames.length ?? ''} 项` : data.completeNegative ? '筛查未达筛查界值' : '')
    const headline = data.anyPositive
      ? `${conclusion ? `${conclusion}；` : '筛查提示：'}${positiveNames.length ? `达到划界的维度：${positiveNames.join('、')}` : ''}`
      : conclusion
    const keyMetrics = [
      ...(conclusion ? [{ name: '筛查结论', labels: [conclusion] }] : []),
      ...(data.positiveCount != null ? [{ name: '阳性维度数', labels: [String(data.positiveCount)] }] : []),
      ...(positiveNames.length ? [{ name: '达到划界的维度', labels: positiveNames }] : []),
    ]
    return {
      reportId: report.reportId, assessmentId: 'pdq4', assessmentName: 'PDQ-4+ 人格筛查',
      assessmentVersion: report.assessmentVersion || '1.0', completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '', keyMetrics, headline,
      summary: [conclusion, positiveNames.length ? `达到划界的维度：${positiveNames.join('、')}` : '', screenedTypes.length ? `原版筛查类型：${screenedTypes.join('、')}` : ''].filter(Boolean).join('；'),
      caution: data.anyPositive ? '筛查结果仅供参考，不代表诊断' : '',
    }
  },
  keyMetrics(report) { return this.parsePreview(report).keyMetrics },
  headline(report) { return this.parsePreview(report).headline },
})

/**
 * ECR (成人依恋) adapter
 */
registerAssessmentAdapter('ecr', {
  parsePreview(report) {
    const data = ecrDisplayData(report)
    const fmt = (value) => value == null ? '' : value.toFixed(1)
    const keyMetrics = [
      ...(data.attachmentType ? [{ name: '依恋类型', labels: [data.attachmentType] }] : []),
      ...(data.avoidance != null ? [{ name: '依恋回避均分', labels: [fmt(data.avoidance)] }] : []),
      ...(data.anxiety != null ? [{ name: '依恋焦虑均分', labels: [fmt(data.anxiety)] }] : []),
      ...(data.discriminantType ? [{ name: '判别类型', labels: [data.discriminantType] }] : []),
      ...(data.quadrantResult ? [{ name: '四象限结果', labels: [data.quadrantResult] }] : []),
      ...(data.parallel.length ? [{ name: '并列结果', labels: data.parallel }] : []),
      ...(data.interpretation ? [{ name: '原版解释', labels: [data.interpretation] }] : []),
    ]
    return {
      reportId: report.reportId, assessmentId: 'ecr', assessmentName: 'ECR 成人依恋',
      assessmentVersion: report.assessmentVersion || '1.0', completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '', keyMetrics,
      headline: data.attachmentType ? `依恋类型：${data.attachmentType}` : data.resultLabel ? `原版结果：${data.resultLabel}` : '',
      summary: buildEcrSummary(data.avoidance, data.anxiety),
      caution: '',
    }
  },
  keyMetrics(report) { return this.parsePreview(report).keyMetrics },
  headline(report) { return this.parsePreview(report).headline },
})

function buildEcrSummary(avoidance, anxiety) {
  if (avoidance == null && anxiety == null) return ''
  return [avoidance != null ? `回避均分 ${avoidance.toFixed(1)}` : '', anxiety != null ? `焦虑均分 ${anxiety.toFixed(1)}` : ''].filter(Boolean).join('；')
}

/**
 * Holland (霍兰德职业兴趣) adapter
 */
registerAssessmentAdapter('holland', {
  parsePreview(report) {
    const score = report.score || report.viewModel || {}
    const codes = hollandCodeList(score.holland_code, score.hollandCode, score.hollandCodes, score.top_dimensions, score.topDimensions, score.ranking, report.extensionData?.score?.holland_code, report.extensionData?.score?.hollandCodes)
    const primary = codes[0] || ''
    return {
      reportId: report.reportId,
      assessmentId: 'holland',
      assessmentName: '霍兰德职业兴趣',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        ...(primary ? [{ name: '核心职业兴趣代码', labels: [codes.slice(0, 3).map(formatHollandCode).join(' · ')] }] : []),
        ...codes.slice(0, 3).map((code) => ({ name: HOLLAND_DIMENSIONS[code], labels: [code] })),
      ],
      headline: primary ? `职业兴趣代码：${codes.slice(0, 3).join(' · ')}` : '',
      summary: codes.length ? `主要职业兴趣：${codes.slice(0, 3).map(formatHollandCode).join('、')}` : '',
      caution: '',
    }
  },
  keyMetrics(report) {
    const score = report.score || report.viewModel || {}
    const codes = hollandCodeList(score.holland_code, score.hollandCode, score.hollandCodes, score.top_dimensions, score.topDimensions, score.ranking, report.extensionData?.score?.holland_code, report.extensionData?.score?.hollandCodes)
    return codes.length ? [{ name: '主要倾向', labels: [codes.slice(0, 3).map(formatHollandCode).join(' · ')] }] : []
  },
  headline(report) {
    const score = report.score || report.viewModel || {}
    const codes = hollandCodeList(score.holland_code, score.hollandCode, score.hollandCodes, score.top_dimensions, score.topDimensions, score.ranking, report.extensionData?.score?.holland_code, report.extensionData?.score?.hollandCodes)
    return codes.length ? `职业兴趣：${codes.slice(0, 3).join(' · ')}` : ''
  }
})

function formatHollandCode(code) {
  const names = {
    'R': '现实型(R)',
    'I': '研究型(I)',
    'A': '艺术型(A)',
    'S': '社会型(S)',
    'E': '企业型(E)',
    'C': '常规型(C)'
  }
  return names[code] || code
}

// ============ P1 Adapters ============

/**
 * loves5 (爱的5种语言) adapter
 */
registerAssessmentAdapter('loves5', {
  parsePreview(report) {
    const score = report.score || report.viewModel || {}
    const scores = extractLoves5Scores(report, score)
    const reportedPrimaries = validLoves5Codes(score.primaries || report.result?.primaries || report.extensionData?.score?.primaries)
    const reportedRanked = validLoves5Codes(score.ranked || report.result?.ranked || report.extensionData?.score?.ranked)
    const primaries = scores ? ['A', 'B', 'C', 'D', 'E'].filter((code) => scores[code] === Math.max(...Object.values(scores))) : (reportedPrimaries || [])
    const ranked = scores ? [...['A', 'B', 'C', 'D', 'E']].sort((a, b) => scores[b] - scores[a] || a.localeCompare(b)) : (reportedRanked || [])
    const primaryNames = primaries.map((code) => LOVE_LANGUAGE_NAMES[code])
    const primaryName = primaryNames.join('、')
    const rows = scores ? ranked.map((code) => ({ code, name: LOVE_LANGUAGE_NAMES[code], score: scores[code], maxScore: 12, rank: ranked.indexOf(code) + 1 })) : []
    const validPrimary = primaryNames.length > 0
    
    return {
      reportId: report.reportId,
      assessmentId: 'loves5',
      assessmentName: '爱的5种语言',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        ...(validPrimary ? [{ name: '主要爱语', labels: primaryNames }] : []),
        ...(rows.length ? [{ name: '五项得分', labels: rows.map((row) => `${row.name} ${row.score}/12`) }] : []),
      ],
      headline: validPrimary ? `主要爱语：${primaryName}` : '',
      summary: rows.length ? buildLoves5Summary(scores) : '',
      caution: report.provider === '5loves-h5' ? '此分享链接只包含最终五项分数，不含姓名、日期或作答记录；请核实报告归属。' : '',
      displayPayload: rows.length ? { kind: 'loves5-bars', rows, primaries, ranked, maxScore: 12, headline: validPrimary ? `主要爱语：${primaryName}` : '' } : { kind: 'loves5-bars', rows: [], primaries: [], ranked: [], maxScore: 12, headline: '' },
    }
  },
  
  keyMetrics(report) {
    const score = report.score || report.viewModel || {}
    return this.parsePreview(report).keyMetrics
  },
  
  headline(report) {
    return this.parsePreview(report).headline
  }
})

const LOVE_LANGUAGE_NAMES = Object.freeze({ A: '肯定的言词', B: '精心的时刻', C: '接受礼物', D: '服务的行动', E: '身体的接触', words: '肯定的言词', time: '精心的时刻', gifts: '接受礼物', service: '服务的行动', touch: '身体的接触' })

function validLoves5Codes(value) {
  if (!Array.isArray(value) || !value.length) return null
  const codes = value.map((item) => String(item?.code || item?.id || item)).map((code) => ({ words: 'A', time: 'B', gifts: 'C', service: 'D', touch: 'E' }[code] || code))
  return codes.every((code) => ['A', 'B', 'C', 'D', 'E'].includes(code)) ? codes : null
}

function extractLoves5Scores(report, score) {
  const candidates = [score.scores, report.result?.scores, report.extensionData?.score?.scores, report.reportContent?.scores]
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
    const output = {}
    for (const [rawCode, rawValue] of Object.entries(candidate)) {
      const code = ({ words: 'A', time: 'B', gifts: 'C', service: 'D', touch: 'E' })[rawCode] || rawCode
      const value = rawValue === null || rawValue === undefined || rawValue === '' ? NaN : Number(rawValue)
      if (['A', 'B', 'C', 'D', 'E'].includes(code) && Number.isFinite(value) && value >= 0 && value <= 12) output[code] = value
    }
    if (['A', 'B', 'C', 'D', 'E'].every((code) => Number.isFinite(output[code])) && Object.values(output).reduce((sum, value) => sum + value, 0) === 30) return output
  }
  const dims = [report.dimensions, report.reportContent?.dimensions, score.dimensions].find(Array.isArray)
  if (dims?.length === 5) {
    const output = {}
    for (const [index, item] of dims.entries()) {
      const code = String(item?.code || item?.id || item?.key || ['A', 'B', 'C', 'D', 'E'][index])
      const normalCode = ({ words: 'A', time: 'B', gifts: 'C', service: 'D', touch: 'E' })[code] || code
      const rawValue = item?.score ?? item?.value
      const value = rawValue === null || rawValue === undefined || rawValue === '' ? NaN : Number(rawValue)
      if (['A', 'B', 'C', 'D', 'E'].includes(normalCode) && Number.isFinite(value) && value >= 0 && value <= 12) output[normalCode] = value
    }
    if (['A', 'B', 'C', 'D', 'E'].every((code) => Number.isFinite(output[code])) && Object.values(output).reduce((sum, value) => sum + value, 0) === 30) return output
  }
  return null
}

function buildLoves5Summary(scores) {
  if (!scores || !['A', 'B', 'C', 'D', 'E'].every((code) => Number.isFinite(scores[code]))) return ''
  return ['A', 'B', 'C', 'D', 'E'].map((code) => `${LOVE_LANGUAGE_NAMES[code]} ${scores[code]}/12`).join(' · ')
}

/**
 * zhenai (珍爱金字塔) adapter
 */
registerAssessmentAdapter('zhenai', {
  parsePreview(report) {
    const view = report.reportContent?.viewModel || {}
    const scores = view.scores || {}
    const dims = view.dims || []
    const lowest = view.lowest || ''
    const total = view.total
    
    // Map dimension keys to names
    const dimNames = {
      'A': '允许接纳', 'B': '自聚性', 'C': '有序性',
      'D': '积极性', 'E': '平和性', 'F': '理解与边界'
    }
    const normalizedDims = Array.isArray(dims) && dims.length ? dims : Object.entries(scores).map(([key, value]) => ({ key, score: value }))
    
    const lowestName = dimNames[lowest] || lowest || ''
    
    return {
      reportId: report.reportId,
      assessmentId: 'zhenai',
      assessmentName: '珍爱金字塔',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        ...(lowestName ? [{ name: '最薄弱层', labels: [lowestName] }] : []),
        ...(total != null ? [{ name: '总分', labels: [String(total)] }] : []),
      ],
      headline: lowestName ? `最薄弱的一层: ${lowestName}` : '',
      summary: buildZhenaiSummary(normalizedDims, dimNames),
      caution: ''
    }
  },
  
  keyMetrics(report) {
    const view = report.reportContent?.viewModel || {}
    const lowest = view.lowest || ''
    const total = view.total
    const dimNames = {
      'A': '允许接纳', 'B': '自聚性', 'C': '有序性',
      'D': '积极性', 'E': '平和性', 'F': '理解与边界'
    }
    return [
      ...(dimNames[lowest] || lowest ? [{ name: '最薄弱层', labels: [dimNames[lowest] || lowest] }] : []),
      ...(total != null ? [{ name: '总分', labels: [String(total)] }] : []),
    ]
  },
  
  headline(report) {
    const view = report.reportContent?.viewModel || {}
    const lowest = view.lowest || ''
    const dimNames = {
      'A': '允许接纳', 'B': '自聚性', 'C': '有序性',
      'D': '积极性', 'E': '平和性', 'F': '理解与边界'
    }
    const lowestName = dimNames[lowest] || lowest
    return lowestName ? `最薄弱的一层: ${lowestName}` : ''
  }
})

function buildZhenaiSummary(dims, dimNames) {
  if (!Array.isArray(dims) || dims.length === 0) return ''
  return dims
    .filter((d) => d.score != null)
    .map(d => `${dimNames[d.key] || d.key}: ${d.score}`)
    .join(', ')
}

/**
 * root (寻根之旅/生命成长地图) adapter
 */
registerAssessmentAdapter('root', {
  parsePreview(report) {
    const view = report.reportContent?.viewModel || report.viewModel || {}
    const { modules, abilities } = resolveRootValues(report)
    const moduleLabels = modules.map((item) => `${item.name} ${item.score}/100${item.levelLabel ? `（${item.levelLabel}）` : ''}`)
    const abilityLabels = abilities.map((item) => `${item.name} ${item.score}/100`)
    const headline = firstDisplayText(view.headline, report.headline) || '四大生命能力 · 八维核心能力'
    return {
      reportId: report.reportId, assessmentId: 'root', assessmentName: '寻根之旅',
      assessmentVersion: report.assessmentVersion || '1.0', completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        ...(moduleLabels.length ? [{ name: '四大生命能力', labels: moduleLabels }] : []),
        ...(abilityLabels.length ? [{ name: '八维核心能力', labels: abilityLabels }] : []),
      ],
      headline,
      summary: [moduleLabels.length ? `四大生命能力：${moduleLabels.join('；')}` : '', abilityLabels.length ? `八维核心能力：${abilityLabels.join('；')}` : ''].filter(Boolean).join('。'),
      caution: '',
      displayPayload: { kind: 'root-radar', items: abilities, rootModules: modules, rootAbilities: abilities, colors: '#426957', headline },
    }
  },
  keyMetrics(report) { return this.parsePreview(report).keyMetrics },
  headline(report) { return this.parsePreview(report).headline },
})

/**
 * gcd (个人充电) adapter
 */
registerAssessmentAdapter('gcd', {
  parsePreview(report) {
    const view = report.reportContent?.viewModel || {}
    const score = view.score
    const band = view.band || {}
    const topDim = view.topDim || ''
    
    // Map dimension keys to names
    const dimNames = {
      'body': '身体', 'emotion': '情绪', 'mind': '思维', 'spirit': '精神'
    }
    
    const bandLabel = band.label || ''
    const topDimName = dimNames[topDim] || topDim || ''
    
    return {
      reportId: report.reportId,
      assessmentId: 'gcd',
      assessmentName: '个人充电',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        { name: '电量', labels: [score != null ? `${score}/100` : '-'] },
        { name: '状态', labels: [bandLabel || '未确定'] }
      ],
      headline: bandLabel ? `当前状态: ${bandLabel}` : '个人充电评估完成',
      summary: topDimName ? `耗电最多: ${topDimName}` : '',
      caution: ''
    }
  },
  
  keyMetrics(report) {
    const view = report.reportContent?.viewModel || {}
    const score = view.score
    const band = view.band || {}
    return [
      { name: '电量', labels: [score != null ? `${score}/100` : '-'] },
      { name: '状态', labels: [band.label || '未确定'] }
    ]
  },
  
  headline(report) {
    const view = report.reportContent?.viewModel || {}
    const band = view.band || {}
    return band.label ? `当前状态: ${band.label}` : '个人充电评估完成'
  }
})

// ============ P2 Adapters ============

/**
 * sefs (主观体验地图) adapter
 */
registerAssessmentAdapter('sefs', {
  parsePreview(report) {
    // V1.3 fix: SEFS reports store data in multiple paths depending on version:
    // - viewModel: { total, scores: [], levels: [] } — scores/levels as parallel arrays
    // - reportContent.dimensions: [{ name, score, max, level, id }] — full dimension metadata
    // The previous adapter only read viewModel.dimensions (which doesn't exist),
    // causing total=null and top dimension='未确定' for all stored SEFS reports.
    const view = report.reportContent?.viewModel || report.score || report.viewModel || {}
    const total = view.total ?? null

    // Read dimensions with full metadata (name, score, max) from multiple possible paths:
    // 1. Top-level dimensions (actual snapshot structure: report.dimensions)
    // 2. reportContent.dimensions (some SEFS versions nest here)
    // 3. viewModel.dimensions or viewModel.items (alternative formats)
    const topDims = Array.isArray(report.dimensions) ? report.dimensions : []
    const rcDims = Array.isArray(report.reportContent?.dimensions) ? report.reportContent.dimensions : []
    const viewDims = Array.isArray(view.dimensions) ? view.dimensions : []
    const viewItems = Array.isArray(view.items) ? view.items : []
    const rawDims = topDims.length > 0 ? topDims : (rcDims.length > 0 ? rcDims : (viewDims.length > 0 ? viewDims : viewItems))

    // If dimensions have names but no scores, merge scores from viewModel.scores
    const viewScores = Array.isArray(view.scores) ? view.scores : []
    const allDims = rawDims.map((d, i) => ({
      name: d.name || '',
      score: d.score != null ? d.score : (viewScores[i] ?? null),
      max: d.max != null ? d.max : null,
    })).filter(d => d.score != null)

    // Extract top dimensions sorted by score
    const orderedDims = [...allDims] // preserve original order
    const sortedDims = [...orderedDims].sort((a, b) => (b.score || 0) - (a.score || 0))
    const topDim = sortedDims[0]
    const top3 = sortedDims.slice(0, 3)

    // Determine fixed max score per dimension from actual data
    // Use the first dimension's max if available; fallback to 24 (SEFS standard: 6 items × 4-point scale)
    const dimMax = allDims.length > 0 && allDims[0].max != null ? allDims[0].max : 24

    const base = {
      reportId: report.reportId,
      assessmentId: 'sefs',
      assessmentName: '主观体验地图',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        { name: '总分', labels: [total != null ? String(total) : '-'] },
        { name: '最高维度', labels: [topDim?.name || '未确定'] }
      ],
      headline: total != null ? `总分: ${total}` : '主观体验评估完成',
      summary: topDim ? `${topDim.name}: ${topDim.score}` : '',
      caution: '',
    }

    // V1.3: Add displayPayload for radar chart visualization
    // Use actual max score per dimension from data (not normalizing to current max)
    base.displayPayload = {
      kind: 'sefs-radar',
      total: total ?? null,
      topDimension: topDim ? { name: topDim.name || '', score: topDim.score } : null,
      top3: top3.map(d => ({ name: d.name || '', score: d.score ?? 0 })),
      maxScorePerDim: dimMax,
      radarAxes: orderedDims.slice(0, 8).map(d => ({
        name: d.name || '',
        score: d.score ?? 0,
        maxScore: d.max != null ? d.max : dimMax,
      })),
      headline: base.headline,
    }

    return base
  },

  keyMetrics(report) {
    const view = report.reportContent?.viewModel || report.score || report.viewModel || {}
    const total = view.total ?? null
    const topDims = Array.isArray(report.dimensions) ? report.dimensions : []
    const rcDims = Array.isArray(report.reportContent?.dimensions) ? report.reportContent.dimensions : []
    const viewDims = Array.isArray(view.dimensions) ? view.dimensions : []
    const viewItems = Array.isArray(view.items) ? view.items : []
    const rawDims = topDims.length > 0 ? topDims : (rcDims.length > 0 ? rcDims : (viewDims.length > 0 ? viewDims : viewItems))
    const viewScores = Array.isArray(view.scores) ? view.scores : []
    const allDims = rawDims.map((d, i) => ({
      name: d.name || '',
      score: d.score != null ? d.score : (viewScores[i] ?? null),
    })).filter(d => d.score != null)
    const topDim = allDims
      .sort((a, b) => (b.score || 0) - (a.score || 0))[0]
    return [
      { name: '总分', labels: [total != null ? String(total) : '-'] },
      { name: '最高维度', labels: [topDim?.name || '未确定'] }
    ]
  },

  headline(report) {
    const view = report.reportContent?.viewModel || report.score || report.viewModel || {}
    const total = view.total ?? null
    return total != null ? `总分: ${total}` : '主观体验评估完成'
  }
})

/**
 * sensmap (心力地图) adapter
 */
registerAssessmentAdapter('sensmap', {
  parsePreview(report) {
    const view = report.reportContent?.viewModel || {}
    const dimensions = view.dimensions || []
    
    // Map dimension IDs to names
    const dimNames = {
      'F': '身体感受', 'R': '关系感受', 'E': '情绪感受', 'M': '思维感受'
    }
    
    // Extract top dimension
    const topDim = dimensions
      .filter(d => d.score != null)
      .sort((a, b) => (b.score || 0) - (a.score || 0))[0]
    
    const topDimName = topDim ? (dimNames[topDim.id] || topDim.name || topDim.id) : ''
    
    return {
      reportId: report.reportId,
      assessmentId: 'sensmap',
      assessmentName: '心力地图',
      assessmentVersion: report.assessmentVersion || '1.0',
      completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        { name: '敏感维度', labels: [topDimName || '未确定'] }
      ],
      headline: topDimName ? `最敏感维度: ${topDimName}` : '心力地图评估完成',
      summary: `${dimensions.length} 个维度`,
      caution: ''
    }
  },
  
  keyMetrics(report) {
    const view = report.reportContent?.viewModel || {}
    const dimensions = view.dimensions || []
    const dimNames = {
      'F': '身体感受', 'R': '关系感受', 'E': '情绪感受', 'M': '思维感受'
    }
    const topDim = dimensions
      .filter(d => d.score != null)
      .sort((a, b) => (b.score || 0) - (a.score || 0))[0]
    const topDimName = topDim ? (dimNames[topDim.id] || topDim.name || topDim.id) : ''
    return [
      { name: '敏感维度', labels: [topDimName || '未确定'] }
    ]
  },
  
  headline(report) {
    const view = report.reportContent?.viewModel || {}
    const dimensions = view.dimensions || []
    const dimNames = {
      'F': '身体感受', 'R': '关系感受', 'E': '情绪感受', 'M': '思维感受'
    }
    const topDim = dimensions
      .filter(d => d.score != null)
      .sort((a, b) => (b.score || 0) - (a.score || 0))[0]
    const topDimName = topDim ? (dimNames[topDim.id] || topDim.name || topDim.id) : ''
    return topDimName ? `最敏感维度: ${topDimName}` : '心力地图评估完成'
  }
})

/**
 * juying (巨婴测评) adapter
 */
registerAssessmentAdapter('juying', {
  parsePreview(report) {
    const score = report.score || report.viewModel || {}
    const view = report.reportContent?.viewModel || score
    const total = view.total ?? view.score ?? score.total ?? score.score
    const rawBand = view.band ?? score.band ?? report.result?.band ?? report.band
    const bandNames = { mature: '心智成熟', partial: '有部分巨婴特质', infant: '巨婴', child: '儿童状态' }
    const band = displayText(rawBand?.name ?? rawBand?.label ?? rawBand?.text ?? rawBand?.title) || bandNames[displayText(rawBand?.id)] || displayText(rawBand?.id) || displayText(rawBand)
    const psychological = displayList(view.psychologicalFeatures ?? view.psychological_features ?? view.psychologicalTraits ?? view.psychological_traits ?? view.psychology ?? view.psychologicalCharacteristics ?? report.reportContent?.psychologicalFeatures ?? report.result?.psychologicalFeatures ?? report.psychologicalFeatures)
    const behavioral = displayList(view.behavioralFeatures ?? view.behavioral_features ?? view.behavioralTraits ?? view.behavioral_traits ?? view.behavior ?? view.behavioralCharacteristics ?? report.reportContent?.behavioralFeatures ?? report.result?.behavioralFeatures ?? report.behavioralFeatures)
    const interpretation = displayText(view.coreInterpretation ?? view.core_interpretation ?? view.originalInterpretation ?? view.interpretation ?? view.analysis ?? report.reportContent?.coreInterpretation ?? report.result?.coreInterpretation ?? report.coreInterpretation)
    return {
      reportId: report.reportId, assessmentId: 'juying', assessmentName: '巨婴测评',
      assessmentVersion: report.assessmentVersion || '1.0', completedAt: report.completedAt || report.createdAt,
      nickname: report.nickname || '',
      keyMetrics: [
        { name: '总分', labels: [total != null ? String(total) : '-'] },
        { name: '分档', labels: [band || '未确定'] },
        ...(psychological.length ? [{ name: '心理特征', labels: psychological.slice(0, 3) }] : []),
        ...(behavioral.length ? [{ name: '行为特征', labels: behavioral.slice(0, 3) }] : []),
      ],
      headline: band ? `分档：${band}` : '巨婴测评完成',
      summary: interpretation || [psychological.slice(0, 2).join('、'), behavioral.slice(0, 2).join('、')].filter(Boolean).join('；'),
      caution: '非严肃科学，仅供理解学习',
    }
  },
  keyMetrics(report) {
    const preview = this.parsePreview ? this.parsePreview(report) : null
    return preview?.keyMetrics || []
  },
  headline(report) {
    const score = report.score || report.viewModel || {}
    const rawBand = score.band || report.result?.band || ''
    const bandNames = { mature: '心智成熟', partial: '有部分巨婴特质', infant: '巨婴', child: '儿童状态' }
    const band = displayText(rawBand?.name ?? rawBand?.label ?? rawBand?.text ?? rawBand?.title) || bandNames[displayText(rawBand?.id)] || displayText(rawBand?.id) || displayText(rawBand)
    return band ? `分档：${band}` : '巨婴测评完成'
  }
})

/**
 * Beattie emotional health series adapter factory
 */
function createBeattieAdapter(assessmentId, assessmentName) {
  // Beattie level → color mapping for card visualization
  const LEVEL_COLORS = {
    '轻微': '#4caf50',
    '轻度': '#8bc34a',
    '中等': '#ff9800',
    '偏高': '#f44336',
    '严重': '#b71c1c',
  }

  return {
    parsePreview(report) {
      const view = report.reportContent?.viewModel || {}
      const total = view.total
      const maxPossible = view.maxPossible
      const band = view.band || {}
      const chapter = view.chapter || ''
      const subScales = Array.isArray(view.subScales) ? view.subScales : []
      
      const bandText = band.text || '未确定'
      // Determine color from band text
      const color = Object.entries(LEVEL_COLORS).find(([key]) => bandText.includes(key))?.[1] || '#9e9e9e'
      
      const base = {
        reportId: report.reportId,
        assessmentId,
        assessmentName,
        assessmentVersion: report.assessmentVersion || '1.0',
        completedAt: report.completedAt || report.createdAt,
        nickname: report.nickname || '',
        keyMetrics: [
          ...(total != null ? [{ name: '总分', labels: [maxPossible != null ? `${total}/${maxPossible}` : String(total)] }] : []),
          ...(band.text ? [{ name: '等级', labels: [band.text] }] : []),
          ...(subScales.length ? [{ name: '子维度', labels: subScales.filter((item) => item?.score != null).slice(0, 4).map((item) => `${item.name || '维度'} ${item.score}`) }] : []),
        ],
        headline: band.text ? `等级: ${band.text}` : '',
        summary: chapter ? `第 ${chapter} 章` : '',
        caution: '',
      }
      
      // V1.3: Add displayPayload for enhanced card visualization
      base.displayPayload = {
        kind: 'beattie-gauge',
        total: total ?? null,
        maxPossible: maxPossible ?? null,
        percentage: total != null && maxPossible ? Math.round((total / maxPossible) * 100) : null,
        level: bandText,
        color,
        chapter: chapter || null,
        subScales: subScales.slice(0, 6).map((s) => ({
          name: s.name || '',
          score: s.score ?? null,
          maxScore: s.maxScore ?? null,
        })),
        headline: base.headline,
      }
      
      return base
    },
    
    keyMetrics(report) {
      const view = report.reportContent?.viewModel || {}
      const total = view.total
      const maxPossible = view.maxPossible
      const band = view.band || {}
      return [
        ...(total != null ? [{ name: '总分', labels: [maxPossible != null ? `${total}/${maxPossible}` : String(total)] }] : []),
        ...(band.text ? [{ name: '等级', labels: [band.text] }] : []),
        ...(Array.isArray(view.subScales) && view.subScales.length ? [{ name: '子维度', labels: view.subScales.filter((item) => item?.score != null).slice(0, 4).map((item) => `${item.name || '维度'} ${item.score}`) }] : []),
      ]
    },
    
    headline(report) {
      const view = report.reportContent?.viewModel || {}
      const band = view.band || {}
      return band.text ? `等级: ${band.text}` : `${assessmentName}完成`
    }
  }
}

// Register all 6 Beattie assessments
registerAssessmentAdapter('beattie-emotional-health', createBeattieAdapter('beattie-emotional-health', '情绪健康测试'))
registerAssessmentAdapter('beattie-anger', createBeattieAdapter('beattie-anger', '愤怒测试'))
registerAssessmentAdapter('beattie-fear', createBeattieAdapter('beattie-fear', '恐惧测试'))
registerAssessmentAdapter('beattie-drama', createBeattieAdapter('beattie-drama', '戏剧化与不幸成瘾测试'))
registerAssessmentAdapter('beattie-guilt', createBeattieAdapter('beattie-guilt', '内疚测试'))
registerAssessmentAdapter('beattie-grief', createBeattieAdapter('beattie-grief', '悲痛与失落测试'))

// Export for testing
export const _adapterRegistry = adapterRegistry
