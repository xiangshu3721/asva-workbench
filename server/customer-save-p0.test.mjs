import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tableIds: {
    customers: 'tbl-p0-customers',
    staff: 'tbl-p0-staff',
    products: 'tbl-p0-products',
    enrollments: 'tbl-p0-enrollments',
    profileChanges: 'tbl-p0-profile-changes',
    sourceRecords: 'tbl-p0-sources',
    evidenceItems: 'tbl-p0-evidence',
    profileUpdateProposals: 'tbl-p0-proposals',
    evidenceConflicts: 'tbl-p0-conflicts',
  },
  tables: new Map(),
  nextRecordId: 1,
  createCalls: [],
  getRecordCalls: [],
  updateCalls: [],
  listCalls: [],
  createFailure: null,
  createAfterWriteFailure: null,
  readbackFailures: 0,
  commitUpdateFailures: 0,
  updateFailure: null,
}))

const clone = (value) => typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value))
const table = (tableId) => {
  if (!state.tables.has(tableId)) state.tables.set(tableId, new Map())
  return state.tables.get(tableId)
}
const rowFields = (row) => row?.fields || {}

vi.mock('./feishu.mjs', async () => {
  const actual = await vi.importActual('./feishu.mjs')
  const unavailable = (message) => new actual.FeishuUnavailableError(message, { code: 'FEISHU_NETWORK', retryable: true })
  return {
    ...actual,
    listRecords: async (tableId) => {
      state.listCalls.push(tableId)
      return [...table(tableId).values()].map(clone)
    },
    getRecord: async (tableId, recordId) => {
      state.getRecordCalls.push([tableId, recordId])
      if (state.readbackFailures > 0) {
        state.readbackFailures -= 1
        throw unavailable('模拟写入后回读超时')
      }
      const row = table(tableId).get(recordId)
      return row ? clone(row) : null
    },
    createRecord: async (tableId, fields, context = {}) => {
      state.createCalls.push({ tableId, fields: clone(fields), context })
      if (state.createFailure) throw state.createFailure
      const idempotency = context.idempotency
      if (idempotency?.field) {
        const existing = [...table(tableId).values()].find((row) => String(rowFields(row)[idempotency.field] ?? '') === String(idempotency.value))
        if (existing) return { record: clone(existing), idempotency_recovered: true }
      }
      const recordId = `rec-p0-${state.nextRecordId++}`
      const row = { record_id: recordId, fields: clone(fields) }
      table(tableId).set(recordId, row)
      if (state.createAfterWriteFailure) {
        const error = state.createAfterWriteFailure
        state.createAfterWriteFailure = null
        throw error
      }
      return { record: clone(row) }
    },
    updateRecord: async (tableId, recordId, fields) => {
      state.updateCalls.push([tableId, recordId])
      if (state.updateFailure) throw state.updateFailure
      // R048.11: 仅拦截 COMMITTED 状态写入,允许 PERSISTED 写入通过
      // 因为现在 PERSISTED 写入是同步的,必须成功
      if (state.commitUpdateFailures > 0) {
        const metaField = fields['档案字段元数据']
        let isCommittedWrite = false
        if (metaField) {
          try {
            const meta = JSON.parse(String(metaField))
            const mutationStates = meta._mutation_states || {}
            isCommittedWrite = Object.values(mutationStates).some((s) => s.status === 'COMMITTED')
          } catch {
            // Ignore parse errors
          }
        }
        if (isCommittedWrite) {
          state.commitUpdateFailures -= 1
          throw unavailable('模拟 COMMITTED 状态更新失败')
        }
      }
      const row = table(tableId).get(recordId)
      if (!row) throw unavailable('模拟更新记录不存在')
      row.fields = { ...rowFields(row), ...clone(fields) }
      return { record: clone(row) }
    },
  }
})

process.env.APP_ENV = 'mock'
process.env.ASVA_ENVIRONMENT = 'mock'
process.env.DATA_MODE = 'mock'
process.env.ASVA_CONFIG_DIR = '/nonexistent/asva-p0-test-config'
process.env.FEISHU_CUSTOMERS_TABLE_ID = state.tableIds.customers
process.env.FEISHU_STAFF_TABLE_ID = state.tableIds.staff
process.env.FEISHU_PRODUCTS_TABLE_ID = state.tableIds.products
process.env.FEISHU_ENROLLMENTS_TABLE_ID = state.tableIds.enrollments
process.env.FEISHU_PROFILE_CHANGES_TABLE_ID = state.tableIds.profileChanges
process.env.FEISHU_SOURCE_RECORDS_TABLE_ID = state.tableIds.sourceRecords
process.env.FEISHU_EVIDENCE_ITEMS_TABLE_ID = state.tableIds.evidenceItems
process.env.FEISHU_PROFILE_UPDATE_PROPOSALS_TABLE_ID = state.tableIds.profileUpdateProposals
process.env.FEISHU_EVIDENCE_CONFLICTS_TABLE_ID = state.tableIds.evidenceConflicts

const { FeishuRepository, customerIdForOperation } = await import('./repository.mjs')
const { config } = await import('./config.mjs')
const { FeishuUnavailableError, createFeishuGateway } = await import('./feishu.mjs')
const { fields } = await import('./field-mapping.mjs')

const seed = () => {
  state.tables.clear()
  state.createCalls = []
  state.getRecordCalls = []
  state.updateCalls = []
  state.listCalls = []
  state.createFailure = null
  state.createAfterWriteFailure = null
  state.readbackFailures = 0
  state.commitUpdateFailures = 0
    state.updateFailure = null
  const put = (tableId, recordId, values) => table(tableId).set(recordId, { record_id: recordId, fields: fields(tableId === state.tableIds.customers ? 'customers' : tableId === state.tableIds.staff ? 'staff' : tableId === state.tableIds.products ? 'products' : tableId === state.tableIds.enrollments ? 'enrollments' : 'profileChanges', values) })
  put(state.tableIds.staff, 'rec-staff-1', { staff_id: 'MENTOR-1', nickname: 'P0 导师', permission_role: 'MENTOR', status: 'ACTIVE', login_enabled: true })
  put(state.tableIds.staff, 'rec-staff-2', { staff_id: 'MENTOR-2', nickname: 'P0 其他导师', permission_role: 'MENTOR', status: 'ACTIVE', login_enabled: true })
  put(state.tableIds.staff, 'rec-admin-1', { staff_id: 'ADMIN-1', nickname: 'P0 管理员', permission_role: 'ADMIN', status: 'ACTIVE', login_enabled: true })
  put(state.tableIds.products, 'rec-product-1', { product_id: 'PRODUCT-1', product_name: 'P0 合成课程', status: '在售' })
}

const customerRows = () => [...table(state.tableIds.customers).values()]
const rowFor = (customerId) => customerRows().find((row) => String(rowFields(row)['客户ID'] ?? '') === customerId)
const mutationOf = (row, operationId) => {
  try { return JSON.parse(String(rowFields(row)['档案字段元数据'] || '{}'))._mutation_states?.[operationId] || null } catch { return null }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
const waitForMutationStatus = async (operationId, status = 'COMMITTED') => {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    const row = customerRows().find((item) => mutationOf(item, operationId)?.status === status)
    if (row) return row
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`mutation ${operationId} did not reach ${status}`)
}
const input = (operationId, overrides = {}) => ({
  operationId,
  nickname: 'P0 合成客户',
  phone: '13900000001',
  wechat: '',
  introducer: '',
  situation: '',
  needsFollowup: false,
  mentorId: null,
  source: 'P0',
  caseSource: 'SYNTHETIC',
  enrollments: [],
  ...overrides,
})

function createSyntheticIdentityGuard({ failCommit = false } = {}) {
  const rows = new Map()
  const operations = new Map()
  let commitFailures = failCommit ? 1 : 0
  const keyFor = (type, value) => `${type}:${String(value || '').trim().toLowerCase()}`
  const keysFor = ({ phone = '', wechat = '' } = {}) => [['phone', phone], ['wechat', wechat]].filter(([, value]) => value).map(([type, value]) => ({ type, hash: keyFor(type, value) }))
  const sameKeys = (left, right) => left.length === right.length && left.every((key) => right.some((other) => other.type === key.type && other.hash === key.hash))
  return {
    rows,
    operations,
    configured: () => true,
    identityKeys: keysFor,
    async claim({ operationId, customerId, actorId, phone, wechat }) {
      const keys = keysFor({ phone, wechat })
      const operation = operations.get(operationId)
      if (operation && (operation.customerId !== customerId || operation.actorId !== actorId || !sameKeys(operation.keys, keysFor({ phone, wechat })))) return { status: 'OPERATION_CONFLICT' }
      if (operation?.status === 'COMMITTED') return { status: 'IDEMPOTENT', reservationStatus: 'COMMITTED', operationId, customerId, keys }
      const operationRows = [...rows.values()].filter((row) => row.operationId === operationId)
      if (operationRows.length) {
        const operationKeys = [...new Map([...operationRows, ...[...rows.values()].filter((row) => row.customerId === customerId && row.status === 'COMMITTED')].map((row) => [`${row.type}:${row.hash}`, { type: row.type, hash: row.hash }])).values()]
        if (operationRows.some((row) => row.customerId !== customerId || row.actorId !== actorId) || !sameKeys(operationKeys, keys)) return { status: 'OPERATION_CONFLICT' }
        return { status: 'IDEMPOTENT', reservationStatus: operationRows.every((row) => row.status === 'COMMITTED') ? 'COMMITTED' : 'RESERVED', operationId, customerId, keys }
      }
      const conflicts = keys.map((key) => [...rows.values()].find((row) => row.type === key.type && row.hash === key.hash && (row.customerId !== customerId || row.status === 'RESERVED'))).filter(Boolean)
      if (conflicts.length) return { status: new Set(conflicts.map((row) => row.customerId)).size > 1 ? 'CONFLICT' : 'DUPLICATE', matches: conflicts.map((row) => ({ type: row.type, customerId: row.customerId })) }
      for (const key of keys) if (![...rows.values()].some((row) => row.type === key.type && row.hash === key.hash)) rows.set(`${key.type}:${key.hash}`, { ...key, operationId, customerId, actorId, status: 'RESERVED' })
      operations.set(operationId, { operationId, customerId, actorId, keys, status: 'RESERVED' })
      return { status: 'CLAIMED', operationId, customerId, keys }
    },
    async status({ operationId, customerId, actorId }) {
      const operationRows = [...rows.values()].filter((row) => row.operationId === operationId)
      if (operationRows.some((row) => row.customerId !== customerId || row.actorId !== actorId)) return { status: 'OPERATION_CONFLICT' }
      if (!operationRows.length) return { status: 'NOT_FOUND' }
      const operation = operations.get(operationId)
      const committedCustomerKeys = [...new Map([...rows.values()].filter((row) => row.customerId === customerId && row.status === 'COMMITTED').map((row) => [`${row.type}:${row.hash}`, { type: row.type, hash: row.hash }])).values()]
      const operationKeys = operation?.keys || [...new Map(operationRows.map((row) => [`${row.type}:${row.hash}`, { type: row.type, hash: row.hash }])).values()]
      return { status: 'FOUND', operationStatus: operation?.status || (operationRows.every((row) => row.status === 'COMMITTED') ? 'COMMITTED' : 'RESERVED'), reservationStatus: operation?.status || (operationRows.every((row) => row.status === 'COMMITTED') ? 'COMMITTED' : 'RESERVED'), operationKeys, committedCustomerKeys, keys: operationKeys }
    },
    async commit({ operationId, customerId, actorId, retainKeys = [], releaseCustomerContacts = false }) {
      if (commitFailures > 0) { commitFailures -= 1; throw Object.assign(new Error('synthetic commit unavailable'), { code: 'CUSTOMER_IDENTITY_STORE_UNAVAILABLE' }) }
      const operation = operations.get(operationId)
      if (operation && (operation.customerId !== customerId || operation.actorId !== actorId)) return { status: 'OPERATION_CONFLICT' }
      const operationRows = [...rows.values()].filter((row) => row.operationId === operationId)
      if (operationRows.some((row) => row.customerId !== customerId || row.actorId !== actorId)) return { status: 'OPERATION_CONFLICT' }
      for (const row of operationRows) row.status = 'COMMITTED'
      if (releaseCustomerContacts) for (const [id, row] of rows) if (row.customerId === customerId && row.status === 'COMMITTED' && !retainKeys.some((key) => key.type === row.type && key.hash === row.hash)) rows.delete(id)
      if (operation) operation.status = 'COMMITTED'
      return { status: 'COMMITTED' }
    },
    async release({ operationId, customerId, actorId, keys = [] }) {
      for (const [id, row] of rows) if (row.operationId === operationId && row.customerId === customerId && row.actorId === actorId && row.status === 'RESERVED' && (!keys.length || keys.some((key) => key.type === row.type && key.hash === row.hash))) rows.delete(id)
      if (operations.has(operationId)) operations.get(operationId).status = 'RELEASED'
      return { status: 'RELEASED' }
    },
    failNextCommit() { commitFailures += 1 },
  }
}

beforeEach(seed)
afterEach(settle)

describe('customer save P0 recovery path', () => {
  it('returns a durable PENDING marker for pure-text CREATE without scheduling legacy auto processing', async () => {
    const originalEnabled = config.features.automaticProfileArchiving
    const originalMode = config.features.automaticProfileArchivingMode
    config.features.automaticProfileArchiving = true
    config.features.automaticProfileArchivingMode = 'off'
    try {
      const repository = new FeishuRepository()
      repository.scheduleAutomaticCustomerProfile = vi.fn()
      const result = await repository.createCustomer('MENTOR-1', input('p0-auto-extract', { situation: '客户正在准备职业转型。' }), '', { compactResponse: true })
      const row = rowFor(result.createdCustomerId)
      const metadata = JSON.parse(String(rowFields(row)['档案字段元数据'] || '{}'))

      expect(result.automaticProfile).toMatchObject({ status: 'PENDING' })
      expect(metadata._automatic_profile_pending).toMatchObject({ reason: 'CUSTOMER_SAVE' })
      expect(repository.scheduleAutomaticCustomerProfile).not.toHaveBeenCalled()
    } finally {
      config.features.automaticProfileArchiving = originalEnabled
      config.features.automaticProfileArchivingMode = originalMode
    }
  })

  it('persists the initial Source even when automatic archiving is disabled', async () => {
    const originalEnabled = config.features.automaticProfileArchiving
    config.features.automaticProfileArchiving = false
    try {
      const repository = new FeishuRepository()
      const payload = input('p0-initial-source-independent', { situation: '真正的首次录入原文。' })
      const created = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
      const sourceRows = [...table(state.tableIds.sourceRecords).values()]
      expect(created.customer.notes).toBe(payload.situation)
      expect(sourceRows).toHaveLength(1)
      expect(rowFields(sourceRows[0])).toMatchObject({
        客户ID: created.createdCustomerId,
        原始文本: payload.situation,
      })
      expect(String(rowFields(sourceRows[0]).备注).trim()).toBe('AUTO_PROFILE_ORGANIZE:CUSTOMER_SAVE')
    } finally {
      config.features.automaticProfileArchiving = originalEnabled
    }
  })

  it('does not report a successful customer save when the initial Source cannot be persisted', async () => {
    const repository = new FeishuRepository()
    repository.createAutomaticProfileSource = vi.fn().mockRejectedValue(Object.assign(new Error('模拟首次 Source 写入失败'), { code: 'SOURCE_WRITE_FAILED' }))

    await expect(repository.createCustomer('MENTOR-1', input('p0-initial-source-failure', { situation: '首次资料必须可靠留存。' }), '', { compactResponse: true })).rejects.toMatchObject({ code: 'SOURCE_WRITE_FAILED' })
    expect(repository.createAutomaticProfileSource).toHaveBeenCalledWith(
      'MENTOR-1',
      customerIdForOperation('p0-initial-source-failure'),
      '首次资料必须可靠留存。',
      'CUSTOMER_SAVE',
      'p0-initial-source-failure',
      true,
      expect.any(Object),
      { manualSubmission: false },
    )
  })

  it('does not report a successful update when its Source cannot be persisted, then recovers one Source on retry', async () => {
    const repository = new FeishuRepository()
    await repository.createCustomer('MENTOR-1', input('p0-update-source-baseline'), '', { compactResponse: true })
    const createAutomaticProfileSource = repository.createAutomaticProfileSource.bind(repository)
    const sourceWrite = Object.assign(new Error('模拟更新 Source 写入失败'), { code: 'SOURCE_WRITE_FAILED' })
    repository.createAutomaticProfileSource = vi.fn()
      .mockRejectedValueOnce(sourceWrite)
      .mockImplementation((...args) => createAutomaticProfileSource(...args))

    const payload = input('p0-update-source-failure', { situation: '首次更新的真实原文。' })
    const customerId = customerIdForOperation('p0-update-source-baseline')
    await expect(repository.updateCustomer('ADMIN-1', customerId, payload, { compactResponse: true })).rejects.toMatchObject({ code: 'SOURCE_WRITE_FAILED' })
    expect(mutationOf(rowFor(customerId), payload.operationId)).toMatchObject({ status: 'PERSISTED', sourceRequired: true })

    const retried = await repository.updateCustomer('ADMIN-1', customerId, payload, { compactResponse: true })
    expect(retried.customer.id).toBe(customerId)
    expect(mutationOf(rowFor(customerId), payload.operationId)).toMatchObject({ status: 'COMMITTED', sourceRequired: true })
    const sourceRows = [...table(state.tableIds.sourceRecords).values()].filter((row) => String(rowFields(row)['客户ID'] ?? '') === customerId)
    expect(sourceRows).toHaveLength(1)
    expect(rowFields(sourceRows[0])).toMatchObject({ '原始文本': payload.situation })
    expect(String(rowFields(sourceRows[0]).备注)).toContain('SOURCE_ORIGIN:MANUAL_SUBMISSION')
  })

  it('keeps distinct same-text manual updates as separate Sources', async () => {
    const repository = new FeishuRepository()
    const created = await repository.createCustomer('ADMIN-1', input('p0-same-text-baseline'), '', { compactResponse: true })
    const first = input('p0-same-text-update-1', { situation: '同一份资料文本的真实提交。' })
    const second = input('p0-same-text-update-2', { situation: first.situation })

    await repository.updateCustomer('ADMIN-1', created.createdCustomerId, first, { compactResponse: true })
    await repository.updateCustomer('ADMIN-1', created.createdCustomerId, second, { compactResponse: true })

    const sourceRows = [...table(state.tableIds.sourceRecords).values()].filter((row) => String(rowFields(row)['客户ID'] ?? '') === created.createdCustomerId)
    expect(sourceRows.filter((row) => rowFields(row)['原始文本'] === first.situation)).toHaveLength(2)
    expect(sourceRows.every((row) => String(rowFields(row).备注 || '').includes('SOURCE_ORIGIN:MANUAL_SUBMISSION'))).toBe(true)
  })

  it('creates same-name customers when their contacts differ', async () => {
    const existingFields = fields('customers', {
      customer_id: 'CUS-SAME-NAME',
      nickname: '盼盼',
      phone: '13700000001',
      wechat: 'panpan_existing',
      current_mentor_id: 'MENTOR-1',
      created_by_staff_id: 'MENTOR-1',
      created_at: '2026-12-01T00:00:00.000Z',
    })
    table(state.tableIds.customers).set('rec-same-name', { record_id: 'rec-same-name', fields: existingFields })
    const repository = new FeishuRepository()
    const payload = input('p0-same-name-different-contact', {
      nickname: '盼盼',
      phone: '13800000002',
      wechat: 'panpan_new',
    })

    const created = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(created.customerCreated).toBe(true)
    expect(created.createdCustomerId).not.toBe('CUS-SAME-NAME')
    expect(customerRows()).toHaveLength(2)
  })

  it('reports the exact contact field and exposes only visible matching profiles', async () => {
    table(state.tableIds.customers).set('rec-phone', { record_id: 'rec-phone', fields: fields('customers', { customer_id: 'CUS-PHONE', nickname: '手机号客户', phone: '13800000004', current_mentor_id: 'MENTOR-1', created_by_staff_id: 'MENTOR-1' }) })
    table(state.tableIds.customers).set('rec-wechat', { record_id: 'rec-wechat', fields: fields('customers', { customer_id: 'CUS-WECHAT', nickname: '微信客户', wechat: 'identity_wechat', current_mentor_id: 'MENTOR-1', created_by_staff_id: 'MENTOR-1' }) })
    table(state.tableIds.customers).set('rec-both', { record_id: 'rec-both', fields: fields('customers', { customer_id: 'CUS-BOTH', nickname: '双联系方式客户', phone: '13800000007', wechat: 'both_identity', current_mentor_id: 'MENTOR-1', created_by_staff_id: 'MENTOR-1' }) })
    const repository = new FeishuRepository()
    await expect(repository.createCustomer('MENTOR-1', input('p0-phone-message', { nickname: '新客户', phone: '13800000004', wechat: 'new_wechat' }), '', { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_DUPLICATE', message: '手机号已被使用。', matches: [expect.objectContaining({ matchedBy: 'phone', customer: expect.objectContaining({ id: 'CUS-PHONE' }) })] })
    await expect(repository.createCustomer('MENTOR-1', input('p0-wechat-message', { nickname: '新客户', phone: '13800000005', wechat: 'identity_wechat' }), '', { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_DUPLICATE', message: '微信号已被使用。', matches: [expect.objectContaining({ matchedBy: 'wechat', customer: expect.objectContaining({ id: 'CUS-WECHAT' }) })] })
    await expect(repository.createCustomer('MENTOR-1', input('p0-conflict-message', { nickname: '新客户', phone: '13800000004', wechat: 'identity_wechat' }), '', { compactResponse: true })).rejects.toMatchObject({ code: 'IDENTITY_CONFLICT', message: '手机号和微信号分别对应不同客户，请人工核对。' })
    await expect(repository.createCustomer('MENTOR-1', input('p0-both-message', { nickname: '新客户', phone: '13800000007', wechat: 'both_identity' }), '', { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_DUPLICATE', message: '手机号和微信号已对应已有客户。', matches: [expect.objectContaining({ matchedBy: 'phone_and_wechat', customer: expect.objectContaining({ id: 'CUS-BOTH' }) })] })
  })

  it('uses a shared durable identity guard so concurrent instances cannot create two customers', async () => {
    const reservations = new Map()
    const guard = {
      configured: () => true,
      claim: async ({ operationId, customerId, phone, wechat }) => {
        const keys = [['phone', phone], ['wechat', wechat]].filter(([, value]) => value)
        const conflict = keys.find(([type, value]) => reservations.has(`${type}:${value}`))
        if (conflict) return { status: 'DUPLICATE', matches: [{ type: conflict[0], customerId: reservations.get(`${conflict[0]}:${conflict[1]}`) }] }
        for (const [type, value] of keys) reservations.set(`${type}:${value}`, customerId)
        return { status: 'CLAIMED', operationId }
      },
      commit: async ({ operationId }) => ({ status: 'COMMITTED', operationId }),
    }
    const first = new FeishuRepository({ customerIdentityGuard: guard })
    const second = new FeishuRepository({ customerIdentityGuard: guard })
    const results = await Promise.allSettled([
      first.createCustomer('MENTOR-1', input('p0-concurrent-a', { phone: '13800000006', wechat: 'concurrent_identity' }), '', { compactResponse: true }),
      second.createCustomer('MENTOR-1', input('p0-concurrent-b', { phone: '13800000006', wechat: 'concurrent_identity' }), '', { compactResponse: true }),
    ])
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((item) => item.status === 'rejected')?.reason).toMatchObject({ code: 'CUSTOMER_DUPLICATE' })
    expect(customerRows()).toHaveLength(1)
  })

  it('releases a reservation when the Customers write was definitely not dispatched', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    state.createFailure = new FeishuUnavailableError('模拟写入前失败', { code: 'FEISHU_NETWORK', retryable: true, writeDispatched: false })

    await expect(repository.createCustomer('MENTOR-1', input('d21-release-before-write'), '', { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_SAVE_NOT_STARTED' })
    expect([...guard.rows.values()]).toHaveLength(0)
  })

  it('keeps a reservation after an unknown write and safely retries the same operation', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const payload = input('d21-unknown-write')
    state.createFailure = new FeishuUnavailableError('模拟响应未知', { code: 'FEISHU_TIMEOUT', retryable: true, writeDispatched: true })

    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({ code: 'FEISHU_TIMEOUT' })
    expect([...guard.rows.values()].every((row) => row.status === 'RESERVED')).toBe(true)
    await expect(repository.customerSaveStatus('MENTOR-1', '', payload.operationId)).resolves.toMatchObject({ status: 'UNKNOWN', customer: null })
    expect([...guard.rows.values()].every((row) => row.status === 'RESERVED')).toBe(true)
    state.createFailure = null
    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).resolves.toMatchObject({ createdCustomerId: customerIdForOperation(payload.operationId) })
    expect([...guard.rows.values()].every((row) => row.status === 'COMMITTED')).toBe(true)
    expect(customerRows()).toHaveLength(1)
  })

  it('compensates a Feishu write whose PostgreSQL commit failed', async () => {
    const guard = createSyntheticIdentityGuard({ failCommit: true })
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const payload = input('d21-commit-retry')

    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_SAVE_UNKNOWN' })
    expect(customerRows()).toHaveLength(1)
    expect([...guard.rows.values()].every((row) => row.status === 'RESERVED')).toBe(true)
    await expect(repository.customerSaveStatus('MENTOR-1', customerIdForOperation(payload.operationId), payload.operationId)).resolves.toMatchObject({ status: 'COMMITTED', customer: { id: customerIdForOperation(payload.operationId) } })
    expect([...guard.rows.values()].every((row) => row.status === 'COMMITTED')).toBe(true)
    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).resolves.toMatchObject({ createdCustomerId: customerIdForOperation(payload.operationId) })
    expect([...guard.rows.values()].every((row) => row.status === 'COMMITTED')).toBe(true)
    expect(customerRows()).toHaveLength(1)
  })

  it('rejects a reused operationId when its contact set changes', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const payload = input('d21-operation-conflict')
    state.createFailure = new FeishuUnavailableError('模拟响应未知', { code: 'FEISHU_TIMEOUT', retryable: true, writeDispatched: true })
    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({ code: 'FEISHU_TIMEOUT' })
    state.createFailure = null

    await expect(repository.createCustomer('MENTOR-1', { ...payload, phone: '13900000099' }, '', { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_SAVE_OPERATION_CONFLICT' })
    expect(customerRows()).toHaveLength(0)
    expect([...guard.rows.values()].every((row) => row.status === 'RESERVED')).toBe(true)
  })

  it('reclaims only an expired reservation after a fresh Feishu absence check', async () => {
    const release = vi.fn(async () => ({ status: 'RELEASED' }))
    const guard = {
      configured: () => true,
      status: async () => ({ status: 'FOUND', reservationStatus: 'RESERVED', expiresAt: new Date(Date.now() - 1_000).toISOString(), keys: [{ type: 'phone', hash: 'phone:expired' }] }),
      release,
    }
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    await expect(repository.customerSaveStatus('MENTOR-1', '', 'd21-expired-reservation')).resolves.toMatchObject({ status: 'UNKNOWN', customer: null })
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ reclaimExpired: true, verifiedAbsent: true, keys: [{ type: 'phone', hash: 'phone:expired' }] }))
  })

  it('moves the durable identity index only after a successful contact update', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const created = await repository.createCustomer('MENTOR-1', input('d21-update-index-create'), '', { compactResponse: true })
    const oldPhone = '13900000001'

    await repository.updateCustomer('MENTOR-1', created.createdCustomerId, { operationId: 'd21-update-index', nickname: 'P0 合成客户', phone: '13900000011', situation: '' }, { compactResponse: true })
    expect([...guard.rows.values()].some((row) => row.type === 'phone' && row.hash === `phone:${oldPhone}`)).toBe(false)
    expect([...guard.rows.values()].some((row) => row.type === 'phone' && row.hash === 'phone:13900000011' && row.status === 'COMMITTED')).toBe(true)
  })

  it('keeps the old durable identity when a contact update fails before dispatch', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const created = await repository.createCustomer('MENTOR-1', input('d21-update-failure-create'), '', { compactResponse: true })
    state.updateFailure = new FeishuUnavailableError('模拟联系方式更新前失败', { code: 'FEISHU_NETWORK', retryable: true, writeDispatched: false })

    await expect(repository.updateCustomer('MENTOR-1', created.createdCustomerId, { operationId: 'd21-update-failure', nickname: 'P0 合成客户', phone: '13900000012', situation: '' }, { compactResponse: true })).rejects.toMatchObject({ code: 'FEISHU_NETWORK' })
    expect([...guard.rows.values()].some((row) => row.type === 'phone' && row.hash === 'phone:13900000001' && row.status === 'COMMITTED')).toBe(true)
    expect([...guard.rows.values()].some((row) => row.type === 'phone' && row.hash === 'phone:13900000012')).toBe(false)
  })

  it('recovers a contact update after Feishu succeeds but identity commit is unknown', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const created = await repository.createCustomer('MENTOR-1', input('d22-update-recovery-create', { wechat: 'd22_original_wechat' }), '', { compactResponse: true })
    guard.failNextCommit()
    const payload = { operationId: 'd22-update-recovery', nickname: 'P0 合成客户', phone: '13900000021', wechat: 'd22_original_wechat', situation: '' }

    await expect(repository.updateCustomer('MENTOR-1', created.createdCustomerId, payload, { compactResponse: true })).rejects.toMatchObject({ code: 'CUSTOMER_IDENTITY_STORE_UNAVAILABLE' })
    expect(rowFields(rowFor(created.createdCustomerId))['手机号']).toBe('13900000021')
    expect(mutationOf(rowFor(created.createdCustomerId), payload.operationId)).toMatchObject({ identityPhase: 'IDENTITY_COMMIT_PENDING', identityTargetKeys: expect.arrayContaining([{ type: 'phone', hash: 'phone:13900000021' }]) })
    await expect(repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)).resolves.toMatchObject({ status: 'COMMITTED' })
    expect([...guard.rows.values()].some((row) => row.type === 'phone' && row.hash === 'phone:13900000021' && row.status === 'COMMITTED')).toBe(true)
    expect([...guard.rows.values()].some((row) => row.type === 'phone' && row.hash === 'phone:13900000001')).toBe(false)
    await expect(repository.updateCustomer('MENTOR-1', created.createdCustomerId, payload, { compactResponse: true })).resolves.toMatchObject({ customer: { id: created.createdCustomerId, phone: '13900000021' } })
    expect(customerRows()).toHaveLength(1)
  })

  it('keeps an unmodified wechat identity and makes the released phone reusable', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const created = await repository.createCustomer('MENTOR-1', input('d22-partial-update-create', { wechat: 'd22_keep_wechat' }), '', { compactResponse: true })
    await repository.updateCustomer('MENTOR-1', created.createdCustomerId, { operationId: 'd22-partial-update', nickname: 'P0 合成客户', phone: '13900000022', wechat: 'd22_keep_wechat', situation: '' }, { compactResponse: true })
    expect([...guard.rows.values()]).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'wechat', hash: 'wechat:d22_keep_wechat', status: 'COMMITTED' })]))
    await expect(repository.createCustomer('MENTOR-1', input('d22-reuse-old-phone', { nickname: '旧号新客户', phone: '13900000001' }), '', { compactResponse: true })).resolves.toMatchObject({ customerCreated: true })
  })

  it('does not release a reserved identity when the customer was reassigned away', async () => {
    const guard = createSyntheticIdentityGuard()
    const repository = new FeishuRepository({ customerIdentityGuard: guard })
    const created = await repository.createCustomer('MENTOR-1', input('d22-forbidden-create'), '', { compactResponse: true })
    await guard.claim({ operationId: 'd22-forbidden-update', customerId: created.createdCustomerId, actorId: 'MENTOR-1', phone: '13900000023', wechat: '' })
    rowFor(created.createdCustomerId).fields['当前导师ID'] = 'MENTOR-2'
    await expect(repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, 'd22-forbidden-update')).resolves.toMatchObject({ status: 'FORBIDDEN', customer: null })
    expect([...guard.rows.values()].some((row) => row.operationId === 'd22-forbidden-update' && row.status === 'RESERVED')).toBe(true)
  })

  it('retains operation credentials after release and rejects reuse with another actor or contact set', async () => {
    const guard = createSyntheticIdentityGuard()
    await guard.claim({ operationId: 'd22-released-op', customerId: 'CUS-D22', actorId: 'MENTOR-1', phone: '13900000024', wechat: '' })
    await guard.release({ operationId: 'd22-released-op', customerId: 'CUS-D22', actorId: 'MENTOR-1', keys: [{ type: 'phone', hash: 'phone:13900000024' }] })
    await expect(guard.claim({ operationId: 'd22-released-op', customerId: 'CUS-D22', actorId: 'MENTOR-1', phone: '13900000025', wechat: '' })).resolves.toMatchObject({ status: 'OPERATION_CONFLICT' })
    await expect(guard.claim({ operationId: 'd22-released-op', customerId: 'CUS-D22', actorId: 'MENTOR-2', phone: '13900000024', wechat: '' })).resolves.toMatchObject({ status: 'OPERATION_CONFLICT' })
    await expect(guard.claim({ operationId: 'd22-released-op', customerId: 'CUS-D22', actorId: 'MENTOR-1', phone: '13900000024', wechat: '' })).resolves.toMatchObject({ status: 'CLAIMED' })
  })

  it('serializes create and update contention through the shared identity guard', async () => {
    const guard = createSyntheticIdentityGuard()
    const seedRepository = new FeishuRepository({ customerIdentityGuard: guard })
    const created = await seedRepository.createCustomer('MENTOR-1', input('d21-contention-seed'), '', { compactResponse: true })
    const updater = new FeishuRepository({ customerIdentityGuard: guard })
    const creator = new FeishuRepository({ customerIdentityGuard: guard })
    const results = await Promise.allSettled([
      updater.updateCustomer('MENTOR-1', created.createdCustomerId, { operationId: 'd21-contention-update', nickname: 'P0 合成客户', phone: '13900000013', situation: '' }, { compactResponse: true }),
      creator.createCustomer('MENTOR-1', input('d21-contention-create', { nickname: '争抢客户', phone: '13900000013' }), '', { compactResponse: true }),
    ])
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    expect(customerRows().filter((row) => String(rowFields(row)['手机号'] || '') === '13900000013')).toHaveLength(1)
  })

  it('does not confuse a visible same-name customer with a hidden exact-contact duplicate', async () => {
    const visibleFields = fields('customers', {
      customer_id: 'CUS-VISIBLE-SAME-NAME',
      nickname: '盼盼',
      phone: '13600000001',
      wechat: 'panpan_visible',
      current_mentor_id: 'MENTOR-1',
      created_by_staff_id: 'MENTOR-1',
      created_at: '2026-12-01T00:00:00.000Z',
    })
    const hiddenFields = fields('customers', {
      customer_id: 'CUS-HIDDEN-CONTACT',
      nickname: '其他名字',
      phone: '13700000001',
      wechat: 'panpan_hidden',
      current_mentor_id: 'MENTOR-2',
      created_by_staff_id: 'MENTOR-2',
      created_at: '2026-12-01T00:00:00.000Z',
    })
    table(state.tableIds.customers).set('rec-visible-same-name', { record_id: 'rec-visible-same-name', fields: visibleFields })
    table(state.tableIds.customers).set('rec-hidden-contact', { record_id: 'rec-hidden-contact', fields: hiddenFields })
    const repository = new FeishuRepository()
    const payload = input('p0-hidden-contact-visible-name', {
      nickname: '盼盼',
      phone: '13700000001',
      wechat: 'panpan_new',
    })

    const preview = await repository.previewCustomer('MENTOR-1', payload)
    expect(preview.identity.result).toBe('POSSIBLE_MATCH')
    expect(preview.duplicates).toHaveLength(1)
    expect(preview.duplicates[0].customer.id).toBe('CUS-VISIBLE-SAME-NAME')
    expect(JSON.stringify(preview)).not.toContain('CUS-HIDDEN-CONTACT')

    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({
      code: 'CUSTOMER_DUPLICATE',
      identity: { result: 'EXACT_MATCH' },
      matches: [],
    })
    expect(customerRows()).toHaveLength(2)
  })

  it('does not expose another mentor customer when resolving same-name or contact duplicates', async () => {
    const existingFields = fields('customers', {
      customer_id: 'CUS-OTHER-MENTOR',
      nickname: '盼盼',
      phone: '13700000001',
      wechat: 'panpan_other',
      current_mentor_id: 'MENTOR-2',
      created_by_staff_id: 'MENTOR-2',
      created_at: '2026-12-01T00:00:00.000Z',
    })
    table(state.tableIds.customers).set('rec-other-mentor', { record_id: 'rec-other-mentor', fields: existingFields })
    const repository = new FeishuRepository()
    const differentContact = input('p0-other-mentor-same-name', {
      nickname: '盼盼',
      phone: '13800000003',
      wechat: 'panpan_new',
    })

    const created = await repository.createCustomer('MENTOR-1', differentContact, '', { compactResponse: true })
    expect(created.customerCreated).toBe(true)
    expect(customerRows()).toHaveLength(2)

    const duplicateContact = input('p0-other-mentor-duplicate-phone', {
      nickname: '另一位客户',
      phone: '13700000001',
      wechat: 'panpan_unique',
    })
    await expect(repository.createCustomer('MENTOR-1', duplicateContact, '', { compactResponse: true })).rejects.toMatchObject({
      code: 'CUSTOMER_DUPLICATE',
      identity: { result: 'EXACT_MATCH' },
      matches: [],
    })
    expect(customerRows()).toHaveLength(2)
  })

  it('fails fast when Feishu fails before the Customers write and keeps the retry idempotent', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-pre-write-failure')
    state.createFailure = new FeishuUnavailableError('模拟创建前飞书不可用', { code: 'FEISHU_NETWORK', retryable: true })

    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({
      code: 'CUSTOMER_SAVE_NOT_STARTED',
      writeStatus: 'NOT_STARTED',
      status: 502,
    })
    expect(customerRows()).toHaveLength(0)
    expect(state.getRecordCalls).toHaveLength(0)

    state.createFailure = null
    const retried = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(retried.createdCustomerId).toBe(customerIdForOperation(payload.operationId))
    expect(customerRows()).toHaveLength(1)
  })

  it('only treats a write as not started when the request was never dispatched', async () => {
    const gatewayOptions = { maxAttempts: 1, sleepImpl: async () => {}, baseUrl: 'https://feishu.test', appId: 'app-id', appSecret: 'app-secret', baseToken: 'app-token' }
    const tokenFailure = createFeishuGateway({
      ...gatewayOptions,
      fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' }) },
    })
    await expect(tokenFailure.createRecord('tbl', { a: 1 }, { operation: 'customer.create' })).rejects.toMatchObject({
      code: 'FEISHU_NETWORK_ERROR',
      writeDispatched: false,
    })

    const writeFailure = createFeishuGateway({
      ...gatewayOptions,
      fetchImpl: async (url) => {
        if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'token', expire: 7200 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        throw Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' })
      },
    })
    await expect(writeFailure.createRecord('tbl', { a: 1 }, { operation: 'customer.create' })).rejects.toMatchObject({
      code: 'FEISHU_NETWORK_ERROR',
      writeDispatched: true,
    })
  })

  it('treats a write request that was already sent as UNKNOWN instead of NOT_STARTED', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-post-send-unknown')
    state.createFailure = new FeishuUnavailableError('模拟写入请求超时', { code: 'FEISHU_TIMEOUT', retryable: true, writeDispatched: true })

    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({
      code: 'FEISHU_TIMEOUT',
      writeDispatched: true,
    })
    expect(customerRows()).toHaveLength(0)

    state.createFailure = null
    const status = await new FeishuRepository().customerSaveStatus('MENTOR-1', '', payload.operationId)
    expect(status).toMatchObject({ status: 'UNKNOWN', customer: null })
  })

  it('recovers a write whose response was lost without creating a duplicate', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-lost-response')
    state.createAfterWriteFailure = new FeishuUnavailableError('模拟响应丢失', { code: 'FEISHU_TIMEOUT', retryable: true, writeDispatched: true })

    await expect(repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })).rejects.toMatchObject({ code: 'FEISHU_TIMEOUT' })
    expect(customerRows()).toHaveLength(1)

    const reader = new FeishuRepository()
    const status = await reader.customerSaveStatus('MENTOR-1', '', payload.operationId)
    expect(['PERSISTED', 'COMMITTED']).toContain(status.status)
    expect(status).toMatchObject({
      customerId: customerIdForOperation(payload.operationId),
      customer: { id: customerIdForOperation(payload.operationId), name: payload.nickname },
    })

    const retried = await reader.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(retried.createdCustomerId).toBe(customerIdForOperation(payload.operationId))
    expect(customerRows()).toHaveLength(1)
  })

  it('recovers a PERSISTED create by operationId when the background COMMITTED write never runs', async () => {
    const writer = new FeishuRepository()
    const payload = input('p0-no-background-commit')
    state.commitUpdateFailures = 100

    const created = await writer.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(created.persistenceStatus).toBe('PERSISTED')
    await settle()
    expect(mutationOf(rowFor(created.createdCustomerId), payload.operationId)?.status).toBe('PERSISTED')

    const reader = new FeishuRepository()
    const status = await reader.customerSaveStatus('MENTOR-1', '', payload.operationId)
    expect(status).toMatchObject({
      status: 'PERSISTED',
      customerId: created.createdCustomerId,
      customerCreated: true,
      customer: { id: created.createdCustomerId, name: payload.nickname },
    })

    const retried = await reader.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(retried.createdCustomerId).toBe(created.createdCustomerId)
    expect(customerRows()).toHaveLength(1)
  })

  it('keeps a successful create successful when the post-write readback times out', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-readback-timeout')
    state.readbackFailures = 2

    const created = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(created.customer).toMatchObject({ name: payload.nickname, phone: payload.phone })
    expect(created.persistenceStatus).toBe('PERSISTED')
    expect(customerRows()).toHaveLength(1)
    expect(repository.saveTraces[0]).toMatchObject({ result: 'SUCCESS', phase: 'DONE', commit_mode: 'ASYNC' })

    const status = await repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)
    expect(['PERSISTED', 'COMMITTED']).toContain(status.status)
    expect(status.customer).toMatchObject({ id: created.createdCustomerId, name: payload.nickname })

    const retried = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(retried.createdCustomerId).toBe(created.createdCustomerId)
    expect(customerRows()).toHaveLength(1)
  })

  it('keeps the customer durable when the COMMITTED marker update fails and heals on the next retry', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-commit-update-failure')
    state.commitUpdateFailures = 1

    const created = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(created.customer).toMatchObject({ name: payload.nickname })
    expect(created.persistenceStatus).toBe('PERSISTED')
    expect(customerRows()).toHaveLength(1)
    await settle()

    const afterFailure = await repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)
    expect(afterFailure).toMatchObject({ status: 'PERSISTED', customer: { id: created.createdCustomerId } })
    expect(mutationOf(rowFor(created.createdCustomerId), payload.operationId)?.status).toBe('PERSISTED')

    const retried = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(retried.createdCustomerId).toBe(created.createdCustomerId)
    expect(customerRows()).toHaveLength(1)

    await waitForMutationStatus(payload.operationId)
    const healed = await repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)
    expect(healed).toMatchObject({ status: 'COMMITTED', resultSnapshotAvailable: true, customer: { id: created.createdCustomerId } })
  })

  it('reads status from the Customers table even when another instance has a stale directory cache', async () => {
    const staleInstance = new FeishuRepository()
    await staleInstance.loadDirectory()
    expect(staleInstance.directoryCache.data.customers).toHaveLength(0)

    const writer = new FeishuRepository()
    const payload = input('p0-cross-instance-cache')
    const created = await writer.createCustomer('MENTOR-1', payload, '', { compactResponse: true })

    const status = await staleInstance.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)
    expect(['PERSISTED', 'COMMITTED']).toContain(status.status)
    expect(status.customer).toMatchObject({ id: created.createdCustomerId, name: payload.nickname })
    expect(staleInstance.directoryCache.data.customers).toHaveLength(0)

    // Force the 2s save-context cache budget to expire: the retry must see the
    // written row instead of re-creating the customer from the stale snapshot.
    staleInstance.directoryCache.savedAt = Date.now() - 3_000
    const retried = await staleInstance.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    expect(retried.createdCustomerId).toBe(created.createdCustomerId)
    expect(customerRows()).toHaveLength(1)
  })

  it('returns the same customer for repeated requests with the same operationId', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-same-operation')

    const first = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })
    const second = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })

    expect(second.createdCustomerId).toBe(first.createdCustomerId)
    expect(second.customerCreated).toBe(false)
    expect(customerRows()).toHaveLength(1)
    expect(state.createCalls).toHaveLength(1)
    expect(rowFor(first.createdCustomerId)).toBeTruthy()
  })

  it('saves an ordinary customer with no course and no attachment through the fast path', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-ordinary-customer', { nickname: '普通客户', phone: '13900000006', situation: '仅基础资料。' })

    const created = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })

    expect(created).toMatchObject({
      createdCustomerId: customerIdForOperation(payload.operationId),
      customerCreated: true,
      customer: { name: payload.nickname, phone: payload.phone, notes: payload.situation },
      enrollments: [],
      profileChanges: [],
      enrollmentStatus: 'COMPLETED',
    })
    expect(customerRows()).toHaveLength(1)
    expect(state.listCalls.filter((tableId) => tableId === state.tableIds.profileChanges)).toHaveLength(0)
    expect(state.listCalls.filter((tableId) => tableId === state.tableIds.enrollments)).toHaveLength(1)
    expect(repository.saveTraces[0]).toMatchObject({ result: 'SUCCESS', phase: 'DONE', commit_mode: 'ASYNC' })
    expect(repository.saveTraces[0].write_ack_ms).toBeGreaterThanOrEqual(0)
    expect(repository.saveTraces[0].readback_ms).toBeGreaterThanOrEqual(0)
    await waitForMutationStatus(payload.operationId)
    expect(mutationOf(rowFor(created.createdCustomerId), payload.operationId)).toMatchObject({ status: 'COMMITTED', enrollmentStatus: 'COMPLETED' })
  })

  it('enforces staff identity and operation/result fingerprints on status lookups', async () => {
    const repository = new FeishuRepository()
    const payload = input('p0-status-guard', { nickname: '指纹校验客户', phone: '13900000007' })
    const created = await repository.createCustomer('MENTOR-1', payload, '', { compactResponse: true })

    await expect(repository.customerSaveStatus('MENTOR-2', created.createdCustomerId, payload.operationId)).resolves.toMatchObject({ status: 'FORBIDDEN', customer: null })
    const unknownOperation = await repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, 'p0-other-operation')
    expect(unknownOperation).toMatchObject({ status: 'UNKNOWN', customer: null })

    await waitForMutationStatus(payload.operationId)
    const row = rowFor(created.createdCustomerId)
    row.fields['档案字段元数据'] = JSON.stringify({
      ...JSON.parse(String(row.fields['档案字段元数据'] || '{}')),
      _mutation_states: {
        ...JSON.parse(String(row.fields['档案字段元数据'] || '{}'))._mutation_states,
        'p0-status-guard': { ...mutationOf(row, payload.operationId), customerId: 'CUS-SOMEONE-ELSE' },
      },
    })
    const mismatchedOperation = await repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)
    expect(mismatchedOperation).toMatchObject({ status: 'UNKNOWN', customer: null })

    row.fields['档案字段元数据'] = JSON.stringify({
      ...JSON.parse(String(row.fields['档案字段元数据'] || '{}')),
      _mutation_states: {
        ...JSON.parse(String(row.fields['档案字段元数据'] || '{}'))._mutation_states,
        'p0-status-guard': { ...mutationOf(row, payload.operationId), customerId: created.createdCustomerId },
      },
    })
    row.fields['客户昵称'] = '保存后再次修改'
    const changedSinceOperation = await repository.customerSaveStatus('MENTOR-1', created.createdCustomerId, payload.operationId)
    expect(changedSinceOperation).toMatchObject({ status: 'COMMITTED', resultSnapshotAvailable: false, resultChangedSinceOperation: true, customer: null })
  })
})
