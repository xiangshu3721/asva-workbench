Warning: truncated output (original token count: 101567)
Total output lines: 4734

import { config } from './config.mjs'
import { createRecord, deleteRecord, getRecord, listRecords, searchRecords, updateRecord, FeishuUnavailableError } from './feishu.mjs'
import { classifyDialogue, createCustomerIntelligence, createCustomerUnderstanding, createCustomerOneLineUnderstanding, createCustomerSalesUnderstanding, createEvidenceCandidates, createProfileDraft, createSafetySignalCandidates } from './deepseek.mjs'
import { queryAssistant } from './assistant.mjs'
import { field as mapField, fields as mapFields, read as readField } from './field-mapping.mjs'
import { parseDateFromFeishu, serializeDateForFeishu } from './date-contract.mjs'
import crypto from 'node:crypto'
import { LoginRateLimiter } from './login-rate-limit.mjs'
import { contactRequired, normalizeNickname, normalizePhone as foundationNormalizePhone, normalizeWechat, provenance, resolveCustomerIdentity, validateCustomerContactField, validateCustomerContacts } from '../shared/customer-foundation.mjs'
import { customerHistoryPolicy } from './schema-contract.mjs'
import { AuthCredentialStoreNotConfiguredError, FeishuAuthCredentialRepository, PASSWORD_POLICY_CODES, dummyPasswordHash, generateInitialPassword, hashPassword, validatePassword, verifyPassword } from './password-auth.mjs'
import { documentFileRef, extractDocument, parseDocumentFileRef } from './document-extractor.mjs'
import { CHANGE_TYPES, CONFLICT_RESOLUTIONS, CONFLICT_STATUSES, CONFLICT_TYPES, EVIDENCE_REVIEW_STATUSES, EVIDENCE_TYPES, PROPOSAL_ACTIONS, SEMANTIC_KINDS, SOURCE_STATUSES, SOURCE_TYPES, classifyEvidenceChange, conflictId, contentHash, dedupeEvidence, evidenceEquivalent, evidenceLogicalKey, normalizeEvidenceCandidate, normalizeText, proposalId, stableId, chunkText, sourcePerspectiveFromRole } from '../shared/evidence-contract.mjs'
import { isSnapshotEvidence, materializeCustomerProfile, shouldAutoConfirmEvidence, summaryInputFingerprint } from '../shared/profile-materialization.mjs'
import { buildCustomerUnderstandingContext, createLocalCustomerUnderstanding, CUSTOMER_UNDERSTANDING_PROMPT_VERSION, CUSTOMER_UNDERSTANDING_VERSION, CUSTOMER_ONE_LINE_UNDERSTANDING_PROMPT_VERSION, CUSTOMER_ONE_LINE_UNDERSTANDING_VERSION, qualityCheckCustomerUnderstanding, qualityCheckCustomerOneLineUnderstanding, understandingInputFingerprint, understandingBaseFingerprint } from '../shared/customer-understanding.mjs'
import { extractAllAssessmentSummaries, assessmentResultFingerprint, CUSTOMER_ASSESSMENT_CONSENT_PURPOSE } from '../shared/assessment-understanding.mjs'
import { ASSESSMENT_DISPLAY_PAYLOAD_VERSION } from '../shared/assessment-registry.mjs'
import { repairAssessmentPreview } from './assessment-snapshot-repair.mjs'
import { getAssessmentAdapter } from './assessment-adapters.mjs'
import { AUTO_RECOVERY_CIRCUIT_MAX_PER_DAY, AUTO_RETRY_CAP_REACHED, formatAutomaticProcessingFailure, hasReachedAutoRetryCap, isNonRetryableAutoProcessingError, isStaleProcessing, processingErrorCode, shouldAutoRecoverSource } from '../shared/processing-contract.mjs'
import { buildBasicDashboard } from './basic-dashboard.mjs'
import { boundedReadAfterWrite, READ_AFTER_WRITE_DELAYS_MS, RECENT_WRITE_WINDOW_MS } from './read-after-write.mjs'
import { buildCustomerSafetyContext, buildSafetyAssessment } from './safety.mjs'
import { SAFETY_ASSESSMENT_VERSION, SAFETY_PROMPT_VERSION, buildSafetyFailureMeta, resolveSafetyStatus } from '../shared/safety-contract.mjs'
import { applyAbilityEvidenceGate, applyWillingnessEvidenceGate, buildCustomerSalesContext, createLocalCustomerSalesUnderstanding, CUSTOMER_SALES_UNDERSTANDING_PROMPT_VERSION, CUSTOMER_SALES_UNDERSTANDING_VERSION, historicalSalesRecords, normalizeCustomerSalesUnderstanding, qualityCheckCustomerSalesUnderstanding } from '../shared/customer-sales-understanding.mjs'
import { CustomerWriteQueue } from './customer-write-queue.mjs'
import { processingErrorMessage } from '../shared/source-processing-state.mjs'
import { normalizeCanonicalFact } from '../shared/canonical-profile-facts.mjs'
import { applyServiceNecessityOverride, buildConsultationContext, buildSalesContext, classifyPrivacyText, combinePrivacyContext, privacySafeText, resolvePrivacyPolicy, SERVICE_NECESSITY_LEVELS } from '../shared/privacy-guard.mjs'
import { createDialogueAnalysisToken, finalizeDialogueConfirmation, normalizeDialogueAssessment, parseDialogueContext, serializeDialogueContext, stripDialogueContext, verifyDialogueConfirmation } from '../shared/dialogue-gate.mjs'
import { AiBudgetGuardError, createAiBudgetGuard, operationIdForOneLineUnderstanding, operationIdForSalesUnderstanding, operationIdForSource, operationIdForUnderstanding } from './ai-budget-guard.mjs'
import { createCustomerIdentityGuard } from './customer-identity-guard.mjs'
import { getCurrentCallId, consumeCallUsage, resetLastDeepSeekUsage, getLastDeepSeekUsage } from './deepseek.mjs'

const statusMap = { 待分配: 'WAIT_ASSIGN', 已分配: 'WAIT_FOLLOW_UP', 已联系: 'WAIT_FOLLOW_UP', 待联系: 'WAIT_FOLLOW_UP', 待跟进: 'WAIT_FOLLOW_UP', 已接待: 'WAIT_FEEDBACK', 已完成: 'COMPLETED', FOLLOWING: 'WAIT_FOLLOW_UP' }
export function readFeishuRichText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(readFeishuRichText).join('')
  if (typeof value !== 'object') return ''
  if (Object.prototype.hasOwnProperty.call(value, 'text')) return readFeishuRichText(value.text)
  if (Array.isArray(value.children)) return value.children.map(readFeishuRichText).join('')
  if (Array.isArray(value.content)) return value.content.map(readFeishuRichText).join('')
  return ''
}
const text = readFeishuRichText
const boolean = (value) => value === true || value === 'true' || value === '是'
const date = (value) => parseDateFromFeishu((Array.isArray(value) || (value && typeof value === 'object' && ('text' in value || Array.isArray(value.children) || Array.isArray(value.content)))) ? readFeishuRichText(value) : value)
const normalizePhone = foundationNormalizePhone
const validPhone = (value) => /^1\d{10}$/.test(normalizePhone(value))
const now = () => new Date().toISOString()
const stableOperationId = (value, prefix) => `${prefix}-${crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 20)}`
export const customerIdForOperation = (operationId) => stableOperationId(operationId, 'CUS')
export const partialEnrollmentFailureMessage = () => '客户已保存，但课程报名保存未完成，请重试。'
const CUSTOMER_MUTATION_STATE_LIMIT = 20
const CUSTOMER_MUTATION_STATUSES = new Set(['PROCESSING', 'PERSISTED', 'COMMITTED', 'UNKNOWN', 'FAILED'])
const AI_BUDGET_QUEUE_POLL_MS = 500
const AI_BUDGET_QUEUE_WAIT_MS = 55_000
async function reserveAiBudgetWithQueue(aiBudgetGuard, payload) {
  const waitQueued = async (queued) => {
    if (queued?.duplicate && ['RESERVED', 'ATTEMPTED', 'SUCCEEDED', 'FAILED'].includes(queued.reservation?.status)) return queued
    const deadline = Date.now() + AI_BUDGET_QUEUE_WAIT_MS
    while (Date.now() < deadline) {
      const claimed = await aiBudgetGuard.claimQueued(queued.reservation, payload)
      if (claimed?.reservation?.status === 'RESERVED') return { duplicate: false, reservation: claimed.reservation, queued: true }
      if (claimed?.duplicate) return { duplicate: true, reservation: claimed.reservation || queued.reservation, queued: true }
      await new Promise((resolve) => setTimeout(resolve, AI_BUDGET_QUEUE_POLL_MS))
    }
    return { duplicate: true, queued: true, reservation: queued.reservation, queueWaitExpired: true }
  }
  try {
    const reserved = await aiBudgetGuard.reserve(payload)
    if (!reserved?.duplicate || !['QUEUED', 'ATTEMPTED'].includes(reserved.reservation?.status)) return reserved
    if (typeof aiBudgetGuard.claimQueued !== 'function') return reserved
    if (reserved.reservation?.status === 'ATTEMPTED') {
      const recovered = await aiBudgetGuard.recoverExpired?.(reserved.reservation)
      if (!recovered?.recovered) return reserved
      return await waitQueued({ duplicate: false, reservation: recovered.reservation })
    }
    return await waitQueued(reserved)
  } catch (error) {
    if (error?.code !== 'ON_DEMAND_AI_CONCURRENCY_REACHED') throw error
    // Legacy unit-test doubles from the pre-queue contract do not expose the
    // durable RPC methods. Keep those tests compatible without weakening the
    // production guard, which always has enqueue/claim methods.
    if (typeof aiBudgetGuard.enqueue !== 'function' || typeof aiBudgetGuard.claimQueued !== 'function') {
      for (const delayMs of [250, 500, 1000, 2000]) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
        try { return await aiBudgetGuard.reserve(payload) } catch (retryError) {
          if (retryError?.code !== 'ON_DEMAND_AI_CONCURRENCY_REACHED') throw retryError
        }
      }
      throw error
    }
    return await waitQueued(await aiBudgetGuard.enqueue(payload))
  }
}
// CloudBase allows 60s. End the synchronous refresh at 45s so the browser's
// 50s request budget can receive a clear result instead of a platform timeout.
export const CUSTOMER_UNDERSTANDING_REFRESH_BUDGET_MS = 45_000
export const CUSTOMER_UNDERSTANDING_FINAL_WRITE_RESERVE_MS = 8_000
async function withinUnderstandingRefreshBudget(task, deadline, code) {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) throw Object.assign(new Error('咨询理解整理已超过本次等待预算。'), { code, status: 504 })
  let timeout
  try {
    return await Promise.race([
      Promise.resolve().then(task),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(Object.assign(new Error('咨询理解整理已超过本次等待预算。'), { code, status: 504 })), remainingMs) }),
    ])
  } finally { clearTimeout(timeout) }
}
function activeUnderstandingProcessing(meta = {}, timestamp = Date.now()) {
  if (meta.status !== 'PROCESSING') return false
  const expiresAt = Date.parse(meta.processingExpiresAt || '')
  if (Number.isFinite(expiresAt)) return timestamp < expiresAt
  const updatedAt = Date.parse(meta.updatedAt || '')
  // Legacy records have no explicit lease. Their only valid writer was still
  // bounded by the CloudBase 60s request ceiling, so do not retain a stale
  // PROCESSING marker for the historical five-minute window.
  return Number.isFinite(updatedAt) && timestamp - updatedAt < 60_000
}
function unknownUnderstandingStatusWrite(error) {
  return Object.assign(new Error('咨询理解状态写入结果暂时无法确认，请稍后重试。'), { code: 'UNDERSTANDING_STATUS_WRITE_UNKNOWN', status: 503, cause: error })
}
const understandingDiagnosticErrorCode = (value) => {
  const code = String(value || '').trim().toUpperCase()
  return /^(DEEPSEEK_(TIMEOUT|UNAVAILABLE|UPSTREAM_OVERLOADED|INVALID_RESPONSE|RESPONSE_READ_FAILED|RATE_LIMIT|OUTPUT_TRUNCATED)|UNDERSTANDING_(QUALITY_FAILED|REFRESH_BUDGET_EXCEEDED|METADATA_WRITE_TIMEOUT|STATUS_WRITE_UNKNOWN)|AI_BUDGET_(CONTROL_DISABLED|EMERGENCY_PAUSED|DAILY_LIMIT_REACHED|CONCURRENCY_REACHED|LIMIT_INVALID|STORE_UNAVAILABLE|STORE_UNCONFIGURED|RESERVATION_UNKNOWN|RESERVATION_INVALID|DUPLICATE_OPERATION)|ASSESSMENT_READ_FAILED)$/.test(code)
    ? code
    : 'UNDERSTANDING_REFRESH_FAILED'
}
const understandingUnknownModelResult = (error) => new Set([
  'DEEPSEEK_TIMEOUT',
  'DEEPSEEK_UNAVAILABLE',
  'DEEPSEEK_UPSTREAM_OVERLOADED',
  'DEEPSEEK_INVALID_RESPONSE',
  'DEEPSEEK_RESPONSE_READ_FAILED',
  'UNDERSTANDING_REFRESH_BUDGET_EXCEEDED',
  'REQUEST_TIMEOUT',
  'HTTP_502',
  'HTTP_504',
]).has(String(error?.code || '').toUpperCase())
const createUnderstandingDiagnostic = () => ({
  schema_version: 'understanding-diagnostic-v1',
  trace_id: `UND-${crypto.randomUUID()}`,
  stage: 'PREPARING',
  error_code: null,
  model_call_status: 'NOT_STARTED',
  model_http_status: null,
  model_response_shape: null,
  quality_gate: 'NOT_RUN',
  quality_rejection_reasons: [],
  persistence_result: 'NOT_STARTED',
  timings_ms: { queue_wait: null, source_read: null, processing_write: null, model: null, terminal_write: null, total: null },
})
const canonicalMutationValue = (value) => {
  if (Array.isArray(value)) return value.map(canonicalMutationValue)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalMutationValue(value[key])]))
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  return value
}
const normalizeMutationProfileUpdates = (updates) => {
  if (!Array.isArray(updates)) return []
  const allowedFields = new Set([...PROFILE_FIELD_KEYS, 'grade', 'paid', 'mentor_id', 'current_mentor_id', 'intended_course'])
  const normalized = updates
    .filter((item) => item && typeof item.field === 'string' && allowedFields.has(item.field))
    .map((item) => {
      const rawConfidence = Number(item.confidence ?? 0.9)
      return {
        field: item.field === 'mentor_id' ? 'current_mentor_id' : item.field,
        value: canonicalMutationValue(jsonValue(item.value)),
        source: text(item.source).trim(),
        confidence: Number.isFinite(rawConfidence) ? Math.max(0, Math.min(1, rawConfidence)) : null,
      }
    })
    .filter((item) => item.value !== null)
  // Distinct fields are order-independent in the save contract. Duplicate fields
  // remain ordered because the server applies the last value for that field.
  const hasDuplicateField = new Set(normalized.map((item) => item.field)).size !== normalized.length
  return hasDuplicateField ? normalized : normalized.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
}
const normalizeMutationEnrollments = (enrollments) => {
  if (!Array.isArray(enrollments)) return { provided: false, items: [] }
  const effective = new Map()
  for (const item of enrollments) {
    const productId = text(item?.productId)
    if (!productId) continue
    effective.set(productId, {
      productId,
      paymentStatus: item?.paymentStatus ?? null,
      amount: item?.amount ?? null,
      enrolledAt: item?.enrolledAt ?? null,
      paidAt: item?.paidAt ?? null,
    })
  }
  return { provided: true, items: [...effective.values()].sort((a, b) => a.productId.localeCompare(b.productId)).map(canonicalMutationValue) }
}
export const mutationPayloadHash = (input = {}) => crypto.createHash('sha256').update(JSON.stringify(canonicalMutationValue({
  nickname: text(input.nickname).trim(),
  phone: normalizePhone(input.phone),
  wechat: normalizeWechat(input.wechat),
  introducer: text(input.introducer).trim(),
  situation: text(input.situation).trim(),
  mentorId: input.mentorId === null || input.mentorId === undefined ? null : text(input.mentorId).trim(),
  source: text(input.source).trim(),
  confirmedNotSame: Boolean(input.confirmedNotSame),
  enrollments: normalizeMutationEnrollments(input.enrollments),
  profileUpdates: normalizeMutationProfileUpdates(input.profileUpdates),
}))).digest('hex')
export const customerResultFingerprint = (customerRecord) => crypto.createHash('sha256').update(JSON.stringify({
  id: customerRecord?.id || '',
  name: customerRecord?.name || '',
  phone: customerRecord?.phone || '',
  wechat: customerRecord?.wechat || '',
  notes: customerRecord?.notes || '',
  need: customerRecord?.need || '',
  helpExpectation: customerRecord?.helpExpectation || '',
  goal: customerRecord?.goal || '',
  profileFields: customerRecord?.profileFields || {},
  profileFieldMeta: customerRecord?.profileFieldMeta || {},
  profileVersion: customerRecord?.profileVersion || 0,
  profileUpdatedAt: customerRecord?.profileUpdatedAt || null,
})).digest('hex')
export const sanitizeMutationStates = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const entries = Object.entries(value).filter(([operationId, state]) => operationId && state && typeof state === 'object' && !Array.isArray(state) && typeof state.customerId === 'string' && CUSTOMER_MUTATION_STATUSES.has(state.status)).map(([operationId, state]) => [operationId, {
    operationId,
    kind: state.kind === 'CREATE' ? 'CREATE' : 'UPDATE',
    customerId: state.customerId,
    status: state.status,
    payloadHash: typeof state.payloadHash === 'string' ? state.payloadHash : '',
    resultFingerprint: typeof state.resultFingerprint === 'string' ? state.resultFingerprint : '',
    enrollmentStatus: state.enrollmentStatus === 'PENDING' ? 'PENDING' : 'COMPLETED',
    enrollmentDrafts: Array.isArray(state.enrollmentDrafts) ? normalizeMutationEnrollments(state.enrollmentDrafts).items : [],
    sourceRequired: state.sourceRequired === true,
    sourceId: typeof state.sourceId === 'string' ? state.sourceId : '',
    enrollmentErrorCode: typeof state.enrollmentErrorCode === 'string' ? state.enrollmentErrorCode : '',
    enrollmentRetryCount: Number.isFinite(state.enrollmentRetryCount) ? state.enrollmentRetryCount : 0,
    enrollmentLastAttemptAt: typeof state.enrollmentLastAttemptAt === 'string' ? state.enrollmentLastAttemptAt : null,
    enrollmentNextRetryAt: typeof state.enrollmentNextRetryAt === 'string' ? state.enrollmentNextRetryAt : null,
    actorId: typeof state.actorId === 'string' ? state.actorId : '',
    identityOperationId: typeof state.identityOperationId === 'string' ? state.identityOperationId : '',
    identityPhase: ['CONTACT_WRITE_PENDING', 'CONTACT_PERSISTED', 'IDENTITY_COMMIT_PENDING', 'IDENTITY_COMMITTED', 'IDENTITY_RELEASED', 'IDENTITY_UNKNOWN'].includes(state.identityPhase) ? state.identityPhase : null,
    identityPreviousKeys: Array.isArray(state.identityPreviousKeys) ? state.identityPreviousKeys.filter((key) => key && ['phone', 'wechat'].includes(key.type) && typeof key.hash === 'string' && key.hash).map(({ type, hash }) => ({ type, hash })) : [],
    identityTargetKeys: Array.isArray(state.identityTargetKeys) ? state.identityTargetKeys.filter((key) => key && ['phone', 'wechat'].includes(key.type) && typeof key.hash === 'string' && key.hash).map(({ type, hash }) => ({ type, hash })) : [],
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : null,
  }])
  // PENDING states with enrollment drafts must not be pruned: they are the
  // durable task queue for background enrollment recovery.
  const pending = entries.filter(([, state]) => state.status !== 'COMMITTED' || (state.enrollmentStatus === 'PENDING' && state.enrollmentDrafts.length > 0))
  const committed = entries.filter(([, state]) => state.status === 'COMMITTED' && !(state.enrollmentStatus === 'PENDING' && state.enrollmentDrafts.length > 0)).slice(-CUSTOMER_MUTATION_STATE_LIMIT)
  return Object.fromEntries([...pending, ...committed])
}
const publicMutationState = (state) => state ? { operationId: state.operationId, customerId: state.customerId, kind: state.kind, status: state.status, enrollmentStatus: state.enrollmentStatus || 'COMPLETED', updatedAt: state.updatedAt || null } : null
const mutationSourceId = (state, customerId) => state?.sourceId || (state?.sourceRequired ? stableId('SRC', `${customerId}:${state.operationId}`) : '')
const hasDurableMutationSource = (database, customerId, state) => {
  if (!state?.sourceRequired) return true
  const sourceId = mutationSourceId(state, customerId)
  const source = (database?.sourceRecords || []).find((item) => item.customerId === customerId && item.id === sourceId)
  return Boolean(source && String(source.rawText || '').trim())
}
const incompleteMutationError = (state) => Object.assign(new Error('该保存操作尚未完成，请查询原操作状态后再继续。'), { code: 'CUSTOMER_SAVE_INCOMPLETE', status: 409, mutationStatus: state?.status || 'UNKNOWN' })
const confirmedMutationFailureError = () => Object.assign(new Error('客户保存已确认失败，不能自动重放原操作。'), { code: 'CUSTOMER_SAVE_CONFIRMED_FAILED', status: 409 })
const mentorCreateLocks = new Map()
const AUTO_PROFILE_SOURCE_PREFIX = 'AUTO_PROFILE_ORGANIZE:'
const AUTO_PROFILE_CUSTOMER_SAVE_PREFIX = `${AUTO_PROFILE_SOURCE_PREFIX}CUSTOMER_SAVE`
const AUTO_PROFILE_CUSTOMER_UPDATE_PREFIX = `${AUTO_PROFILE_SOURCE_PREFIX}CUSTOMER_UPDATE`
const MANUAL_SOURCE_SUBMISSION_MARKER = 'SOURCE_ORIGIN:MANUAL_SUBMISSION'
const AUTO_PROCESSING_INTERVAL_MS = 30_000
const ENROLLMENT_RECOVERY_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes as per PRD
const publicSource = (source, { includeRaw = false } = {}) => {
  const { rawText, _recordId, processingError, ...safe } = source || {}
  const rawTextAvailable = source?.rawTextAvailable ?? Boolean(String(rawText || '').trim())
  const rawTextAccessible = includeRaw ? rawTextAvailable : Boolean(String(rawText || '').trim())
  return { ...safe, notes: stripDialogueContext(safe.notes), rawTextAvailable, rawTextAccessible, ...(includeRaw ? { rawText: rawText || '' } : {}), processingError: processingErrorMessage(processingError) || null }
}
const cloneDatabase = (database) => typeof structuredClone === 'function' ? structuredClone(database) : JSON.parse(JSON.stringify(database))
const pickDefined = (item, keys) => Object.fromEntries(keys.filter((key) => item?.[key] !== undefined).map((key) => [key, item[key]]))
const publicStaff = (item) => pickDefined(item, ['id', 'name', 'role', 'permissionRole', 'status', 'loginEnabled', 'displayRole', 'title', 'specialty', 'avatar'])
const publicCustomerDirectory = (item, sources = [], evidenceItems = []) => ({ ...pickDefined(item, ['id', 'name', 'initials', 'phone', 'wechat', 'source', 'status', 'grade', 'gradeSource', 'mentorId', 'referrerName', 'introducer', 'need', 'helpExpectation', 'goal', 'intendedCourse', 'paid', 'notes', 'createdAt', 'createdByStaffId', 'createdByName', 'profileUpdatedAt']), ...(['CUSTOMER_SAVE', 'CUSTOMER_UPDATE'].includes(item?.automaticProfilePending?.reason) ? { automaticProfilePending: { reason: item.automaticProfilePending.reason, contentHash: item.automaticProfilePending.contentHash, createdAt: item.automaticProfilePending.createdAt } } : {}), ...(sources.length ? { automaticProfileStatus: automaticProfileStatus(sources, evidenceItems, item.id), automaticProfileAutoResume: automaticProfileAutoResume(sources, item.id) } : {}), profileMaterialization: { coverage: item?.profileMaterialization?.coverage || materializeCustomerProfile({ customer: item, evidenceItems: [] }).coverage } })
const publicCustomerDetail = (item, sources = [], evidenceItems = []) => ({ ...publicCustomerDirectory(item, sources, evidenceItems), profileFields: item?.profileFields || {}, profileFieldMeta: item?.profileFieldMeta || {}, profileSchemaVersion: item?.profileSchemaVersion, profileVersion: item?.profileVersion, brief: item?.brief || '' })
const publicCustomerProfile = (item, profileMaterialization, autoOrganizeStatus) => ({
  customerId: item.id,
  profileFields: item?.profileFields || {},
  profileFieldMeta: item?.profileFieldMeta || {},
  profileUpdatedAt: item?.profileUpdatedAt || null,
  profileSchemaVersion: item?.profileSchemaVersion,
  profileVersion: item?.profileVersion,
  profileMaterialization,
  autoOrganizeStatus,
})
const publicProduct = (item) => pickDefined(item, ['id', 'name', 'system', 'audience', 'cycle', 'format', 'status', 'active', 'summary', 'fit'])
const publicEnrollment = (item) => pickDefined(item, ['id', 'customerId', 'productId', 'paid', 'amount', 'date', 'status', 'paymentStatus', 'enrollmentSource', 'enrolledAt', 'paidAt', 'operatorId'])
const publicAppointment = (item) => pickDefined(item, ['id', 'customerId', 'topic', 'submittedAt', 'description', 'expectation', 'status', 'mentorId', 'assignedMentorId', 'followupHandled', 'followupInfoCompleted', 'createdAt', 'completedAt', 'source', 'caseSource'])
const publicSession = (item) => pickDefined(item, ['id', 'customerId', 'mentorId', 'operatorId', 'type', 'date', 'duration', 'topic', 'note', 'result', 'nextStep', 'followupDate', 'aiSummary', 'profileText', 'profileUpdates'])
const publicProfileChange = (item) => pickDefined(item, ['id', 'customerId', 'field', 'fieldName', 'oldValue', 'newValue', 'source', 'confidence', 'confirmed', 'updatedAt', 'operatorId', 'serviceRecordId', 'sourceRecordId', 'evidenceId', 'updateBatchId'])
function publicDirectoryDto(database) {
  return {
    staff: database.staff.map(publicStaff),
    customers: database.customers.map((item) => publicCustomerDirectory(item, database.sourceRecords, database.evidenceItems)),
    appointments: [], sessions: [], followups: [],
    products: database.products.map(publicProduct),
    enrollments: database.enrollments.map(publicEnrollment),
    profileChanges: [], sourceRecords: [], evidenceItems: [], profileUpdateProposals: [], evidenceConflicts: [],
  }
}
function publicCustomerDetailDto(database) {
  return {
    staff: database.staff.map(publicStaff),
    customers: database.customers.map((item) => publicCustomerDetail(item, database.sourceRecords, database.evidenceItems)),
    appointments: database.appointments.map(publicAppointment),
    sessions: database.sessions.map(publicSession), followups: [],
    products: database.products.map(publicProduct),
    enrollments: database.enrollments.map(publicEnrollment),
    profileChanges: database.profileChanges.map(publicProfileChange),
    sourceRecords: [], evidenceItems: [], profileUpdateProposals: [], evidenceConflicts: [],
  }
}
export function publicCustomerMutationDto(database, actorId, customerId, customerCreated = false, operationId = '') {
  const visible = scope(database, actorId)
  const customerRecord = visible.customers.find((item) => item.id === customerId)
  if (!customerRecord) throw Object.assign(new Error('客户不存在或无权访问'), { code: 'CUSTOMER_NOT_FOUND', status: 404 })
  const mutation = operationId ? publicMutationState(customerRecord.mutationStates?.[operationId]) : null
  const persistenceStatus = mutation?.status === 'PERSISTED' ? 'PERSISTED' : database._persistenceStatus || 'COMMITTED'
  return {
    customer: publicCustomerDetail(customerRecord, visible.sourceRecords, visible.evidenceItems),
    enrollments: visible.enrollments.filter((item) => item.customerId === customerId).map(publicEnrollment),
    profileChanges: visible.profileChanges.filter((item) => item.customerId === customerId).map(publicProfileChange),
    createdCustomerId: customerId,
    customerCreated,
    persistenceStatus,
    enrollmentStatus: mutation?.enrollmentStatus || 'COMPLETED',
    automaticProfile: ['CUSTOMER_SAVE', 'CUSTOMER_UPDATE'].includes(customerRecord.automaticProfilePending?.reason)
      ? { status: 'PENDING', reason: customerRecord.automaticProfilePending.reason, contentHash: customerRecord.automaticProfilePending.contentHash }
      : { status: 'NOT_REQUIRED' },
    ...(mutation ? { mutation } : {}),
  }
}
const loginRateLimiter = new LoginRateLimiter()
const invalidLogin = () => Object.assign(new Error('登录信息验证失败'), { code: 'AUTH_INVALID', status: 401 })
const safeEqual = (left, right) => {
  const a = Buffer.from(String(left || ''))
  const b = Buffer.from(String(right || ''))
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b)
}
// The server calls Feishu's REST API directly; datetime cells require Unix milliseconds.
const feishuDate = () => serializeDateForFeishu(now())
const get = (table, recordFields, key) => readField(table, recordFields, key)
const PROFILE_FIELD_KEYS = new Set('phone wechat gender birth_date age birth_year city hometown marital_status education living_status children_summary occupation industry position work_years job_status income_range career_stage career_satisfaction career_problem career_goal entrepreneurship_experience family_summary parents_relationship father_summary mother_summary relationship_with_father relationship_with_mother siblings family_events family_support_level relationship_status partner_summary marriage_years relationship_satisfaction relationship_conflicts communication_pattern conflict_pattern relationship_goal children_detail parent_child_relationship parenting_problem parenting_values hobbies sports reading travel art_preferences social_preference sleep diet routine life_satisfaction self_description personality_traits communication_style decision_style emotion_expression stress_response conflict_style action_style strengths common_blocks core_values family_values career_values money_values relationship_values success_definition happiness_definition freedom_definition growth_attitude current_core_issue secondary_issues current_stressors current_goal current_expectation current_resources support_system current_barriers energy_state recent_major_changes ai_customer_summary'.split(' '))
const STAGE4_BLOCKED_PROFILE_FIELDS = new Set(['current_core_issue', 'current_goal', 'current_expectation'])
const IMPORTANT_PROFILE_FIELDS = new Set(['phone', 'wechat', 'birth_date', 'age', 'city', 'occupation', 'job_status', 'marital_status', 'relationship_status', 'current_core_issue', 'current_goal', 'current_expectation', 'current_mentor_id', 'mentor_id', 'grade', 'paid', 'intended_course'])
const CUSTOMER_PROFILE_SCHEMA_VERSION = 'v1.0'

export function classifyStructuredArchivingOutcome({
  validEvidenceCount = 0,
  mappedEvidenceCount = 0,
  mappedNoChangeCount = 0,
  physicalFieldWriteCount = 0,
  unresolvedMappedEvidenceCount = 0,
  derivedErrorCount = 0,
  hasOpenConflict = false,
} = {}) {
  if (hasOpenConflict) return { status: 'REVIEW_REQUIRED', outcome: 'REVIEW_REQUIRED', errorCode: 'OPEN_EVIDENCE_CONFLICT' }
  if (derivedErrorCount > 0) return { status: 'REVIEW_REQUIRED', outcome: 'PARTIAL', errorCode: 'DERIVED_WRITE_FAILED' }
  if (unresolvedMappedEvidenceCount > 0) return { status: 'REVIEW_REQUIRED', outcome: 'PARTIAL', errorCode: 'STRUCTURED_ARCHIVE_PARTIAL' }
  if (physicalFieldWriteCount > 0) return { status: 'COMPLETED', outcome: 'EFFECTIVE', errorCode: '' }
  if (mappedEvidenceCount > 0 && mappedNoChangeCount === mappedEvidenceCount) return { status: 'COMPLETED', outcome: 'NO_NEW_FACTS', errorCode: '' }
  if (validEvidenceCount === 0) return { status: 'REVIEW_REQUIRED', outcome: 'NO_ARCHIVABLE_FACTS', errorCode: 'NO_ARCHIVABLE_FACTS' }
  return { status: 'REVIEW_REQUIRED', outcome: 'PARTIAL', errorCode: 'STRUCTURED_ARCHIVE_PARTIAL' }
}

function classifyStage4ArchivingOutcome({
  validEvidenceCount = 0,
  physicalFieldWriteCount = 0,
  supplementaryWriteCount = 0,
  unresolvedMappedEvidenceCount = 0,
  derivedErrorCount = 0,
  hasOpenConflict = false,
} = {}) {
  if (hasOpenConflict) return { status: 'REVIEW_REQUIRED', outcome: 'REVIEW_REQUIRED', errorCode: 'OPEN_EVIDENCE_CONFLICT' }
  if (derivedErrorCount > 0) return { status: 'REVIEW_REQUIRED', outcome: 'PARTIAL', errorCode: 'DERIVED_WRITE_FAILED' }
  if (unresolvedMappedEvidenceCount > 0) return { status: 'REVIEW_REQUIRED', outcome: 'PARTIAL', errorCode: 'STRUCTURED_ARCHIVE_PARTIAL' }
  if (validEvidenceCount > 0 && (physicalFieldWriteCount > 0 || supplementaryWriteCount > 0)) {
    return { status: 'COMPLETED', outcome: physicalFieldWriteCount > 0 ? 'CUSTOMERS_FIELDS_WRITTEN' : 'SUPPLEMENTARY_ONLY', errorCode: '' }
  }
  if (validEvidenceCount > 0) return { status: 'REVIEW_REQUIRED', outcome: 'EVIDENCE_RETAINED', errorCode: 'ARCHIVE_EVIDENCE_RETAINED' }
  return { status: 'REVIEW_REQUIRED', outcome: 'NO_ARCHIVABLE_FACTS', errorCode: 'NO_ARCHIVABLE_FACTS' }
}

async function removeCustomerSupplementaryItemsByEvidence(database, customerId, evidenceIds, operatorId, { suppressLegacyAppointmentMirrors = false } = {}) {
  const customerRecord = database.customers.find((item) => item.id === customerId)
  const row = database._rows.customers.find((item) => text(get('customers', item.fields, 'customer_id')) === customerId)
  const removable = new Set(Array.isArray(evidenceIds) ? evidenceIds.filter(Boolean) : [])
  if (!customerRecord || !row || !removable.size) return 0
  const items = Array.isArray(customerRecord.supplementaryItems) ? customerRecord.supplementaryItems : []
  const retained = items.filter((item) => !removable.has(item.evidenceId))
  const removedCount = items.length - retained.length
  if (!removedCount) return 0
  customerRecord.supplementaryItems = retained
  customerRecord.profileVersion = Number(customerRecord.profileVersion || 0) + 1
  customerRecord.profileUpdatedAt = now()
  customerRecord.profileSchemaVersion = CUSTOMER_PROFILE_SCHEMA_VERSION
  await updateRecord(config.feishu.tables.customers, row.record_id, profileFieldsForWrite(customerRecord, [], { suppressLegacyAppointmentMirrors, clearSupplementaryInfo: true }))
  return removedCount
}

function stage4CustomerReadback(customer, database, customerId, sourceId, expectedProfileWrites = [], expectedSupplementaryEvidence = []) {
  if (!customer || customer.id !== customerId) return { ok: false, physicalFieldWriteCount: 0, supplementaryWriteCount: 0, errorCode: 'CUSTOMER_READBACK_MISSING' }
  const evidenceIds = new Set(database.evidenceItems.filter((item) => item.sourceId === sourceId && !['SUPERSEDED', 'REJECTED'].includes(item.reviewStatus)).map((item) => item.id))
  const profileEntries = Object.entries(customer.profileFieldMeta || {}).filter(([, meta]) => meta?.sourceRecordId === sourceId)
  const invalidProfileEntries = profileEntries.filter(([field, meta]) => !evidenceIds.has(meta.evidenceId) || !Object.prototype.hasOwnProperty.call(customer.profileFields || {}, field) || customer.profileFields?.[field] === null || customer.profileFields?.[field] === undefined || customer.profileFields?.[field] === '')
  const supplementaryItems = (customer.supplementaryItems || []).filter((item) => item.sourceRecordId === sourceId)
  const invalidSupplementaryItems = supplementaryItems.filter((item) => !evidenceIds.has(item.evidenceId) || !text(item.text))
  const expectedProfileMismatch = expectedProfileWrites.some((update) => {
    const meta = customer.profileFieldMeta?.[update.field]
    return meta?.sourceRecordId !== sourceId || meta?.evidenceId !== update.provenanceContext?.evidenceId || !Object.prototype.hasOwnProperty.call(customer.profileFields || {}, update.field) || !sameProfileValue(customer.profileFields?.[update.field], update.value)
  })
  const supplementaryEvidenceIds = new Set(supplementaryItems.map((item) => item.evidenceId))
  const expectedSupplementaryMismatch = expectedSupplementaryEvidence.some((item) => !supplementaryEvidenceIds.has(item.id))
  const mismatch = invalidProfileEntries.length > 0 || invalidSupplementaryItems.length > 0 || expectedProfileMismatch || expectedSupplementaryMismatch
  return { ok: !mismatch, physicalFieldWriteCount: profileEntries.length, supplementaryWriteCount: supplementaryItems.length, errorCode: mismatch ? 'CUSTOMER_READBACK_MISMATCH' : '' }
}

function appointment(row) {
  const f = row.fields || {}
  const rawStatus = text(get('appointments', f, 'status'))
  const status = statusMap[rawStatus] || rawStatus || statusMap[text(get('appointments', f, 'display_status'))] || 'WAIT_ASSIGN'
  const caseSource = text(get('appointments', f, 'case_source')) || 'JIEYOU_APPOINTMENT'
  return { id: text(get('appointments', f, 'appointment_id')) || row.record_id, customerId: text(get('appointments', f, 'customer_id')), topic: text(get('appointments', f, 'expectation')) || '首次沟通', submittedAt: date(get('appointments', f, 'submitted_at')), description: text(get('appointments', f, 'current_issue_description')), expectation: text(get('appointments', f, 'expectation')), status, mentorId: text(get('appointments', f, 'assigned_mentor_id')) || null, assignedMentorId: text(get('appointments', f, 'assigned_mentor_id')) || null, followupHandled: boolean(get('appointments', f, 'followup_handled')), followupInfoCompleted: boolean(get('appointments', f, 'followup_info_completed')), createdAt: date(get('appointments', f, 'created_at')) || date(get('appointments', f, 'submitted_at')), completedAt: date(get('appointments', f, 'completed_at')) || null, source: caseSource, caseSource, _recordId: row.record_id }
}

function parseSupplementaryField(value) {
  try {
    const parsed = JSON.parse(text(value) || '[]')
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object' && text(item.text)) : []
  } catch {
    return []
  }
}

function serializeSupplementaryField(items) {
  return JSON.stringify((Array.isArray(items) ? items : []).filter((item) => item && text(item.text)).map((item) => ({ id: item.id || '', text: text(item.text), source: item.source || 'AI_EXTRACTED', confirmed: item.confirmed === true, status: item.status || 'PENDING_REVIEW', reviewStatus: item.reviewStatus || '', verificationStatus: item.verificationStatus || 'UNKNOWN', informationNature: item.informationNature || '', evidenceType: item.evidenceType || '', contentSource: item.contentSource || '', confidence: item.confidence ?? null, sourceRecordId: item.sourceRecordId || '', evidenceId: item.evidenceId || '', updatedAt: item.updatedAt || '', operatorId: item.operatorId || '' })))
}

function mergeSupplementaryItems(fieldItems, metaItems) {
  const byId = new Map((Array.isArray(metaItems) ? metaItems : []).map((item) => [text(item.id), item]))
  const source = Array.isArray(fieldItems) && fieldItems.length ? fieldItems : (Array.isArray(metaItems) ? metaItems : [])
  return source.map((item) => ({ ...(byId.get(text(item.id)) || {}), ...item, text: text(item.text) })).filter((item) => item.text)
}

function customer(row) {
  const f = row.fields || {}
  const name = text(get('customers', f, 'nickname')) || '未命名客户'
  let profileFieldMeta = {}
  let profileVersion = 0
  let aiSummaryMeta = null
  let understandingMeta = null
  let oneLineUnderstandingMeta = null
  let salesUnderstandingMeta = null
  let safetyMeta = null
  let supplementaryItems = []
  let automaticProfilePending = null
  let mutationStates = {}
  try {
    const storedMeta = JSON.parse(text(get('customers', f, 'profile_field_meta_json')) || '{}')
    profileVersion = Number(storedMeta._profile_version || 0)
    profileFieldMeta = storedMeta._fields || Object.fromEntries(Object.entries(storedMeta).filter(([key]) => !key.startsWith('_')))
    aiSummaryMeta = storedMeta._ai_summary && typeof storedMeta._ai_summary === 'object' ? storedMeta._ai_summary : null
    understandingMeta = storedMeta._understanding && typeof storedMeta._understanding === 'object' ? storedMeta._understanding : null
    oneLineUnderstandingMeta = storedMeta._one_line_understanding && typeof storedMeta._one_line_understanding === 'object' ? storedMeta._one_line_understanding : null
    salesUnderstandingMeta = storedMeta._sales_understanding && typeof storedMeta._sales_understanding === 'object' ? storedMeta._sales_understanding : null
    safetyMeta = storedMeta._safety && typeof storedMeta._safety === 'object' ? storedMeta._safety : null
    supplementaryItems = mergeSupplementaryItems(parseSupplementaryField(get('customers', f, 'supplementary_info')), storedMeta._supplementary_items)
    automaticProfilePending = storedMeta._automatic_profile_pending && typeof storedMeta._automatic_profile_pending === 'object' ? storedMeta._automatic_profile_pending : null
    mutationStates = sanitizeMutationStates(storedMeta._mutation_states)
  } catch { profileFieldMeta = {} }
  const aiSummary = parsedJson(get('customers', f, 'ai_customer_summary'), aiSummaryMeta?.summary || null)
  const understanding = understandingMeta?.payload && typeof understandingMeta.payload === 'object' ? understandingMeta.payload : null
  const oneLineUnderstanding = oneLineUnderstandingMeta?.payload && typeof oneLineUnderstandingMeta.payload === 'object' ? oneLineUnderstandingMeta.payload : null
  const salesUnderstanding = salesUnderstandingMeta?.payload && typeof salesUnderstandingMeta.payload === 'object' ? salesUnderstandingMeta.payload : null
  const profileFields = {}
  for (const key of PROFILE_FIELD_KEYS) {
    const rawValue = get('customers', f, key)
    const value = key === 'birth_date' ? date(rawValue) : rawV…81567 tokens truncated…turn this.sourceDetail(actorId, sourceId)
    } catch (error) {
      const failedAt = now()
      const failedCode = formatAutomaticProcessingFailure(error, processingVersion)
      await updateMappedRecord('sourceRecords', 'source.processing.failed', sourceRow.record_id, { processing_status: 'FAILED', processing_version: processingVersion, last_processing_at: failedAt, processing_error: failedCode, updated_at: failedAt }).catch(() => {})
      this.evidenceTraces.unshift({ source_id: sourceId, processing_status: 'FAILED', processing_error: failedCode, extraction_batch: batchId, evidence_count: 0, proposal_count: 0, conflict_count: 0, model: config.deepseek.model, prompt_version: 'evidence-v1', ...processingDiagnostics, duration_ms: Date.now() - startedAt })
      this.evidenceTraces = this.evidenceTraces.slice(0, 50)
      this.audit('PROCESS_SOURCE', sourceId, actorId, 'FAIL', error instanceof Error ? error.message : 'EXTRACTION_FAILED')
      throw error
    }
  }
  async maybeCompleteSource(sourceId) {
    const database = await this.load()
    const source = database.sourceRecords.find((item) => item.id === sourceId)
    if (!source) return
    const pendingProposal = database.profileUpdateProposals.some((item) => item.sourceId === sourceId && item.reviewStatus === 'PENDING_REVIEW')
    const openConflict = database.evidenceConflicts.some((item) => item.newEvidenceId && database.evidenceItems.find((evidence) => evidence.id === item.newEvidenceId)?.sourceId === sourceId && item.status === 'OPEN')
    const mappedEvidence = database.evidenceItems.filter((item) => item.sourceId === sourceId && item.fieldKey)
    const customer = database.customers.find((item) => item.id === source.customerId)
    const allMappedFactsPersisted = mappedEvidence.length > 0 && mappedEvidence.every((item) => sameProfileValue(customer?.profileFields?.[item.fieldKey], item.standardValue))
    const partialArchive = /STRUCTURED_ARCHIVE_PARTIAL|DERIVED_WRITE_FAILED|NO_ARCHIVABLE_FACTS/.test(source.processingError || '')
    if (partialArchive && !allMappedFactsPersisted) return
    if (!pendingProposal && !openConflict) {
      const row = database._rows.sourceRecords.find((item) => item.record_id === source._recordId)
      if (row) await updateRecord(stage2Table('sourceRecords'), row.record_id, mapFields('sourceRecords', { processing_status: 'COMPLETED', processing_error: '', updated_at: now() }))
    }
  }
  async reviewProposal(actorId, proposalIdValue, decision) {
    this.invalidateDatabaseCache()
    requireStage2Tables()
    const database = await this.load()
    const visibleDatabase = scope(database, actorId)
    const proposal = visibleDatabase.profileUpdateProposals.find((item) => item.id === proposalIdValue)
    if (!proposal) throw new Error('档案更新建议不存在')
    if (!['CONFIRM', 'REJECT'].includes(decision)) throw Object.assign(new Error('审核动作无效'), { code: 'INVALID_REVIEW_DECISION', status: 400 })
    const row = database._rows.profileUpdateProposals.find((item) => item.record_id === proposal._recordId)
    const timestamp = now()
    if (decision === 'CONFIRM') {
      const evidence = database.evidenceItems.find((item) => item.id === proposal.evidenceId)
      if (!evidence || !proposal.fieldKey) throw new Error('建议缺少可追溯证据')
      const current = database.customers.find((item) => item.id === proposal.customerId)
      const update = { field: proposal.fieldKey, value: proposal.proposedValue, source: evidence.evidenceType === 'HYPOTHESIS' ? 'AI_INFERENCE' : 'MENTOR_CONFIRMED', confidence: proposal.confidence, confirmed: true }
      if (update.source === 'AI_INFERENCE') throw Object.assign(new Error('AI假设不能写入当前客户档案'), { code: 'HYPOTHESIS_NOT_WRITABLE', status: 400 })
      await persistCustomerProfile(database, proposal.customerId, normalizeProfileUpdates([update], current, true), undefined, actorId, { sourceRecordId: proposal.sourceId, evidenceId: proposal.evidenceId, updateBatchId: proposal.extractionBatchId })
      // Confirming a profile proposal records a human decision about this
      // proposal. It does not prove the external truth of the evidence.
      await updateRecord(stage2Table('evidenceItems'), evidence._recordId, mapFields('evidenceItems', { review_status: 'CONFIRMED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
    } else {
      const evidence = database.evidenceItems.find((item) => item.id === proposal.evidenceId)
      if (evidence) await updateRecord(stage2Table('evidenceItems'), evidence._recordId, mapFields('evidenceItems', { review_status: 'REJECTED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
    }
    await updateRecord(stage2Table('profileUpdateProposals'), row.record_id, mapFields('profileUpdateProposals', { review_status: decision === 'CONFIRM' ? 'CONFIRMED' : 'REJECTED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
    await this.maybeCompleteSource(proposal.sourceId)
    return this.sourceWorkspace(actorId, proposal.customerId)
  }
  async resolveConflict(actorId, conflictIdValue, resolution) {
    const inFlight = this.conflictResolutionLocks.get(conflictIdValue)
    if (inFlight) return inFlight
    const task = this.resolveConflictUnsafe(actorId, conflictIdValue, resolution)
    this.conflictResolutionLocks.set(conflictIdValue, task)
    try { return await task } finally { if (this.conflictResolutionLocks.get(conflictIdValue) === task) this.conflictResolutionLocks.delete(conflictIdValue) }
  }
  async resolveConflictUnsafe(actorId, conflictIdValue, resolution) {
    this.invalidateDatabaseCache()
    requireStage2Tables()
    const database = await this.load()
    const visibleDatabase = scope(database, actorId)
    if (!CONFLICT_RESOLUTIONS.has(resolution)) throw Object.assign(new Error('冲突处理方式无效'), { code: 'INVALID_CONFLICT_RESOLUTION', status: 400 })
    const conflict = visibleDatabase.evidenceConflicts.find((item) => item.id === conflictIdValue)
    if (!conflict) throw new Error('冲突不存在')
    if (conflict.status !== 'OPEN') return this.sourceWorkspace(actorId, conflict.customerId)
    const row = database._rows.evidenceConflicts.find((item) => item.record_id === conflict._recordId)
    const proposal = database.profileUpdateProposals.find((item) => item.evidenceId === conflict.newEvidenceId)
    const timestamp = now()
    const evidence = database.evidenceItems.find((item) => item.id === conflict.newEvidenceId)
    if (resolution === 'USE_NEW' && proposal) {
      if (!evidence || !proposal.fieldKey) throw new Error('冲突缺少可追溯证据')
      const current = database.customers.find((item) => item.id === proposal.customerId)
      const update = normalizeProfileUpdates([{ field: proposal.fieldKey, value: proposal.proposedValue, source: 'MENTOR_CONFIRMED', confidence: proposal.confidence }], current, true)[0]
      if (!update) throw new Error('冲突的新资料无效')
      await persistCustomerProfile(database, proposal.customerId, [update], undefined, actorId, { sourceRecordId: proposal.sourceId, evidenceId: proposal.evidenceId, updateBatchId: proposal.extractionBatchId })
      // Conflict resolution chooses how the profile should proceed; it is
      // not an external fact-verification operation.
      await updateRecord(stage2Table('evidenceItems'), evidence._recordId, mapFields('evidenceItems', { review_status: 'CONFIRMED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
      const proposalRow = database._rows.profileUpdateProposals.find((item) => item.record_id === proposal._recordId)
      if (proposalRow) await updateRecord(stage2Table('profileUpdateProposals'), proposalRow.record_id, mapFields('profileUpdateProposals', { review_status: 'CONFIRMED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
    } else {
      const keepEvidence = resolution === 'KEEP_BOTH'
      if (evidence) await updateRecord(stage2Table('evidenceItems'), evidence._recordId, mapFields('evidenceItems', { review_status: keepEvidence ? 'CONFIRMED' : 'REJECTED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
      if (proposal) {
        const proposalRow = database._rows.profileUpdateProposals.find((item) => item.record_id === proposal._recordId)
        if (proposalRow) await updateRecord(stage2Table('profileUpdateProposals'), proposalRow.record_id, mapFields('profileUpdateProposals', { review_status: keepEvidence ? 'CONFIRMED' : 'REJECTED', reviewer_id: actorId, reviewed_at: timestamp, updated_at: timestamp }))
      }
    }
    await updateRecord(stage2Table('evidenceConflicts'), row.record_id, mapFields('evidenceConflicts', { status: 'RESOLVED', resolution, reviewer_id: actorId, resolved_at: timestamp, updated_at: timestamp }))
    const newEvidence = database.evidenceItems.find((item) => item.id === conflict.newEvidenceId)
    this.invalidateDatabaseCache()
    if (newEvidence) await this.maybeCompleteSource(newEvidence.sourceId)
    return this.sourceWorkspace(actorId, conflict.customerId)
  }
  async overrideServiceNecessity(actorId, { entityType = 'source', id, serviceNecessity } = {}) {
    this.invalidateDatabaseCache()
    if (!SERVICE_NECESSITY_LEVELS.has(serviceNecessity)) throw Object.assign(new Error('服务必要性等级无效'), { code: 'INVALID_SERVICE_NECESSITY', status: 400 })
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    if (!actor || actor.permissionRole !== 'ADMIN') throw Object.assign(new Error('只有管理员可以调整服务必要性'), { code: 'FORBIDDEN', status: 403 })
    const table = entityType === 'evidence' ? 'evidenceItems' : 'sourceRecords'
    const record = database[table].find((item) => item.id === id)
    const row = database._rows[table]?.find((item) => item.record_id === record?._recordId)
    if (!record || !row) throw Object.assign(new Error('隐私资料不存在'), { code: 'PRIVACY_RECORD_NOT_FOUND', status: 404 })
    const nextMeta = applyServiceNecessityOverride(record.privacyMeta || {}, serviceNecessity)
    await updateRecord(stage2Table(table), row.record_id, mapFields(table, { privacy_meta_json: JSON.stringify(nextMeta), updated_at: now() }))
    this.audit('OVERRIDE_SERVICE_NECESSITY', id, actorId)
    return this.sourceWorkspace(actorId, record.customerId)
  }
  async saveBrief(actorId, customerId, brief) { return this.customerWriteQueue.run(customerId, () => this.saveBriefUnsafe(actorId, customerId, brief)) }
  async saveBriefUnsafe(actorId, customerId, brief) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    if (!scope(database, actorId).customers.some((item) => item.id === customerId)) throw new Error('无权访问该客户')
    const row = database._rows.customers.find((item) => text(get('customers', item.fields, 'customer_id')) === customerId)
    if (!row) throw new Error('客户不存在')
    await updateRecord(config.feishu.tables.customers, row.record_id, mapFields('customers', { brief }))
    return (await this.dashboard(actorId)).customers.find((item) => item.id === customerId)
  }

  async refreshCustomerSummary(actorId, customerId, { force = false } = {}) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const visible = scope(database, actorId)
    const customerRecord = visible.customers.find((item) => item.id === customerId)
    const row = database._rows.customers.find((item) => text(get('customers', item.fields, 'customer_id')) === customerId)
    if (!customerRecord || !row) throw new Error('客户不存在')
    const evidenceItems = visible.evidenceItems.filter((item) => item.customerId === customerId && resolvePrivacyPolicy({ privacyLevel: item.privacyLevel, categories: item.privacyMeta?.categories, safetyFlags: item.privacyMeta?.safetyFlags, currentRole: 'ADMIN', assertionType: item.privacyMeta?.assertionType }).canUseInGlobalAI)
    const inputFingerprint = summaryInputFingerprint({ customer: customerRecord, evidenceItems })
    const currentMeta = customerRecord.aiSummaryMeta || {}
    const processingAge = currentMeta.updatedAt ? Date.now() - new Date(currentMeta.updatedAt).getTime() : Number.POSITIVE_INFINITY
    if (!force && currentMeta.status === 'PROCESSING' && processingAge >= 0 && processingAge < 5 * 60 * 1000) return customerRecord
    if (!force && currentMeta.status === 'FRESH' && currentMeta.inputFingerprint === inputFingerprint) return customerRecord
    const processingMeta = { ...currentMeta, status: 'PROCESSING', inputFingerprint, updatedAt: now() }
    await updateCustomerRecordSafely(row.record_id, customerId, (latestCustomer) => mapFields('customers', { profile_field_meta_json: serializeCustomerDerivedMeta(latestCustomer, { aiSummary: processingMeta }) }), (latestCustomer) => latestCustomer.aiSummaryMeta?.updatedAt === processingMeta.updatedAt && latestCustomer.aiSummaryMeta?.status === processingMeta.status)
    try {
      const privateProfileFields = new Set(['phone', 'wechat', 'current_mentor_id', 'mentor_id'])
      const safeProfile = Object.fromEntries(Object.entries(customerRecord.profileFields || {}).filter(([field]) => !privateProfileFields.has(field)))
      const safeText = (value) => String(value || '').replace(/1\d{10}/g, '[PHONE_REDACTED]').replace(/微信(?:号|号码)?[：:]?\s*[A-Za-z0-9_-]+/gi, '微信信息已省略')
      const safeEvidence = evidenceItems.filter((item) => item.reviewStatus === 'CONFIRMED' && item.evidenceType !== 'HYPOTHESIS').map((item) => ({ evidenceType: item.evidenceType, semanticKind: item.semanticKind, fieldKey: item.fieldKey, value: item.standardValue, displayText: safeText(item.displayText), occurredAt: item.occurredAt }))
      const safeRenderer = { coverage: customerRecord.profileMaterialization?.coverage || null, sections: (customerRecord.profileMaterialization?.sections || []).map((section) => ({ title: section.title, items: section.items.map((item) => ({ label: item.label, text: safeText(item.text) })) })) }
      const context = { now: new Date().toISOString(), customer: { need: safeText(customerRecord.need), helpExpectation: safeText(customerRecord.helpExpectation), goal: safeText(customerRecord.goal), profile: safeProfile }, currentCase: null, recentSessions: [], recentChanges: [], enrollments: [], profileRenderer: safeRenderer, confirmedEvidence: safeEvidence }
      const result = await createCustomerIntelligence({ context })
      const freshMeta = { status: 'FRESH', inputFingerprint, summary: result.summary, updatedAt: now() }
      await updateCustomerRecordSafely(row.record_id, customerId, (latestCustomer) => mapFields('customers', { profile_field_meta_json: serializeCustomerDerivedMeta(latestCustomer, { aiSummary: freshMeta }), ai_customer_summary: JSON.stringify(result.summary) }), (latestCustomer) => latestCustomer.aiSummaryMeta?.updatedAt === freshMeta.updatedAt && latestCustomer.aiSummaryMeta?.status === freshMeta.status)
      return (await this.load()).customers.find((item) => item.id === customerId)
    } catch (error) {
      const failedMeta = { ...processingMeta, status: 'FAILED', updatedAt: now(), errorCode: 'SUMMARY_REFRESH_FAILED' }
      await updateCustomerRecordSafely(row.record_id, customerId, (latestCustomer) => mapFields('customers', { profile_field_meta_json: serializeCustomerDerivedMeta(latestCustomer, { aiSummary: failedMeta }) }), (latestCustomer) => latestCustomer.aiSummaryMeta?.updatedAt === failedMeta.updatedAt && latestCustomer.aiSummaryMeta?.status === failedMeta.status).catch(() => {})
      throw Object.assign(new Error('客户摘要刷新失败，请稍后重试'), { code: 'SUMMARY_REFRESH_FAILED', status: 503, cause: error })
    }
  }

  async createMentor(actorId, input) {
    const phone = normalizePhone(input?.phone)
    const previous = mentorCreateLocks.get(phone) || Promise.resolve()
    const current = previous.then(() => this.createMentorLocked(actorId, input, phone))
    const tracked = current.catch(() => {})
    mentorCreateLocks.set(phone, tracked)
    try { return await current } finally { if (mentorCreateLocks.get(phone) === tracked) mentorCreateLocks.delete(phone) }
  }

  async createMentorLocked(actorId, input, phone = normalizePhone(input?.phone)) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    if (actor?.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('只有 ADMIN 可以管理导师账户')
    const name = text(input?.name).trim()
    if (!name) throw new Error('导师昵称不能为空')
    if (!validPhone(phone)) throw new Error('请输入有效手机号')
    const findAuthByStaffId = async (staffId) => typeof this.authRepository.findByStaffId === 'function' ? this.authRepository.findByStaffId(staffId).catch(() => null) : null
    const duplicate = database.staff.find((item) => normalizePhone(item.phone) === phone)
    const existingCredential = await this.authRepository.findByPhone?.(phone)
    if (duplicate || existingCredential) {
      const credential = duplicate ? await findAuthByStaffId(duplicate.id) || existingCredential : existingCredential
      if (duplicate?.status === 'ACTIVE' && credential && credential.credentialStatus !== 'DISABLED') throw Object.assign(new Error('该手机号已绑定完整导师账户，无需重复创建。若未保存初始密码，请使用重置密码。'), { code: 'ACCOUNT_ALREADY_EXISTS', status: 409 })
      throw Object.assign(new Error('该手机号对应的导师账户资料不完整，系统未重复创建，请联系管理员处理。'), { code: 'ACCOUNT_INCONSISTENT', status: 409 })
    }
    const initialPassword = typeof input?.initialPassword === 'string' && input.initialPassword ? input.initialPassword : generateInitialPassword({ phone })
    validatePassword(initialPassword, { phone })
    const passwordHash = await hashPassword(initialPassword)
    const createdAt = feishuDate()
    const staffId = stableOperationId(phone, 'M')
    const credentialId = stableOperationId(phone, 'CRED')
    let staffRecordId = ''
    let staffWriteCommitted = false
    let authWriteCommitted = false
    try {
      const createdStaff = await createRecord(config.feishu.tables.staff, mapFields('staff', { staff_id: staffId, nickname: name, name, phone, login_phone: phone, role: 'MENTOR', permission_role: 'MENTOR', status: 'ACTIVE', display_status: '在职', login_enabled: true, created_at: createdAt, updated_at: createdAt, display_role: '导师', mentor_id: staffId, specialty: '' }), { operation: 'mentor.create', operationId: staffId, entityType: 'staff', idempotency: { field: mapField('staff', 'phone'), value: phone } })
      staffRecordId = createdStaff?.record?.record_id || createdStaff?.record_id || ''
      staffWriteCommitted = true
      await this.authRepository.createCredential({ credentialId, staffId, loginPhone: phone, passwordHash, passwordAlgorithm: 'scrypt', mustChangePassword: true, passwordChangedAt: null, authVersion: 1, credentialStatus: 'ACTIVE', createdAt, updatedAt: createdAt, lastLoginAt: null })
      authWriteCommitted = true
    } catch (error) {
      if (!staffWriteCommitted && error?.retryable) {
        const reconciledStaff = await this.reconcileMentorStaff(phone, staffId)
        if (reconciledStaff) {
          staffRecordId = reconciledStaff._recordId || staffRecordId
          staffWriteCommitted = true
          try {
            await this.authRepository.createCredential({ credentialId, staffId, loginPhone: phone, passwordHash, passwordAlgorithm: 'scrypt', mustChangePassword: true, passwordChangedAt: null, authVersion: 1, credentialStatus: 'ACTIVE', createdAt, updatedAt: createdAt, lastLoginAt: null })
            authWriteCommitted = true
          } catch (reconcileError) {
            const existingAuth = await findAuthByStaffId(staffId)
            if (existingAuth) authWriteCommitted = true
            else error = reconcileError
          }
        }
      }
      if (staffWriteCommitted && !authWriteCommitted) {
        const existingAuth = await findAuthByStaffId(staffId)
        if (existingAuth) authWriteCommitted = true
      }
      if (staffWriteCommitted && authWriteCommitted) error = null
      let compensated = false
      if (staffRecordId && staffWriteCommitted && !authWriteCommitted && error?.code !== 'ACCOUNT_INCONSISTENT') {
        try { await deleteRecord(config.feishu.tables.staff, staffRecordId); compensated = true } catch (rollbackError) { this.audit('CREATE_MENTOR_ROLLBACK', staffId, actorId, 'FAILED', rollbackError instanceof Error ? rollbackError.message : String(rollbackError)); throw Object.assign(new Error('导师账号创建未完成，系统回滚失败，请联系管理员。'), { code: 'MENTOR_CREATE_ROLLBACK_FAILED', status: 503, cause: error }) }
      }
      if (staffWriteCommitted && !authWriteCommitted && !compensated) {
        const partial = Object.assign(new Error('导师账号创建未完成，系统已保留异常记录，请联系管理员处理。'), { code: 'PARTIAL_INCONSISTENT', status: 503, cause: error })
        this.audit('CREATE_MENTOR', staffId, actorId, 'PARTIAL', partial.message)
        throw partial
      }
      if (error) {
        this.audit('CREATE_MENTOR', staffId, actorId, 'FAILED', error instanceof Error ? error.message : String(error))
        throw error
      }
    }
    this.audit('CREATE_MENTOR', staffId, actorId)
    const created = { id: staffId, name, role: 'MENTOR', permissionRole: 'MENTOR', status: 'ACTIVE', loginEnabled: true, displayRole: '导师', title: '导师', phone, specialty: '', avatar: name.slice(0, 1) }
    return { ...created, initialPassword, accountCreateCommitted: true, createOutcome: 'CREATED' }
  }

  async reconcileMentorStaff(phone, staffId) {
    try {
      const database = await this.load({ force: true })
      return database.staff.find((item) => item.id === staffId || normalizePhone(item.phone) === phone) || null
    } catch { return null }
  }

  async updateMentor(actorId, mentorId, input) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    if (actor?.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('只有 ADMIN 可以管理导师账户')
    const mentor = database.staff.find((item) => item.id === mentorId && item.permissionRole === 'MENTOR')
    const row = database._rows.staff.find((item) => item.record_id === mentor?._recordId)
    if (!mentor || !row) throw new Error('导师不存在')
    if (mentor.status !== 'ACTIVE') throw new Error('已注销导师只能查看历史信息')
    const name = text(input?.name).trim()
    const phone = normalizePhone(input?.phone)
    if (!name) throw new Error('导师昵称不能为空')
    if (!validPhone(phone)) throw new Error('请输入有效手机号')
    const duplicate = database.staff.find((item) => item.id !== mentorId && normalizePhone(item.phone) === phone)
    if (duplicate?.status === 'ACTIVE') throw Object.assign(new Error('该手机号已绑定账户'), { status: 409 })
    if (duplicate?.status === 'INACTIVE') throw Object.assign(new Error('该手机号对应一个已停用导师，请使用未占用的手机号'), { status: 409 })
    try {
      const credential = await this.authRepository.findByStaffId(mentorId)
      await updateRecord(config.feishu.tables.staff, row.record_id, mapFields('staff', { nickname: name, name, phone, login_phone: phone, role: 'MENTOR', permission_role: 'MENTOR', status: 'ACTIVE', display_status: '在职', login_enabled: Boolean(credential && credential.credentialStatus !== 'DISABLED'), updated_at: feishuDate(), display_role: '导师' }))
      await this.syncCredentialPhone(mentorId, phone)
    } catch (error) {
      this.audit('UPDATE_MENTOR', mentorId, actorId, 'FAILED', error instanceof Error ? error.message : String(error))
      throw error
    }
    this.audit('UPDATE_MENTOR', mentorId, actorId)
    const updated = (await this.load()).staff.find((item) => item.id === mentorId)
    if (!updated) throw new FeishuUnavailableError('导师已更新，但刷新后无法读取该人员记录')
    return updated
  }

  async deactivateMentor(actorId, mentorId) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    if (actor?.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('只有 ADMIN 可以管理导师账户')
    const mentor = database.staff.find((item) => item.id === mentorId && item.permissionRole === 'MENTOR')
    const row = database._rows.staff.find((item) => item.record_id === mentor?._recordId)
    if (!mentor || !row) throw new Error('导师不存在')
    if (mentor.status !== 'ACTIVE') throw new Error('导师账户已注销')
    const following = database.appointments.filter((item) => item.assignedMentorId === mentorId && item.status === 'WAIT_FOLLOW_UP').length
    const waitFeedback = database.appointments.filter((item) => item.assignedMentorId === mentorId && item.status === 'WAIT_FEEDBACK').length
    if (following || waitFeedback) {
      const cases = database.appointments.filter((item) => item.assignedMentorId === mentorId && ['WAIT_FOLLOW_UP', 'WAIT_FEEDBACK'].includes(item.status)).map((item) => ({ id: item.id, customerId: item.customerId, status: item.status }))
      throw Object.assign(new Error(`该导师还有未完成客户，请先重新分配后再注销。待跟进 ${following}，待反馈 ${waitFeedback}`), { status: 409, details: { following, waitFeedback, cases } })
    }
    const deactivatedAt = feishuDate()
    try {
      await updateRecord(config.feishu.tables.staff, row.record_id, mapFields('staff', { status: 'INACTIVE', login_enabled: false, display_status: '停用', updated_at: deactivatedAt, deactivated_at: deactivatedAt }))
      const credential = await this.authRepository.findByStaffId(mentorId)
      if (credential) await this.authRepository.disableCredential(mentorId)
    } catch (error) {
      this.audit('DEACTIVATE_MENTOR', mentorId, actorId, 'FAILED', error instanceof Error ? error.message : String(error))
      throw error
    }
    this.audit('DEACTIVATE_MENTOR', mentorId, actorId)
    const deactivated = (await this.load()).staff.find((item) => item.id === mentorId)
    if (!deactivated) throw new FeishuUnavailableError('导师已停用，但刷新后无法读取该人员记录')
    return deactivated
  }

  async updateCustomerReferrer(actorId, customerId, referrerName) { return this.customerWriteQueue.run(customerId, () => this.updateCustomerReferrerUnsafe(actorId, customerId, referrerName)) }
  async updateCustomerReferrerUnsafe(actorId, customerId, referrerName) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    if (actor?.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw Object.assign(new Error('只有 ADMIN 可以修改介绍人'), { code: 'FORBIDDEN', status: 403 })
    const visibleDatabase = scope(database, actorId)
    const row = database._rows.customers.find((item) => text(get('customers', item.fields, 'customer_id')) === customerId)
    if (!row || !visibleDatabase.customers.some((item) => item.id === customerId)) throw new Error('客户不存在')
    const value = typeof referrerName === 'string' ? referrerName.trim() : ''
    const previous = visibleDatabase.customers.find((item) => item.id === customerId)?.referrerName || ''
    await updateRecord(config.feishu.tables.customers, row.record_id, mapFields('customers', { referrer_name: value }))
    if (previous !== value) {
      const changedAt = feishuDate()
      await createMappedRecord('profileChanges', 'profile-change.manual-introducer', { customer_id: customerId, field: 'introducer', field_key: 'introducer', field_name: '介绍人', old_value: JSON.stringify(previous || null), new_value: JSON.stringify(value || null), source: 'MANUAL', confidence: 1, confirmed: true, updated_at: changedAt, changed_at: changedAt, operator_id: actorId, service_record_id: '', source_record_id: '', evidence_id: '', update_batch_id: '' })
    }
    return (await this.dashboard(actorId)).customers.find((item) => item.id === customerId)
  }

  async assignAppointment(actorId, appointmentId, mentorId) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    if (actor?.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('只有 ADMIN 可以分配导师')
    const appointment = database.appointments.find((item) => item.id === appointmentId)
    const mentor = database.staff.find((item) => item.id === mentorId && item.permissionRole === 'MENTOR' && item.status === 'ACTIVE')
    if (!appointment || !mentor) throw new Error('预约或导师不存在')
    if (!['WAIT_ASSIGN', 'WAIT_FOLLOW_UP', 'WAIT_FEEDBACK'].includes(appointment.status)) throw new Error('已完成的预约不能更换导师')
    const nextStatus = appointment.status === 'WAIT_ASSIGN' ? 'WAIT_FOLLOW_UP' : appointment.status
    try {
      await updateRecord(config.feishu.tables.appointments, appointment._recordId, mapFields('appointments', { assigned_mentor_id: mentorId, status: nextStatus, followup_handled: nextStatus === 'WAIT_FEEDBACK', followup_info_completed: false, mentor_name: mentor.name }))
      const customerRow = database._rows.customers.find((row) => text(get('customers', row.fields, 'customer_id')) === appointment.customerId)
      if (customerRow) {
        const currentCustomer = database.customers.find((item) => item.id === appointment.customerId)
        if (currentCustomer && currentCustomer.mentorId !== mentorId) await persistCustomerProfile(database, appointment.customerId, [{ field: 'mentor_id', value: mentorId, source: 'USER_EXPLICIT', confidence: 1, confirmed: true }], undefined, actorId)
        else await updateRecord(config.feishu.tables.customers, customerRow.record_id, mapFields('customers', { mentor_id: mentorId }))
      }
    } catch (error) {
      this.audit('ASSIGN_MENTOR', appointmentId, actorId, 'FAILED', error instanceof Error ? error.message : String(error))
      throw error
    }
    this.audit('ASSIGN_MENTOR', appointmentId, actorId)
    return scope(await this.load(), actorId)
  }

  async markFollowupDone(actorId, appointmentId) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    const appointment = database.appointments.find((item) => item.id === appointmentId)
    if (!actor || actor.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('导师端暂未开放，请联系管理员。')
    if (!appointment) throw new Error('预约不存在')
    if (appointment.status !== 'WAIT_FOLLOW_UP') throw new Error('只有待跟进的预约可以完成跟进')
    await updateRecord(config.feishu.tables.appointments, appointment._recordId, mapFields('appointments', { followup_handled: true, status: 'WAIT_FEEDBACK' }))
    return scope(await this.load(), actorId)
  }

  async saveFeedback(actorId, input) {
    this.invalidateDatabaseCache()
    const database = await this.load()
    const actor = database.staff.find((item) => item.id === actorId)
    const appointment = database.appointments.find((item) => item.id === input.appointmentId)
    if (!actor || actor.status !== 'ACTIVE' || actor.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('导师端暂未开放，请联系管理员。')
    if (!appointment) throw new Error('预约不存在')
    if (appointment.status !== 'WAIT_FEEDBACK') throw new Error('当前预约还不能提交反馈')
    const now = new Date().toISOString()
    const operationId = text(input?.operationId).trim()
    const serviceRecordId = operationId ? stableOperationId(operationId, 'SR') : `SR-${appointment.id}-${Date.now()}`
    if (database.sessions.some((item) => item.id === serviceRecordId)) return scope(database, actorId)
    const customer = database.customers.find((item) => item.id === appointment.customerId)
    if (!customer) throw new Error('客户不存在')
    const profileUpdates = normalizeProfileUpdates(input.profileUpdates, customer, Boolean(input.profileUpdates?.length))
    const automaticText = automaticProfileText({ profileUpdates }, [input.profileText, input.notes, input.coreNeed].filter(Boolean).join('\n'))
    let serviceRecordCreated = false
    try {
      await createRecord(config.feishu.tables.serviceRecords, mapFields('serviceRecords', { service_record_id: serviceRecordId, customer_id: appointment.customerId, appointment_id: appointment.id, mentor_id: appointment.assignedMentorId || actorId, operator_id: actorId, topic: input.topic, result: input.result, current_core_need: input.coreNeed, is_paid: input.paid, sabc: input.grade, intended_course: input.intendedCourse || '', notes: input.notes, profile_text: input.profileText || '', profile_updates_json: JSON.stringify(profileUpdates), profile_update_confirmed: profileUpdates.length > 0, ai_summary: input.aiSummary || '', ai_status: input.aiStatus || '', ai_next_step: input.aiNextStep || '', mentor_confirmed: true, created_at: now }), { operation: 'service-record.create', operationId: serviceRecordId, customerId: appointment.customerId, entityType: 'serviceRecords', idempotency: { field: mapField('serviceRecords', 'service_record_id'), value: serviceRecordId } })
      serviceRecordCreated = true
    const directUpdates = [
      input.coreNeed && input.coreNeed !== customer.need ? { field: 'current_core_issue', value: input.coreNeed, source: 'MENTOR_CONFIRMED', confidence: 1, confirmed: true } : null,
      input.paid !== customer.paid ? { field: 'paid', value: input.paid, source: 'MENTOR_CONFIRMED', confidence: 1, confirmed: true } : null,
      input.grade !== customer.grade ? { field: 'grade', value: input.grade, source: 'MENTOR_CONFIRMED', confidence: 1, confirmed: true } : null,
      input.intendedCourse !== customer.intendedCourse ? { field: 'intended_course', value: input.intendedCourse, source: 'MENTOR_CONFIRMED', confidence: 1, confirmed: true } : null,
    ].filter(Boolean)
    if (profileUpdates.length || directUpdates.length) await persistCustomerProfile(database, appointment.customerId, [...profileUpdates, ...directUpdates], serviceRecordId, actorId)
    await updateRecord(config.feishu.tables.appointments, appointment._recordId, mapFields('appointments', { followup_info_completed: true, status: 'COMPLETED', completed_at: now }))
    const customerRow = database._rows.customers.find((row) => text(get('customers', row.fields, 'customer_id')) === appointment.customerId)
    if (customerRow) await updateRecord(config.feishu.tables.customers, customerRow.record_id, mapFields('customers', { current_issue: input.coreNeed, is_paid: input.paid, sabc: input.grade, intended_course: input.intendedCourse || '', notes: input.notes, current_core_issue: input.coreNeed, ...(automaticProfileArchivingAllowedForCustomer(appointment.customerId) && automaticText ? { profile_field_meta_json: serializeCustomerDerivedMeta(customer, { automaticProfilePending: automaticProfilePendingMarker(automaticText, actorId, 'SERVICE_RECORD') }) } : {}) }))
      const automaticProfile = automaticText
        ? this.scheduleAutomaticCustomerProfile(actorId, appointment.customerId, automaticText, 'SERVICE_RECORD')
        : { status: 'NOT_REQUIRED' }
      return { ...scope(await this.load(), actorId), automaticProfile }
    } catch (error) {
      if (serviceRecordCreated) Object.assign(error, { code: 'PARTIAL_WRITE', status: 500 })
      throw error
    }
  }

  async createAppointment(input) {
    this.invalidateDatabaseCache()
    let customerId = input.customerId
    const database = await this.load()
    if (!database.customers.some((item) => item.id === customerId)) {
      const normalized = validateManualCustomer({ nickname: input.nickname, phone: input.phone, wechat: input.wechat, situation: input.customerSituation || input.description })
      customerId = `CUS-${Date.now()}`
      await createRecord(config.feishu.tables.customers, mapFields('customers', { customer_id: customerId, nickname: normalized.nickname, phone: normalized.phone, wechat: normalized.wechat, source: '解忧小屋', notes: normalized.situation, created_at: input.createdAt || now(), sabc: 'C', is_paid: false, profile_schema_version: 'v0.5' }), { operation: 'appointment.customer.create', operationId: customerId, customerId, entityType: 'customers', idempotency: { field: mapField('customers', 'customer_id'), value: customerId } })
    }
    const appointmentId = input.requestId || `A-${Date.now()}`
    await createRecord(config.feishu.tables.appointments, mapFields('appointments', { appointment_id: appointmentId, customer_id: customerId, current_issue_description: input.description, expectation: input.expectation, submitted_at: input.submittedAt || new Date().toISOString(), status: 'WAIT_ASSIGN', assigned_mentor_id: '', followup_handled: false, followup_info_completed: false, created_at: input.createdAt || new Date().toISOString(), case_source: input.caseSource || input.source || 'JIEYOU_APPOINTMENT' }), { operation: 'appointment.create', operationId: appointmentId, customerId, entityType: 'appointments', idempotency: { field: mapField('appointments', 'appointment_id'), value: appointmentId } })
    return this.load()
  }

  async teamSnapshot(actorId, statusFilter = '') {
    const database = await this.customerDirectory(actorId)
    const actor = database.staff.find((item) => item.id === actorId)
    if (actor?.permissionRole !== 'ADMIN' || actor.loginEnabled !== true) throw new Error('无权查看团队数据')
    const all = await this.loadDirectory()
    return all.staff.filter((item) => item.permissionRole === 'MENTOR' && (!statusFilter || item.status === statusFilter)).map((mentor) => {
      const assignedCustomers = all.customers.filter((item) => customerBelongsToStaff(item, mentor.id))
      return { mentor, customerCount: assignedCustomers.length, customerPreviews: assignedCustomers.slice(0, 6).map((customer) => ({ id: customer.id, name: customer.name, initials: customer.initials, need: customer.need })) }
    })
  }

  async dashboardSnapshot(actorId) {
    const database = await this.customerDirectory(actorId)
    if (database.staff.find((item) => item.id === actorId)?.permissionRole !== 'ADMIN' || database.staff.find((item) => item.id === actorId)?.loginEnabled !== true) throw new Error('无权查看数据看板')
    const all = await this.loadDirectory()
    const currentMonth = new Date()
    const monthKeys = Array.from({ length: 3 }, (_, index) => {
      const month = new Date(Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() - (2 - index), 1))
      return month.toISOString().slice(0, 7)
    })
    const customerTrend = monthKeys.map((monthKey) => ({ label: monthKey.slice(5), value: all.customers.filter((item) => item.createdAt.startsWith(monthKey)).length }))
    const currentMonthKey = monthKeys[2]
    return { customerCount: all.customers.length, monthNewCustomers: all.customers.filter((item) => item.createdAt.startsWith(currentMonthKey)).length, paidCustomers: all.customers.filter((item) => item.paid).length, mentorCount: all.staff.filter((item) => item.permissionRole === 'MENTOR').length, recentCustomers: all.customers.slice(0, 5) }
  }
}
