import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { normalizeCustomerDto } from './clientApi'

const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

describe('R043 progressive customer rendering', () => {
  it('renders the customer shell while the directory request is pending', () => {
    expect(appSource).toContain('directoryLoading={!database}')
    expect(appSource).toContain('customer-list-loading')
    expect(appSource).not.toContain('const customerPage = database ?')
  })

  it('starts the three independent AI reads on detail entry while deferring safety and evidence', () => {
    expect(appSource).toContain('onViewChange={changeUnderstandingView}')
    expect(appSource).toContain('Promise.all([loadOneLineUnderstanding(), loadUnderstanding(), loadSalesUnderstanding()])')
    expect(appSource).toContain('const loadUnderstanding = async () =>')
    expect(appSource).toContain('const loadSalesUnderstanding = async () =>')
    expect(appSource).toContain('const load = async () =>')
    expect(appSource).toContain('onToggle={(event) => setEvidenceOpen(event.currentTarget.open)}')
    expect(appSource).toContain('{evidenceOpen ? <EvidenceWorkspace')
    expect(appSource).not.toContain('if (understandingByCustomerId[requestCustomerId]) return\n    const requestSequence')
  })

  it('does not fall back to a previous customer during a routed switch', () => {
    expect(appSource).toContain('const selectedCustomer = selectedCustomerId ? database?.customers.find((item) => item.id === selectedCustomerId) : database?.customers[0]')
  })

  it('normalizes a coverage-only directory customer without treating the profile as loaded', () => {
    const customer = normalizeCustomerDto({ id: 'CUS-1', name: 'Synthetic 客户', profileMaterialization: { coverage: { percentage: 27, domains: [] } } })
    expect(customer.confirmedFacts).toEqual([])
    expect(customer.aiQuestions).toEqual([])
    expect(customer.profileMaterialization?.lifeEvents).toEqual([])
    expect(customer.profileMaterializationLoaded).toBe(false)
  })

  it('keeps full materialization loaded when the detail DTO includes its collections', () => {
    const customer = normalizeCustomerDto({ id: 'CUS-1', name: 'Synthetic 客户', profileMaterialization: { sections: [], lifeEvents: [], coverage: { percentage: 100, domains: [] } } })
    expect(customer.profileMaterializationLoaded).toBe(true)
  })

  it('keeps provisional profile items in the on-demand profile DTO', () => {
    const customer = normalizeCustomerDto({ id: 'CUS-1', name: 'Synthetic 客户', profileMaterialization: { sections: [], provisionalItems: [{ evidenceId: 'E-1', sourceId: 'SRC-1', fieldKey: 'occupation', value: '设计师', displayText: '客户正在探索新的职业方向', label: '客户表达 · 待核实', text: '客户正在探索新的职业方向', contentSource: 'STAFF_TRANSCRIBED_CUSTOMER', informationNature: 'PERSONAL_STATEMENT', verificationStatus: 'SOURCE_SUPPORTED', occurredAt: null, conflictState: 'UNCONFIRMED', sectionTitle: '职业与事业', evidenceIds: ['E-1'], basis: [] }], lifeEvents: [], coverage: { percentage: 50, domains: [] } } })
    expect(customer.profileMaterialization?.provisionalItems).toHaveLength(1)
    expect(customer.profileMaterialization?.provisionalItems[0].verificationStatus).toBe('SOURCE_SUPPORTED')
  })

  it('guards the renderer against an incomplete progressive materialization', () => {
    expect(appSource).toContain('const lifeEvents = materialization?.lifeEvents || []')
    expect(appSource).toContain('customer.profileMaterializationLoaded !== false')
  })

  it('uses session- and permission-scoped resource caches for customer reads', () => {
    expect(appSource).toContain('customerResourceScope')
    expect(appSource).toContain('customerUnderstandingCacheKey')
    expect(appSource).toContain('customerSalesUnderstandingCacheKey')
    expect(appSource).toContain('customerProfileCacheKey(props.staffId, props.permissionRole, requestCustomerId, customer.profileVersion ?? 0)')
    expect(appSource).toContain('sourceWorkspaceCacheKey(props.staffId, props.permissionRole, customer.id)')
    expect(appSource).toContain('props.resourceCache.load(cacheKey, async () =>')
    expect(appSource).toContain('props.onGetSalesUnderstanding(requestCustomerId)')
    expect(appSource).toContain('onLoadRef.current(force)')
    expect(appSource).toContain('if (loading || lastLoadedRefreshKeyRef.current === refreshKey) return')
    expect(appSource).toContain('lastLoadedRefreshKeyRef.current = null')
  })

  it('keeps customer understanding retryable and removes the working-hypothesis panel', () => {
    expect(appSource).toContain('重新理解')
    expect(appSource).toContain('const previous = current?.value || cached || null')
    expect(appSource).not.toContain('工作假设 · 仅供参考')
  })

  it('does not use the global directory refresh revision as the profile cache version', () => {
    expect(appSource).not.toContain('customerProfileCacheKey(props.staffId, requestCustomerId, props.profileRefreshRevision)')
    expect(appSource).toContain('refreshKey={customer.profileVersion ?? 0}')
  })

  it('opens the existing customer input on the first click and focuses its mounted editor', () => {
    expect(appSource).toContain('onClick={openSourceComposer}>更新客户档案')
    expect(appSource).toContain('moreDetailsRef.current.open = true')
    expect(appSource).toContain('evidenceDisclosureRef.current.open = true')
    expect(appSource).toContain('setEvidenceOpen(true)')
    expect(appSource).toContain('editorRequestId={composerRequest?.customerId === customer.id ? composerRequest.sequence : 0}')
    expect(appSource).toContain('editorRef.current.focus({ preventScroll: true })')
    expect(appSource).not.toContain('asva-open-source-composer')
  })

  it('lets mentors save text before requesting the evidence workspace and removes the source perspective toggle', () => {
    expect(appSource).toContain('historyInitiallyRequested={composerRequest?.customerId !== customer.id}')
    expect(appSource).toContain('const [historyRequested, setHistoryRequested] = useState(historyInitiallyRequested)')
    expect(appSource).toContain('if (!historyRequested) return')
    expect(appSource).toContain('onToggle={(event) => { if (event.currentTarget.open) setHistoryRequested(true) }}')
    expect(appSource).not.toContain('查看已有资料与依据')
    expect(appSource).toContain("sourcePerspective: 'STAFF_REPORTED'")
    expect(appSource).not.toContain('这是客户本人原话 / 原始资料')
    expect(appSource).toContain('const source = await onCreate(input)')
    // R048.17: Server triggers AUTO asynchronously; frontend no longer calls onProcess for AUTO
    expect(appSource).toContain('pollStatus')
    expect(appSource).toContain("setMessage('资料已保存，AI 整理暂未开启')")
    expect(appSource).not.toContain('startArchiveStatusPolling')
  })

  it('checks the archive status with bounded read-only refreshes while the profile is open', () => {
    expect(appSource).toContain('AUTO_PROFILE_REFRESH_INTERVAL_MS')
    expect(appSource).toContain('AUTO_PROFILE_REFRESH_MAX_ATTEMPTS')
    expect(appSource).toContain('void onLoadRef.current(true)')
    expect(appSource).toContain('稍后重新打开档案，可再次检查最新结果')
  })
})
