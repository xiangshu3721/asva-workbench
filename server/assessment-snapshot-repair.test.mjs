import { describe, expect, it } from 'vitest'
import { repairAssessmentPreview } from './assessment-snapshot-repair.mjs'
import { getAssessmentAdapter } from './assessment-adapters.mjs'

const stale = { assessmentId: 'scl90', keyMetrics: [{ name: '状态', labels: ['正常'] }], headline: '筛查阴性' }

describe('V1.4 snapshot-derived preview repair', () => {
  it('rebuilds a valid display and summary from snapshot data without an old display payload', () => {
    const result = repairAssessmentPreview({
      assessmentId: 'scl90',
      preview: stale,
      snapshot: { assessmentId: 'scl90', extensionData: { score: { total: 0, gsi: 1, positiveCount: 0, positive: false, factors: [{ name: '躯体化', score: 0, max: 5 }] } } },
    }, getAssessmentAdapter)
    expect(result.displayPayload.items).toEqual([{ name: '躯体化', score: 0, maxScore: 5, threshold: null, positive: null }])
    expect(result.headline).toContain('GSI')
  })

  it('drops a stale preview when its existing source snapshot is incomplete', () => {
    const result = repairAssessmentPreview({ assessmentId: 'loves5', preview: stale, snapshot: { assessmentId: 'loves5', extensionData: { score: { scores: { A: 12, B: 12 } } } } }, getAssessmentAdapter)
    expect(result).toBeNull()
  })

  it('keeps only a validated legacy preview when no snapshot was retained', () => {
    expect(repairAssessmentPreview({ preview: stale }, getAssessmentAdapter)).toBeNull()
    const valid = { ...stale, keyMetrics: [{ name: '总分', labels: ['24'] }], assessmentId: 'root' }
    expect(repairAssessmentPreview({ preview: valid }, getAssessmentAdapter)).toBe(valid)
  })
})
