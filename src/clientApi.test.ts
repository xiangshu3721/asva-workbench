import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_CUSTOMER_SAVE_HARD_TIMEOUT_MS, CLIENT_CUSTOMER_SAVE_TIMEOUT_MS, CLIENT_DEFAULT_TIMEOUT_MS, CLIENT_SOURCE_SAVE_TIMEOUT_MS, classifyFetchFailure, createHttpApi, emptyOperationsOverview, hasOperationsOverviewData, operationsOverviewHasChatRecords, operationsOverviewHasVisibleCategories, recoverCustomerFinalizeStatus } from './clientApi'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('HTTP environment diagnostics', () => {
  describe('enrollment save feedback', () => {
    const detail = (productIds: string[]) => ({
      customers: [{ id: 'CUS-1', name: 'Synthetic' }],
      enrollments: productIds.map((productId) => ({ customerId: 'CUS-1', productId, status: 'ACTIVE', paymentStatus: 'UNRECORDED' })),
    })
    const response = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
    const drafts = [{ productId: 'P1' }, { productId: 'P2' }]
    it('returns a verified successful save without a second request', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(response(detail(['P2', 'P1'])))
      vi.stubGlobal('fetch', fetchMock)
      const saved = await createHttpApi('http://127.0.0.1:8788').updateCustomerEnrollments('STAFF-1', 'CUS-1', drafts)
      expect(saved.enrollments).toHaveLength(2)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
    it('recovers a lost save response through one read-only detail request', async () => {
      const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(response(detail(['P1', 'P2'])))
      vi.stubGlobal('fetch', fetchMock)
      const saved = await createHttpApi('http://127.0.0.1:8788').updateCustomerEnrollments('STAFF-1', 'CUS-1', drafts)
      expect(saved.enrollments).toHaveLength(2)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[0][1].method).toBe('PUT')
      expect(String(fetchMock.mock.calls[1][0])).toContain('/api/customers/CUS-1/detail')
      expect(fetchMock.mock.calls[1][1].method ?? 'GET').toBe('GET')
    })
    it('keeps a mismatched readback unconfirmed without repeating the write', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(response(detail(['P1']))).mockResolvedValueOnce(response(detail(['P1'])))
      vi.stubGlobal('fetch', fetchMock)
      await expect(createHttpApi('http://127.0.0.1:8788').updateCustomerEnrollments('STAFF-1', 'CUS-1', drafts)).rejects.toMatchObject({ code: 'ENROLLMENT_RESULT_UNKNOWN' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
    it('does not recover a forbidden request as success', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(response({ code: 'FORBIDDEN', message: '无权编辑' }, 403))
      vi.stubGlobal('fetch', fetchMock)
      await expect(createHttpApi('http://127.0.0.1:8788').updateCustomerEnrollments('STAFF-1', 'CUS-1', drafts)).rejects.toMatchObject({ httpStatus: 403 })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
    it('does not treat a missing customer or missing enrollment list as an empty successful save', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(response({ customers: [] })).mockResolvedValueOnce(response({ customers: [{ id: 'CUS-1' }] }))
      vi.stubGlobal('fetch', fetchMock)
      await expect(createHttpApi('http://127.0.0.1:8788').updateCustomerEnrollments('STAFF-1', 'CUS-1', [])).rejects.toMatchObject({ code: 'ENROLLMENT_RESULT_UNKNOWN' })
    })
    it('does not infer payment changes from course-set equality after a lost response', async () => {
      const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      vi.stubGlobal('fetch', fetchMock)
      await expect(createHttpApi('http://127.0.0.1:8788').updateCustomerEnrollments('STAFF-1', 'CUS-1', [{ productId: 'P1', amount: 100 }])).rejects.toMatchObject({ code: 'ENROLLMENT_RESULT_UNKNOWN' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
  })

  it('keeps one-line understanding on its own read and refresh endpoints', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ customerId: 'CUS-1', status: 'STALE', oneLineUnderstanding: null, meta: {}, evidence_refs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ customerId: 'CUS-1', status: 'FRESH', oneLineUnderstanding: { text: '独立的一句话理解', evidence_ids: [] }, meta: {}, evidence_refs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = createHttpApi('http://127.0.0.1:8788')
    await api.getCustomerOneLineUnderstanding('STAFF-1', 'CUS-1')
    await api.refreshCustomerOneLineUnderstanding('STAFF-1', 'CUS-1')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/customers/CUS-1/one-line-understanding')
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/customers/CUS-1/one-line-understanding/refresh')
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('/api/customers/CUS-1/understanding')
  })

  it('reads the operations.v1 contract through the ASVA session proxy', async () => {
    const payload = { schema_version: 'operations.v1', generated_at: '2026-12-03T00:00:00.000Z', timezone: 'Asia/Shanghai', range: { key: '7d', timezone: 'Asia/Shanghai', start_at: '2026-11-26T00:00:00+08:00', end_at: '2026-12-04T00:00:00+08:00' }, metrics: { active_anonymous_visitors: 4, valid_chat_sessions: 5, average_effective_turns: 2.4, average_effective_interaction_seconds: 96, successful_booking_visitors: 2, chat_attributed_booking_visitors: 1, human_booking_conversion_rate: 25 }, profiles: { first_use_visitors: 3, returning_visitors: 1, primary_concern_categories: [{ code: 'CAREER', sessions: 3, share: 60 }] } }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createHttpApi('http://127.0.0.1:8788').operationsOverview('STAFF-1', '7d')
    expect(result.metrics.human_booking_conversion_rate).toBe(25)
    expect(result.profiles.primary_concern_categories).toEqual([{ code: 'CAREER', sessions: 3, share: 60 }])
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:8788/api/admin/operations/overview?range=7d')
    expect(new Headers(init.headers).get('X-Staff-Id')).toBe('STAFF-1')
    expect(new Headers(init.headers).get('Authorization')).toBeNull()
  })

  it('keeps an empty operations response distinct from a failed response', () => {
    const empty = emptyOperationsOverview('today')
    expect(hasOperationsOverviewData(empty)).toBe(false)
    expect(hasOperationsOverviewData({ ...empty, metrics: { ...empty.metrics, active_anonymous_visitors: 1 } })).toBe(true)
  })

  it('keeps successful zero metrics renderable while separating chat and category empty states', () => {
    const empty = emptyOperationsOverview('today')
    expect(empty.schema_version).toBe('operations.v1')
    expect(operationsOverviewHasChatRecords(empty)).toBe(false)
    expect(operationsOverviewHasVisibleCategories(empty)).toBe(false)
    const withChats = { ...empty, metrics: { ...empty.metrics, valid_chat_sessions: 2 } }
    expect(operationsOverviewHasChatRecords(withChats)).toBe(true)
    expect(operationsOverviewHasVisibleCategories({ ...withChats, profiles: { ...empty.profiles, primary_concern_categories: [{ code: 'CAREER', sessions: 2, share: 100 }] } })).toBe(true)
  })

  it('classifies HTTP auth failures while preserving the server error code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'AUTH_INVALID', message: '登录信息验证失败' }), { status: 401, headers: { 'Content-Type': 'application/json' } })))
    await expect(createHttpApi('http://127.0.0.1:8788').login('15000000000', 'bad')).rejects.toMatchObject({ code: 'HTTP_401', serverCode: 'AUTH_INVALID', httpStatus: 401 })
  })

  it('reports an invalid successful response explicitly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not-json', { status: 200 })))
    await expect(createHttpApi('http://127.0.0.1:8788').health()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('does not turn an empty API base into a local fallback', async () => {
    await expect(createHttpApi('').health()).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' })
  })

  it('does not misdiagnose a generic fetch failure as CORS', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(createHttpApi('https://api.example.com').health()).rejects.toMatchObject({ code: 'NETWORK_UNREACHABLE', message: '请求未完成，请检查网络或稍后重试。' })
    expect(classifyFetchFailure(new TypeError('Load failed')).code).toBe('NETWORK_UNREACHABLE')
  })

  it('reports CORS only when the browser error contains explicit CORS evidence', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Blocked by CORS policy: preflight request failed') }))
    await expect(createHttpApi('https://api.example.com').health()).rejects.toMatchObject({ code: 'CORS_PREFLIGHT_FAILED' })
    expect(classifyFetchFailure(new TypeError('preflight response is invalid')).code).toBe('CORS_PREFLIGHT_FAILED')
  })

  it('AI_RETRY_DOES_NOT_RESAVE_SOURCE_OR_BYPASS_GUARD', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ source: { id: 'SRC-1', processingStatus: 'COMPLETED' }, evidenceItems: [], proposals: [], conflicts: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await createHttpApi('http://127.0.0.1:8788').processSource('STAFF-1', 'SRC-1', true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const firstCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(firstCall[0]).toContain('/api/sources/SRC-1/on-demand-process')
    expect(JSON.parse(String(firstCall[1].body))).toEqual({ trigger: 'MANUAL' })
  })

  it('AI_RETRY_SUCCESS', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ source: { id: 'SRC-1', processingStatus: 'COMPLETED' }, evidenceItems: [], proposals: [], conflicts: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = createHttpApi('http://127.0.0.1:8788')
    await api.processSource('STAFF-1', 'SRC-1', true)
    await api.processSource('STAFF-1', 'SRC-1', true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls.every((call) => (call as unknown as [string, RequestInit])[0].includes('/api/sources/SRC-1/on-demand-process'))).toBe(true)
  })

  it('AUTO_ARCHIVE_FINALIZE sends an independent Finalize request after Extract readiness', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'COMPLETED', customerId: 'CUS-1', sourceId: 'SRC-1', phase: 'FINALIZE', archiveOutcome: 'CUSTOMERS_FIELDS_WRITTEN', timings: { finalize_ms: 12 } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createHttpApi('http://127.0.0.1:8788').autoArchiveCustomer('STAFF-1', 'CUS-1', { stage: 'finalize' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/api/customers/CUS-1/auto-archive')
    expect(JSON.parse(String(init.body))).toEqual({ stage: 'finalize' })
    expect(result).toMatchObject({ status: 'COMPLETED', phase: 'FINALIZE', archiveOutcome: 'CUSTOMERS_FIELDS_WRITTEN' })
  })

  it('recovers a lost Finalize response through bounded read-only profile checks', async () => {
    const materialization = { schemaVersion: 'profile-materialization-v2', currentSnapshot: { age: { value: '35岁', evidenceIds: [], basis: [] } }, sections: [], provisionalItems: [], lifeEvents: [], coverage: { percentage: 9, domains: [] }, aiSummaryStatus: 'STALE' as const }
    const loadProfile = vi.fn()
      .mockResolvedValueOnce({ customerId: 'CUS-1', autoOrganizeStatus: 'PROCESSING', profileMaterialization: materialization })
      .mockResolvedValueOnce({ customerId: 'CUS-1', autoOrganizeStatus: 'COMPLETED', profileMaterialization: materialization })

    const recovered = await recoverCustomerFinalizeStatus(loadProfile, { delayMs: 0, wait: async () => undefined })

    expect(recovered).toMatchObject({ status: 'COMPLETED', profile: { customerId: 'CUS-1', profileMaterialization: materialization } })
    expect(loadProfile).toHaveBeenCalledTimes(2)
  })

  it('MULTIPLE_AI_RETRY_NO_DUPLICATE_SOURCE', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ source: { id: 'SRC-1', processingStatus: 'COMPLETED' }, evidenceItems: [], proposals: [], conflicts: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = createHttpApi('http://127.0.0.1:8788')
    await Promise.all([api.processSource('STAFF-1', 'SRC-1', true), api.processSource('STAFF-1', 'SRC-1', true), api.processSource('STAFF-1', 'SRC-1', true)])
    expect(fetchMock.mock.calls.filter((call) => (call as unknown as [string, RequestInit])[0].endsWith('/api/sources')).length).toBe(0)
  })

  it('CLIENT_TIMEOUT_BOUNDED uses the longer source-save budget and reports UNKNOWN-compatible timeout', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.stubGlobal('fetch', fetchMock)
    const pending = expect(createHttpApi('http://127.0.0.1:8788').createSource('STAFF-1', { customerId: 'CUS-1', sourceType: 'TEXT_INPUT', rawText: 'slow', operationId: 'stable-operation-1' })).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(CLIENT_SOURCE_SAVE_TIMEOUT_MS)
    await pending
    expect(CLIENT_SOURCE_SAVE_TIMEOUT_MS).toBeGreaterThan(CLIENT_DEFAULT_TIMEOUT_MS)
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ signal: expect.any(AbortSignal) })
  })

  it('switches a delayed customer create to operation-status recovery before the generic timeout', async () => {
    expect(CLIENT_CUSTOMER_SAVE_TIMEOUT_MS).toBeLessThan(CLIENT_DEFAULT_TIMEOUT_MS)
    expect(CLIENT_CUSTOMER_SAVE_TIMEOUT_MS).toBe(8_000)
    expect(CLIENT_CUSTOMER_SAVE_HARD_TIMEOUT_MS).toBeGreaterThan(CLIENT_CUSTOMER_SAVE_TIMEOUT_MS)
  })

  it('stops waiting at the soft customer-save timeout without aborting the underlying write', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.stubGlobal('fetch', fetchMock)
    const pending = createHttpApi('http://127.0.0.1:8788').createCustomer('STAFF-1', {
      nickname: 'Soft timeout customer',
      phone: '13800000009',
      wechat: '',
      introducer: '',
      situation: '',
      needsFollowup: false,
      mentorId: null,
      source: 'Synthetic',
      caseSource: 'SYNTHETIC',
      enrollments: [],
    }).catch((error) => error)

    await vi.advanceTimersByTimeAsync(CLIENT_CUSTOMER_SAVE_TIMEOUT_MS)
    await expect(pending).resolves.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    const firstCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(firstCall[1].signal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(CLIENT_CUSTOMER_SAVE_HARD_TIMEOUT_MS - CLIENT_CUSTOMER_SAVE_TIMEOUT_MS)
    expect(firstCall[1].signal?.aborted).toBe(true)
  })

  it('does not enter operation recovery when the server confirms nothing was written', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 'CUSTOMER_SAVE_NOT_STARTED', message: '客户尚未保存，请稍后重试。' }), { status: 502, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createHttpApi('http://127.0.0.1:8788').createCustomer('STAFF-1', { operationId: 'not-started-operation', nickname: 'Synthetic Customer', phone: '13800000010', wechat: '', introducer: '', situation: '', needsFollowup: false, mentorId: null, source: 'Synthetic', caseSource: 'SYNTHETIC', enrollments: [] })).rejects.toMatchObject({ code: 'HTTP_502', serverCode: 'CUSTOMER_SAVE_NOT_STARTED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('CLIENT_TIMEOUT_BOUNDED also covers a response body that never finishes', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve) => {
      resolve({ ok: true, status: 200, headers: new Headers(), json: () => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) } as Response)
    }))
    vi.stubGlobal('fetch', fetchMock)
    const pending = expect(createHttpApi('http://127.0.0.1:8788').health()).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(CLIENT_DEFAULT_TIMEOUT_MS)
    await pending
  })

  it('recovers a customer save through the original operation id after the write response is lost', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'FEISHU_UNAVAILABLE', message: '响应丢失' }), { status: 502, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ operationId: 'stable-customer-save-1', customerId: 'CUS-1', status: 'COMMITTED', customer: { id: 'CUS-1', name: 'Synthetic Customer' }, enrollments: [], profileChanges: [], createdCustomerId: 'CUS-1', customerCreated: true, persistenceStatus: 'COMMITTED' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await createHttpApi('http://127.0.0.1:8788').createCustomer('STAFF-1', { operationId: 'stable-customer-save-1', nickname: 'Synthetic Customer', phone: '13800000001', wechat: '', introducer: '', situation: '', needsFollowup: false, mentorId: null, source: 'Synthetic', caseSource: 'SYNTHETIC', enrollments: [] })

    expect(result).toMatchObject({ createdCustomerId: 'CUS-1', customer: { id: 'CUS-1' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/customer-save-status?operationId=stable-customer-save-1')
  })

  it('treats a durable PERSISTED create from operation status as success when COMMITTED never arrives', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'FEISHU_TIMEOUT', message: '响应丢失' }), { status: 502, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ operationId: 'persisted-without-commit', customerId: 'CUS-PERSISTED', status: 'PERSISTED', customer: { id: 'CUS-PERSISTED', name: 'Durable Customer' }, enrollments: [], profileChanges: [], createdCustomerId: 'CUS-PERSISTED', customerCreated: true, persistenceStatus: 'PERSISTED', enrollmentStatus: 'COMPLETED', mutation: { operationId: 'persisted-without-commit', customerId: 'CUS-PERSISTED', kind: 'CREATE', status: 'PERSISTED', enrollmentStatus: 'COMPLETED' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await createHttpApi('http://127.0.0.1:8788').createCustomer('STAFF-1', { operationId: 'persisted-without-commit', nickname: 'Durable Customer', phone: '13800000011', wechat: '', introducer: '', situation: '', needsFollowup: false, mentorId: null, source: 'Synthetic', caseSource: 'SYNTHETIC', enrollments: [] })

    expect(result).toMatchObject({ createdCustomerId: 'CUS-PERSISTED', customer: { id: 'CUS-PERSISTED' }, persistenceStatus: 'PERSISTED' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/customer-save-status?operationId=persisted-without-commit')
  })

  it('R048.11: treats PERSISTED as a final successful save without waiting for COMMITTED', async () => {
    // R048.11: PERSISTED 状态现在被视为成功,不再等待 COMMITTED
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ operationId: 'persisted-success', customerId: 'CUS-1', status: 'PERSISTED', customer: { id: 'CUS-1', name: 'Synthetic Customer' }, enrollments: [], profileChanges: [], createdCustomerId: 'CUS-1', customerCreated: true, persistenceStatus: 'PERSISTED', mutation: { operationId: 'persisted-success', customerId: 'CUS-1', kind: 'CREATE', status: 'PERSISTED' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createHttpApi('http://127.0.0.1:8788').createCustomer('STAFF-1', { operationId: 'persisted-success', nickname: 'Synthetic Customer', phone: '13800000003', wechat: '', introducer: '', situation: '', needsFollowup: false, mentorId: null, source: 'Synthetic', caseSource: 'SYNTHETIC', enrollments: [] })
    // PERSISTED 立即返回成功,不再轮询 COMMITTED
    expect(result).toMatchObject({ persistenceStatus: 'PERSISTED', mutation: { status: 'PERSISTED' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('R048.11: treats PERSISTED write as success even when later state becomes FAILED', async () => {
    // R048.11: PERSISTED 现在被视为成功,即使后续状态变为 FAILED
    // 前端直接返回 PERSISTED 成功,不再轮询后续状态
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ operationId: 'persisted-then-failed', customerId: 'CUS-2', status: 'PERSISTED', customer: { id: 'CUS-2', name: 'Synthetic Customer' }, enrollments: [], profileChanges: [], persistenceStatus: 'PERSISTED', mutation: { operationId: 'persisted-then-failed', customerId: 'CUS-2', kind: 'UPDATE', status: 'PERSISTED' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createHttpApi('http://127.0.0.1:8788').updateCustomer('STAFF-1', 'CUS-2', { operationId: 'persisted-then-failed', nickname: 'Synthetic Customer', phone: '13800000004', wechat: '', situation: '', needsFollowup: false, mentorId: null, source: 'Synthetic', caseSource: 'SYNTHETIC', enrollments: [] })
    // PERSISTED 立即返回成功,不再检测 FAILED
    expect(result).toMatchObject({ persistenceStatus: 'PERSISTED', mutation: { status: 'PERSISTED' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
