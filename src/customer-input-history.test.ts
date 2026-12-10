import { describe, expect, it } from 'vitest'
import type { Customer } from './domain'
import type { SourceRecord } from './clientApi'
import { buildCustomerInputHistory, formatBeijingMinute } from './customer-input-history'

const customer = { id: 'CUS-HISTORY-1', createdAt: '2026-12-09T00:00:00.000Z', createdByName: '创建人', name: '客户', notes: '首次资料' } as Customer
const source = (id: string, uploadedAt: string, rawText: string, notes = 'AUTO_PROFILE_ORGANIZE:CUSTOMER_UPDATE') => ({ id, customerId: customer.id, uploadedAt, rawText, title: '客户补充资料', notes, uploadedBy: 'STAFF-1', processingStatus: 'UPLOADED' } as SourceRecord)

describe('customer input history', () => {
  it('uses Beijing minute precision and keeps same-text submissions with different IDs', () => {
    expect(formatBeijingMinute('2026-12-09T00:00:00.000Z')).toBe('2026-12-09 08:00')
    const records = buildCustomerInputHistory(customer, [source('SRC-2', '2026-12-10T01:02:00.000Z', '同一份资料'), source('SRC-1', '2026-12-09T01:02:00.000Z', '同一份资料')], [{ id: 'STAFF-1', name: '录入人' }])
    expect(records.filter((record) => record.kind === '资料更新')).toHaveLength(2)
    expect(records.slice(0, 2).map((record) => record.id)).toEqual(['SRC-2', 'SRC-1'])
    expect(records[0]).toMatchObject({ rawText: '同一份资料', operator: '录入人', kind: '资料更新' })
  })

  it('keeps an initial fallback with explicit unknown operator when source history is absent', () => {
    const [record] = buildCustomerInputHistory({ ...customer, createdByName: '' }, [], [])
    expect(record).toMatchObject({ id: 'customer-initial-CUS-HISTORY-1', kind: '首次录入', operator: '未知', rawText: '首次资料' })
  })
})
