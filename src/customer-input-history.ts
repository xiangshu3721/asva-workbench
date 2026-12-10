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
  operator: string
  kind: '首次录入' | '资料更新'
  sortTime: number
}

const genericTitles = new Set(['客户补充资料', '档案记录', '文字资料'])

function normalizeText(value: unknown) {
  return String(value || '').replace(/\r\n/g, '\n').trim()
}

function sourceNotes(source: SourceRecord) {
  return normalizeText((source as SourceRecord & { notes?: string }).notes)
}

function isCustomerSaveSource(source: SourceRecord) {
  return sourceNotes(source).includes('CUSTOMER_SAVE')
}

function isCustomerUpdateSource(source: SourceRecord) {
  return sourceNotes(source).includes('CUSTOMER_UPDATE')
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
  const rawText = normalizeText(source.rawText)
  const firstLine = rawText.split('\n').map((line) => line.trim()).find(Boolean) || ''
  const firstSentence = firstLine.split(/[。！？!?]/)[0].trim()
  if (firstSentence) return firstSentence.length > 32 ? `${firstSentence.slice(0, 32)}…` : firstSentence
  return '待整理'
}

function operatorName(source: SourceRecord, staff: ReadonlyArray<Pick<Staff, 'id' | 'name'>>) {
  const uploadedBy = normalizeText(source.uploadedBy)
  return staff.find((item) => item.id === uploadedBy)?.name || '未知'
}

function sourceRecord(source: SourceRecord, staff: ReadonlyArray<Pick<Staff, 'id' | 'name'>>, customer: Customer): CustomerInputHistoryRecord {
  const submittedAt = sourceTime(source)
  const sortTime = validTime(submittedAt) ?? 0
  const rawText = normalizeText(source.rawText)
  const initial = isCustomerSaveSource(source) || (!isCustomerUpdateSource(source) && Boolean(customer.notes) && rawText === normalizeText(customer.notes))
  return {
    id: source.id,
    customerId: customer.id,
    submittedAt,
    displayTime: formatBeijingMinute(submittedAt),
    topic: initial ? '首次录入资料' : conciseTopic(source),
    rawText,
    rawTextAvailable: source.rawText !== undefined,
    operator: operatorName(source, staff),
    kind: initial ? '首次录入' : '资料更新',
    sortTime,
  }
}

function initialFallback(customer: Customer): CustomerInputHistoryRecord {
  const submittedAt = customer.createdAt || null
  const rawText = normalizeText(customer.notes)
  return {
    id: `customer-initial-${customer.id}`,
    customerId: customer.id,
    submittedAt,
    displayTime: formatBeijingMinute(submittedAt),
    topic: rawText ? '首次录入资料' : '首次录入资料（待整理）',
    rawText,
    rawTextAvailable: true,
    operator: customer.createdByName || '未知',
    kind: '首次录入',
    sortTime: validTime(submittedAt) ?? 0,
  }
}

export function buildCustomerInputHistory(customer: Customer, sources: readonly SourceRecord[], staff: ReadonlyArray<Pick<Staff, 'id' | 'name'>> = []) {
  const seen = new Set<string>()
  const records = sources
    .filter((source) => source.customerId === customer.id && source.id)
    .filter((source) => !seen.has(source.id) && seen.add(source.id))
    .map((source) => sourceRecord(source, staff, customer))
  if (!records.some((record) => record.kind === '首次录入')) records.push(initialFallback(customer))
  return records.sort((left, right) => right.sortTime - left.sortTime || right.id.localeCompare(left.id))
}
