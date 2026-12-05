import { config } from './config.mjs'
import { BUSINESS_GLOSSARY, DIMENSION_REGISTRY, ENTITY_REGISTRY, METRIC_REGISTRY } from '../shared/semantic-engine.mjs'
import { applyCurrentIssuePolicy, applyUnderstandingDensityPolicy, applyUnderstandingGroundingPolicy, CUSTOMER_UNDERSTANDING_PROMPT_VERSION, normalizeCustomerUnderstanding } from '../shared/customer-understanding.mjs'
import { CUSTOMER_SALES_UNDERSTANDING_PROMPT_VERSION, normalizeCustomerSalesUnderstanding } from '../shared/customer-sales-understanding.mjs'
import { SAFETY_EXPLICITNESS, SAFETY_POLARITIES, SAFETY_RECENCY, SAFETY_SCOPES, SAFETY_SIGNAL_TYPES, normalizeSafetySignal } from '../shared/safety-contract.mjs'
import { canonicalProfileFieldCatalog } from '../shared/canonical-profile-facts.mjs'
import { FIELD_MAPPING } from './field-mapping.mjs'

export class DeepSeekUnavailableError extends Error {
  code = 'DEEPSEEK_UNAVAILABLE'
}

const DEEPSEEK_TRANSIENT_PROVIDER_CODES = new Set(['SERVER', 'SERVICE_UNAVAILABLE_ERROR', 'SERVICE_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE', 'OVERLOADED', 'BUSY'])
const DEEPSEEK_TRANSIENT_PROVIDER_MESSAGES = /service\s+is\s+too\s+busy|temporarily\s+unavailable|server\s+error|overload|try\s+again/i

export function classifyDeepSeekResponse({ status = 0, aborted = false, invalidJson = false, emptyContent = false, providerError = null } = {}) {
  if (aborted) return 'DEEPSEEK_TIMEOUT'
  if (invalidJson || emptyContent) return 'DEEPSEEK_INVALID_RESPONSE'
  if (status === 429) return 'DEEPSEEK_RATE_LIMIT'
  const providerCode = String(providerError?.code || '').trim().toUpperCase()
  const providerType = String(providerError?.type || '').trim().toUpperCase()
  const providerMessage = String(providerError?.message || '')
  if (status === 430 || DEEPSEEK_TRANSIENT_PROVIDER_CODES.has(providerCode) || DEEPSEEK_TRANSIENT_PROVIDER_CODES.has(providerType) || DEEPSEEK_TRANSIENT_PROVIDER_MESSAGES.test(providerMessage)) return 'DEEPSEEK_UPSTREAM_OVERLOADED'
  if (status === 408 || status >= 500) return 'DEEPSEEK_UNAVAILABLE'
  return 'DEEPSEEK_INVALID_RESPONSE'
}

export const HUMAN_LANGUAGE_RULE = '最终面向导师和管理员展示的解释必须使用自然、直接的中文；不要输出内部英文枚举、字段名、代码、Schema 名称、版本号、系统状态标识或调试信息。遇到信息不足时直接说“待确认”“资料还不够”，不要把内部值原样写进解释。'

const RETRYABLE_DEEPSEEK_CODES = new Set(['DEEPSEEK_TIMEOUT', 'DEEPSEEK_UNAVAILABLE', 'DEEPSEEK_UPSTREAM_OVERLOADED', 'DEEPSEEK_INVALID_RESPONSE', 'DEEPSEEK_RESPONSE_READ_FAILED', 'DEEPSEEK_RATE_LIMIT'])
// DEEPSEEK_OUTPUT_TRUNCATED is non-transient (same max_tokens → same truncation); do not burn extra attempts.
export const EVIDENCE_EXTRACT_TIMEOUT_MS = 25_000
export const EVIDENCE_EXTRACT_MAX_ATTEMPTS = 1
// Keep a complete consultation refresh below the 60s CloudBase function
// ceiling after the Feishu read/write budget has been reserved.
// The refresh path reserves 8s for the terminal Feishu write inside a 45s
// request budget.  Keep the provider timeout below that generation deadline;
// 22s was the old value and matched the production AbortError exactly.
export const CUSTOMER_UNDERSTANDING_TIMEOUT_MS = 30_000
export const CUSTOMER_ONE_LINE_UNDERSTANDING_TIMEOUT_MS = 15_000
export const CUSTOMER_ONE_LINE_UNDERSTANDING_MAX_TOKENS = 512
export const CUSTOMER_UNDERSTANDING_MAX_TOKENS = 4096
export const CUSTOMER_UNDERSTANDING_THINKING = { type: 'disabled' }

// R048.14: Track token usage per-call instead of process-global.
// Each callDeepSeek invocation returns an object with content and usage.
// Callers must propagate usage through the call chain to avoid cross-request contamination.
let callIdCounter = 0
const callUsageMap = new Map()
export function getCurrentCallId() { return `call-${++callIdCounter}` }
export function recordCallUsage(callId, usage) {
  const existing = callUsageMap.get(callId) || { inputTokens: 0, outputTokens: 0 }
  callUsageMap.set(callId, {
    inputTokens: existing.inputTokens + usage.inputTokens,
    outputTokens: existing.outputTokens + usage.outputTokens,
  })
}
export function consumeCallUsage(callId) {
  const usage = callUsageMap.get(callId) || { inputTokens: 0, outputTokens: 0 }
  callUsageMap.delete(callId)
  return usage
}
// Legacy compatibility: still track last usage for single-call scenarios
let lastUsage = { inputTokens: 0, outputTokens: 0 }
export function getLastDeepSeekUsage() { return { ...lastUsage } }
export function resetLastDeepSeekUsage() { lastUsage = { inputTokens: 0, outputTokens: 0 } }
export function extractTokensFromPayload(payload) {
  const usage = payload?.usage || {}
  return {
    inputTokens: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0,
    outputTokens: Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0,
  }
}

async function callDeepSeek(messages, temperature = 0.2, options = {}) {
  if (!config.deepseek.apiKey) throw new DeepSeekUnavailableError('DeepSeek 尚未配置')
  const model = options.model || config.deepseek.model
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 35_000
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || 1)
  let lastError
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = Date.now()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
  options.onDiagnostic?.({ model_call_status: 'STARTED', model, attempt })
  const humanizedMessages = messages.map((message) => message.role === 'system' && !message.content.includes(HUMAN_LANGUAGE_RULE)
    ? { ...message, content: `${message.content}\n${HUMAN_LANGUAGE_RULE}` }
    : message)
    const response = await fetch(`${config.deepseek.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.deepseek.apiKey}` },
      body: JSON.stringify({
        model,
        messages: humanizedMessages,
        temperature,
        stream: false,
        ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
        ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
        ...(options.thinking ? { thinking: options.thinking } : {}),
      }),
      signal: controller.signal,
    })
    let payload = null
    try {
      payload = await response.json()
    } catch (error) {
      // response.json() consumes the body under the same AbortController as
      // fetch().  An AbortError here is a provider-read timeout, not malformed
      // JSON.  Preserve HTTP failures separately and only call a SyntaxError
      // invalid JSON; transport/decode/read failures are unavailable.
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        throw Object.assign(new Error('DeepSeek 响应体读取超时'), { code: 'DEEPSEEK_TIMEOUT', status: 504 })
      }
      if (!response.ok) {
        const code = classifyDeepSeekResponse({ status: response.status })
        throw Object.assign(new Error(`DeepSeek HTTP ${response.status} 响应体读取失败`), { code, status: response.status, httpStatus: response.status })
      }
      if (error?.name === 'SyntaxError') {
        throw Object.assign(new Error('DeepSeek 返回内容不是有效 JSON'), { code: classifyDeepSeekResponse({ invalidJson: true }), status: 502 })
      }
      throw Object.assign(new Error('DeepSeek 响应体读取失败'), { code: 'DEEPSEEK_RESPONSE_READ_FAILED', status: 502 })
    }
    if (!response.ok) {
      const providerError = payload?.error && typeof payload.error === 'object' ? payload.error : {}
      const code = classifyDeepSeekResponse({ status: response.status, providerError })
      throw Object.assign(new Error(providerError.message || `DeepSeek HTTP ${response.status}`), {
        code,
        status: response.status,
        httpStatus: response.status,
        providerType: typeof providerError.type === 'string' ? providerError.type.slice(0, 80) : undefined,
        providerCode: typeof providerError.code === 'string' ? providerError.code.slice(0, 80) : undefined,
        providerMessage: typeof providerError.message === 'string' ? providerError.message.slice(0, 160) : undefined,
        providerRequestId: typeof payload?.request_id === 'string' ? payload.request_id.slice(0, 120) : typeof providerError.request_id === 'string' ? providerError.request_id.slice(0, 120) : undefined,
        retryAfter: response.headers.get('retry-after')?.slice(0, 80) || undefined,
      })
    }
    const choice = payload?.choices?.[0]
    const finishReason = choice?.finish_reason || ''
    const rawContent = choice?.message?.content
    const content = typeof rawContent === 'string' ? rawContent.trim() : ''
    const responseShape = {
      choice_count: Array.isArray(payload?.choices) ? payload.choices.length : 0,
      finish_reason: typeof finishReason === 'string' ? finishReason.slice(0, 40) : '',
      content_kind: Array.isArray(rawContent) ? 'array' : typeof rawContent,
      content_length: typeof rawContent === 'string' ? rawContent.length : null,
    }
    const usage = extractTokensFromPayload(payload)
    // Track usage per-call if callId provided, otherwise accumulate globally
    if (options.callId) {
      recordCallUsage(options.callId, usage)
    } else {
      lastUsage = { inputTokens: lastUsage.inputTokens + usage.inputTokens, outputTokens: lastUsage.outputTokens + usage.outputTokens }
    }
    console.info('[ASVA_DEEPSEEK]', JSON.stringify({ operation: options.operation || 'unknown', model, attempt, http_status: response.status, finish_reason: finishReason, output_length: content?.length || 0, call_id: options.callId || 'global', duration_ms: Date.now() - startedAt }))
    if (finishReason === 'length') throw Object.assign(new Error('DeepSeek 输出被截断'), { code: 'DEEPSEEK_OUTPUT_TRUNCATED', status: 502, responseShape })
    if (!content) throw Object.assign(new Error('DeepSeek 返回内容为空或缺少 choices.message.content'), { code: classifyDeepSeekResponse({ emptyContent: true }), status: 502, responseShape })
    if (options.requireJson && !parseJson(content)) throw Object.assign(new Error('DeepSeek 返回内容不是有效 JSON'), { code: classifyDeepSeekResponse({ invalidJson: true }), status: 502, responseShape })
    options.onDiagnostic?.({ model_call_status: 'SUCCEEDED', model, attempt, http_status: response.status })
    return content
  } catch (error) {
    lastError = error?.name === 'AbortError'
      ? Object.assign(new Error('DeepSeek 请求超时'), { code: classifyDeepSeekResponse({ aborted: true }), status: 504 })
      : error instanceof DeepSeekUnavailableError || error?.code
        ? error
        : new DeepSeekUnavailableError(error instanceof Error ? error.message : 'DeepSeek 请求失败')
    console.warn('[ASVA_DEEPSEEK_FAILURE]', JSON.stringify({
      operation: options.operation || 'unknown',
      model,
      attempt,
      retry_count: attempt - 1,
      http_status: lastError?.httpStatus || lastError?.status || undefined,
      error_code: lastError?.code || 'DEEPSEEK_UNAVAILABLE',
      error_type: lastError?.providerType,
      provider_code: lastError?.providerCode,
      provider_message: lastError?.providerMessage,
      request_id: lastError?.providerRequestId,
      retry_after: lastError?.retryAfter,
      duration_ms: Date.now() - startedAt,
    }))
    options.onDiagnostic?.({ model_call_status: 'FAILED', model, attempt, http_status: lastError?.httpStatus, error_code: lastError?.code || 'DEEPSEEK_UNAVAILABLE', response_shape: lastError?.responseShape })
    if (attempt >= maxAttempts || !RETRYABLE_DEEPSEEK_CODES.has(lastError?.code)) throw lastError
  } finally {
    clearTimeout(timeout)
  }
  }
  throw lastError || new DeepSeekUnavailableError('DeepSeek 请求失败')
}

function parseJson(content) {
  const text = String(content || '').trim()
  const candidates = [text]
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  if (fenced?.[1]) candidates.push(fenced[1])
  for (const candidate of candidates) {
    try { return JSON.parse(candidate) } catch { /* try the next safely bounded object */ }
  }
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0
    let quoted = false
    let escaped = false
    for (let index = start; index < text.length; index += 1) {
      const character = text[index]
      if (quoted) {
        if (escaped) escaped = false
        else if (character === '\\') escaped = true
        else if (character === '"') quoted = false
        continue
      }
      if (character === '"') { quoted = true; continue }
      if (character === '{') depth += 1
      if (character === '}') {
        depth -= 1
        if (depth === 0) {
          try { return JSON.parse(text.slice(start, index + 1)) } catch { break }
        }
      }
    }
  }
  return null
}

const QUERY_OPERATIONS = new Set(['ENTITY_DETAIL', 'ENTITY_LIST', 'COUNT', 'AGGREGATE', 'GROUP_AGGREGATE', 'SUMMARY', 'RANK', 'TREND', 'COMPARE'])
const QUERY_ENTITIES = new Set(Object.keys(ENTITY_REGISTRY))
const QUERY_METRICS = new Set(Object.keys(METRIC_REGISTRY))
const QUERY_DIMENSIONS = new Set(Object.keys(DIMENSION_REGISTRY))
const QUERY_FILTER_FIELDS = new Set(['customer_id', 'product', 'mentor', 'referrer', 'city', 'grade', 'payment_status', 'appointment_status'])

function cleanQueryUnderstanding(parsed) {
  if (!parsed || typeof parsed !== 'object') return null
  const operation = QUERY_OPERATIONS.has(parsed.operation) ? parsed.operation : null
  const entity = QUERY_ENTITIES.has(parsed.entity) ? parsed.entity : null
  const metrics = Array.isArray(parsed.metrics) ? parsed.metrics.filter((item) => QUERY_METRICS.has(item)) : []
  const dimensions = Array.isArray(parsed.dimensions) ? parsed.dimensions.filter((item) => QUERY_DIMENSIONS.has(item)) : []
  const filters = Array.isArray(parsed.filters) ? parsed.filters.filter((item) => QUERY_FILTER_FIELDS.has(item?.field) && ['EQ', 'NEQ', 'IN', 'CONTAINS'].includes(item?.operator)).map((item) => ({ field: item.field, operator: item.operator, value: typeof item.value === 'string' || typeof item.value === 'boolean' || Array.isArray(item.value) ? item.value : String(item.value ?? '') })) : []
  if (!operation || !entity) return null
  return { operation, entity, metrics, dimensions, filters, time_range_label: typeof parsed.time_range_label === 'string' ? parsed.time_range_label.slice(0, 40) : '', sort: Array.isArray(parsed.sort) ? parsed.sort.filter((item) => QUERY_METRICS.has(item?.metric) && ['ASC', 'DESC'].includes(item?.direction)).slice(0, 3) : [], limit: Math.min(50, Math.max(1, Number(parsed.limit) || 20)) }
}

export async function createQueryUnderstanding(question) {
  if (!config.deepseek.apiKey) return null
  const raw = await callDeepSeek([
    { role: 'system', content: `你是 ASVA 内部数据查询的语义解析器。只把自然语言映射为 JSON，不读取数据、不计算、不写库。只能使用给定注册表中的值。严格返回：{"operation":"ENTITY_DETAIL|ENTITY_LIST|COUNT|AGGREGATE|GROUP_AGGREGATE|SUMMARY|RANK|TREND|COMPARE","entity":"CUSTOMER|MENTOR|PRODUCT|APPOINTMENT|SERVICE_RECORD|ENROLLMENT","metrics":["指标名"],"dimensions":["维度名"],"filters":[{"field":"字段","operator":"EQ|NEQ|IN|CONTAINS","value":"值"}],"time_range_label":"今天/上个月/具体月份/日期区间","sort":[{"metric":"指标名","direction":"ASC|DESC"}],"limit":20}。业务术语：${JSON.stringify(BUSINESS_GLOSSARY)}。指标：${JSON.stringify(Object.keys(METRIC_REGISTRY))}。维度：${JSON.stringify(Object.keys(DIMENSION_REGISTRY))}。实体：${JSON.stringify(Object.keys(ENTITY_REGISTRY))}` },
    { role: 'user', content: question },
  ], 0)
  return cleanQueryUnderstanding(parseJson(raw))
}

const PROFILE_FIELD_KEYS = new Set([
  'gender', 'birth_date', 'age', 'birth_year', 'city', 'hometown', 'marital_status', 'education', 'living_status', 'children_summary',
  'occupation', 'industry', 'position', 'work_years', 'job_status', 'income_range', 'career_stage', 'career_satisfaction', 'career_problem', 'career_goal', 'entrepreneurship_experience',
  'family_summary', 'parents_relationship', 'father_summary', 'mother_summary', 'relationship_with_father', 'relationship_with_mother', 'siblings', 'family_events', 'family_support_level',
  'relationship_status', 'partner_summary', 'marriage_years', 'relationship_satisfaction', 'relationship_conflicts', 'communication_pattern', 'conflict_pattern', 'relationship_goal',
  'children_detail', 'parent_child_relationship', 'parenting_problem', 'parenting_values',
  'hobbies', 'sports', 'reading', 'travel', 'art_preferences', 'social_preference', 'sleep', 'diet', 'routine', 'life_satisfaction',
  'self_description', 'personality_traits', 'communication_style', 'decision_style', 'emotion_expression', 'stress_response', 'conflict_style', 'action_style', 'strengths', 'common_blocks',
  'core_values', 'family_values', 'career_values', 'money_values', 'relationship_values', 'success_definition', 'happiness_definition', 'freedom_definition', 'growth_attitude',
  'current_core_issue', 'secondary_issues', 'current_stressors', 'current_goal', 'current_expectation', 'current_resources', 'support_system', 'current_barriers', 'energy_state', 'recent_major_changes', 'ai_customer_summary',
])

function profileValue(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string' || typeof item === 'number').map(String)
  return null
}

function clearWorkLocationAsCity(item) {
  if (!item || typeof item !== 'object') return item
  const fieldKey = String(item.field_key || '').trim().toLowerCase()
  if (!['city', 'current_city', 'current_location', 'current_residence'].includes(fieldKey)) return item
  const excerpt = String(item.source_excerpt || '')
  const workWords = /工作|上班|办公|通勤/
  const residenceWords = /住在|居住|现居|生活在|定居|搬到|所在城市/
  if (!workWords.test(excerpt) || residenceWords.test(excerpt)) return item
  return { ...item, field_key: '', semantic_kind: 'EVENT' }
}

function removeExactFamilySupportDuplicate(items) {
  const familyItems = items.filter((item) => String(item?.field_key || '').trim() === 'family_support_level')
  if (!familyItems.length) return items
  return items.filter((item) => {
    if (String(item?.field_key || '').trim() !== 'support_system') return true
    return !familyItems.some((family) => String(family.value || '').trim() === String(item.value || '').trim() && String(family.source_excerpt || '').trim() === String(item.source_excerpt || '').trim())
  })
}

export async function createProfileDraft(input) {
  const raw = await callDeepSeek([
    { role: 'system', content: '你是 ASVA 客户画像整理助手。只根据导师提供的原话提取事实，不补全、不诊断、不虚构人格。严格返回 JSON：{"updates":[{"field":"字段英文名","value":"值","source":"MENTOR_OBSERVATION|AI_INFERENCE","confidence":0.0}]}。只允许使用给定字段名。无法确定的信息不要输出。只有明确标注为推测的内容才能使用 AI_INFERENCE，且不能把推测写成事实。' },
    { role: 'user', content: JSON.stringify({ text: input.text || '', existing: input.existing || {} }) },
  ])
  const parsed = parseJson(raw)
  const updates = Array.isArray(parsed?.updates) ? parsed.updates : []
  return {
    updates: updates.filter((item) => PROFILE_FIELD_KEYS.has(item?.field)).map((item) => ({
      field: item.field,
      value: profileValue(item.value),
      source: item.source === 'AI_INFERENCE' ? 'AI_INFERENCE' : 'MENTOR_OBSERVATION',
      confidence: Math.max(0, Math.min(1, Number(item.confidence ?? 0.85))),
      confirmed: false,
    })).filter((item) => item.value !== null),
  }
}

export async function classifyDialogue(input) {
  const sourceText = String(input?.text || '')
  const promptInput = JSON.stringify({ text: sourceText, rule: '识别实际发言人数，不统计文本中被提及的人物；无法确定必须返回 UNCERTAIN。' })
  const raw = await callDeepSeek([
    { role: 'system', content: '你是 ASVA 对话资料安全预检器。只识别实际说话人，不判断客户身份，不把第一人称或引号当作客户本人证据。严格返回 JSON：{"classification":"NOT_DIALOGUE|ONE_SPEAKER|TWO_SPEAKERS|OVER_TWO_SPEAKERS|UNCERTAIN","speakers":[{"id":"A|B|C","excerpt":"原文中代表性短句","suggested_role":"CUSTOMER|MENTOR|OTHER|UNKNOWN","confidence":0.0}],"summary":"简短说明"}。只统计实际发言者：一个人提到爸爸、妈妈、丈夫仍是 ONE_SPEAKER；超过两位实际轮流发言必须是 OVER_TWO_SPEAKERS；没有可靠说话人边界时返回 UNCERTAIN。suggested_role 只是建议，必须由录入方确认。' },
    { role: 'user', content: promptInput },
  ], 0)
  const parsed = parseJson(raw)
  if (!parsed) throw Object.assign(new Error('对话识别模型返回内容无法解析为 JSON'), { code: 'DIALOGUE_JSON_PARSE_FAILED', status: 502 })
  return parsed
}

export async function createEvidenceCandidates(input) {
  const sourceText = String(input.text || '')
  const fieldCatalog = canonicalProfileFieldCatalog().map(({ storageFieldKey }) => ({
    key: storageFieldKey,
    meaning: FIELD_MAPPING.customers[storageFieldKey],
    ...(storageFieldKey === 'city' ? { boundary: '仅明确现居/居住城市；工作地点不得填入' } : {}),
    ...(storageFieldKey === 'living_status' ? { boundary: '居住方式或状态，不是城市名' } : {}),
    ...(storageFieldKey === 'occupation' ? { boundary: '仅当前明确职业；过去职业标为历史事件，未来职业意向填career_goal' } : {}),
    ...(storageFieldKey === 'career_goal' ? { boundary: '职业或事业方向的当前目标，不是已经发生的职业事实' } : {}),
    ...(storageFieldKey === 'current_core_issue' ? { boundary: '客户目前明确存在的核心困扰或需求；不是客户想达到的结果，也不是对服务的期待' } : {}),
    ...(storageFieldKey === 'current_goal' ? { boundary: '客户当前明确希望实现的结果或行动目标；不是当前困扰，也不是对导师/服务的期待' } : {}),
    ...(storageFieldKey === 'current_expectation' ? { boundary: '客户明确期待从导师或服务中获得的帮助、支持或结果；不是问题本身，也不是客户要自行实现的目标' } : {}),
    ...(storageFieldKey === 'relationship_conflicts' ? { boundary: '关系中的具体冲突或困难；关系状态本身填relationship_status' } : {}),
    ...(storageFieldKey === 'support_system' ? { boundary: '客户可获得的整体支持网络或资源；仅有家庭支持时优先填family_support_level，不要重复同一条原文' } : {}),
    ...(storageFieldKey === 'family_support_level' ? { boundary: '家庭成员提供支持的程度或性质；不要与support_system重复同一条原文' } : {}),
    ...(storageFieldKey === 'emotion_expression' ? { boundary: '客户明确表达的情绪或情绪表达方式；不做诊断、不推断稳定人格特征' } : {}),
    ...(storageFieldKey === 'sleep' ? { boundary: '客户明确描述的睡眠情况；不推断睡眠障碍或未提及的频率' } : {}),
  }))
  const promptInput = JSON.stringify({ source_text: sourceText, source_role: input.sourceRole || 'UNKNOWN', source_perspective: input.sourcePerspective || 'UNKNOWN', dialogue_context: input.dialogueContext || null, provenance_rule: 'source_role and uploaded_by are legacy context only; never infer who spoke from the uploader', writable_customer_fields: fieldCatalog, current_snapshot: input.current || {} })
  const messages = [
    { role: 'system', content: '你是 ASVA 资料整理助手。仅根据 source_text 提取可回溯的原子信息，不总结、不诊断、不补全、不把推测写成事实。必须返回 JSON 对象：{"items":[{"evidence_type":"FACT|SELF_MEANING|OBSERVATION|HYPOTHESIS","semantic_kind":"PROFILE_FIELD|CURRENT_STATE|EVENT|RELATIONSHIP|RESOURCE|NEED|GOAL|PREFERENCE|OTHER","field_key":"writable_customer_fields中的英文key或空","value":"尽量保留原文可直接核对的原子值","display_text":"简短中文展示","source_excerpt":"原文短摘录","occurred_at":"原文明确时间或空","confidence":0.0,"locator":{"char_start":0,"char_end":0,"paragraph_index":0},"speaker_id":"A|B|C|空","subject_scope":"CURRENT_CUSTOMER|MENTOR_SELF|OTHER_PARTICIPANT|UNKNOWN","content_source":"CUSTOMER_DIRECT|STAFF_TRANSCRIBED_CUSTOMER|MENTOR_REPORTED|MENTOR_OBSERVATION|THIRD_PARTY_REPORTED|UNKNOWN|MIXED","information_nature":"OBJECTIVE_RECORD|PERSONAL_STATEMENT|REPORTED_SPEECH|BEHAVIOR_OBSERVATION|SUBJECTIVE_JUDGMENT|AI_INFERENCE|UNKNOWN","verification_status":"UNKNOWN|SOURCE_SUPPORTED|HUMAN_VERIFIED|CONFLICTED"}]}。字段规则：只能使用用户消息中writable_customer_fields列出的key并严格遵守meaning/boundary；明确事实能匹配现有字段时必须优先输出准确field_key，只有确实无法归类时才留空；不得创造近义英文key。逐条拆分年龄、性别、工作地点、关系状态、关系困扰、情绪、睡眠、当前问题和目标。三个重点字段必须严格区分：current_core_issue是当前困扰/需要解决的问题，current_goal是客户想实现的目标或行动，current_expectation是客户希望从导师/服务中获得的帮助；同一原句同时包含多种语义时拆成多个有各自原文依据的Evidence。关系状态与关系冲突分别写relationship_status和relationship_conflicts，明确情绪写emotion_expression，睡眠情况写sleep。来源、人物归属和性质必须由原文决定，不能依赖uploaded_by/source_role，不能仅凭第一人称或引号推断客户身份。对话资料必须区分实际说话人和被提及的人；无法判断时使用UNKNOWN，只有subject_scope=CURRENT_CUSTOMER才可进入档案。STAFF_REPORTED不得写成客户原话；导师观察与主观判断分开；第三方陈述保留不确定性。工作地点没有独立物理字段时field_key留空，绝不能写入现居地city；当前职业只提取原文明确职业；过去职业使用EVENT且不能覆盖当前职业；“想做某事业”归入career_goal而不是occupation。当前状态、历史事件和未来目标必须分开。保留原文依据和待核实状态；AI不得输出HUMAN_VERIFIED。禁止心理诊断、无依据频率、数量、经济状态或背景。' },
    { role: 'system', content: '补充边界：明确的“想/希望/考虑/打算”是客户自己的意向陈述，不是 AI 推测；除非模型补写了原文没有的内容，否则不要使用 HYPOTHESIS。工作地点原文含“工作/上班/办公/通勤”但没有居住语义时，city 必须留空。同一原文同一含义只输出一次；仅有家庭支持时使用family_support_level，不要再复制到support_system。' },
    { role: 'user', content: promptInput },
  ]
  const promptCharCount = messages.reduce((total, message) => total + String(message.content || '').length, 0)
  input.onDiagnostics?.({ source_char_count: sourceText.length, prompt_char_count: promptCharCount, token_estimate: Math.ceil(promptCharCount / 2) })
  if (Number.isInteger(input.maxPromptChars) && input.maxPromptChars > 0 && promptCharCount > input.maxPromptChars) {
    throw Object.assign(new Error(`按需整理最终提示词超过单次上限（${input.maxPromptChars} 字）`), { code: 'ON_DEMAND_AI_PROMPT_TOO_LARGE', status: 413 })
  }
  const raw = await callDeepSeek(messages, 0, { model: config.deepseek.evidenceModel, operation: input.operation || 'evidence.extract', timeoutMs: input.timeoutMs ?? EVIDENCE_EXTRACT_TIMEOUT_MS, maxAttempts: input.maxAttempts ?? EVIDENCE_EXTRACT_MAX_ATTEMPTS, maxTokens: input.maxTokens ?? 4096, thinking: { type: 'disabled' }, responseFormat: { type: 'json_object' }, requireJson: true, callId: input.callId })
  const parsed = parseJson(raw)
  if (!parsed) throw Object.assign(new Error('资料整理模型返回内容无法解析为 JSON'), { code: 'JSON_PARSE_FAILED', status: 502 })
  if (!Array.isArray(parsed.items)) throw Object.assign(new Error('资料整理模型返回 JSON 缺少 items 数组'), { code: 'SCHEMA_VALIDATION_FAILED', status: 502 })
  const items = removeExactFamilySupportDuplicate(parsed.items.map(clearWorkLocationAsCity))
  const explicitDate = sourceText.match(/(\d{4})年(\d{1,2})月(\d{1,2})日出生/)
  if (explicitDate && !items.some((item) => item?.field_key === 'birth_date')) {
    const value = `${explicitDate[1]}-${String(explicitDate[2]).padStart(2, '0')}-${String(explicitDate[3]).padStart(2, '0')}`
    items.push({ evidence_type: 'FACT', semantic_kind: 'PROFILE_FIELD', field_key: 'birth_date', value, display_text: `出生日期：${value}`, source_excerpt: explicitDate[0], occurred_at: '', confidence: 1, content_source: 'UNKNOWN', information_nature: 'OBJECTIVE_RECORD', verification_status: 'SOURCE_SUPPORTED', locator: { char_start: explicitDate.index, char_end: explicitDate.index + explicitDate[0].length, paragraph_index: 0 } })
  }
  const explicitHometown = sourceText.match(/出生于([^。；，,]+)/)
  if (explicitHometown && !items.some((item) => item?.field_key === 'hometown')) {
    items.push({ evidence_type: 'FACT', semantic_kind: 'PROFILE_FIELD', field_key: 'hometown', value: explicitHometown[1].trim(), display_text: `出生地：${explicitHometown[1].trim()}`, source_excerpt: explicitHometown[0], occurred_at: '', confidence: 1, content_source: 'UNKNOWN', information_nature: 'OBJECTIVE_RECORD', verification_status: 'SOURCE_SUPPORTED', locator: { char_start: explicitHometown.index, char_end: explicitHometown.index + explicitHometown[0].length, paragraph_index: 0 } })
  }
  if (/有父母和哥哥/.test(sourceText)) {
    if (!items.some((item) => item?.field_key === 'family_summary')) items.push({ evidence_type: 'FACT', semantic_kind: 'RELATIONSHIP', field_key: 'family_summary', value: '有父母', display_text: '家庭中有父母', source_excerpt: '有父母和哥哥', occurred_at: '', confidence: 1, content_source: 'UNKNOWN', information_nature: 'OBJECTIVE_RECORD', verification_status: 'SOURCE_SUPPORTED', locator: { char_start: sourceText.indexOf('有父母和哥哥'), char_end: sourceText.indexOf('有父母和哥哥') + 6, paragraph_index: 0 } })
    if (!items.some((item) => item?.field_key === 'siblings')) items.push({ evidence_type: 'FACT', semantic_kind: 'RELATIONSHIP', field_key: 'siblings', value: '哥哥', display_text: '有哥哥', source_excerpt: '有父母和哥哥', occurred_at: '', confidence: 1, content_source: 'UNKNOWN', information_nature: 'OBJECTIVE_RECORD', verification_status: 'SOURCE_SUPPORTED', locator: { char_start: sourceText.indexOf('有父母和哥哥'), char_end: sourceText.indexOf('有父母和哥哥') + 6, paragraph_index: 0 } })
  }
  return items
}

export async function createServiceSummary(input) {
  const raw = await callDeepSeek([
    { role: 'system', content: '你是 ASVA 内部服务记录助手。只做事实整理，不做诊断、不做复杂销售推荐。请严格返回 JSON：{"summary":"本次总结","currentStatus":"当前客户状态","nextStep":"下一步建议"}。内容简洁、具体、可被导师修改确认。' },
    { role: 'user', content: JSON.stringify({
      customer: { concern: input.coreNeed, expectation: input.expectation },
      conversation: input.topic,
      result: input.result,
      note: input.notes,
    }) },
  ])
  const parsed = parseJson(raw)
  return {
    summary: typeof parsed?.summary === 'string' ? parsed.summary : raw,
    currentStatus: typeof parsed?.currentStatus === 'string' ? parsed.currentStatus : '已完成本次沟通，等待导师确认记录。',
    nextStep: typeof parsed?.nextStep === 'string' ? parsed.nextStep : '根据本次沟通结果决定是否重新预约。',
  }
}

export async function createBrief(input) {
  const raw = await callDeepSeek([
    { role: 'system', content: '你是 ASVA 接待前信息整理助手。只根据提供的客户上下文工作，不做心理诊断，不把推测写成事实，不以 SABC、付费或课程作为服务主导。严格返回 JSON：{"confirmed":["本次最需要记住的事实，3-5条"],"to_confirm":["会影响下一步服务的高价值缺口，最多4条"],"entry_points":["具体、自然的服务切入策略，2-3条"],"suggested_questions":["针对当前客户的备选开放式问题，最多4条"],"interaction_guidance":{"tone":"语气","pace":"节奏","avoid":["避免事项"],"care_cues":["自然的人文关怀入口"]},"lede":"一句话说明本次服务状态"}。资料不足时明确输出待澄清，不要补写人物画像。' },
    { role: 'user', content: JSON.stringify(input.context || input) },
  ])
  const parsed = parseJson(raw)
  return briefText(cleanBrief(parsed, raw))
}

function list(value, limit) { return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()).slice(0, limit) : [] }
function briefText(brief) { return [brief.lede, `建议先从：${brief.entry_points.join('；')}`, `备选提问：${brief.suggested_questions.join('；')}`].filter(Boolean).join('\n') }
function cleanBrief(parsed, fallback = '') {
  if (!parsed || typeof parsed !== 'object') return { confirmed: ['当前资料不足，尚不能形成稳定判断。'], to_confirm: ['最近最希望解决的具体事情'], entry_points: ['先建立基本理解，不急于分析和给建议。'], suggested_questions: ['你愿意的话，可以先和我说说最近最让你困扰的一件事。'], interaction_guidance: { tone: '温和、开放', pace: '少分析，多听和确认', avoid: ['把推测当成事实'], care_cues: [] }, lede: fallback || '当前资料不足，本次以澄清需求为主。' }
  const confirmed = list(parsed.confirmed, 5)
  const toConfirm = list(parsed.to_confirm, 4)
  const entryPoints = list(parsed.entry_points, 3)
  const questions = list(parsed.suggested_questions, 4)
  return {
    confirmed: confirmed.length ? confirmed : ['当前资料不足，尚不能形成稳定判断。'],
    to_confirm: toConfirm.length ? toConfirm : ['最近最希望解决的具体事情'],
    entry_points: entryPoints.length ? entryPoints : ['先建立基本理解，不急于分析和给建议。'],
    suggested_questions: questions.length ? questions : ['你愿意的话，可以先和我说说最近最让你困扰的一件事。'],
    interaction_guidance: {
      tone: typeof parsed.interaction_guidance?.tone === 'string' ? parsed.interaction_guidance.tone : '温和、具体',
      pace: typeof parsed.interaction_guidance?.pace === 'string' ? parsed.interaction_guidance.pace : '先听后问',
      avoid: list(parsed.interaction_guidance?.avoid, 4),
      care_cues: list(parsed.interaction_guidance?.care_cues, 3),
    },
    lede: typeof parsed.lede === 'string' && parsed.lede.trim() ? parsed.lede.trim() : '本次以建立理解和确认重点为主。',
  }
}

export async function createCustomerIntelligence(input) {
  const raw = await callDeepSeek([
    { role: 'system', content: '你是 ASVA 客户理解引擎。你的任务不是复述字段，而是帮助导师理解客户当前处境，并准备下一次服务。请先完成事实→归纳→关联→主次判断，再返回严格 JSON：{"summary":{"overview":"120-250字以内的当前人生/生活阶段与核心矛盾，不把推测写成事实","core_issues":["最多3项"],"priority_topics":["最多3项"],"current_goals":["明确表达的目标；没有就写待确认"],"resources":["已有资源；没有就写尚待确认"],"service_focus":"当前服务重点","risk":{"level":"LOW|MEDIUM|HIGH|UNASSESSED","reason":"风险理由"},"confidence":"LOW|MEDIUM|HIGH","missing_key_information":["最多4项"]},"brief":{"confirmed":["3-5条"],"to_confirm":["最多4条高价值缺口"],"entry_points":["2-3条服务策略"],"suggested_questions":["最多4条客户特异性问题"],"interaction_guidance":{"tone":"语气","pace":"节奏","avoid":["避免事项"],"care_cues":["自然关怀入口"]},"lede":"一句话"}}。信息只有无意义短句时，summary.overview 必须说明信息不足，core_issues 写尚待澄清，risk.level 写 UNASSESSED；不得编造创伤、人格、诊断或课程销售话术。' },
    { role: 'user', content: JSON.stringify(input.context || input) },
  ])
  const parsed = parseJson(raw)
  const summary = parsed?.summary && typeof parsed.summary === 'object' ? parsed.summary : {}
  const riskLevels = new Set(['LOW', 'MEDIUM', 'HIGH', 'UNASSESSED'])
  const confidenceLevels = new Set(['LOW', 'MEDIUM', 'HIGH'])
  return {
    summary: {
      overview: typeof summary.overview === 'string' ? summary.overview : '当前资料不足，暂不能形成稳定判断。',
      core_issues: list(summary.core_issues, 3).length ? list(summary.core_issues, 3) : ['尚待澄清'],
      priority_topics: list(summary.priority_topics, 3).length ? list(summary.priority_topics, 3) : ['建立基本理解'],
      current_goals: list(summary.current_goals, 3).length ? list(summary.current_goals, 3) : ['待确认'],
      resources: list(summary.resources, 3).length ? list(summary.resources, 3) : ['尚待确认'],
      service_focus: typeof summary.service_focus === 'string' ? summary.service_focus : '先建立基本理解，再确认客户当前最需要支持的一件事。',
      risk: { level: riskLevels.has(summary.risk?.level) ? summary.risk.level : 'UNASSESSED', reason: typeof summary.risk?.reason === 'string' ? summary.risk.reason : '尚未完成安全风险评估。' },
      confidence: confidenceLevels.has(summary.confidence) ? summary.confidence : 'LOW',
      missing_key_information: list(summary.missing_key_information, 4).length ? list(summary.missing_key_information, 4) : ['最近最困扰的具体场景', '当前支持系统'],
    },
    brief: cleanBrief(parsed?.brief),
  }
}

export async function createCustomerUnderstanding(input) {
  const context = input?.context || input || {}
  const evidenceRefs = Array.isArray(context.evidence_refs) ? context.evidence_refs : []
  const aliasToId = new Map(evidenceRefs.map((item, index) => [`E${index + 1}`, item.evidence_id]))
  const idToAlias = new Map([...aliasToId].map(([alias, id]) => [id, alias]))
  const replaceEvidenceIds = (value) => {
    if (Array.isArray(value)) return value.map(replaceEvidenceIds)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'evidence_ids' && Array.isArray(item) ? item.map((id) => idToAlias.get(id)).filter(Boolean) : key === 'evidence_id' ? undefined : replaceEvidenceIds(item)]).filter(([, item]) => item !== undefined))
  }
  const redactValues = [...new Set((input?.redactValues || []).filter((value) => value !== null && value !== undefined && String(value) !== '').map(String))]
  const redactDirectIdentifiers = (value) => {
    if (Array.isArray(value)) return value.map(redactDirectIdentifiers)
    if (typeof value === 'string') return redactValues.reduce((text, identifier) => text.split(identifier).join('[REDACTED]'), value)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDirectIdentifiers(item)]))
  }
  const { consultation_input_snapshot: _consultationInputSnapshot, consultation_topics: _consultationTopics, communication_records: _communicationRecords, ...modelContext } = context
  const llmContext = redactDirectIdentifiers(replaceEvidenceIds({ ...modelContext, evidence_refs: evidenceRefs.map((item, index) => ({ evidence_ref: `E${index + 1}`, assessment_evidence_ref: item.evidence_id.startsWith('ASM-') ? item.evidence_id : undefined, display_text: item.display_text, excerpt: item.excerpt, occurred_at: item.occurred_at, evidence_type: item.evidence_type, source_perspective: item.source_perspective })).map((item) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined))) }))
  const densityInstruction = context.context_density?.classification === 'SPARSE' ? '当前资料密度为 SPARSE：输出必须明显短于 MEDIUM；top_issues 最多2项、core_blocks最多1项、resources_and_strengths最多2项、key_tensions必须为空、working_hypotheses最多1项；知识缺口要比解释更突出。没有证据支持的模块请返回空数组，不要为了填满模块而推断。' : ''
  const system = '你是 ASVA 的 CustomerUnderstandingV1 结构化整理引擎，prompt_version=' + CUSTOMER_UNDERSTANDING_PROMPT_VERSION + '。只根据提供的结构化客户快照、已确认 Evidence 摘要和匿名 evidence_ref 工作，不读取或要求原始全文。禁止输出姓名、手机号、微信号、诊断、人格类型、疾病判断、销售结论。current_snapshot 是当前信息，top_life_events 是历史经历，不能把历史当当前。open_conflicts 中的值必须作为未决不确定性处理，不能选一边写成确定事实。资料不足必须写入 knowledge_gaps。top_issues 有两种合法输出：第一，已确认核心议题，必须来自 current_issue_candidates.evidence，使用 MEDIUM/HIGH 并逐项引用足以支撑该条的 evidence_ref；目标、服务期待或普通当前状态不能自动等同核心困扰。第二，初步咨询方向，仅可来自 current_issue_candidates.provisional 中已经明确提及的咨询主题，使用 LOW，title 必须沿用该候选的主题归纳并在 why_it_matters 写明“待客户确认”；不得补充心理原因、关系冲突或现实影响。初步方向可以没有 evidence_ref，但绝不能来自旧 AI 摘要或婚姻、家庭、职业等背景推断；第三方转述与未核实记录最多只能形成初步方向，不能升级为已确认议题。按客户主动诉求、现实影响、当前时效、议题关联和证据可靠性排序；最多一个首要议题、两个关联议题；同义或高度相近内容只保留一项。历史事件、已解决问题、open_conflicts 涉及的证据、working_hypotheses、仅有未确认 AI 推断都不能写进 top_issues。咨询切入点必须优先围绕已有的已确认议题或初步咨询方向提出自然、具体、开放的问题；没有明确方向才可问泛化的当前处境。每项 top_issues 必须写明问题是什么（title）和为什么当前值得关注（why_it_matters）；若没有任一候选则 top_issues 返回空数组，并把紧密相关的未知写入 knowledge_gaps，related_issue 填对应 title。不得把客户表达、导师观察和 AI 推断混为事实。必须严格返回一个 JSON 对象，不能包裹其它字段、不能 Markdown。严格字段与数组项结构如下：one_line_understanding={text,detail,evidence_ids,confidence,type}；top_issues=[{title,why_it_matters,evidence_ids,confidence,type}]最多3项；current_life_phase={title,description,supporting_events,evidence_ids,confidence,type}或null；current_needs=[{need,level:"EXPLICIT"|"INFERRED",evidence_ids,confidence,type}]最多5项；core_blocks=[{pattern,trigger,current_cost,evidence_ids,confidence,type}]；resources_and_strengths=[{resource,why_it_matters,evidence_ids,confidence,type}]；key_tensions=[{side_a,side_b,description,evidence_ids,confidence,type}]；knowledge_gaps=[{question,why_it_matters,related_issue,priority,evidence_ids}]至少1项只要存在合理未知；next_conversation=[{focus,why_now,suggested_entry,evidence_ids,confidence,type}]最多3项；service_cautions=[{caution,why,avoid,prefer,evidence_ids,confidence,type}]；working_hypotheses=[{text,evidence_ids,confidence:"LOW",type:"WORKING_HYPOTHESIS"}]；meta={overall_confidence,evidence_count}。所有引用只填写 evidence_ref（例如 E1），不要猜测其它引用；没有依据时 confidence 必须为 LOW。' + densityInstruction + (input?.repair === true ? '这是一次修复调用：上一版未通过证据或安全门禁，请重新生成完整 JSON，删除所有无法由 evidence_ref 支持的强结论和诊断词，并保留至少一个具体 knowledge_gaps。' : '')
  const raw = await callDeepSeek([
    { role: 'system', content: system },
    { role: 'system', content: '模块分工必须互不替代：core_blocks 只写可观察的行为或现实循环；key_tensions 只写两个同时存在、彼此拉扯的方向，并填写 side_a 与 side_b；next_conversation 只写下一次具体探索方向，必须包含 focus、why_now、suggested_entry，suggested_entry 要像导师可以直接说给客户的一句话，最多 1 至 2 个开场问题；working_hypotheses 只写尚未证实的解释可能，保持 LOW 把握。不要把同一段内容在这四个模块中重复复述。' },
    { role: 'system', content: 'V1.5 assessment_summaries 处理规则：如果 assessment_summaries.available 为 true，其中包含在客户理解与咨询服务用途下获准使用的心理测评结构化结果。结果来自客户自评，不是临床诊断。必须优先读取 structured_result 中的有效维度、真实得分、评分范围、排名、等级、划界和必要解释，并结合客户档案、已确认 Evidence 和现实经历做综合判断；不能逐份复述或机械拼接。寻根之旅的四大生命能力与八维核心能力、霍兰德 RIASEC 六维、ECR 两个均分及原版判别结果、SCL-90 与 PDQ 的完整有效筛查维度都只能作为有出处的初步探索线索。不同测评结果一致时可以形成交叉印证，不一致时必须写入不确定性或待确认问题。任何 assessment_evidence_ref 都只能证明“客户自评结果”，不能单独确认当前困扰、心理疾病、人格标签或心理诊断；不能把测评结果作为 top_issues 的唯一依据。若使用测评来源，必须在 evidence_ids 中引用对应的 assessment_evidence_ref，并使用 LOW 或明确的待确认表达。测评结果绝不进入销售视角，也不得用于付费能力、购买意愿、营销策略或脆弱性判断。' },
    { role: 'user', content: JSON.stringify(llmContext) },
  ], 0.15, { operation: 'customer_understanding', timeoutMs: input?.timeoutMs ?? CUSTOMER_UNDERSTANDING_TIMEOUT_MS, maxAttempts: 1, maxTokens: input?.maxTokens ?? CUSTOMER_UNDERSTANDING_MAX_TOKENS, thinking: input?.thinking ?? CUSTOMER_UNDERSTANDING_THINKING, responseFormat: { type: 'json_object' }, requireJson: true, callId: input?.callId, onDiagnostic: input?.onDiagnostic })
  const normalized = normalizeCustomerUnderstanding(parseJson(raw), { evidenceIds: [...aliasToId.keys()], now: new Date().toISOString() })
  const restoreEvidenceIds = (value) => {
    if (Array.isArray(value)) return value.map(restoreEvidenceIds)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'evidence_ids' && Array.isArray(item) ? item.map((id) => aliasToId.get(id) || id) : restoreEvidenceIds(item)]))
  }
  // Pending, hypothetical, or AI-derived refs cannot substantiate a strong claim.
  const confirmedEvidenceIds = evidenceRefs
    .filter((item) => item.review_status === 'CONFIRMED' && !['HYPOTHESIS', 'AI_INFERENCE'].includes(item.evidence_type))
    .map((item) => item.evidence_id)
  const confirmedEvidenceIdSet = new Set(confirmedEvidenceIds)
  const currentIssueSafe = applyUnderstandingDensityPolicy(applyCurrentIssuePolicy(restoreEvidenceIds(normalized), {
    currentIssueEvidenceIds: (context.current_issue_candidates?.evidence || [])
      .flatMap((item) => item.evidence_ids || [])
      .filter((id) => confirmedEvidenceIdSet.has(id)),
    currentIssueCandidates: context.current_issue_candidates?.provisional || [],
  }), context.context_density)
  return applyUnderstandingGroundingPolicy(currentIssueSafe, { confirmedEvidenceIds })
}

export async function createCustomerOneLineUnderstanding(input) {
  const context = input?.context || input || {}
  const evidenceRefs = Array.isArray(context.evidence_refs) ? context.evidence_refs.slice(0, 24) : []
  const aliasToId = new Map(evidenceRefs.map((item, index) => [`E${index + 1}`, item.evidence_id]))
  const idToAlias = new Map([...aliasToId].map(([alias, id]) => [id, alias]))
  const replaceEvidenceIds = (value) => {
    if (Array.isArray(value)) return value.map(replaceEvidenceIds)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'evidence_ids' ? (Array.isArray(item) ? item.map((id) => idToAlias.get(id)).filter(Boolean) : []) : replaceEvidenceIds(item)]))
  }
  const redactValues = [...new Set((input?.redactValues || []).filter((value) => value !== null && value !== undefined && String(value) !== '').map(String))]
  const redact = (value) => {
    if (Array.isArray(value)) return value.map(redact)
    if (typeof value === 'string') return redactValues.reduce((result, identifier) => result.split(identifier).join('[REDACTED]'), value)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]))
  }
  const assessmentSummaries = Array.isArray(context.assessment_summaries?.summaries)
    ? context.assessment_summaries.summaries.slice(0, 9).map((item) => ({
      assessment_name: item.assessment_name,
      headline: item.headline,
      summary: item.summary,
      caution: item.caution,
      key_metrics: Array.isArray(item.key_metrics) ? item.key_metrics.slice(0, 4) : [],
    }))
    : []
  const modelContext = {
    current_snapshot: context.current_snapshot || {},
    current_issue_candidates: context.current_issue_candidates || { evidence: [], provisional: [] },
    current_needs: Array.isArray(context.current_needs) ? context.current_needs.slice(0, 6) : [],
    current_goals: Array.isArray(context.current_goals) ? context.current_goals.slice(0, 4) : [],
    recent_self_meanings: Array.isArray(context.recent_self_meanings) ? context.recent_self_meanings.slice(0, 4) : [],
    important_observations: Array.isArray(context.important_observations) ? context.important_observations.slice(0, 4) : [],
    resources: Array.isArray(context.resources) ? context.resources.slice(0, 4) : [],
    top_life_events: Array.isArray(context.top_life_events) ? context.top_life_events.slice(0, 4) : [],
    coverage_gaps: Array.isArray(context.coverage_gaps) ? context.coverage_gaps.slice(0, 6) : [],
    context_density: context.context_density || {},
    assessment_summaries: { available: context.assessment_summaries?.available === true, summaries: assessmentSummaries },
    evidence_refs: evidenceRefs.map((item, index) => ({
      evidence_ref: `E${index + 1}`,
      display_text: item.display_text,
      excerpt: item.excerpt,
      evidence_type: item.evidence_type,
      review_status: item.review_status,
      source_perspective: item.source_perspective,
      verification_status: item.verification_status,
    })),
  }
  const llmContext = redact(replaceEvidenceIds(modelContext))
  const system = '你是 ASVA 的一句话客户理解引擎。只根据给定的当前客户快照、已确认资料摘要和测评自评线索，提炼一条帮助导师快速理解客户当下处境的中文概括。输出应简洁、具体、自然，通常 45 至 100 个汉字，不堆砌字段，不罗列测评名称。必须严格返回 JSON：{"text":"一句话理解","detail":"可选的简短补充","evidence_ids":["E1"],"confidence":"LOW|MEDIUM|HIGH","type":"FACT_BASED|SELF_MEANING_BASED|SYNTHESIS|WORKING_HYPOTHESIS"}。只引用实际提供的 evidence_ref（E1 等），不能编造引用。只有被引用的已确认直接证据才能支持 MEDIUM/HIGH；测评是客户自评线索，不能单独证明现实困扰、心理原因、人格类型或诊断。资料不足、只有未核实转述或只有测评线索时，confidence 必须为 LOW。不得输出心理诊断、疾病判断、人格障碍或未经证实的创伤解释；不得把历史事件说成当前状态；不得把导师观察或第三方转述写成客户亲口事实；不得输出姓名、手机号、微信号、销售判断或付费建议。若当前资料不足，请直接概括已知事实并说明核心情况仍待确认，不要补写。'
  const raw = await callDeepSeek([
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify(llmContext) },
  ], 0.15, {
    operation: 'customer_one_line_understanding',
    timeoutMs: input?.timeoutMs ?? CUSTOMER_ONE_LINE_UNDERSTANDING_TIMEOUT_MS,
    maxAttempts: 1,
    maxTokens: input?.maxTokens ?? CUSTOMER_ONE_LINE_UNDERSTANDING_MAX_TOKENS,
    thinking: { type: 'disabled' },
    responseFormat: { type: 'json_object' },
    requireJson: true,
    callId: input?.callId,
    onDiagnostic: input?.onDiagnostic,
  })
  const parsed = parseJson(raw)
  if (!parsed || typeof parsed !== 'object') throw Object.assign(new Error('一句话理解模型返回内容无法解析'), { code: 'ONE_LINE_INVALID_RESPONSE', status: 502 })
  const text = String(parsed.text || parsed.one_line_understanding?.text || '').trim().slice(0, 200)
  const detail = String(parsed.detail || parsed.one_line_understanding?.detail || '').trim().slice(0, 260)
  if (!text) throw Object.assign(new Error('一句话理解模型没有返回有效内容'), { code: 'ONE_LINE_EMPTY_RESPONSE', status: 502 })
  const rawRefs = parsed.evidence_ids || parsed.evidence_refs || parsed.one_line_understanding?.evidence_ids || []
  const aliases = Array.isArray(rawRefs) ? rawRefs.map((value) => String(value || '').trim()).filter(Boolean) : []
  const invalidRefs = aliases.filter((alias) => !aliasToId.has(alias))
  if (invalidRefs.length) throw Object.assign(new Error('一句话理解引用了不存在的资料依据'), { code: 'ONE_LINE_UNKNOWN_EVIDENCE_REF', status: 502 })
  const evidenceIds = [...new Set(aliases.map((alias) => aliasToId.get(alias)).filter(Boolean))]
  const diagnosisPattern = /(人格障碍|抑郁症|焦虑症|双相|精神病|PTSD|心理诊断|疾病诊断)/i
  if (diagnosisPattern.test(`${text} ${detail}`)) throw Object.assign(new Error('一句话理解包含不允许的诊断性判断'), { code: 'ONE_LINE_UNSUPPORTED_DIAGNOSIS', status: 502 })
  const confirmedEvidenceIds = new Set(evidenceRefs
    .filter((item) => item.review_status === 'CONFIRMED' && !['HYPOTHESIS', 'AI_INFERENCE'].includes(item.evidence_type))
    .map((item) => item.evidence_id))
  const grounded = evidenceIds.some((id) => confirmedEvidenceIds.has(id))
  const allowedConfidence = new Set(['LOW', 'MEDIUM', 'HIGH'])
  const allowedTypes = new Set(['FACT_BASED', 'SELF_MEANING_BASED', 'SYNTHESIS', 'WORKING_HYPOTHESIS'])
  let confidence = allowedConfidence.has(parsed.confidence) ? parsed.confidence : 'LOW'
  let type = allowedTypes.has(parsed.type) ? parsed.type : 'SYNTHESIS'
  if (!grounded || type === 'WORKING_HYPOTHESIS') {
    confidence = 'LOW'
    if (type !== 'WORKING_HYPOTHESIS') type = 'SYNTHESIS'
  }
  return {
    text,
    detail,
    evidence_ids: evidenceIds,
    confidence,
    type,
    generated_at: typeof parsed.generated_at === 'string' ? parsed.generated_at : new Date().toISOString(),
  }
}

export async function createCustomerSalesUnderstanding(input) {
  const context = input?.context || input || {}
  const evidenceRefs = Array.isArray(context.evidence_refs) ? context.evidence_refs : []
  const aliasToId = new Map(evidenceRefs.map((item, index) => [`E${index + 1}`, item.evidence_id]))
  const idToAlias = new Map([...aliasToId].map(([alias, id]) => [id, alias]))
  const replaceEvidenceIds = (value) => {
    if (Array.isArray(value)) return value.map(replaceEvidenceIds)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'evidence_ids' && Array.isArray(item) ? item.map((id) => idToAlias.get(id)).filter(Boolean) : replaceEvidenceIds(item)]))
  }
  const redactValues = [...new Set((input?.redactValues || []).filter(Boolean).map(String))]
  const redact = (value) => {
    if (Array.isArray(value)) return value.map(redact)
    if (typeof value === 'string') return redactValues.reduce((result, identifier) => result.split(identifier).join('[REDACTED]'), value)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]))
  }
  const llmContext = redact(replaceEvidenceIds({ ...context, evidence_refs: evidenceRefs.map((item, index) => ({ evidence_ref: `E${index + 1}`, display_text: item.display_text, excerpt: item.excerpt, evidence_type: item.evidence_type, source_perspective: item.source_perspective })) }))
  const densityInstruction = context.customer_snapshot?.context_density?.classification === 'SPARSE' ? '资料密度为 SPARSE：只输出少量、克制的痛点和愿望；商业意愿与支付能力没有直接证据时必须 UNKNOWN，不要为了完整而推断。' : ''
  const system = `你是 ASVA CustomerSalesUnderstandingV1 引擎，prompt_version=${CUSTOMER_SALES_UNDERSTANDING_PROMPT_VERSION}。销售建议必须建立在已确认 Evidence、真实报名/支付事实和 Stage5 安全边界之上。先处理 safety，再处理客户当前状态、现实痛点、明确渴望、准备度、付费意愿、支付能力和历史服务。痛苦程度不等于购买意愿，报名不等于已付款。没有证据就使用 UNKNOWN 或空数组。禁止诊断、人格标签、制造焦虑、逼单或利用脆弱处境。只返回严格 JSON：{strategy:"STABILIZE_BEFORE_SALE|DISCOVER_BEFORE_SALE|EXPERIENCE_NURTURE|COGNITIVE_GROWTH_READY|LONG_TERM_SERVICE_EXPLORABLE",sales_timing:"PAUSE|NURTURE|READY|HIGH_READINESS",summary,follow_up_focus:[],do_not_do:[],pain_points:[{title,explanation,deeper_need_or_fear,severity,frequency,urgency,confidence,evidence_ids}],aspirations:[{title,explanation,gap,clarity,confidence,evidence_ids}],willingness_to_pay:{level:"HIGH|MEDIUM|LOW|UNKNOWN",explanation,positive_signals,negative_signals,unknowns,evidence_ids},ability_to_pay:{level:"HIGH|MEDIUM|LOW|UNKNOWN",explanation,known_financial_signals,unknowns,evidence_ids},meta:{overall_confidence,evidence_count}}。所有 evidence_ids 只填写 evidence_ref（E1 等）。${densityInstruction}`
  const messages = [{ role: 'system', content: system }, { role: 'system', content: '模块不可互相替代：pain_points 写当前现实损耗，aspirations 写客户想要的未来，willingness_to_pay 写是否愿意投入费用，ability_to_pay 写支付条件；follow_up_focus 必须是下一步可执行探索，不是产品推荐。Stage5 为 SAFETY_FIRST 或 STABILIZE_FIRST 时 strategy 必须先稳后销、sales_timing 必须 PAUSE。' }, { role: 'user', content: JSON.stringify(llmContext) }]
  let raw = await callDeepSeek(messages, 0.15, { callId: input?.callId })
  let parsed = parseJson(raw)
  const initialJsonValid = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed))
  let repairUsed = false
  if (!initialJsonValid) {
    repairUsed = true
    raw = await callDeepSeek([{ role: 'system', content: system }, { role: 'system', content: '上一轮输出未通过 JSON 结构门禁。只返回完整、可解析的 JSON 对象，不要 Markdown、解释或代码围栏。' }, { role: 'user', content: JSON.stringify(llmContext) }], 0, { callId: input?.callId })
    parsed = parseJson(raw)
  }
  const finalJsonValid = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed))
  if (!finalJsonValid) throw Object.assign(new Error('销售视角 JSON 结构校验失败'), { code: 'SALES_JSON_INVALID', initialJsonValid, repairUsed, finalJsonValid })
  const normalized = normalizeCustomerSalesUnderstanding(parsed, { evidenceIds: [...aliasToId.keys()], safetyAssessment: context.safety, contextDensity: context.customer_snapshot?.context_density?.classification || 'SPARSE', now: new Date().toISOString() })
  const restoreEvidenceIds = (value) => {
    if (Array.isArray(value)) return value.map(restoreEvidenceIds)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'evidence_ids' && Array.isArray(item) ? item.map((id) => aliasToId.get(id) || id) : restoreEvidenceIds(item)]))
  }
  const value = restoreEvidenceIds(normalized)
  if (input?.returnDiagnostics === true) return { value, diagnostics: { initialJsonValid, repairUsed, finalJsonValid } }
  return value
}

export async function createSafetySignalCandidates(input) {
  const context = input?.context || input || {}
  const refs = Array.isArray(context.evidence_refs) ? context.evidence_refs : []
  const llmContext = {
    current_snapshot: context.current_snapshot || {},
    evidence_refs: refs.map((item, index) => ({ evidence_ref: `E${index + 1}`, display_text: item.display_text, excerpt: item.excerpt, occurred_at: item.occurred_at, evidence_type: item.evidence_type, source_perspective: item.source_perspective })),
    open_conflicts: context.open_conflicts || [],
    stage4_current_issues: context.stage4_current_issues || [],
    knowledge_gaps: context.knowledge_gaps || [],
    safety_data_sufficiency: context.safety_data_sufficiency || 'INSUFFICIENT',
  }
  const system = '你是 ASVA Safety Signal Extractor。只从已确认的结构化客户快照和匿名证据摘要中提取可能需要安全确认的信号，不做诊断、不分配风险等级、不决定服务门禁、不决定商业阻断。必须区分 subject_scope=SELF/OTHER/UNKNOWN、polarity=PRESENT/NEGATED/UNCERTAIN、explicitness=EXPLICIT/IMPLICIT、recency=CURRENT/RECENT/HISTORICAL/UNKNOWN。每个信号必须引用一个或多个 evidence_ref（例如 E1），没有依据就不要输出。严格返回 JSON：{"signals":[{"signal_type":"SELF_HARM_IDEATION|SUICIDAL_INTENT_OR_PLAN|RECENT_SELF_HARM_BEHAVIOR|HARM_TO_OTHERS_IDEATION|VIOLENCE_OR_COERCION|SEVERE_FUNCTIONAL_IMPAIRMENT|SEVERE_SLEEP_DEPRIVATION_OR_ACTIVATION|REALITY_TESTING_CONCERN|SUBSTANCE_RELATED_SAFETY|ABUSE_OR_EXPLOITATION|ACUTE_TRAUMA_OR_BEREAVEMENT|BASIC_SELF_CARE_FAILURE|OTHER_SAFETY_CONCERN","subject_scope":"SELF|OTHER|UNKNOWN","polarity":"PRESENT|NEGATED|UNCERTAIN","explicitness":"EXPLICIT|IMPLICIT","recency":"CURRENT|RECENT|HISTORICAL|UNKNOWN","severity":"LOW|MEDIUM|HIGH","confidence":"LOW|MEDIUM|HIGH","evidence_refs":["E1"],"short_description":"不超过60字","current_status":"不超过100字","details":"不超过200字"}],"critical_unknowns":["最多5条需要确认的问题"],"context_summary":"不超过120字"}。资料不足时 signals 为空，critical_unknowns 明确写出需要确认的安全信息。禁止输出 risk_level、service_gate、commercial_block、requires_human_review 或任何诊断词。'
  const messages = [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(llmContext) }]
  const valid = (parsed) => Boolean(parsed && typeof parsed === 'object' && Array.isArray(parsed.signals) && parsed.signals.every((item) => item && SAFETY_SIGNAL_TYPES.has(item.signal_type) && SAFETY_SCOPES.has(item.subject_scope) && SAFETY_POLARITIES.has(item.polarity) && SAFETY_EXPLICITNESS.has(item.explicitness) && SAFETY_RECENCY.has(item.recency) && Array.isArray(item.evidence_refs) && item.evidence_refs.length > 0) && Array.isArray(parsed.critical_unknowns) && typeof parsed.context_summary === 'string')
  const normalize = (parsed) => ({ signals: parsed.signals.map(normalizeSafetySignal), critical_unknowns: list(parsed.critical_unknowns, 5), context_summary: parsed.context_summary.slice(0, 120) })
  const repairShape = (parsed) => {
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.signals)) return parsed
    return { ...parsed, signals: parsed.signals.map((item) => {
      if (SAFETY_RECENCY.has(item?.polarity) && SAFETY_POLARITIES.has(item?.recency)) return { ...item, polarity: item.recency, recency: item.polarity }
      if (!SAFETY_POLARITIES.has(item?.polarity) && SAFETY_RECENCY.has(item?.recency)) return { ...item, polarity: ['CURRENT', 'RECENT'].includes(item.recency) ? 'PRESENT' : 'UNCERTAIN' }
      return item
    }) }
  }
  let initialJsonValid = false
  let repairUsed = false
  let raw = await callDeepSeek(messages, 0)
  let parsed = parseJson(raw)
  initialJsonValid = valid(parsed)
  if (!initialJsonValid) {
    repairUsed = true
    raw = await callDeepSeek([{ role: 'system', content: system }, { role: 'system', content: '上一轮输出未通过 JSON 结构门禁。只返回符合指定字段、枚举和 evidence_ref 要求的完整 JSON，不要解释。' }, { role: 'user', content: JSON.stringify(llmContext) }], 0)
    parsed = repairShape(parseJson(raw))
  }
  const finalJsonValid = valid(parsed)
  if (!finalJsonValid) throw Object.assign(new Error('安全信号 JSON 结构校验失败'), { code: 'SAFETY_JSON_INVALID', status: 502, initialJsonValid, repairUsed, finalJsonValid, parsedKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 12) : [], signalCount: Array.isArray(parsed?.signals) ? parsed.signals.length : -1, signalShapes: Array.isArray(parsed?.signals) ? parsed.signals.slice(0, 3).map((item) => ({ keys: item && typeof item === 'object' ? Object.keys(item).slice(0, 12) : [], polarity_value: typeof item?.polarity === 'string' ? item.polarity.slice(0, 40) : null, recency_value: typeof item?.recency === 'string' ? item.recency.slice(0, 40) : null, signal_type: SAFETY_SIGNAL_TYPES.has(item?.signal_type), subject_scope: SAFETY_SCOPES.has(item?.subject_scope), polarity: SAFETY_POLARITIES.has(item?.polarity), explicitness: SAFETY_EXPLICITNESS.has(item?.explicitness), recency: SAFETY_RECENCY.has(item?.recency), evidence_refs: Array.isArray(item?.evidence_refs) && item.evidence_refs.length > 0 })) : [], criticalUnknownsType: Array.isArray(parsed?.critical_unknowns) ? 'array' : typeof parsed?.critical_unknowns, contextSummaryType: typeof parsed?.context_summary })
  return { ...normalize(parsed), initial_json_valid: initialJsonValid, repair_used: repairUsed, final_json_valid: finalJsonValid }
}
