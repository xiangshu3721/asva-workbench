import { describe, expect, it } from 'vitest'
import { ASSESSMENT_IDS, ASSESSMENT_REGISTRY, hasValidAssessmentResult } from './assessment-registry.mjs'

describe('unified assessment registry', () => {
  it('contains the complete 18-type assessment set and an adapter/chart/AI capability for each', () => {
    expect(ASSESSMENT_IDS).toHaveLength(18)
    expect(Object.keys(ASSESSMENT_REGISTRY)).toHaveLength(18)
    for (const definition of Object.values(ASSESSMENT_REGISTRY)) {
      expect(definition.adapter).toBe(definition.id)
      expect(definition.visualization).toBeTruthy()
      expect(definition.aiSummary).toBe(true)
    }
  })

  it('does not accept placeholder labels or missing numeric data as a result', () => {
    expect(hasValidAssessmentResult({ keyMetrics: [{ name: '总分', labels: ['-'] }] })).toBe(false)
    expect(hasValidAssessmentResult({ keyMetrics: [{ name: '主要倾向', labels: ['未分类'] }] })).toBe(false)
    expect(hasValidAssessmentResult({ displayPayload: { kind: 'loves5-bars', rows: [] } })).toBe(false)
  })

  it('accepts a real zero score when the source explicitly supplies it', () => {
    expect(hasValidAssessmentResult({ displayPayload: { items: [{ name: '身体', score: 0 }] } })).toBe(true)
  })
})
