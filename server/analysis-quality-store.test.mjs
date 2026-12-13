import { describe, expect, it, vi } from 'vitest'
import { QUALITY_TABLE_FIELDS, QUALITY_TABLE_NAME, buildQualityRecord, createAnalysisQualityStore } from './analysis-quality-store.mjs'

const evaluation = (overrides = {}) => ({
  view: 'consultation',
  dimensions: [
    { key: 'factuality', rating: 4 }, { key: 'data_use', rating: 3 }, { key: 'insight', rating: 3 },
    { key: 'professionalism', rating: 4 }, { key: 'actionability', rating: 3 }, { key: 'clarity', rating: 4 },
  ],
  score: 85,
  gate: 'PASSED',
  status: 'PASS',
  reasons: [],
  ...overrides,
})

describe('private D6 quality store', () => {
  it('defines the protocol fields without customer or analysis content fields', () => {
    expect(QUALITY_TABLE_NAME).toBe('ASVA AI 分析质量监控')
    expect(QUALITY_TABLE_FIELDS.map(({ field_name }) => field_name)).toEqual([
      '评估时间', '评估编号', '分析视角', '事实准确评分', '数据利用评分', '洞察深度评分', '专业性评分',
      '行动指导评分', '清晰度评分', '综合评分', '门禁结果', '评估状态', '改进方向', '提示词版本', '评分规则版本',
    ])
    expect(QUALITY_TABLE_FIELDS.every((field) => [1, 2, 5].includes(field.type))).toBe(true)
  })

  it('stores only human-reviewed allowlisted fields and uses the same random id for Feishu idempotency', async () => {
    const createTable = vi.fn().mockResolvedValue({ table_id: 'synthetic-table' })
    const writeRecord = vi.fn().mockResolvedValue({ record_id: 'synthetic-record' })
    const store = createAnalysisQualityStore({ createTable, writeRecord, makeEvaluationId: () => 'fixed-random-evaluation-id' })
    expect(await store.createTable()).toEqual({ table_id: 'synthetic-table' })
    expect(createTable).toHaveBeenCalledWith(QUALITY_TABLE_NAME, QUALITY_TABLE_FIELDS)

    const input = {
      reviewerType: 'HUMAN', evaluation: evaluation({ customerId: 'must-not-persist', output: { sensitive: 'must-not-persist' } }),
      evaluationTime: '2026-12-13T01:02:00.000Z', improvementDirection: 'INSIGHT',
      promptVersion: 'prompt-v1', rubricVersion: 'asva-d6-v1',
    }
    await store.record('synthetic-table', input, { evaluationId: 'fixed-random-evaluation-id' })
    const [tableId, fields, context] = writeRecord.mock.calls[0]
    expect(tableId).toBe('synthetic-table')
    expect(fields).toMatchObject({
      '评估时间': Date.parse(input.evaluationTime), '评估编号': 'fixed-random-evaluation-id', '分析视角': 'consultation',
      '事实准确评分': 4, '数据利用评分': 3, '洞察深度评分': 3, '专业性评分': 4,
      '行动指导评分': 3, '清晰度评分': 4, '综合评分': 85, '门禁结果': 'PASSED', '评估状态': 'PASS',
      '改进方向': 'INSIGHT', '提示词版本': 'prompt-v1', '评分规则版本': 'asva-d6-v1',
    })
    expect(Object.keys(fields)).toHaveLength(15)
    expect(JSON.stringify(fields)).not.toContain('must-not-persist')
    expect(context).toMatchObject({ operation: 'create_record', operationId: 'fixed-random-evaluation-id', entityType: 'analysis_quality' })
  })

  it('does not persist scores for blocked, unverified, or pending evaluations', () => {
    for (const [status, gate] of [['BLOCKED', 'REJECTED'], ['UNVERIFIED', 'NOT_RUN'], ['REVIEW_PENDING', 'PASSED']]) {
      const fields = buildQualityRecord({
        reviewerType: 'HUMAN', evaluation: evaluation({ status, gate }), promptVersion: 'p1', rubricVersion: 'r1',
      })
      expect(fields).not.toHaveProperty('综合评分')
      expect(fields).not.toHaveProperty('事实准确评分')
    }
  })

  it('rejects model self-scores and invalid destinations', async () => {
    expect(() => buildQualityRecord({ reviewerType: 'MODEL', evaluation: evaluation(), promptVersion: 'p1', rubricVersion: 'r1' })).toThrow(/human-reviewed/)
    const writeRecord = vi.fn()
    const store = createAnalysisQualityStore({ writeRecord })
    await expect(store.record('', { reviewerType: 'HUMAN', evaluation: evaluation(), promptVersion: 'p1', rubricVersion: 'r1' })).rejects.toThrow(/table id/)
    expect(writeRecord).not.toHaveBeenCalled()
  })
})
