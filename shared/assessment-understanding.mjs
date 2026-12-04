// V1.2: Extract assessment summaries for AI customer understanding.
// Converts ACTIVE assessment bindings into structured summaries that can be
// included in the understanding context without sending raw answer data.
//
// Rules:
// - Only ACTIVE, non-revoked bindings with report, customer, or global policy authorization participate.
// - Summaries are derived from the stored preview (keyMetrics, headline, summary).
// - Raw answer data is never sent to the model.
// - Missing or invalid data is represented as empty, not defaulted to "normal".

import crypto from 'node:crypto'
import { ASSESSMENT_REGISTRY, ASSESSMENT_DISPLAY_NAMES, hasValidAssessmentResult } from './assessment-registry.mjs'

export const ASSESSMENT_UNDERSTANDING_VERSION = 'assessment-understanding-v1.5.1'
export const CUSTOMER_ASSESSMENT_CONSENT_PURPOSE = 'CUSTOMER_UNDERSTANDING_CONSULTATION'

/**
 * Assessment types that are currently supported for AI understanding.
 * Only assessments with real H5 share capability are included.
 */
/**
 * Check if an assessment binding is eligible for AI understanding.
 */
function isEligibleForUnderstanding(binding, { customerConsent = null } = {}) {
  if (!binding) return false
  if (binding.status !== 'ACTIVE') return false
  if (binding.sourceRevoked || binding.localRevoked) return false
  if (binding.reportConsentRevoked === true) return false
  if (!ASSESSMENT_REGISTRY[binding.assessmentId]?.aiSummary) return false
  const reportConsent = binding.customerConsent === true
  const hasMatchingCustomerPolicy = customerConsent?.purpose === CUSTOMER_ASSESSMENT_CONSENT_PURPOSE
  // A customer-level revocation overrides report-level grants and the global default.
  if (hasMatchingCustomerPolicy && customerConsent.status === 'REVOKED') return false
  const customerConsentGranted = hasMatchingCustomerPolicy && customerConsent.status === 'ACTIVE'
  if (!reportConsent && !customerConsentGranted) return false
  // Preview must exist and contain basic data
  if (!binding.preview || typeof binding.preview !== 'object') return false
  if (binding.preview.assessmentId !== binding.assessmentId) return false
  if (!binding.preview.assessmentId) return false
  if (!hasValidAssessmentResult(binding.preview)) return false
  return true
}

/**
 * Extract a safe, structured summary from an assessment binding's preview.
 * Returns null if the binding is not eligible.
 */
function safeNumber(value) {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN
  return Number.isFinite(number) ? number : null
}

function safeText(value, limit = 240) {
  if (value === null || value === undefined) return ''
  return String(value).replace(/\s+/g, ' ').trim().slice(0, limit)
}

const SAFE_STRUCTURED_KEYS = new Set([
  'id', 'code', 'key', 'name', 'label', 'title', 'score', 'mean', 'value', 'average', 'avg',
  'max', 'maxScore', 'maximum', 'total', 'totalMax', 'threshold', 'cutoff', 'positive',
  'level', 'levelLabel', 'band', 'primary', 'kind', 'hollandCode', 'hollandTopDimensions',
  'headline', 'interpretation', 'description', 'narrative', 'items', 'rows', 'radarAxes',
  'rootModules', 'rootAbilities', 'drive', 'pursue', 'keywords', 'top3', 'topDimension',
  'maxScorePerDim', 'ranked', 'primaries', 'ecrResultLabel', 'ecrDiscriminantType',
  'ecrQuadrantResult', 'ecrInterpretation', 'ecrParallelResults', 'avoidance', 'anxiety',
  'attachmentType', 'resultLabel', 'discriminantType', 'quadrantResult', 'parallel',
  'behavioralFeatures', 'psychologicalFeatures', 'colors', 'labels', 'cluster', 'subScales', 'scoreRange',
  'minScore', 'maxScore', 'rank', 'ranking', 'percentile', 'schemaVersion', 'scoreMin', 'scoreMax',
])

function safeStructuredValue(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return undefined
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'string') return safeText(value, 240)
  if (Array.isArray(value)) return value.slice(0, 24).map((item) => safeStructuredValue(item, depth + 1)).filter((item) => item !== undefined)
  if (typeof value !== 'object') return undefined
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => SAFE_STRUCTURED_KEYS.has(key))
    .map(([key, item]) => [key, safeStructuredValue(item, depth + 1)])
    .filter(([, item]) => item !== undefined))
}

function structuredDimensions(snapshot, preview) {
  const previewDimensions = Array.isArray(preview?.displayPayload?.items)
    ? preview.displayPayload.items
    : Array.isArray(preview?.displayPayload?.rows)
      ? preview.displayPayload.rows
      : Array.isArray(preview?.displayPayload?.radarAxes)
        ? preview.displayPayload.radarAxes
        : []
  const snapshotDimensions = Array.isArray(snapshot?.dimensions) ? snapshot.dimensions : []
  const previewByKey = new Map(previewDimensions.map((item, index) => [String(item?.id || item?.code || item?.key || item?.name || index), item]))
  const source = snapshotDimensions.length
    ? snapshotDimensions.map((item, index) => {
      const key = String(item?.id || item?.code || item?.key || item?.name || index)
      const companion = previewByKey.get(key)
      return companion && item && typeof item === 'object' ? { ...companion, ...item } : item
    })
    : previewDimensions
  return source.slice(0, 24).map((item, index) => {
    const raw = item && typeof item === 'object' ? item : { value: item }
    return {
      id: safeText(raw.id || raw.code || raw.key || `dimension-${index + 1}`, 80),
      name: safeText(raw.name || raw.label || raw.title || raw.id || raw.code || `维度${index + 1}`, 100),
      score: safeNumber(raw.score ?? raw.mean ?? raw.value ?? raw.average ?? raw.avg),
      max_score: safeNumber(raw.maxScore ?? raw.max ?? raw.maximum),
      level: safeText(raw.level, 80),
      level_label: safeText(raw.levelLabel || raw.level_label, 100),
      cutoff: safeNumber(raw.cutoff ?? raw.threshold),
      positive: typeof raw.positive === 'boolean' ? raw.positive : null,
      cluster: safeText(raw.cluster, 80),
      labels: Array.isArray(raw.labels) ? raw.labels.map((label) => safeText(label, 100)).filter(Boolean).slice(0, 8) : [],
      narrative: safeText(raw.narrative, 240),
    }
  }).filter((item) => item.name && (item.score !== null || item.level || item.positive !== null))
}

export function extractStructuredAssessmentResult(binding) {
  const snapshot = binding?.snapshot && typeof binding.snapshot === 'object' ? binding.snapshot : {}
  const preview = binding?.preview && typeof binding.preview === 'object' ? binding.preview : {}
  const displayPayload = safeStructuredValue(preview.displayPayload || {}) || {}
  const dimensions = structuredDimensions(snapshot, preview)
  const allScores = dimensions.map((item) => item.score).filter((value) => value !== null)
  const maxScores = dimensions.map((item) => item.max_score).filter((value) => value !== null)
  return {
    score_contract: {
      dimension_count: dimensions.length,
      score_min: allScores.length ? Math.min(...allScores) : null,
      score_max: allScores.length ? Math.max(...allScores) : null,
      declared_max: maxScores.length ? Math.max(...maxScores) : null,
      schema_version: safeText(snapshot.schemaVersion || snapshot.schema_version || binding.schemaVersion, 80),
    },
    dimensions,
    display_payload: displayPayload,
    interpretation: safeText(snapshot.interpretation || preview.interpretation || displayPayload.interpretation, 600),
  }
}

export function extractAssessmentSummary(binding, options = {}) {
  if (!isEligibleForUnderstanding(binding, options)) return null

  const preview = binding.preview
  const customerConsent = options.customerConsent || null
  const keyMetrics = Array.isArray(preview.keyMetrics)
    ? preview.keyMetrics
        .filter((m) => m && typeof m === 'object' && m.name)
        .map((m) => ({
          name: String(m.name || '').slice(0, 40),
          labels: Array.isArray(m.labels)
            ? m.labels.filter((l) => typeof l === 'string' && l.trim()).map((l) => String(l).slice(0, 80)).slice(0, preview.assessmentId === 'root' && m.name === '八维核心能力' ? 8 : 5)
            : [],
        }))
        .filter((m) => m.labels.length > 0)
        .slice(0, 4)
    : []

  const headline = typeof preview.headline === 'string'
    ? preview.headline.slice(0, 200)
    : ''

  const summary = typeof preview.summary === 'string'
    ? preview.summary.slice(0, 400)
    : ''

  const caution = typeof preview.caution === 'string'
    ? preview.caution.slice(0, 200)
    : ''

  const assessmentEvidenceRef = `ASM-${String(binding.bindingId || binding.assessmentId || 'RESULT').slice(-6)}`
  return {
    binding_id: binding.bindingId || '',
    assessment_id: preview.assessmentId || binding.assessmentId || '',
    assessment_name: ASSESSMENT_DISPLAY_NAMES[preview.assessmentId || binding.assessmentId] || preview.assessmentName || binding.assessmentName || '',
    assessment_version: preview.assessmentVersion || binding.assessmentVersion || '',
    completed_at: preview.completedAt || binding.completedAt || '',
    headline,
    summary,
    caution,
    key_metrics: keyMetrics,
    structured_result: extractStructuredAssessmentResult(binding),
    assessment_evidence_ref: assessmentEvidenceRef,
    authorization_basis: binding.customerConsent === true
      ? 'REPORT_CONSENT'
      : customerConsent?.policyScope === 'ALL_CUSTOMERS'
        ? 'GLOBAL_POLICY'
        : 'CUSTOMER_CONSENT',
    snapshot_version: binding.schemaVersion || binding.preview?.displayPayloadVersion || '',
    // Content hash for fingerprinting - changes when preview changes
    content_hash: binding.snapshotHash || '',
  }
}

/**
 * Extract all eligible assessment summaries from a list of bindings.
 * Filters out ineligible bindings and returns only valid summaries.
 */
export function extractAllAssessmentSummaries(bindings, options = {}) {
  if (!Array.isArray(bindings)) return []
  return bindings
    .map((binding) => extractAssessmentSummary(binding, options))
    .filter(Boolean)
}

/**
 * Build the assessment_summaries section for the understanding context.
 * This is the structure that gets included in the context sent to the model.
 */
export function buildAssessmentContextSection(summaries) {
  if (!Array.isArray(summaries) || summaries.length === 0) {
    return {
      version: ASSESSMENT_UNDERSTANDING_VERSION,
      available: false,
      count: 0,
      summaries: [],
      note: '',
    }
  }

  return {
    version: ASSESSMENT_UNDERSTANDING_VERSION,
    available: true,
    count: summaries.length,
    summaries: summaries.map((s) => ({
      assessment_id: s.assessment_id,
      assessment_name: s.assessment_name,
      completed_at: s.completed_at,
      headline: s.headline,
      summary: s.summary,
      caution: s.caution,
      key_metrics: s.key_metrics,
      assessment_evidence_ref: s.assessment_evidence_ref || `ASM-${s.binding_id.slice(-6)}`,
      assessment_version: s.assessment_version,
      authorization_basis: s.authorization_basis,
      snapshot_version: s.snapshot_version,
      structured_result: s.structured_result,
    })),
    note: '以上是已完成并导入的心理测评结果摘要。这些是客户自评的结构化整理，不是临床诊断。职业六芒星反映客户自述的内在动力和价值追求；情绪系列测评反映客户自评的情绪表现。区分事实、自评结果与推测。',
  }
}

/**
 * Compute a fingerprint hash for the assessment data.
 * Used to detect when assessments have changed and understanding needs refresh.
 */
export function assessmentFingerprint(bindings, options = {}) {
  const summaries = extractAllAssessmentSummaries(bindings, options)
  if (summaries.length === 0) return ''
  const stable = summaries
    .map((s) => `${s.assessment_id}:${s.content_hash}:${s.assessment_version}:${s.completed_at}`)
    .sort()
    .join('|')
  return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 16)
}

/**
 * Three-state assessment loading result.
 * Distinguishes between: no assessments, loaded successfully, and read failure.
 *
 * - status 'NONE': no assessment store configured, or no eligible assessments
 * - status 'OK': loaded successfully (summaries may be empty if no eligible bindings)
 * - status 'FAILED': read failed — must NOT change fingerprint, keep old understanding valid
 *
 * When FAILED, the caller should NOT include assessments in the fingerprint
 * to avoid triggering unnecessary STALE → refresh cycles for transient errors.
 */
export function createAssessmentResult(status, summaries, errorCode = '') {
  return {
    status, // 'NONE' | 'OK' | 'FAILED'
    summaries: summaries || [],
    errorCode: errorCode || '',
  }
}

/**
 * Compute the fingerprint contribution from an assessment result.
 * Returns '' for FAILED status to avoid invalidating understanding on transient errors.
 */
export function assessmentResultFingerprint(assessmentResult) {
  if (!assessmentResult) return ''
  if (assessmentResult.status === 'FAILED') return ''
  if (assessmentResult.status === 'NONE') return ''
  // Summaries are already extracted — compute fingerprint directly
  const summaries = assessmentResult.summaries || []
  if (summaries.length === 0) return ''
  const stable = summaries
    .map((s) => `${s.assessment_id}:${s.content_hash}:${s.assessment_version}:${s.completed_at}`)
    .sort()
    .join('|')
  return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 16)
}
