import { describe, expect, it } from 'vitest'
import { getAssessmentAdapter, listSupportedAssessments } from './assessment-adapters.mjs'
import { ASSESSMENT_IDS, hasValidAssessmentResult } from '../shared/assessment-registry.mjs'

const at = '2026-11-30T10:00:00+08:00'
const base = { reportId: 'rpt_synthetic001', nickname: '合成用户', completedAt: at, assessmentVersion: 'synthetic-v1', schemaVersion: '1.0.0' }
const star = { ...base, assessmentId: 'star', assessmentName: '职业六芒星', assessmentVersion: 'star-words-31-v1', dimensions: [
  { id: 'drive', name: '底层动力', kind: 'category', score: null, labels: ['创造性', '自由', '挑战性'] },
  { id: 'pursue', name: '现实追求', kind: 'category', score: null, labels: ['安全', '成就感', '成功'] },
] }
const beattie = { ...base, reportContent: { viewModel: { total: 16, maxPossible: 30, band: { text: '中等' }, subScales: [{ name: '情绪', score: 8, maxScore: 12 }] } } }
const syntheticById = {
  star,
  scl90: { ...base, extensionData: { score: { total: 100, gsi: 1.11, positiveCount: 12, positive: true, factors: [{ name: '人际敏感', score: 2.3, max: 5 }] } } },
  pdq4: { ...base, result: { screenedTypes: ['回避型'], scales: Array.from({ length: 12 }, (_, i) => ({ name: `维度${i + 1}`, score: i % 3, max: 7, cutoff: 5, positive: false })) } },
  ecr: { ...base, result: { viewModel: { avoidance: 2.4, anxiety: 4.1, attachmentType: '焦虑型', max: 7 } } },
  holland: { ...base, score: { hollandCodes: ['R', 'I', 'A'] } },
  loves5: { ...base, reportContent: { viewModel: { scores: { A: 8, B: 8, C: 4, D: 6, E: 4 }, primaries: ['A', 'B'], ranked: ['A', 'B', 'D', 'C', 'E'] } } },
  zhenai: { ...base, assessmentVersion: 'zhenai-h5-v1', reportContent: { viewModel: { total: 60, lowest: 'A', scores: { A: 33, B: 40, C: 53, D: 60, E: 73, F: 87 } } } },
  root: { ...base, reportContent: { viewModel: { headline: '核心主题：主体性', dimensions: [{ name: '主体性', score: 3, max: 4 }, { name: '关系力', score: 2, max: 4 }] } } },
  gcd: { ...base, reportContent: { viewModel: { score: 72, band: { label: '充电中' }, topDim: 'emotion', dims: { body: 22, emotion: 40, mind: 18, spirit: 12 } } } },
  sefs: { ...base, reportContent: { viewModel: { total: 48, dimensions: [{ name: '情绪', score: 12, max: 24 }, { name: '身体', score: 11, max: 24 }, { name: '关系', score: 13, max: 24 }] } } },
  sensmap: { ...base, reportContent: { viewModel: { dimensions: [{ id: 'F', name: '身体感受', score: 8, max: 12 }, { id: 'R', name: '关系感受', score: 9, max: 12 }, { id: 'E', name: '情绪感受', score: 10, max: 12 }, { id: 'M', name: '思维感受', score: 7, max: 12 }] } } },
  juying: { ...base, result: { total: 25, band: 'mature', dimensions: [{ name: '责任', score: 4, max: 5 }] } },
  'beattie-emotional-health': beattie,
  'beattie-anger': beattie,
  'beattie-fear': beattie,
  'beattie-drama': beattie,
  'beattie-guilt': beattie,
  'beattie-grief': beattie,
}

describe('V1.4 all assessment adapters', () => {
  it('registers and parses synthetic reports for all 18 IDs using supported payload locations', () => {
    expect(listSupportedAssessments().sort()).toEqual([...ASSESSMENT_IDS].sort())
    for (const assessmentId of ASSESSMENT_IDS) {
      const report = { ...syntheticById[assessmentId], assessmentId }
      const preview = getAssessmentAdapter(assessmentId).parsePreview(report)
      expect(preview.assessmentId, assessmentId).toBe(assessmentId)
      expect(preview.displayPayload, assessmentId).toBeTruthy()
      expect(hasValidAssessmentResult(preview), assessmentId).toBe(true)
    }
  })

  it('derives all tied love-language primaries and preserves all five scores on a 0–12 scale', () => {
    const preview = getAssessmentAdapter('loves5').parsePreview(syntheticById.loves5)
    expect(preview.displayPayload.rows.map(({ code, score }) => [code, score])).toEqual([['A', 8], ['B', 8], ['D', 6], ['C', 4], ['E', 4]])
    expect(preview.displayPayload.primaries).toEqual(['A', 'B'])
    expect(preview.displayPayload.ranked.slice(0, 2)).toEqual(['A', 'B'])
    expect(preview.keyMetrics[0].labels).toEqual(['肯定的言词', '精心的时刻'])
  })

  it('renders source-ordered six-dimension zhenai scores on the source 0–100 scale', () => {
    const preview = getAssessmentAdapter('zhenai').parsePreview(syntheticById.zhenai)
    expect(preview.displayPayload.items.map((item) => item.name)).toEqual(['允许接纳', '自聚性', '有序性', '积极性', '平和性', '理解与边界'])
    expect(preview.displayPayload.items.map((item) => item.score)).toEqual([33, 40, 53, 60, 73, 87])
    expect(preview.displayPayload.items.every((item) => item.maxScore === 100)).toBe(true)
  })

  it('reads loves5 scores from legacy result/extensionData paths and rejects incomplete or invalid totals', () => {
    const valid = { ...base, assessmentId: 'loves5', result: { scores: { A: 10, B: 5, C: 5, D: 5, E: 5 } } }
    expect(getAssessmentAdapter('loves5').parsePreview(valid).displayPayload.rows).toHaveLength(5)
    const incomplete = { ...base, assessmentId: 'loves5', extensionData: { score: { scores: { A: 12, B: 12, C: 6, D: 0 } } } }
    const preview = getAssessmentAdapter('loves5').parsePreview(incomplete)
    expect(preview.displayPayload.rows).toHaveLength(0)
    expect(hasValidAssessmentResult(preview)).toBe(false)
  })

  it('does not turn absent totals or absent factor data into a normal or negative conclusion', () => {
    const scl = getAssessmentAdapter('scl90').parsePreview({ ...base, assessmentId: 'scl90', score: {} })
    expect(scl.headline).toBe('')
    expect(scl.keyMetrics).toEqual([])
    expect(hasValidAssessmentResult(scl)).toBe(false)
    const ecr = getAssessmentAdapter('ecr').parsePreview({ ...base, assessmentId: 'ecr', score: {} })
    expect(ecr.keyMetrics).toEqual([])
    expect(hasValidAssessmentResult(ecr)).toBe(false)
  })

  it('does not call an incomplete SCL-90 factor set normal', () => {
    const preview = getAssessmentAdapter('scl90').parsePreview({
      ...base,
      assessmentId: 'scl90',
      score: { factors: Array.from({ length: 9 }, (_, index) => ({ name: `因子${index + 1}`, score: index === 8 ? null : 1 })) },
    })
    expect(preview.summary).toBe('')
    expect(preview.headline).toBe('')
  })
})
