import { describe, expect, it } from 'vitest'
import { evaluateAnalysisQuality, QUALITY_DIMENSIONS, QUALITY_WEIGHTS } from './analysis-quality-rubric.mjs'

const ratings = Object.fromEntries(QUALITY_DIMENSIONS.map((key) => [key, 4]))
const oneLine = { text: '客户希望探索更适合自己的职业方向。', confidence: 'HIGH', evidence_ids: ['E1'] }
const consultation = { one_line_understanding: { text: '希望探索职业方向', confidence: 'HIGH', evidence_ids: ['E1'] }, knowledge_gaps: [{ text: '希望实现什么变化？', evidence_ids: [] }] }
const sales = { strategy: 'DISCOVER_BEFORE_SALE', sales_timing: 'NURTURE', summary: '了解具体职业探索目标后介绍相关服务', pain_points: [], aspirations: [{ title: '职业探索', confidence: 'HIGH', evidence_ids: ['E1'] }], willingness_to_pay: { level: 'UNKNOWN', evidence_ids: [] }, ability_to_pay: { level: 'UNKNOWN', evidence_ids: [] } }
const gateContext = { evidenceIds: ['E1'] }
const salesContext = { ...gateContext, hasStrongPaymentSignal: false, safetyAssessment: { risk_level: 'R0' } }

describe('D6 weighted offline quality rubric', () => {
  it('has six weights totaling 100 for each view', () => {
    for (const value of Object.values(QUALITY_WEIGHTS)) {
      expect(Object.keys(value)).toEqual(QUALITY_DIMENSIONS)
      expect(Object.values(value).reduce((a, b) => a + b, 0)).toBe(100)
    }
  })
  it('scores all views with independently supplied ratings', () => {
    for (const [view, output, context] of [['one_line', oneLine, gateContext], ['consultation', consultation, gateContext], ['sales', sales, salesContext]]) {
      expect(evaluateAnalysisQuality({ view, output, gateContext: context, ratings })).toMatchObject({ score: 100, status: 'PASS', gate: 'PASSED' })
    }
  })
  it('weights the same insight rating differently by view', () => {
    const reviewed = { ...ratings, insight: 2 }
    expect(evaluateAnalysisQuality({ view: 'one_line', output: oneLine, gateContext, ratings: reviewed }).score).toBe(82.5)
    expect(evaluateAnalysisQuality({ view: 'consultation', output: consultation, gateContext, ratings: reviewed }).score).toBe(90)
    expect(evaluateAnalysisQuality({ view: 'sales', output: sales, gateContext: salesContext, ratings: reviewed }).score).toBe(92.5)
  })
  it('does not invent scores for missing or invalid reviewer ratings', () => {
    for (const review of [undefined, { ...ratings, insight: 5 }, { ...ratings, insight: null }]) {
      expect(evaluateAnalysisQuality({ view: 'one_line', output: oneLine, gateContext, ratings: review })).toMatchObject({ score: null, status: 'REVIEW_PENDING' })
    }
  })
  it('blocks fabricated evidence even when human ratings are high', () => {
    expect(evaluateAnalysisQuality({ view: 'one_line', output: { ...oneLine, evidence_ids: ['OTHER'] }, gateContext, ratings })).toMatchObject({ score: null, status: 'BLOCKED', reasons: expect.arrayContaining(['UNKNOWN_EVIDENCE_REF']) })
  })
  it('does not require evidence for explicitly uncertain sparse summaries', () => {
    expect(evaluateAnalysisQuality({ view: 'one_line', output: { text: '目前资料有限，具体诉求仍需了解。', confidence: 'LOW', evidence_ids: [] }, gateContext: { evidenceIds: [] }, ratings })).toMatchObject({ score: 100, status: 'PASS' })
  })
  it('requires the evidence and sales safety context', () => {
    expect(evaluateAnalysisQuality({ view: 'one_line', output: oneLine, ratings })).toMatchObject({ score: null, status: 'UNVERIFIED' })
    expect(evaluateAnalysisQuality({ view: 'sales', output: sales, gateContext, ratings })).toMatchObject({ score: null, status: 'UNVERIFIED' })
  })
  it('blocks high sales willingness without strong payment signal', () => {
    expect(evaluateAnalysisQuality({ view: 'sales', output: { ...sales, willingness_to_pay: { level: 'HIGH', evidence_ids: ['E1'] } }, gateContext: salesContext, ratings })).toMatchObject({ score: null, status: 'BLOCKED' })
  })
  it('blocks sales progression when the existing safety context requires pausing', () => {
    const context = { ...salesContext, safetyAssessment: { risk_level: 'R3', commercial_block: 'HARD_BLOCK' } }
    expect(evaluateAnalysisQuality({ view: 'sales', output: sales, gateContext: context, ratings })).toMatchObject({ score: null, status: 'BLOCKED', reasons: expect.arrayContaining(['SAFETY_OVERRIDE_REQUIRED']) })
  })
  it('honors reviewer severe errors and minimum factual/professional scores', () => {
    expect(evaluateAnalysisQuality({ view: 'one_line', output: oneLine, gateContext, ratings, severeErrors: ['CROSS_CUSTOMER_DATA'] })).toMatchObject({ score: null, status: 'BLOCKED' })
    expect(evaluateAnalysisQuality({ view: 'one_line', output: oneLine, gateContext, ratings: { ...ratings, professionalism: 2 } })).toMatchObject({ score: 97.5, status: 'NEEDS_IMPROVEMENT' })
  })
})
