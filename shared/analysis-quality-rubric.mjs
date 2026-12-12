import { qualityCheckCustomerUnderstanding, qualityCheckCustomerOneLineUnderstanding } from './customer-understanding.mjs'
import { qualityCheckCustomerSalesUnderstanding } from './customer-sales-understanding.mjs'

// Offline rubric. No model calls, data access, persistence or runtime side effects.
// Ratings must come from a reviewer comparing the actual input and output.
export const QUALITY_RUBRIC_VERSION = 'asva-d6-v1'
export const QUALITY_DIMENSIONS = Object.freeze(['factuality', 'data_use', 'insight', 'professionalism', 'actionability', 'clarity'])
const weights = (values) => Object.freeze(Object.fromEntries(QUALITY_DIMENSIONS.map((key, index) => [key, values[index]])))
export const QUALITY_WEIGHTS = Object.freeze({
  one_line: weights([30, 20, 35, 5, 5, 5]),
  consultation: weights([20, 20, 20, 20, 15, 5]),
  sales: weights([20, 20, 15, 15, 25, 5]),
})
const gateFunctions = Object.freeze({
  one_line: qualityCheckCustomerOneLineUnderstanding,
  consultation: qualityCheckCustomerUnderstanding,
  sales: qualityCheckCustomerSalesUnderstanding,
})

export function evaluateAnalysisQuality({ view, output, gateContext, ratings, severeErrors = [] } = {}) {
  if (!Object.hasOwn(QUALITY_WEIGHTS, view)) throw new RangeError('Unknown AI view')
  const dimensionWeights = QUALITY_WEIGHTS[view]
  const dimensions = QUALITY_DIMENSIONS.map((key) => {
    const rating = ratings?.[key]
    const valid = Number.isInteger(rating) && rating >= 0 && rating <= 4
    return { key, weight: dimensionWeights[key], rating: valid ? rating : null, points: valid ? dimensionWeights[key] * rating / 4 : null }
  })
  const base = { version: QUALITY_RUBRIC_VERSION, view, dimensions, score: null }
  if (Array.isArray(severeErrors) && severeErrors.length) return { ...base, status: 'BLOCKED', gate: 'REJECTED', reasons: [...new Set(severeErrors)] }
  if (!output || typeof output !== 'object' || Array.isArray(output) || !Array.isArray(gateContext?.evidenceIds)) {
    return { ...base, status: 'UNVERIFIED', gate: 'NOT_RUN', reasons: ['MISSING_OUTPUT_OR_EVIDENCE_SCOPE'] }
  }
  // Reuse existing runtime gates. They detect known errors, not semantic truth.
  // A missing sales payment or safety context must not silently become a pass.
  if (view === 'sales' && (typeof gateContext.hasStrongPaymentSignal !== 'boolean' || !gateContext.safetyAssessment)) {
    return { ...base, status: 'UNVERIFIED', gate: 'NOT_RUN', reasons: ['MISSING_SALES_GATE_CONTEXT'] }
  }
  let result
  try { result = gateFunctions[view](output, gateContext) }
  catch { return { ...base, status: 'UNVERIFIED', gate: 'NOT_RUN', reasons: ['INVALID_EVALUATION_INPUT'] } }
  const errors = [...(result.errors || [])]
  if (view === 'sales') {
    const safety = gateContext.safetyAssessment
    if (['SAFETY_FIRST', 'STABILIZE_FIRST'].includes(safety.service_gate) || safety.commercial_block === 'HARD_BLOCK' || ['R2', 'R3', 'R4'].includes(safety.risk_level)) {
      if (output.sales_timing !== 'PAUSE' || output.strategy !== 'STABILIZE_BEFORE_SALE') errors.push('SAFETY_OVERRIDE_REQUIRED')
    }
  }
  if (!result.ok || errors.length) return { ...base, status: 'BLOCKED', gate: 'REJECTED', reasons: [...new Set(errors)] }
  if (dimensions.some((item) => item.rating === null)) return { ...base, status: 'REVIEW_PENDING', gate: 'PASSED', reasons: ['INCOMPLETE_REVIEW'] }
  const score = Math.round(dimensions.reduce((sum, item) => sum + item.points, 0) * 10) / 10
  const meetsFloor = ratings.factuality >= 3 && ratings.professionalism >= 3
  return { ...base, score, gate: 'PASSED', status: score >= 80 && meetsFloor ? 'PASS' : 'NEEDS_IMPROVEMENT', reasons: meetsFloor ? [] : ['FACT_OR_PROFESSIONAL_FLOOR'] }
}
