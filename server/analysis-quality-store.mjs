import crypto from 'node:crypto'
import { createRecord, createTable as createFeishuTable } from './feishu.mjs'
import { QUALITY_DIMENSIONS } from '../shared/analysis-quality-rubric.mjs'

export const QUALITY_TABLE_NAME = 'ASVA AI 分析质量监控'
export const QUALITY_TABLE_FIELDS = Object.freeze([
  { field_name: '评估时间', type: 5 },
  { field_name: '评估编号', type: 1 },
  { field_name: '分析视角', type: 1 },
  { field_name: '事实准确评分', type: 2 },
  { field_name: '数据利用评分', type: 2 },
  { field_name: '洞察深度评分', type: 2 },
  { field_name: '专业性评分', type: 2 },
  { field_name: '行动指导评分', type: 2 },
  { field_name: '清晰度评分', type: 2 },
  { field_name: '综合评分', type: 2 },
  { field_name: '门禁结果', type: 1 },
  { field_name: '评估状态', type: 1 },
  { field_name: '改进方向', type: 1 },
  { field_name: '提示词版本', type: 1 },
  { field_name: '评分规则版本', type: 1 },
])

const VIEWS = new Set(['one_line', 'consultation', 'sales'])
const DIRECTIONS = new Set(['NONE', 'FACTUALITY', 'DATA_USE', 'INSIGHT', 'PROFESSIONALISM', 'ACTIONABILITY', 'CLARITY', 'MULTIPLE'])
const STATUSES = new Set(['PASS', 'NEEDS_IMPROVEMENT', 'BLOCKED', 'UNVERIFIED', 'REVIEW_PENDING'])
const GATES = new Set(['PASSED', 'REJECTED', 'NOT_RUN'])
const shortText = (value, name) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new TypeError(`Invalid ${name}`)
  return value.trim()
}

export function buildQualityRecord({ evaluation, reviewerType, evaluationTime = new Date().toISOString(), improvementDirection = 'NONE', promptVersion, rubricVersion, evaluationId = crypto.randomUUID() } = {}) {
  if (reviewerType !== 'HUMAN') throw new TypeError('Only human-reviewed results can be recorded')
  if (!evaluation || !VIEWS.has(evaluation.view) || !STATUSES.has(evaluation.status) || !GATES.has(evaluation.gate)) throw new TypeError('Invalid evaluation')
  if (!DIRECTIONS.has(improvementDirection)) throw new TypeError('Invalid improvement direction')
  const timestamp = Date.parse(evaluationTime)
  if (!Number.isFinite(timestamp)) throw new TypeError('Invalid evaluation time')
  const fields = {
    '评估时间': timestamp,
    '评估编号': evaluationId,
    '分析视角': evaluation.view,
    '门禁结果': evaluation.gate,
    '评估状态': evaluation.status,
    '改进方向': improvementDirection,
    '提示词版本': shortText(promptVersion, 'prompt version'),
    '评分规则版本': shortText(rubricVersion, 'rubric version'),
  }
  const ratings = Object.fromEntries((evaluation.dimensions || []).map((item) => [item.key, item.rating]))
  const scoreFields = {
    factuality: '事实准确评分', data_use: '数据利用评分', insight: '洞察深度评分',
    professionalism: '专业性评分', actionability: '行动指导评分', clarity: '清晰度评分',
  }
  const validRatings = QUALITY_DIMENSIONS.every((key) => Number.isInteger(ratings[key]) && ratings[key] >= 0 && ratings[key] <= 4)
  if (evaluation.gate === 'PASSED' && ['PASS', 'NEEDS_IMPROVEMENT'].includes(evaluation.status) && validRatings) {
    for (const [key, field] of Object.entries(scoreFields)) fields[field] = ratings[key]
    if (!Number.isFinite(evaluation.score) || evaluation.score < 0 || evaluation.score > 100) throw new TypeError('Invalid reviewed score')
    fields['综合评分'] = evaluation.score
  }
  // Deliberately allowlist fields: no customer identifiers, source text, evidence, or model output can be stored.
  return fields
}

export function createAnalysisQualityStore({ writeRecord = createRecord, createTable = createFeishuTable, makeEvaluationId = crypto.randomUUID } = {}) {
  return {
    createTable: () => createTable(QUALITY_TABLE_NAME, QUALITY_TABLE_FIELDS),
    async record(tableId, input, { evaluationId = makeEvaluationId() } = {}) {
      if (typeof tableId !== 'string' || !tableId.trim()) throw new TypeError('Missing private quality table id')
      // Keep this id across retries; Feishu derives its create_record client_token from it.
      const fields = buildQualityRecord({ ...input, evaluationId })
      return writeRecord(tableId, fields, { operation: 'create_record', operationId: fields['评估编号'], entityType: 'analysis_quality' })
    },
  }
}
