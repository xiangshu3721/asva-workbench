import type { Customer, Staff } from './domain'
import type { SourceRecord } from './clientApi'

export type CustomerInputHistoryRecord = {
  id: string
  customerId: string
  submittedAt: string | null
  displayTime: string
  topic: string
  rawText: string
  rawTextAvailable: boolean
  rawTextAccessible: boolean
  rawTextNote?: string
  operator: string
  kind: '首次录入' | '资料更新'
  sortTime: number
}

const genericTitles = new Set(['客户补充资料', '档案记录', '文字资料'])
const automaticSourcePrefix = 'AUTO_PROFILE_ORGANIZE:'
const manualSubmissionMarker = 'SOURCE_ORIGIN:MANUAL_SUBMISSION'

function normalizeText(value: unknown) {
  return String(value || '').replace(/\r\n/g, '\n').trim()
}

function sourceNotes(source: SourceRecord) {
  return normalizeText((source as SourceRecord & { notes?: string }).notes)
}

function isCustomerSaveSource(source: SourceRecord) {
  return sourceNotes(source).includes('CUSTOMER_SAVE')
}

function isAutomaticSource(source: SourceRecord) {
  return sourceNotes(source).startsWith(automaticSourcePrefix)
}

function isManualSubmission(source: SourceRecord) {
  return !isHistoricalRepairSource(source) && sourceNotes(source).includes(manualSubmissionMarker)
}

function isHistoricalRepairSource(source: SourceRecord) {
  const operationId = normalizeText(source.operationId)
  return sourceNotes(source).includes('HISTORICAL_REPAIR') || operationId.startsWith('customer-initial-profile-')
}

function isHistorySource(source: SourceRecord) {
  // CUSTOMER_SAVE is the durable first-entry Source created by customer
  // creation. Subsequent automatic snapshots are not business submissions;
  // only explicitly marked manual Source submissions enter this history.
  return isCustomerSaveSource(source) || isManualSubmission(source) || !isAutomaticSource(source)
}

function sourceTime(source: SourceRecord) {
  return source.uploadedAt || source.createdAt || source.occurredAt || null
}

function validTime(value: string | null | undefined) {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

export function formatBeijingMinute(value: string | null | undefined) {
  const time = validTime(value)
  if (time === null) return '未知时间'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(time)).replace(/\//g, '-')
}

function conciseTopic(source: SourceRecord) {
  const title = normalizeText(source.title)
  if (title && !genericTitles.has(title)) return title
  return '资料更新'
}

function operatorName(source: SourceRecord, staff: ReadonlyArray<Pick<Staff, 'id' | 'name'>>) {
  const uploadedBy = normalizeText(source.uploadedBy)
  return staff.find((item) => item.id === uploadedBy)?.name || '未知'
}

function sourceRecord(source: SourceRecord, staff: ReadonlyArray<Pick<Staff, 'id' | 'name'>>, customer: Customer): CustomerInputHistoryRecord {
  const submittedAt = sourceTime(source)
  const sortTime = validTime(submittedAt) ?? 0
  const rawText = normalizeText(source.rawText)
  const initial = isCustomerSaveSource(source)
  return {
    id: source.id,
    customerId: customer.id,
    submittedAt,
    displayTime: formatBeijingMinute(submittedAt),
    topic: initial ? '首次录入资料' : conciseTopic(source),
    rawText,
    rawTextAvailable: source.rawTextAvailable ?? Boolean(rawText),
    rawTextAccessible: source.rawTextAccessible ?? source.rawText !== undefined,
    rawTextNote: undefined,
    operator: operatorName(source, staff),
    kind: initial ? '首次录入' : '资料更新',
    sortTime,
  }
}

function initialFallback(customer: Customer, source?: SourceRecord, rawTextNote?: string, allowCustomerNotes = false): CustomerInputHistoryRecord {
  const submittedAt = customer.createdAt || null
  const rawText = normalizeText(source?.rawText) || (allowCustomerNotes ? normalizeText(customer.notes) : '')
  return {
    id: source?.id || `customer-initial-${customer.id}`,
    customerId: customer.id,
    submittedAt,
    displayTime: formatBeijingMinute(submittedAt),
    topic: rawText ? '首次录入资料' : '首次录入资料（原始材料未留存）',
    rawText,
    rawTextAvailable: Boolean(rawText),
    rawTextAccessible: source ? (source.rawTextAccessible ?? source.rawText !== undefined) : Boolean(rawText),
    rawTextNote,
    operator: customer.createdByName || '未知',
    kind: '首次录入',
    sortTime: validTime(submittedAt) ?? 0,
  }
}

export function buildCustomerInputHistory(customer: Customer, sources: readonly SourceRecord[], staff: ReadonlyArray<Pick<Staff, 'id' | 'name'>> = []) {
  const seen = new Set<string>()
  const customerSources = sources
    .filter((source) => source.customerId === customer.id && source.id && isHistorySource(source))
    .filter((source) => !seen.has(source.id) && seen.add(source.id))
  const orderedSources = sources
    .filter((source) => source.customerId === customer.id && source.id)
    .sort((left, right) => (validTime(sourceTime(left)) ?? Number.MAX_SAFE_INTEGER) - (validTime(sourceTime(right)) ?? Number.MAX_SAFE_INTEGER) || left.id.localeCompare(right.id))
  const hasUsableRaw = (source: SourceRecord) => Boolean(normalizeText(source.rawText)) && source.rawTextAvailable !== false
  const explicitInitial = orderedSources.find((source) => isCustomerSaveSource(source) && hasUsableRaw(source))
  const initialMarkerSource = orderedSources.find((source) => isCustomerSaveSource(source))
  const firstRawSource = orderedSources.find((source) => hasUsableRaw(source) && !isHistoricalRepairSource(source) && !isManualSubmission(source))
  const initialSource = explicitInitial || firstRawSource || initialMarkerSource
  const initialSourceIsExact = Boolean(explicitInitial)
  const canUseCustomerNotes = Boolean(normalizeText(customer.notes)) && !orderedSources.some((source) => isManualSubmission(source))
  const initialNote = initialSourceIsExact
    ? undefined
    : initialSource && hasUsableRaw(initialSource)
      ? '历史资料原文已找到，但无法确认它是否就是首次提交，未将 Source 的归档时间和人员冒充建档信息。'
      : canUseCustomerNotes
        ? '当前客户备注仍可能是累计资料，无法区分历史批次。'
        : initialSource
          ? '首次录入 Source 已找到，但原始材料未留存。'
          : undefined
  const records = customerSources
    .filter((source) => !initialSource || source.id !== initialSource.id)
    .map((source) => sourceRecord(source, staff, customer))
  if (initialSource || canUseCustomerNotes || !records.some((record) => record.kind === '首次录入')) records.push(initialFallback(customer, initialSource, initialNote, canUseCustomerNotes))
  return records.sort((left, right) => right.sortTime - left.sortTime || right.id.localeCompare(left.id))
}
