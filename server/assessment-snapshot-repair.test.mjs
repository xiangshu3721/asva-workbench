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

  it('rebuilds a stale v1.4 cached preview as v1.4.2 from its immutable snapshot', () => {
    const result = repairAssessmentPreview({
      assessmentId: 'juying',
      preview: { assessmentId: 'juying', displayPayloadVersion: 'v1.4', displayPayload: { band: { id: 'partial' } } },
      snapshot: { assessmentId: 'juying', result: { total: 68, band: { id: 'partial', name: '部分巨婴特质', min: 60, max: 79, range: '60–79', source: '原版' } } },
    }, getAssessmentAdapter)
    expect(result.displayPayloadVersion).toBe('v1.4.2')
    expect(result.displayPayload.band).toBe('部分巨婴特质')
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
