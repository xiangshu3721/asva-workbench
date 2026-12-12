import { beforeEach, describe, expect, it, vi } from 'vitest'

const writes = vi.hoisted(() => ({ createRecord: vi.fn(), updateRecord: vi.fn() }))
vi.mock('./feishu.mjs', async (importOriginal) => ({ ...(await importOriginal()), createRecord: writes.createRecord, updateRecord: writes.updateRecord }))

const { FeishuRepository } = await import('./repository.mjs')
const { config } = await import('./config.mjs')
const { read: readField } = await import('./field-mapping.mjs')

const product = (id, active = true) => ({ id, name: id, status: active ? '在售' : '已下架', active })
const enrollment = (productId, status = 'ACTIVE', extra = {}) => ({ id: `ENR-${productId}`, customerId: 'CUS-SYNTH', productId, status, paymentStatus: 'PAID', paid: true, amount: 288, enrolledAt: '2025-02-03T01:02:00.000Z', paidAt: '2025-02-04T01:02:00.000Z', _recordId: `REC-${productId}`, ...extra })
const database = (enrollments = [], products = [product('P1'), product('P2'), product('P3')]) => ({ staff: [{ id: 'ADMIN', permissionRole: 'ADMIN', status: 'ACTIVE', loginEnabled: true }, { id: 'MENTOR', permissionRole: 'MENTOR', status: 'ACTIVE', loginEnabled: true }], customers: [{ id: 'CUS-SYNTH' }], products, enrollments, profileChanges: [], appointments: [], sessions: [], followups: [], sourceRecords: [], evidenceItems: [], profileUpdateProposals: [], evidenceConflicts: [], _rows: {} })

function setup(initial) {
  config.feishu.tables.enrollments = 'tbl-enrollments-test'
  const db = structuredClone(initial)
  writes.createRecord.mockImplementation(async (_table, fields, options = {}) => {
    return { record: { record_id: `REC-${readField('enrollments', fields, 'product_id')}` } }
  })
  writes.updateRecord.mockImplementation(async (_table, recordId, fields) => {
    const item = db.enrollments.find((row) => row._recordId === recordId)
    Object.assign(item, { status: readField('enrollments', fields, 'status') || item.status, paymentStatus: readField('enrollments', fields, 'payment_status') || item.paymentStatus, paid: readField('enrollments', fields, 'paid') ?? item.paid, amount: readField('enrollments', fields, 'amount') ?? item.amount, enrolledAt: readField('enrollments', fields, 'enrolled_at') || item.enrolledAt, paidAt: readField('enrollments', fields, 'paid_at') || item.paidAt })
  })
  const repo = new FeishuRepository({ authRepository: {} })
  repo.load = async () => db
  repo.loadAfterWrite = async () => db
  return { repo, db }
}

beforeEach(() => { writes.createRecord.mockReset(); writes.updateRecord.mockReset() })

describe('enrollment edit reliability', () => {
  it('adds a course, cancels it, and safely retries an interrupted save without duplicate enrollment', async () => {
    const { repo, db } = setup(database([enrollment('P1')]))
    await repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [{ productId: 'P1' }, { productId: 'P2' }], 'op-add')
    expect(db.enrollments.filter((item) => item.status !== 'CANCELLED').map((item) => item.productId).sort()).toEqual(['P1', 'P2'])
    await repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [{ productId: 'P1' }], 'op-cancel')
    expect(db.enrollments.find((item) => item.productId === 'P2').status).toBe('CANCELLED')
    writes.createRecord.mockImplementationOnce(async (_table, fields) => ({ record: { record_id: `REC-${readField('enrollments', fields, 'product_id')}` } })).mockRejectedValueOnce(new Error('synthetic partial failure'))
    await expect(repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [{ productId: 'P1' }, { productId: 'P2' }, { productId: 'P3' }], 'op-retry')).rejects.toThrow('synthetic partial failure')
    await repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [{ productId: 'P1' }, { productId: 'P2' }, { productId: 'P3' }], 'op-retry')
    expect(db.enrollments.filter((item) => item.status !== 'CANCELLED' && item.productId === 'P3')).toHaveLength(1)
  })

  it('restores cancelled course payment metadata and permits retaining or cancelling discontinued courses', async () => {
    const { repo, db } = setup(database([enrollment('P2', 'CANCELLED')], [product('P1'), product('P2', false)]))
    await repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [{ productId: 'P2' }], 'op-restore')
    expect(db.enrollments[0]).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID', amount: 288 })
    expect(new Date(db.enrollments[0].enrolledAt).toISOString()).toBe('2025-02-03T01:02:00.000Z')
    await repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [], 'op-remove')
    expect(db.enrollments[0].status).toBe('CANCELLED')
    await expect(repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [{ productId: 'P3' }], 'op-down')).rejects.toMatchObject({ code: 'INVALID_ENROLLMENTS', status: 400 })
  })

  it('allows assigned mentors to add and cancel enrollments without altering payment metadata', async () => {
    const initial = database([enrollment('P1')])
    initial.customers[0].mentorId = 'MENTOR'
    const { repo, db } = setup(initial)
    await repo.updateCustomerEnrollments('MENTOR', 'CUS-SYNTH', [{ productId: 'P1' }, { productId: 'P2' }], 'mentor-add')
    expect(db.enrollments.filter((item) => item.status !== 'CANCELLED').map((item) => item.productId).sort()).toEqual(['P1', 'P2'])
    await repo.updateCustomerEnrollments('MENTOR', 'CUS-SYNTH', [{ productId: 'P1' }], 'mentor-cancel')
    expect(db.enrollments.find((item) => item.productId === 'P2').status).toBe('CANCELLED')
    expect(db.enrollments.find((item) => item.productId === 'P1')).toMatchObject({ paymentStatus: 'PAID', amount: 288 })
  })

  it('denies other mentors, inactive or disabled accounts, and mentor payment edits before writes', async () => {
    const initial = database([enrollment('P1')])
    initial.customers[0].mentorId = 'OTHER'
    initial.staff.push({ id: 'OTHER', permissionRole: 'MENTOR', status: 'INACTIVE', loginEnabled: true })
    const { repo, db } = setup(initial)
    await expect(repo.updateCustomerEnrollments('MENTOR', 'CUS-SYNTH', [], 'other-customer')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    await expect(repo.updateCustomerEnrollments('OTHER', 'CUS-SYNTH', [], 'inactive')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    db.staff.find((item) => item.id === 'OTHER').status = 'ACTIVE'
    db.staff.find((item) => item.id === 'OTHER').loginEnabled = false
    await expect(repo.updateCustomerEnrollments('OTHER', 'CUS-SYNTH', [], 'disabled')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    db.staff.find((item) => item.id === 'OTHER').loginEnabled = true
    await expect(repo.updateCustomerEnrollments('OTHER', 'CUS-SYNTH', [{ productId: 'P1', amount: 1 }], 'payment')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    expect(writes.createRecord).not.toHaveBeenCalled()
    expect(writes.updateRecord).not.toHaveBeenCalled()
    await repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', [], 'admin-other')
    expect(db.enrollments[0].status).toBe('CANCELLED')
  })

  it('rejects unassigned mentors and malformed enrollment payloads', async () => {
    const { repo } = setup(database())
    await expect(repo.updateCustomerEnrollments('MENTOR', 'CUS-SYNTH', [], 'op-deny')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    for (const invalid of [undefined, null, {}, [{ productId: '' }], [{ productId: 'P1', unexpected: true }]]) await expect(repo.updateCustomerEnrollments('ADMIN', 'CUS-SYNTH', invalid, 'op-invalid')).rejects.toMatchObject({ code: 'INVALID_ENROLLMENTS', status: 400 })
  })
})
