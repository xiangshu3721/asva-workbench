import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_DEFAULT_TIMEOUT_MS, CLIENT_ONE_LINE_UNDERSTANDING_REFRESH_TIMEOUT_MS, CLIENT_SALES_UNDERSTANDING_REFRESH_TIMEOUT_MS, CLIENT_UNDERSTANDING_REFRESH_TIMEOUT_MS, createHttpApi } from './clientApi'
import { readFileSync } from 'node:fs'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('consultation refresh client reliability', () => {
  it('uses a bounded refresh budget below the CloudBase function ceiling', async () => {
    expect(CLIENT_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBe(50_000)
    expect(CLIENT_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBeGreaterThan(CLIENT_DEFAULT_TIMEOUT_MS)
    expect(CLIENT_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBeLessThan(60_000)
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))))
    vi.stubGlobal('fetch', fetchMock)

    const pending = expect(createHttpApi('http://127.0.0.1:8788').refreshCustomerUnderstanding('STAFF-1', 'CUS-1', true)).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(CLIENT_UNDERSTANDING_REFRESH_TIMEOUT_MS)
    await pending
  })

  it('uses a bounded timeout for the independent sales refresh endpoint', async () => {
    expect(CLIENT_SALES_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBe(50_000)
    expect(CLIENT_SALES_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBeGreaterThan(CLIENT_DEFAULT_TIMEOUT_MS)
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))))
    vi.stubGlobal('fetch', fetchMock)

    const pending = expect(createHttpApi('http://127.0.0.1:8788').refreshCustomerSalesUnderstanding('STAFF-1', 'CUS-1', true)).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(CLIENT_SALES_UNDERSTANDING_REFRESH_TIMEOUT_MS)
    await pending
  })

  it('uses a shorter bounded timeout for the independent one-line refresh endpoint', async () => {
    expect(CLIENT_ONE_LINE_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBe(28_000)
    expect(CLIENT_ONE_LINE_UNDERSTANDING_REFRESH_TIMEOUT_MS).toBeLessThan(CLIENT_UNDERSTANDING_REFRESH_TIMEOUT_MS)
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))))
    vi.stubGlobal('fetch', fetchMock)

    const pending = expect(createHttpApi('http://127.0.0.1:8788').refreshCustomerOneLineUnderstanding('STAFF-1', 'CUS-1', true)).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(CLIENT_ONE_LINE_UNDERSTANDING_REFRESH_TIMEOUT_MS)
    await pending
  })

  it('keeps one-line, consultation, and sales refresh state and handlers independent', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(source).toContain('const [oneLineByCustomerId, setOneLineByCustomerId]')
    expect(source).toContain('const [oneLineRefreshingCustomerId, setOneLineRefreshingCustomerId]')
    expect(source).toContain('const oneLineRefreshing = oneLineRefreshingCustomerId === customer.id')
    expect(source).toContain('onRefresh={() => { void refreshOneLineUnderstanding(true).catch(')
    expect(source).toContain('onRefresh={() => { void refreshUnderstanding(true).catch(')
    expect(source).toContain('onSalesRefresh={() => { void refreshSalesUnderstanding(true).catch(')
    expect(source).toContain('await loadOneLineUnderstanding(true)')
    expect(source).toContain('await loadUnderstanding(true)')
    expect(source).toContain('await loadSalesUnderstanding(true)')
    expect(source).toContain('refs={oneLineResponse?.evidence_refs || []}')
    expect(source).not.toContain('refs={understandingResponse?.evidence_refs || []} loading={understandingLoading} processing={understandingProcessing}')
  })

  it('keeps the floating assistant removed and automatically refreshes stale understanding only when base data changes, not prompt version or assessments', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(source).not.toContain('<GlobalAIAssistant ')
    expect(source).toContain('autoUnderstandingRefreshAttemptsRef.current.has(attemptKey)')
    expect(source).toContain('autoUnderstandingRefreshAttemptsRef.current.add(attemptKey)')
    // V1.2 final: Only auto-refresh when base data fingerprint changed
    expect(source).toContain("response.status !== 'STALE'")
    expect(source).toContain('storedBaseFingerprint')
    expect(source).toContain('currentBaseFingerprint')
    expect(source).toContain('response.context_summary?.has_meaningful_input !== true')
    expect(source).toContain('runConsultationRefresh(requestCustomerId, false)')
  })

  it('keys consultation cache by current source fingerprint, refreshes on client changes, and protects previous AI fingerprint', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(source).toContain('const currentConsultationFingerprint = localConsultationTopics.source_fingerprint || currentOneLineFingerprint')
    expect(source).toContain('client-${clientFingerprint}')
    expect(source).toContain("useEffect(() => { void loadUnderstanding() }, [customer.id, currentConsultationFingerprint, props.profileRefreshRevision])")
    expect(source).toContain('force: forceRead || cacheDecision.forceRead')
    expect(source).toContain('consultationClientFingerprint: currentConsultationFingerprint')
    expect(source).toContain('clientSnapshotFingerprint: currentOneLineFingerprint')
    expect(source).toContain('currentConsultationTopics(scopedResponse, fallbackTopics)')
  })

  it('rejects late refresh responses before they can replace the current cached consultation response', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    const autoRefresh = source.slice(source.indexOf('const autoRefreshStaleUnderstanding ='), source.indexOf('const loadUnderstanding ='))
    const manualRefresh = source.slice(source.indexOf('const refreshUnderstanding = async'), source.indexOf('const refreshSalesUnderstanding = async'))
    expect(autoRefresh.indexOf('if (!canCommitCustomerResponse(')).toBeGreaterThan(-1)
    expect(autoRefresh.indexOf('if (!canCommitCustomerResponse(')).toBeLessThan(autoRefresh.indexOf('props.resourceCache.set(cacheKey, result)'))
    expect(manualRefresh.indexOf('if (!canCommitCustomerResponse(')).toBeGreaterThan(-1)
    expect(manualRefresh.indexOf('if (!canCommitCustomerResponse(')).toBeLessThan(manualRefresh.indexOf('props.resourceCache.set(cacheKey, result)'))
  })

  it('coalesces simultaneous consultation refresh requests and logs only the actual network request', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    const start = source.indexOf('const runConsultationRefresh =')
    const end = source.indexOf('const autoRefreshStaleUnderstanding =')
    const refresh = source.slice(start, end)
    expect(refresh).toContain('understandingRefreshFlightRef.current.run(flightKey')
    expect(refresh).toContain('CUSTOMER_UNDERSTANDING_REFRESH_MS')
    expect(refresh).toContain("result: 'ERROR'")
    const auto = source.slice(end, source.indexOf('const loadUnderstanding ='))
    const manual = source.slice(source.indexOf('const refreshUnderstanding = async'), source.indexOf('const refreshSalesUnderstanding = async'))
    expect(auto).toContain('runConsultationRefresh(requestCustomerId, false)')
    expect(manual).toContain('runConsultationRefresh(requestCustomerId, force)')
    expect(manual).toContain("error: ''")
  })

  it('handles refresh errors from both buttons without unhandled rejections', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    const oneLineHandled = source.match(/onRefresh=\{\(\) => \{ void refreshOneLineUnderstanding\(true\)\.catch\(\(\) => \{/g)
    const consultationHandled = source.match(/onRefresh=\{\(\) => \{ void refreshUnderstanding\(true\)\.catch\(\(\) => \{/g)
    expect(oneLineHandled).toHaveLength(1)
    expect(consultationHandled).toHaveLength(1)
  })

  it('shows elapsed refresh progress and exposes a verified successful result', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(source).toContain('function UnderstandingRefreshProgress')
    expect(source).toContain('已等待 {elapsedSeconds} 秒')
    expect(source).toContain("diagnostic?.model_call_status === 'SUCCEEDED'")
    expect(source).toContain("diagnostic.quality_gate === 'PASSED'")
    expect(source).toContain("diagnostic.persistence_result === 'CONFIRMED'")
    expect(source).toContain('查看成功验收详情')
  })

  it('keeps a previous response visible and labels read versus refresh failures accurately', () => {
    const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(source).toContain("error: `读取咨询理解失败：${error instanceof Error ? error.message : '请求未完成'}`")
    expect(source).toContain("error: `重新整理失败：${error instanceof Error ? error.message : '请求未完成'}`")
    expect(source).toContain('const scopedResponse = response?.customerId === customerId ? response : null')
    expect(source).toContain('const understanding = scopedResponse?.understanding || (understandingReadFailed ? fallback : undefined)')
    expect(source).toContain("const consultationStatus = consultationAiDisplayStatus(status, error, consultationView.state === 'HAS_SIGNALS')")
    expect(source).toContain("view === 'sales' ? understandingStatusLabel(salesStatus) : consultationStatus.label")
  })
})
