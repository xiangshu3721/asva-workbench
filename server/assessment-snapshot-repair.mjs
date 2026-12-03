import { hasValidAssessmentResult } from '../shared/assessment-registry.mjs'

/**
 * Derive the effective preview from the immutable PostgreSQL snapshot whenever
 * one exists. A stale stored preview must not survive a failed/invalid parse.
 */
export function repairAssessmentPreview(binding, getAdapter) {
  if (!binding || typeof binding !== 'object') return null
  const snapshot = binding.snapshot
  if (snapshot && typeof snapshot === 'object') {
    try {
      const adapter = getAdapter(binding.assessmentId || snapshot.assessmentId)
      const recomputed = adapter?.parsePreview(snapshot)
      return hasValidAssessmentResult(recomputed) ? recomputed : null
    } catch {
      return null
    }
  }
  return hasValidAssessmentResult(binding.preview) ? binding.preview : null
}
