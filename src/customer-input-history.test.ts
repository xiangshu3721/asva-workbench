import { describe, expect, it } from 'vitest'
import type { Customer } from './domain'
import type { SourceRecord } from './clientApi'
import { buildCustomerInputHistory, formatBeijingMinute } from './customer-input-history'

const customer = { id: 'CUS-HISTORY-1', createdAt: '2026-12-09T00:00:00.000Z', createdByName: '创建人', name: '客户', notes: '首次资料' } as Customer
const source = (id: string, uploadedAt: string, rawText: string, notes = 'AUTO_PROFILE_ORGANIZE:CUSTOMER_UPDATE\nSOURCE_ORIGIN:MANUAL_SUBMISSION') => ({ id, customerId: customer.id, uploadedAt, rawText, title: '客户补充资料', notes, uploadedBy: 'STAFF-1', processingStatus: 'UPLOADED' } as SourceRecord)

describe('customer input history', () => {
  it('uses Beijing minute precision and keeps same-text submissions with different IDs', () => {
    expect(formatBeijingMinute('2026-12-09T00:00:00.000Z')).toBe('2026-12-09 08:00')
    const records = buildCustomerInputHistory(customer, [source('SRC-2', '2026-12-10T01:02:00.000Z', '同一份资料'), source('SRC-1', '2026-12-09T01:02:00.000Z', '同一份资料')], [{ id: 'STAFF-1', name: '录入人' }])
    expect(records.filter((record) => record.kind === '资料更新')).toHaveLength(2)
    expect(records.slice(0, 2).map((record) => record.id)).toEqual(['SRC-2', 'SRC-1'])
    expect(records[0]).toMatchObject({ rawText: '同一份资料', operator: '录入人', kind: '资料更新' })
    expect(records[0].topic).toBe('资料更新')
  })

  it('keeps an initial fallback with explicit unknown operator when source history is absent', () => {
    const [record] = buildCustomerInputHistory({ ...customer, createdByName: '', notes: '' }, [], [])
    expect(record).toMatchObject({ id: 'customer-initial-CUS-HISTORY-1', kind: '首次录入', operator: '未知', topic: '首次录入资料（原始材料未留存）', rawText: '', rawTextAvailable: false })
  })

  it('does not infer an initial raw material from the customer notes after a later update', () => {
    const records = buildCustomerInputHistory({ ...customer, notes: '后续修改后的 notes' }, [source('SRC-UPDATE', '2026-12-10T01:02:00.000Z', '后续修改后的 notes')], [])
    expect(records.find((record) => record.id === 'SRC-UPDATE')).toMatchObject({ kind: '资料更新', rawText: '后续修改后的 notes' })
    expect(records.find((record) => record.id === 'customer-initial-CUS-HISTORY-1')).toMatchObject({ kind: '首次录入', rawTextAvailable: false })
  })

  it('does not turn automatic customer-update snapshots into business history', () => {
    const records = buildCustomerInputHistory(customer, [source('SRC-AUTO', '2026-12-10T01:02:00.000Z', '累计 notes 快照', 'AUTO_PROFILE_ORGANIZE:CUSTOMER_UPDATE')], [])
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ kind: '首次录入', rawText: '累计 notes 快照', rawTextAvailable: true, topic: '首次录入资料' })
    expect(records[0].rawTextNote).toContain('无法确认它是否就是首次提交')
  })

  it('does not turn an administrator historical repair Source into a submission', () => {
    const records = buildCustomerInputHistory(customer, [{ ...source('SRC-REPAIR', '2026-12-10T01:02:00.000Z', '管理员补归档资料', 'AUTO_PROFILE_ORGANIZE:HISTORICAL_REPAIR') }], [])
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ id: 'customer-initial-CUS-HISTORY-1', kind: '首次录入', rawText: '首次资料', rawTextAvailable: true })
    expect(records[0].rawText).not.toBe('管理员补归档资料')
  })

  it('keeps permission-protected raw material distinct from missing raw material', () => {
    const records = buildCustomerInputHistory(customer, [{ ...source('SRC-PROTECTED', '2026-12-10T01:02:00.000Z', '', 'SOURCE_ORIGIN:MANUAL_SUBMISSION'), rawText: '', rawTextAvailable: true, rawTextAccessible: false }], [])
    expect(records[0]).toMatchObject({ rawTextAvailable: true, rawTextAccessible: false })
  })

  it('recognizes a durable CUSTOMER_SAVE source as the initial submission', () => {
    const records = buildCustomerInputHistory(customer, [source('SRC-INITIAL', '2026-12-09T00:01:00.000Z', '真正的首次原文', 'AUTO_PROFILE_ORGANIZE:CUSTOMER_SAVE')], [])
    expect(records[0]).toMatchObject({ id: 'SRC-INITIAL', kind: '首次录入', rawText: '真正的首次原文' })
  })

  it('uses current notes only as an explicitly qualified fallback when no Source exists', () => {
    const records = buildCustomerInputHistory({ ...customer, notes: '当前累计备注' }, [], [])
    expect(records[0]).toMatchObject({ kind: '首次录入', rawText: '当前累计备注', rawTextAvailable: true, topic: '首次录入资料' })
    expect(records[0].rawTextNote).toContain('当前客户备注')
  })

  it('uses qualified current notes when a legacy initial Source exists without raw text', () => {
    const records = buildCustomerInputHistory({ ...customer, notes: '历史客户累计资料' }, [{ ...source('SRC-LEGACY-NO-RAW', '2026-12-09T00:01:00.000Z', '', 'AUTO_PROFILE_ORGANIZE:CUSTOMER_SAVE') }], [])
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ id: 'SRC-LEGACY-NO-RAW', kind: '首次录入', rawText: '历史客户累计资料', rawTextAvailable: true })
    expect(records[0].rawTextNote).toContain('累计资料')
  })

  it('keeps later manual submissions as updates while using the earliest legacy Source only for the initial fallback', () => {
    const records = buildCustomerInputHistory(customer, [
      source('SRC-LEGACY', '2026-12-10T01:00:00.000Z', '历史首次资料', 'AUTO_PROFILE_ORGANIZE:CUSTOMER_UPDATE'),
      source('SRC-MANUAL', '2026-12-11T01:00:00.000Z', '后续人工资料'),
    ], [])
    expect(records).toHaveLength(2)
    expect(records.find((record) => record.id === 'SRC-LEGACY')).toMatchObject({ rawText: '历史首次资料', kind: '首次录入' })
    expect(records.find((record) => record.id === 'SRC-MANUAL')).toMatchObject({ rawText: '后续人工资料', kind: '资料更新' })
  })
})
