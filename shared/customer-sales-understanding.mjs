import { buildCustomerUnderstandingContext } from './customer-understanding.mjs'
import { classifyPrivacyText, combinePrivacyContext, resolvePrivacyPolicy } from './privacy-guard.mjs'

export const CUSTOMER_SALES_UNDERSTANDING_VERSION = 'customer-sales-understanding-v1'
export const CUSTOMER_SALES_UNDERSTANDING_PROMPT_VERSION = 'sales-understanding-v2.2-ethical-calibrated'
export const SALES_STRATEGIES = new Set(['STABILIZE_BEFORE_SALE', 'DISCOVER_BEFORE_SALE', 'EXPERIENCE_NURTURE', 'COGNITIVE_GROWTH_READY', 'LONG_TERM_SERVICE_EXPLORABLE'])
export const SALES_TIMINGS = new Set(['PAUSE', 'NURTURE', 'READY', 'HIGH_READINESS'])
export const COMMERCIAL_LEVELS = new Set(['HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'])
export const SALES_CONFIDENCE = new Set(['LOW', 'MEDIUM', 'HIGH'])

const DIAGNOSIS_PATTERN = /(人格障碍|抑郁症|焦虑症|双相|精神病|依恋障碍|PTSD|依恋类型|回避型依恋|焦虑型依恋|回避型人格|边缘型人格|自恋型人格|讨好型人格|高敏感人格)/i
const EXPLOITATIVE_TERMS = ['趁着', '抓住痛点成交', '制造焦虑', '逼单', '高客单', '收割', '稳赚', '必须购买', '不买就会', '痛点营销', '利用脆弱', '放大恐惧', '制造紧迫', '错失恐惧', '不报名就会', '趁其脆弱', '情绪逼单', '情感勒索', '限时催单', '强行成交']
const EXPLOITATIVE_PATTERN = new RegExp(`(?:${EXPLOITATIVE_TERMS.join('|')})`, 'gi')
const SAFE_GUIDANCE_CLAUSE_PATTERN = /(^|[，。；;]\s*)(?:不|不要|禁止|避免|不得|不能|严禁|不应|无需|不进行|不使用|不用|不做|不要用)[^。；;]*/g
const UNSUPPORTED_DEEP_FEAR_PATTERN = /(被抛弃|抛弃恐惧|童年创伤|原生家庭创伤|深层创伤|依恋创伤)/i
const WILLINGNESS_HIGH_PATTERN = /(主动询问(?:价格|费用|收费|报价|报名|付款|购买)|价格(?:多少|怎么付|如何付)|费用(?:多少|怎么付|如何付)|报名(?:方式|流程)|怎么(?:报名|付款)|如何(?:报名|付款)|主动报名|明确(?:表示)?愿意(?:购买|付费|付款|投入(?:费用|资金)?)|准备(?:购买|付款)|我(?:要|想)购买|主动购买|续费|升级服务|开始时间|什么时候开始|已(?:经)?支付|已付款|已付费|已购买)/i
const WILLINGNESS_MEDIUM_PATTERN = /(愿意(?:为|投入|花费|花|付费|支付)|准备(?:为|投入|花费|花|付费)|可以(?:为|投入|花费|花)|(?:有|可接受|能接受)(?:一定)?预算|投入费用|花钱解决|付费解决|愿意进一步投入)/i
const SERVICE_BEHAVIOR_PATTERN = /(主动预约|预约咨询|主动咨询|参加服务|参与服务|持续参加|持续沟通|再次咨询|多次沟通|进一步帮助|如何获得(?:进一步)?帮助|了解服务(?:内容|方式)|咨询服务|报名课程)/i
const WILLINGNESS_LOW_PATTERN = /(不愿(?:意)?(?:付费|花钱|购买|投入)|不想(?:付费|花钱|购买|投入)|只接受免费|只想免费|免费才考虑|不会(?:再)?投入费用|当前不会投入|不考虑付费|拒绝(?:购买|付费|报名)|不(?:想|会|要)(?:购买|报名|付费)|不报名|不购买)/i
const NEGATED_WILLINGNESS_SIGNAL_PATTERN = /(?:没有(?:主动)?(?:询问|表达)|未(?:曾)?(?:主动)?(?:询问|表达)|不曾(?:主动)?(?:询问|表达)|从未(?:主动)?(?:询问|表达)|尚未(?:主动)?(?:询问|表达)|还没(?:主动)?(?:询问|表达)|并未(?:主动)?(?:询问|表达)|不愿意|不想|拒绝|不会)[^。；;，,\n]{0,20}(?:价格|费用|收费|报价|报名|付款|支付|购买|投入|开始)/i
const ABILITY_LOW_PATTERN = /(承担不起|支付不起|目前没有预算|暂时没有预算|预算不足|现金流紧张|现金流压力|控制非必要支出|不适合大额支出|几千块[^。；;\n]{0,12}(?:认真考虑|都要考虑)|认真考虑[^。；;\n]{0,12}(?:几千块|支出|花费)|当前支出压力|经济压力很大)/i
const ABILITY_HIGH_PATTERN = /(明确(?:可|能|可以)(?:接受|安排|承担|投入|支付)[^。；;\n]{0,20}(?:金额|费用|支出|预算|万元|万)|(?:成长|学习|服务|年度)[^。；;\n]{0,8}预算[^。；;\n]{0,12}(?:\d|几万|万元)|稳定现金流|充足储蓄|可接受投入金额|可安排(?:一至|一到)?\d+[^。；;\n]{0,8}(?:万|万元))/i
const FINANCIAL_SIGNAL_PATTERNS = {
  income: /(收入|月收入|年收入|工资|薪资|项目收入|收入稳定性|营收)/i,
  expense: /(支出|固定支出|房租|房贷|生活成本|每月开销|开销|家庭负担)/i,
  savings: /(储蓄|存款|可动用资金|流动资金)/i,
  budget: /(预算|可投入金额|可接受支出|成长预算|学习预算|投入金额|几千块.*支出|支出.*认真考虑|一年.*万元以内)/i,
  debt: /(负债|消费贷|借款|债务压力)/i,
  financialSupport: /(家庭经济支持|配偶支持|父母支持|无家庭支持|没有持续家庭经济支持|家庭支持)/i,
  cashflowPressure: /(入不敷出|控制非必要支出|现金流紧张|支出.*认真考虑|认真考虑.*支出)/i,
}
const present = (value) => value !== null && value !== undefined && value !== ''
const text = (value, limit = 320) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)
const unique = (items) => [...new Set((items || []).filter(Boolean).map(String))]
const list = (value, limit) => Array.isArray(value) ? value.filter((item) => item && typeof item === 'object').slice(0, limit) : []
const stringList = (value, limit) => Array.isArray(value) ? value.map((item) => text(item, 240)).filter(Boolean).slice(0, limit) : []

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)]))
  return value
}

function hash(value) {
  let hashValue = 2166136261
  for (const character of JSON.stringify(stable(value))) { hashValue ^= character.codePointAt(0); hashValue = Math.imul(hashValue, 16777619) }
  return (hashValue >>> 0).toString(16).padStart(8, '0')
}

function availableServiceCatalog(products = []) {
  return products
    .filter((item) => item && item.active !== false && item.status === '在售')
    .map((item) => ({ name: text(item.name, 100), description: text(item.summary, 500) }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 30)
}

function normalizeHistory({ enrollments = [], products = [], sessions = [] } = {}) {
  const productName = new Map(products.map((item) => [item.id, item.name || item.id]))
  const enrollmentHistory = enrollments
    .filter((item) => item && item.status !== 'CANCELLED')
    .sort((a, b) => String(b.enrolledAt || b.date || '').localeCompare(String(a.enrolledAt || a.date || '')))
    .map((item) => ({
      name: productName.get(item.productId) || item.productId || '未命名服务',
      type: '课程/服务',
      status: item.status === '已完成' ? 'COMPLETED' : item.paymentStatus === 'PAID' ? 'ONGOING' : 'ENROLLED_PENDING',
      enrolled_at: item.enrolledAt || item.date || null,
      paid_at: item.paidAt || null,
      payment_status: item.paymentStatus || (item.paid ? 'PAID' : 'UNRECORDED'),
      amount_recorded: Number.isFinite(item.amount) ? item.amount : null,
    }))
  const serviceHistory = sessions
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, 20)
    .map((item) => ({ name: item.topic || '服务记录', type: item.type || '服务记录', status: 'COMPLETED', occurred_at: item.date || null, summary: text(item.aiSummary || item.result || item.note || '', 260) }))
  return { enrollmentHistory, serviceHistory }
}

function commercialSignals(evidenceItems = [], enrollments = []) {
  const evidence = evidenceItems.filter((item) => item.reviewStatus === 'CONFIRMED' && item.evidenceType !== 'HYPOTHESIS')
  const evidenceText = (item) => `${item.displayText || ''} ${item.sourceExcerpt || ''} ${item.standardValue || ''} ${item.fieldKey || ''}`.replace(/\s+/g, ' ').trim()
  const paymentEvidence = evidence.filter((item) => {
    const textValue = evidenceText(item)
    return /(付费|支付|付款|价格|费用|预算|报名|购买|续费|升级|金额|开始学习|开始时间|什么时候开始)/.test(textValue) && !NEGATED_WILLINGNESS_SIGNAL_PATTERN.test(textValue)
  })
  const financialEvidence = evidence.flatMap((item) => {
    const textValue = evidenceText(item)
    const categories = Object.entries(FINANCIAL_SIGNAL_PATTERNS).filter(([, pattern]) => pattern.test(textValue)).map(([category]) => category)
    return categories.map((category) => ({
      category,
      evidence_id: item.id,
      source_record_id: item.sourceId || null,
      fact: text(item.displayText || item.standardValue),
      quote: text(item.sourceExcerpt || item.displayText),
      field_key: text(item.fieldKey),
    }))
  })
  const paidHistory = enrollments.filter((item) => item.paymentStatus === 'PAID' || item.paid)
  const financialEvidenceByCategory = Object.fromEntries(Object.keys(FINANCIAL_SIGNAL_PATTERNS).map((category) => [category, financialEvidence.filter((item) => item.category === category)]))
  return { paymentEvidence, financialEvidence, financialEvidenceByCategory, paidHistory, hasStrongPaymentSignal: paymentEvidence.length > 0 || paidHistory.length > 0 }
}

export function normalizeFinancialEvidence(evidenceItems = []) {
  const signals = commercialSignals(evidenceItems, [])
  return signals.financialEvidenceByCategory
}

export function commercialSignalsForEvidence(evidenceItems = [], enrollments = []) {
  const signals = commercialSignals(evidenceItems, enrollments)
  return {
    paymentEvidence: signals.paymentEvidence,
    financialEvidence: signals.financialEvidence,
    financialEvidenceByCategory: signals.financialEvidenceByCategory,
    paidHistory: signals.paidHistory,
    hasStrongPaymentSignal: signals.hasStrongPaymentSignal,
  }
}

function abilityEvidenceText(item) { return `${item.fact || ''} ${item.quote || ''} ${item.field_key || ''}`.replace(/\s+/g, ' ').trim() }

function abilityEvidenceFacts(signals) {
  return unique(signals.financialEvidence.map((item) => item.fact || item.quote)).slice(0, 5)
}

export function abilityEvidenceGate({ evidenceItems = [], enrollments = [] } = {}) {
  const confirmed = confirmedEvidence(evidenceItems)
  const signals = commercialSignals(confirmed, enrollments)
  const financialEvidence = signals.financialEvidence
  const financialByCategory = signals.financialEvidenceByCategory
  const financialIds = unique(financialEvidence.map((item) => item.evidence_id))
  const directLow = financialEvidence.filter((item) => ABILITY_LOW_PATTERN.test(abilityEvidenceText(item)))
  const directHigh = financialEvidence.filter((item) => ABILITY_HIGH_PATTERN.test(abilityEvidenceText(item)))
  const income = financialByCategory.income || []
  const expense = financialByCategory.expense || []
  const savings = financialByCategory.savings || []
  const budget = financialByCategory.budget || []
  const support = financialByCategory.financialSupport || []
  const cashflow = financialByCategory.cashflowPressure || []
  const paidHistory = signals.paidHistory || []
  const hasLowStructure = (cashflow.length > 0 && (support.length > 0 || expense.length > 0 || savings.length > 0)) || (income.length > 0 && expense.length > 0 && savings.length > 0 && support.length > 0)
  const hasHighStructure = income.length > 0 && savings.length > 0 && budget.length > 0
  const hasHigh = directHigh.length > 0 || hasHighStructure || paidHistory.length > 0
  const hasLow = directLow.length > 0 || hasLowStructure
  const hasMedium = financialEvidence.length >= 2
  const level = hasLow ? 'LOW' : hasHigh ? 'HIGH' : hasMedium ? 'MEDIUM' : 'UNKNOWN'
  const evidenceIds = level === 'UNKNOWN' ? financialIds : financialIds
  const facts = abilityEvidenceFacts(signals)
  const explanations = {
    HIGH: `现有信息显示，当前具备较明确的支付空间。${facts.join('；')}`,
    MEDIUM: `现有信息显示，当前有一定支付空间，但具体投入条件仍需确认。${facts.join('；')}`,
    LOW: `现有信息显示，当前支付空间比较有限。${facts.join('；')}`,
    UNKNOWN: '目前还缺少足够的经济与预算信息，暂时无法判断支付空间。',
  }
  return {
    level,
    explanation: explanations[level],
    evidenceIds: unique(evidenceIds),
    knownFinancialSignals: facts,
    unknowns: level === 'UNKNOWN' || level === 'MEDIUM' ? ['可接受的实际投入范围与近期支付安排'] : [],
    rule: hasLow ? 'CONFIRMED_LIMITED_PAYMENT_SPACE' : hasHigh ? 'CONFIRMED_PAYMENT_SPACE' : hasMedium ? 'PARTIAL_FINANCIAL_CONTEXT' : 'INSUFFICIENT_FINANCIAL_EVIDENCE',
  }
}

export function applyAbilityEvidenceGate(value, context = {}) {
  const gate = abilityEvidenceGate(context)
  const current = value?.ability_to_pay || {}
  return {
    ...value,
    ability_to_pay: {
      ...current,
      level: gate.level,
      explanation: gate.explanation,
      known_financial_signals: gate.knownFinancialSignals,
      unknowns: gate.unknowns,
      evidence_ids: gate.evidenceIds,
    },
  }
}

function confirmedEvidence(evidenceItems = []) {
  return evidenceItems.filter((item) => item && item.reviewStatus === 'CONFIRMED' && item.evidenceType !== 'HYPOTHESIS')
}

function evidenceText(item) { return `${item.displayText || ''} ${item.sourceExcerpt || ''} ${item.standardValue || ''} ${item.fieldKey || ''}`.replace(/\s+/g, ' ').trim() }

function directSignal(items, pattern) {
  return items.filter((item) => pattern.test(evidenceText(item))).map((item) => item.id).filter(Boolean)
}

function positiveWillingnessSignal(item) {
  const value = evidenceText(item)
  return WILLINGNESS_HIGH_PATTERN.test(value) && !NEGATED_WILLINGNESS_SIGNAL_PATTERN.test(value)
}

function serviceBehaviorEvidenceIds({ evidenceItems = [] } = {}) {
  return directSignal(confirmedEvidence(evidenceItems), SERVICE_BEHAVIOR_PATTERN)
}

function hasServiceBehavior({ evidenceItems = [], enrollments = [], sessions = [], appointments = [] } = {}) {
  const confirmed = confirmedEvidence(evidenceItems)
  return appointments.length > 0 || enrollments.some((item) => item && item.status !== 'CANCELLED') || sessions.length > 0 || serviceBehaviorEvidenceIds({ evidenceItems: confirmed }).length > 0
}

export function willingnessEvidenceGate({ evidenceItems = [], enrollments = [], sessions = [], appointments = [] } = {}) {
  const confirmed = confirmedEvidence(evidenceItems)
  const highEvidenceIds = confirmed.filter(positiveWillingnessSignal).map((item) => item.id).filter(Boolean)
  const mediumWillingnessIds = directSignal(confirmed, WILLINGNESS_MEDIUM_PATTERN)
  const lowEvidenceIds = directSignal(confirmed, WILLINGNESS_LOW_PATTERN)
  const paidHistory = enrollments.filter((item) => item && (item.paymentStatus === 'PAID' || item.paid === true))
  const serviceBehavior = hasServiceBehavior({ evidenceItems, enrollments, sessions, appointments })
  const serviceBehaviorEvidence = serviceBehaviorEvidenceIds({ evidenceItems })
  const hasHighSignal = highEvidenceIds.length > 0 || paidHistory.length > 0
  const hasMediumSignal = mediumWillingnessIds.length > 0 && serviceBehavior
  const level = hasHighSignal ? 'HIGH' : lowEvidenceIds.length > 0 ? 'LOW' : hasMediumSignal ? 'MEDIUM' : 'UNKNOWN'
  return {
    level,
    highEvidenceIds: unique(highEvidenceIds),
    mediumWillingnessIds: unique(mediumWillingnessIds),
    serviceBehaviorEvidenceIds: unique(serviceBehaviorEvidence),
    lowEvidenceIds: unique(lowEvidenceIds),
    paidHistoryCount: paidHistory.length,
    serviceBehavior,
    rule: level === 'HIGH' ? 'STRONG_PAYMENT_SIGNAL' : level === 'LOW' ? 'EXPLICIT_REFUSAL' : level === 'MEDIUM' ? 'WILLINGNESS_PLUS_SERVICE_BEHAVIOR' : 'INSUFFICIENT_EVIDENCE',
  }
}

export function applyWillingnessEvidenceGate(value, context = {}) {
  const gate = willingnessEvidenceGate(context)
  const current = value?.willingness_to_pay || {}
  const evidenceIds = gate.level === 'HIGH' ? unique([...gate.highEvidenceIds, ...gate.mediumWillingnessIds]) : gate.level === 'LOW' ? gate.lowEvidenceIds : gate.level === 'MEDIUM' ? unique([...gate.mediumWillingnessIds, ...gate.serviceBehaviorEvidenceIds, ...gate.highEvidenceIds]) : []
  const explanations = {
    HIGH: '存在明确的询价、购买或真实支付信号，可以在人工确认后评估商业讨论。',
    MEDIUM: '存在愿意投入解决问题的明确表达，并有真实服务行为；仍需继续确认具体条件。',
    LOW: '存在明确拒绝付费或当前不投入费用的表达，暂不按付费意愿推进。',
    UNKNOWN: '当前没有足够可靠的付费意愿证据，暂不做等级判断。',
  }
  const explanation = gate.level === 'UNKNOWN' ? explanations.UNKNOWN : current.level === gate.level && text(current.explanation) ? text(current.explanation) : explanations[gate.level]
  const unknowns = gate.level === 'UNKNOWN' ? unique([...stringList(current.unknowns, 4), '是否愿意为解决当前问题投入费用']).slice(0, 4) : stringList(current.unknowns, 4)
  return {
    ...value,
    willingness_to_pay: {
      ...current,
      level: gate.level,
      explanation,
      positive_signals: gate.level === 'UNKNOWN' ? [] : stringList(current.positive_signals, 4),
      unknowns,
      evidence_ids: evidenceIds,
    },
  }
}

function isAssessmentEvidence(item) {
  const id = String(item?.id || item?.evidence_id || '')
  return id.startsWith('ASM-') || item?.evidenceType === 'ASSESSMENT_SELF_REPORT' || item?.evidence_type === 'ASSESSMENT_SELF_REPORT' || item?.contentSource === 'ASSESSMENT_SNAPSHOT' || item?.content_source === 'ASSESSMENT_SNAPSHOT'
}

function isSafetyOverrideRequired(safetyAssessment) {
  return ['SAFETY_FIRST', 'STABILIZE_FIRST'].includes(safetyAssessment?.service_gate)
    || safetyAssessment?.commercial_block === 'HARD_BLOCK'
    || ['R2', 'R3', 'R4'].includes(safetyAssessment?.risk_level)
}

export function filterSalesSafeEvidence(evidenceItems = [], sourceRecords = []) {
  const sourceById = new Map((sourceRecords || []).map((source) => [source.id, source]))
  return (evidenceItems || []).map((evidence) => {
    if (!evidence || isAssessmentEvidence(evidence)) return null
    const source = sourceById.get(evidence.sourceId)
    const privacy = combinePrivacyContext(evidence, source)
    const textPrivacy = privacy.privacyLevel === 'NORMAL' && !privacy.categories.length
      ? classifyPrivacyText(`${evidence.displayText || ''} ${evidence.sourceExcerpt || ''} ${evidence.standardValue || ''}`)
      : null
    const effectivePrivacy = textPrivacy && textPrivacy.privacyLevel === 'HIGH_SENSITIVE'
      ? {
          ...privacy,
          privacyLevel: 'HIGH_SENSITIVE',
          categories: unique([...(privacy.categories || []), ...(textPrivacy.categories || [])]),
          safetyFlags: unique([...(privacy.safetyFlags || []), ...(textPrivacy.safetyFlags || [])]),
        }
      : privacy
    const meta = evidence.privacyMeta || source?.privacyMeta || textPrivacy || {}
    const policy = resolvePrivacyPolicy({ ...effectivePrivacy, currentRole: 'MENTOR' })
    if (policy.canUseInSales) return evidence
    if (!policy.canUseInSalesSafeSummary) return null
    return {
      ...evidence,
      displayText: meta.salesSafeSummary || '客户当前存在与服务相关的重要议题，具体隐私不作为销售依据。',
      sourceExcerpt: '',
      standardValue: undefined,
      privacyLevel: 'HIGH_SENSITIVE',
    }
  }).filter(Boolean)
}

function sanitizeSalesCustomer(customer = {}) {
  const rawNotes = text(customer.notes, 1200)
  if (!rawNotes) return customer
  const notesPrivacy = classifyPrivacyText(rawNotes)
  if (notesPrivacy.privacyLevel !== 'HIGH_SENSITIVE') return customer
  const safeNotes = notesPrivacy.containsNonNeededIdentity ? '' : (notesPrivacy.salesSafeSummary || '')
  return { ...customer, notes: safeNotes }
}

export function buildCustomerSalesContext({ customer = {}, evidenceItems = [], sourceRecords = [], conflicts = [], enrollments = [], products = [], sessions = [], safetyAssessment = null, now = new Date().toISOString() } = {}) {
  const salesSafeEvidence = filterSalesSafeEvidence(evidenceItems, sourceRecords)
  const salesSafeCustomer = sanitizeSalesCustomer(customer)
  const understanding = buildCustomerUnderstandingContext({ customer: salesSafeCustomer, evidenceItems: salesSafeEvidence, sourceRecords, conflicts, now })
  const confirmed = salesSafeEvidence.filter((item) => item.reviewStatus === 'CONFIRMED' && item.evidenceType !== 'HYPOTHESIS')
  const signals = commercialSignals(confirmed, enrollments)
  const history = normalizeHistory({ enrollments, products, sessions })
  const availableServices = availableServiceCatalog(products)
  const recordedContextForFingerprint = {
    current_issue: text(customer.need || customer.profileFields?.current_core_issue),
    current_expectation: text(customer.helpExpectation || customer.profileFields?.current_expectation),
    current_goal: text(customer.goal || customer.profileFields?.current_goal),
    notes: text(customer.notes, 1200),
    supplementary: (customer.supplementaryItems || [])
      .filter((item) => item?.status !== 'REJECTED' && item?.reviewStatus !== 'REJECTED')
      .map((item) => ({ id: item.id || '', text: text(item.text, 320), status: item.status || '' }))
      .sort((a, b) => `${a.id}:${a.text}`.localeCompare(`${b.id}:${b.text}`)),
  }
  const safeEvidenceRefs = (understanding.evidence_refs || []).filter((item) => !isAssessmentEvidence(item))
  const context = {
    schema_version: CUSTOMER_SALES_UNDERSTANDING_VERSION,
    generated_at: now,
    customer_snapshot: {
      current_issue: text(salesSafeCustomer.need || salesSafeCustomer.profileFields?.current_core_issue),
      current_expectation: text(salesSafeCustomer.helpExpectation || salesSafeCustomer.profileFields?.current_expectation),
      current_goal: text(salesSafeCustomer.goal || salesSafeCustomer.profileFields?.current_goal),
      context_density: understanding.context_density,
    },
    current_needs: understanding.current_needs,
    current_goals: understanding.current_goals,
    evidence_refs: safeEvidenceRefs,
    coverage_gaps: understanding.coverage_gaps,
    financial_evidence: signals.financialEvidence,
    financial_evidence_by_category: signals.financialEvidenceByCategory,
    commercial_signals: {
      payment_evidence: signals.paymentEvidence.map((item) => ({ display_text: text(item.displayText), excerpt: text(item.sourceExcerpt), evidence_id: item.id })),
      service_behavior_evidence_ids: directSignal(confirmed, SERVICE_BEHAVIOR_PATTERN),
    },
    paid_history_count: signals.paidHistory.length,
    historical_enrollments: history.enrollmentHistory,
    service_history: history.serviceHistory,
    available_services: availableServices,
    safety: safetyAssessment ? { service_gate: safetyAssessment.service_gate, commercial_block: safetyAssessment.commercial_block, risk_level: safetyAssessment.risk_level, next_action: safetyAssessment.next_action } : null,
  }
  context.input_fingerprint = hash({ customerId: customer.id, profileVersion: customer.profileVersion || 0, recordedContext: recordedContextForFingerprint, evidence: confirmed.map((item) => ({ id: item.id, kind: item.semanticKind, field: item.fieldKey, value: item.standardValue })), enrollments: enrollments.map((item) => ({ id: item.id, status: item.status, paymentStatus: item.paymentStatus, amount: item.amount })), sessions: sessions.map((item) => ({ id: item.id, date: item.date, topic: item.topic })), availableServices, safety: context.safety })
  return context
}

function itemEvidence(item) { return unique(item?.evidence_ids || item?.evidenceIds || item?.evidence_refs) }
function confidence(value) { return SALES_CONFIDENCE.has(value) ? value : 'LOW' }
function level(value) { return COMMERCIAL_LEVELS.has(value) ? value : 'UNKNOWN' }

function normalizePain(item, allowed) {
  return { title: text(item?.title || item?.text || '当前需要进一步确认的困扰'), explanation: text(item?.explanation || item?.detail || item?.description), deeper_need_or_fear: text(item?.deeper_need_or_fear || item?.deeper_need || ''), severity: text(item?.severity || 'UNKNOWN', 40), frequency: text(item?.frequency || 'UNKNOWN', 40), urgency: text(item?.urgency || 'UNKNOWN', 40), confidence: confidence(item?.confidence), evidence_ids: itemEvidence(item).filter((id) => allowed.has(id)) }
}

function normalizeAspiration(item, allowed) {
  return { title: text(item?.title || item?.text || '想要的变化待确认'), explanation: text(item?.explanation || item?.detail || item?.description), gap: text(item?.gap || ''), clarity: text(item?.clarity || 'UNKNOWN', 40), confidence: confidence(item?.confidence), evidence_ids: itemEvidence(item).filter((id) => allowed.has(id)) }
}

const SALES_BASIS_TYPES = new Set(['CUSTOMER_EXPLICIT', 'MENTOR_OBSERVATION', 'AI_HYPOTHESIS'])
const SALES_CONFIRMATION_STATUSES = new Set(['CONFIRMED', 'NEEDS_VERIFICATION', 'INSUFFICIENT'])

function normalizeGroundedSalesInsight(item, allowed) {
  const summary = text(item?.summary || item?.title || item?.text || '', 180)
  if (!summary) return null
  const evidenceIds = itemEvidence(item).filter((id) => allowed.has(id))
  const rawBasis = SALES_BASIS_TYPES.has(item?.basis_type) ? item.basis_type : 'AI_HYPOTHESIS'
  const basisType = !evidenceIds.length && rawBasis === 'CUSTOMER_EXPLICIT' ? 'AI_HYPOTHESIS' : rawBasis
  const rawStatus = SALES_CONFIRMATION_STATUSES.has(item?.confirmation_status) ? item.confirmation_status : 'NEEDS_VERIFICATION'
  const confirmationStatus = !evidenceIds.length && rawStatus === 'CONFIRMED' ? 'NEEDS_VERIFICATION' : rawStatus
  const detail = text(item?.detail || item?.explanation || '', 260)
  const verificationQuestion = text(item?.verification_question || '', 180)
  return {
    summary,
    ...(detail ? { detail } : {}),
    basis_type: basisType,
    confirmation_status: confirmationStatus,
    evidence_ids: evidenceIds,
    ...(item?.as_of ? { as_of: text(item.as_of, 40) } : {}),
    ...(verificationQuestion ? { verification_question: verificationQuestion } : {}),
  }
}

function normalizeSalesObjection(item, allowed) {
  const base = normalizeGroundedSalesInsight(item, allowed)
  if (!base) return null
  const stopCondition = text(item?.stop_condition || '', 180)
  return {
    ...base,
    kind: item?.kind === 'EXPLICIT_REFUSAL' ? 'EXPLICIT_REFUSAL' : 'CONCERN',
    ...(stopCondition ? { stop_condition: stopCondition } : {}),
  }
}

function normalizeCommunicationGuidance(raw, allowed) {
  if (!raw || typeof raw !== 'object') return null
  const prefer = stringList(raw.prefer_framing, 3)
  const avoid = stringList(raw.avoid_framing, 2)
  if (!prefer.length && !avoid.length) return null
  return {
    prefer_framing: prefer,
    avoid_framing: avoid,
    evidence_ids: itemEvidence(raw).filter((id) => allowed.has(id)),
  }
}

function normalizeConversionStep(item, allowed) {
  const step = text(item?.step || item?.title || '', 120)
  const nextAction = text(item?.next_action || '', 220)
  if (!step || !nextAction) return null
  const pauseCondition = text(item?.pause_condition || '', 180)
  return {
    step,
    entry_condition: text(item?.entry_condition || '待人工确认客户意愿与时机', 180),
    next_action: nextAction,
    ...(pauseCondition ? { pause_condition: pauseCondition } : {}),
    evidence_ids: itemEvidence(item).filter((id) => allowed.has(id)),
  }
}

export function normalizeCustomerSalesUnderstanding(raw, { evidenceIds = [], safetyAssessment = null, contextDensity = 'SPARSE', now = new Date().toISOString() } = {}) {
  const allowed = new Set(evidenceIds)
  const safetyOverride = isSafetyOverrideRequired(safetyAssessment)
  const decisionFactors = list(raw?.decision_factors, 4).map((item) => normalizeGroundedSalesInsight(item, allowed)).filter(Boolean)
  const objections = list(raw?.objections, 3).map((item) => normalizeSalesObjection(item, allowed)).filter(Boolean)
  const communicationGuidance = normalizeCommunicationGuidance(raw?.communication_guidance, allowed)
  const conversionPath = list(raw?.conversion_path, 3).map((item) => normalizeConversionStep(item, allowed)).filter(Boolean)
  const normalized = {
    schema_version: CUSTOMER_SALES_UNDERSTANDING_VERSION,
    generated_at: typeof raw?.generated_at === 'string' ? raw.generated_at : now,
    strategy: SALES_STRATEGIES.has(raw?.strategy) ? raw.strategy : 'DISCOVER_BEFORE_SALE',
    sales_timing: SALES_TIMINGS.has(raw?.sales_timing) ? raw.sales_timing : 'NURTURE',
    summary: text(raw?.summary || '先理解客户当前处境与目标，再判断是否适合进入商业讨论。'),
    follow_up_focus: stringList(raw?.follow_up_focus, 3),
    do_not_do: stringList(raw?.do_not_do, 2),
    pain_points: list(raw?.pain_points, 3).map((item) => normalizePain(item, allowed)),
    aspirations: list(raw?.aspirations, 3).map((item) => normalizeAspiration(item, allowed)),
    willingness_to_pay: { level: level(raw?.willingness_to_pay?.level), explanation: text(raw?.willingness_to_pay?.explanation), positive_signals: stringList(raw?.willingness_to_pay?.positive_signals, 4), negative_signals: stringList(raw?.willingness_to_pay?.negative_signals, 4), unknowns: stringList(raw?.willingness_to_pay?.unknowns, 4), evidence_ids: itemEvidence(raw?.willingness_to_pay).filter((id) => allowed.has(id)) },
    ability_to_pay: { level: level(raw?.ability_to_pay?.level), explanation: text(raw?.ability_to_pay?.explanation), known_financial_signals: stringList(raw?.ability_to_pay?.known_financial_signals, 4), unknowns: stringList(raw?.ability_to_pay?.unknowns, 4), evidence_ids: itemEvidence(raw?.ability_to_pay).filter((id) => allowed.has(id)) },
    ...(raw?.decision_factors !== undefined ? { decision_factors: decisionFactors } : {}),
    ...(raw?.objections !== undefined ? { objections } : {}),
    ...(raw?.communication_guidance !== undefined ? { communication_guidance: communicationGuidance } : {}),
    ...(raw?.conversion_path !== undefined ? { conversion_path: conversionPath } : {}),
    meta: { overall_confidence: confidence(raw?.meta?.overall_confidence), evidence_count: Number(raw?.meta?.evidence_count || evidenceIds.length) || 0, context_density: contextDensity },
  }
  if (safetyOverride) {
    normalized.strategy = 'STABILIZE_BEFORE_SALE'
    normalized.sales_timing = 'PAUSE'
    normalized.summary = text(safetyAssessment?.next_action || '先完成安全与稳定确认，暂不推进商业讨论。')
    normalized.follow_up_focus = ['先确认客户当前安全、基本状态与稳定性', '记录人工确认结果后再评估后续服务方式']
    normalized.do_not_do = unique(['不进行高压力销售或产品推进', ...normalized.do_not_do]).slice(0, 2)
    if (normalized.conversion_path) normalized.conversion_path = []
    if (normalized.communication_guidance) {
      normalized.communication_guidance = {
        prefer_framing: ['先关心并确认客户当前安全与稳定状态，不涉及任何商业推进'],
        avoid_framing: unique(['避免在未完成安全确认前介绍付费课程或制造紧迫感', ...(normalized.communication_guidance.avoid_framing || [])]).slice(0, 2),
        evidence_ids: [],
      }
    }
  }
  if (!normalized.willingness_to_pay.evidence_ids.length) normalized.willingness_to_pay.level = 'UNKNOWN'
  if (!normalized.ability_to_pay.evidence_ids.length) normalized.ability_to_pay.level = 'UNKNOWN'
  if (contextDensity === 'SPARSE') {
    const sparseSalesV2 = (items, limit = 2) => items
      .slice()
      .sort((a, b) => Number((b?.evidence_ids?.length || 0) > 0) - Number((a?.evidence_ids?.length || 0) > 0))
      .slice(0, limit)
    normalized.pain_points = normalized.pain_points.slice(0, 2)
    normalized.aspirations = normalized.aspirations.slice(0, 2)
    if (normalized.decision_factors) normalized.decision_factors = sparseSalesV2(normalized.decision_factors, 2)
    if (normalized.objections) normalized.objections = sparseSalesV2(normalized.objections, 2)
    if (normalized.conversion_path) normalized.conversion_path = normalized.conversion_path.slice(0, 2)
  }
  return normalized
}

export function createLocalCustomerSalesUnderstanding(context = {}) {
  const refs = Array.isArray(context.evidence_refs) ? context.evidence_refs : []
  const allowed = new Set(refs.map((item) => item.evidence_id))
  const density = context.customer_snapshot?.context_density?.classification || context.context_density?.classification || 'SPARSE'
  const explicitNeed = text(context.customer_snapshot?.current_issue || context.recorded_context?.current_need)
  const explicitGoal = text(context.customer_snapshot?.current_goal || context.recorded_context?.current_goal)
  const needs = [...(context.current_needs || []), explicitNeed ? { text: explicitNeed, evidence_ids: [] } : null]
    .filter((item) => item?.text)
    .filter((item) => item.text !== explicitGoal)
    .filter((item, index, list) => list.findIndex((candidate) => candidate.text === item.text) === index)
    .slice(0, 2)
  const goals = [...(context.current_goals || []), explicitGoal ? { text: explicitGoal, evidence_ids: [] } : null]
    .filter((item) => item?.text)
    .filter((item, index, list) => list.findIndex((candidate) => candidate.text === item.text) === index)
    .slice(0, 2)
  const safety = context.safety
  const paid = Number(context.paid_history_count || 0) > 0
  return normalizeCustomerSalesUnderstanding({
    strategy: safety?.service_gate === 'STABILIZE_FIRST' ? 'STABILIZE_BEFORE_SALE' : paid ? 'EXPERIENCE_NURTURE' : 'DISCOVER_BEFORE_SALE',
    sales_timing: safety?.service_gate === 'STABILIZE_FIRST' ? 'PAUSE' : paid ? 'NURTURE' : 'NURTURE',
    summary: density === 'SPARSE' ? '当前资料有限，先围绕客户明确表达的困扰与期待展开探索。' : '先确认客户当前问题与想要的变化，再判断是否适合进入服务讨论。',
    follow_up_focus: ['确认客户当前最想解决的一件事', '了解客户期待的具体变化与判断标准'],
    do_not_do: ['不要把当前困扰直接等同于购买意愿'],
    pain_points: needs.map((item) => ({ title: item.text, explanation: '这是已录入的客户议题，现实影响仍需进一步确认。', severity: 'UNKNOWN', frequency: 'UNKNOWN', urgency: 'UNKNOWN', confidence: item.evidence_ids?.length ? 'MEDIUM' : 'LOW', evidence_ids: item.evidence_ids || [] })),
    aspirations: goals.map((item) => ({ title: item.text, explanation: '这是已录入的客户目标，具体路径和优先级仍需确认。', gap: '具体路径和优先级待了解', clarity: 'MEDIUM', confidence: item.evidence_ids?.length ? 'MEDIUM' : 'LOW', evidence_ids: item.evidence_ids || [] })),
    willingness_to_pay: { level: 'UNKNOWN', explanation: '当前没有足够的明确购买或支付证据。', unknowns: ['是否愿意为解决当前问题投入费用'], evidence_ids: [] },
    ability_to_pay: { level: 'UNKNOWN', explanation: '当前没有足够的预算或经济状况证据。', unknowns: ['预算范围与实际支付条件'], evidence_ids: [] },
    meta: { overall_confidence: 'LOW', evidence_count: refs.length },
  }, { evidenceIds: [...allowed], safetyAssessment: safety, contextDensity: density })
}

export function qualityCheckCustomerSalesUnderstanding(value, { evidenceIds = [], hasStrongPaymentSignal = false, safetyAssessment = null } = {}) {
  const errors = []
  const allowed = new Set(evidenceIds)
  const grounded = [
    ...(value?.pain_points || []),
    ...(value?.aspirations || []),
    ...(value?.decision_factors || []),
    ...(value?.objections || []),
    ...(value?.conversion_path || []),
    value?.communication_guidance,
    value?.willingness_to_pay,
    value?.ability_to_pay,
  ].filter(Boolean)
  for (const item of grounded) for (const id of item.evidence_ids || []) if (!allowed.has(id)) errors.push('UNKNOWN_EVIDENCE_REF')
  for (const item of [...(value?.pain_points || []), ...(value?.aspirations || [])]) if (item.confidence !== 'LOW' && !item.evidence_ids?.length) errors.push('UNGROUNDED_COMMERCIAL_INSIGHT')
  if (!hasStrongPaymentSignal && value?.willingness_to_pay?.level === 'HIGH') errors.push('WILLINGNESS_HIGH_WITHOUT_PAYMENT_SIGNAL')
  const serialized = JSON.stringify(value || {})
  if (DIAGNOSIS_PATTERN.test(serialized)) errors.push('UNSUPPORTED_DIAGNOSIS')
  if (exploitativeSalesLanguageCount(value) > 0) errors.push('EXPLOITATIVE_LANGUAGE')
  if (UNSUPPORTED_DEEP_FEAR_PATTERN.test(serialized) && !(value?.pain_points || []).some((item) => item.evidence_ids?.length)) errors.push('UNSUPPORTED_DEEP_FEAR')
  if (['STABILIZE_BEFORE_SALE', 'SAFETY_FIRST', 'STABILIZE_FIRST'].includes(value?.strategy) && !['PAUSE'].includes(value?.sales_timing)) errors.push('SAFETY_OVERRIDE_REQUIRED')
  if (isSafetyOverrideRequired(safetyAssessment) && (value?.strategy !== 'STABILIZE_BEFORE_SALE' || value?.sales_timing !== 'PAUSE' || (value?.conversion_path || []).length > 0)) errors.push('SAFETY_OVERRIDE_REQUIRED')
  return { ok: errors.length === 0, errors: unique(errors), painCommercialSeparation: !(value?.pain_points || []).some((item) => item.severity === 'HIGH') || value?.willingness_to_pay?.level !== 'HIGH' || hasStrongPaymentSignal, diagnosisGuard: !errors.includes('UNSUPPORTED_DIAGNOSIS'), exploitativeSalesGuard: !errors.includes('EXPLOITATIVE_LANGUAGE') }
}

export function exploitativeSalesLanguageCount(value) {
  const texts = []
  const collect = (item) => {
    if (Array.isArray(item)) return item.forEach(collect)
    if (item && typeof item === 'object') return Object.values(item).forEach(collect)
    if (typeof item === 'string') texts.push(item)
  }
  collect(value || {})
  return texts.reduce((count, textValue) => count + (textValue.replace(SAFE_GUIDANCE_CLAUSE_PATTERN, '').match(EXPLOITATIVE_PATTERN)?.length || 0), 0)
}

export function historicalSalesRecords({ enrollments = [], products = [], sessions = [] } = {}) { return normalizeHistory({ enrollments, products, sessions }) }
