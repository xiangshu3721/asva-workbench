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

  it('reports each contact match against the correct visible customer', async () => {
    table(state.tableIds.customers).set('rec-phone-match', { record_id: 'rec-phone-match', fields: fields('customers', {
      customer_id: 'CUS-PHONE-MATCH', nickname: '手机号客户', phone: '13700000011', wechat: 'phone_owner', current_mentor_id: 'MENTOR-1', created_by_staff_id: 'MENTOR-1', created_at: '2026-12-01T00:00:00.000Z',
    }) })
    table(state.tableIds.customers).set('rec-wechat-match', { record_id: 'rec-wechat-match', fields: fields('customers', {
      customer_id: 'CUS-WECHAT-MATCH', nickname: '微信客户', phone: '13800000012', wechat: 'wechat_owner', current_mentor_id: 'MENTOR-1', created_by_staff_id: 'MENTOR-1', created_at: '2026-12-01T00:00:00.000Z',
    }) })
    const repository = new FeishuRepository()

    await expect(repository.createCustomer('MENTOR-1', input('p0-cross-contact-conflict', {
      nickname: '新客户', phone: '13700000011', wechat: 'wechat_owner',
    }), '', { compactResponse: true })).rejects.toMatchObject({
      code: 'IDENTITY_CONFLICT',
      matches: [
        expect.objectContaining({ matchedBy: 'phone', customer: expect.objectContaining({ id: 'CUS-PHONE-MATCH' }) }),
        expect.objectContaining({ matchedBy: 'wechat', customer: expect.objectContaining({ id: 'CUS-WECHAT-MATCH' }) }),
      ],
    })
  })

  it('does not expose hidden contact matches in customer preview', async () => {
    table(state.tableIds.customers).set('rec-hidden-preview', { record_id: 'rec-hidden-preview', fields: fields('customers', {
      customer_id: 'CUS-HIDDEN-PREVIEW', nickname: '隐藏客户', phone: '13700000013', wechat: 'hidden_preview', current_mentor_id: 'MENTOR-2', created_by_staff_id: 'MENTOR-2', created_at: '2026-12-01T00:00:00.000Z',
    }) })
    const preview = await new FeishuRepository().previewCustomer('MENTOR-1', input('p0-hidden-preview', {
      nickname: '新客户', phone: '13700000013', wechat: 'new_preview',
    }))

    expect(preview.duplicates).toEqual([])
    expect(preview.identity.matched_customer_id).toBeNull()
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

    await expect(repository.customerSaveStatus('MENTOR-2', created.createdCustomerId, payload.operationId)).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND', status: 404 })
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
