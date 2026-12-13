Warning: truncated output (original token count: 72079)
Total output lines: 2870

import { cloneElement, useCallback, useEffect, useRef, useState } from 'react'
import * as React from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createGuardedLocalApi, createLocalApi } from './api'
import type { Appointment, AppointmentWorkflowStatus, Customer, CustomerGrade, CustomerDraftPreview, CustomerSalesUnderstandingV1, CustomerUnderstandingV1, Database, EnrollmentDraft, FeedbackInput, ManualCustomerInput, MentorAccountResult, ProfileDraft, ProfileMaterialization, ProfileUpdate, ProfileValue, Product, Staff, UnderstandingInsight } from './domain'
import { createLocalRepository } from './repositories'
import { enrollmentSelectionMatches, clearPendingCustomerMutation, createHttpApi, createLocalAsyncApi, buildLocalConsultationTopics, operationsOverviewHasChatRecords, operationsOverviewHasVisibleCategories, readPendingCustomerMutation, rememberPendingCustomerMutation, type BasicDashboard, type ConsultationTopicsResponse, type CustomerMutationResult, type CustomerProfileResponse, type CustomerOneLineUnderstandingResponse, type CustomerSalesUnderstandingResponse, type CustomerUnderstandingResponse, type SafetyAssessmentResponse, type FeedbackDraftInput, type SourceRecord, type SourceSaveStatus, type SourceWorkspace, type WorkbenchApi, type AssessmentPreview, type AssessmentBinding, type OperationsOverview, type OperationsRange } from './clientApi'
import { assembleCustomerContext, type AiBrief, type AiCoreSummary } from './customer-ai'
import { createRuleOneLineUnderstanding, mergeOneLineCustomer, selectOneLineUnderstanding } from './one-line-understanding'
import { displayProfileValue, PROFILE_SECTIONS, profileSourceLabel, profileUpdateLabel } from './profile'
import { humanizeEvidenceType, humanizeLevel, humanizeProcessingStatus, humanizeStrategy, humanizeTiming, sanitizeUserVisibleText } from './presentationCopy'
import { clearAssistantHistory } from './GlobalAIAssistant'
import { DebugPanel, ReleaseIndicator } from './DebugPanel'
import { canStartCustomerSave } from './save-contract'
import { HashRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { isStaleProcessing } from './processing-contract'
import { releasesMatch } from './release-meta'
// @ts-expect-error Shared runtime module intentionally stays framework-neutral.
import { aiFailureMessage, persistenceFailureMessage, sourceProcessingPresentation } from '../shared/source-processing-state.mjs'
import { canCommitCustomerResponse, createCustomerScopedState, isCustomerScopedStateFor, type CustomerScopedState } from './customer-switch-safety'

// @ts-expect-error Shared capability registry intentionally stays framework-neutral.
import { hasH5ShareCapability } from '../shared/assessment-registry.mjs'
import { UNASSIGNED_OWNER_FILTER, filterCustomerDirectory, ownerFilterStaffOptions, type OwnerFilterValue } from './customer-directory-filter'
import { customerDirectoryConcernPreview } from './customer-directory-concern-preview'
import { consultationAiDisplayStatus } from './consultation-ai-display-status'
// @ts-expect-error Shared runtime module intentionally stays framework-neutral.
import { PASSWORD_POLICY_CODES, PASSWORD_POLICY_MESSAGES, validatePassword } from '../shared/password-policy.mjs'
// @ts-expect-error Shared runtime module intentionally stays framework-neutral.
import { accountAvatar, accountPanelFor, accountRoleLabel } from '../shared/account-identity.mjs'
import { clearAccessToken, readAccessToken, readAccessTokenIdentity, readLastLoginPhone, writeLastLoginPhone } from './auth-storage'
import { runtimeConfig } from './runtime-config'
import { createResourceCache, type ResourceCache } from './app-data-cache'
import { clearSessionSnapshots, readSessionSnapshot, writeSessionSnapshot } from './session-snapshots'
import { sortProductsForSelection } from './product-order'
import { buildCustomerInputHistory, formatBeijingMinute } from './customer-input-history'
import { buildMentorCopyText, insertMentorSnapshot, publicMentorSummary, reconcileMentorSnapshot, type TemporaryMentorCredential } from './mentor-account-ux'
import { isSourceSavePending, shouldStartSourceAi, transitionSourceSaveState, type SourceSaveState } from './save-reliability'
import { AUTO_PROFILE_REFRESH_INTERVAL_MS, AUTO_PROFILE_REFRESH_MAX_ATTEMPTS, automaticProfileStatusMessage, countProfileVerificationItems, customerProfileCoverageLabel, isAutomaticProfileInProgress, shouldOfferManualProfileArchive } from './customer-profile-status'
import { canUpdateCustomerFromIdentityReview, isCustomerIdentityConfirmationError } from './customer-identity-errors'
import { archiveCustomerInitialNotes } from './customer-initial-archive'
import { buildConsultationPanelView, type ConsultationIssueCard, type ConsultationPanelState } from './consultation-panel-view'
import { consultationCacheDecision, currentConsultationTopics } from './consultation-cache-policy'
import { AssessmentCardErrorBoundary, AssessmentCardVisualization, AssessmentMetricsPreview, assessmentDisplayText } from './AssessmentCardVisualization'
import { AssessmentPanelControls, revealAssessmentForImport } from './AssessmentPanelControls'
import { createConsultationRefreshFlight } from './consultation-refresh-flight'
import { createAiViewScheduler } from './ai-view-scheduler'
// @ts-expect-error Shared runtime module intentionally stays framework-neutral.
import { validateCustomerContacts } from '../shared/customer-foundation.mjs'
const repository = createLocalRepository()
const api = createLocalApi(repository)
const appEnv = runtimeConfig.appEnv
const dataMode = runtimeConfig.dataMode
const remoteBaseUrl = runtimeConfig.apiBaseUrl
const isRemoteStaff = appEnv !== 'mock'
const staffStorage = window.localStorage
const workbenchApi: WorkbenchApi = appEnv === 'mock' ? createLocalAsyncApi(createGuardedLocalApi(repository)) : createHttpApi(remoteBaseUrl)
// The server-side budget guard remains authoritative. This small client queue
// only prevents the three default view requests from racing each other in one
// browser tab and coalesces identical customer/view/fingerprint work.
const aiViewScheduler = createAiViewScheduler({ concurrency: 2 })
type MePanel = 'account' | 'team'
const PASSWORD_POLICY_HINT = '密码需为 5～64 位，可使用英文字母、数字和常见特殊符号；无需强制混合大小写、数字或符号。请避开明显弱密码和手机号。'
function passwordErrorMessage(error: unknown) {
  const code = (error as { serverCode?: string; code?: string })?.serverCode || (error as { code?: string })?.code
  return (code && PASSWORD_POLICY_MESSAGES[code]) || (error instanceof Error ? error.message : '密码不符合要求')
}
function validatePasswordInput(value: string) {
  try { validatePassword(value); return '' } catch (error) { return passwordErrorMessage(error) }
}
function getConfirmPasswordError(newPassword: string, confirmPassword: string) {
  if (!confirmPassword) return ''
  return newPassword === confirmPassword ? '' : PASSWORD_POLICY_MESSAGES[PASSWORD_POLICY_CODES.CONFIRM_MISMATCH]
}
type CustomerFilter = '待处理' | '待跟进' | '已完成'

const statusLabel: Record<AppointmentWorkflowStatus, string> = { WAIT_ASSIGN: '待分配', WAIT_FOLLOW_UP: '待跟进', WAIT_FEEDBACK: '待反馈', COMPLETED: '已完成' }
const statusTone: Record<AppointmentWorkflowStatus, 'amber' | 'blue' | 'rose' | 'green'> = { WAIT_ASSIGN: 'amber', WAIT_FOLLOW_UP: 'blue', WAIT_FEEDBACK: 'rose', COMPLETED: 'green' }
const statusRank: Record<AppointmentWorkflowStatus, number> = { WAIT_ASSIGN: 0, WAIT_FOLLOW_UP: 1, WAIT_FEEDBACK: 2, COMPLETED: 3 }
type SourceCreateInput = { customerId: string; sourceType: string; rawText: string; operationId?: string; customerOperationId?: string; dialogueConfirmation: string; archiveIntent?: 'CUSTOMER_UPDATE'; sourcePerspective?: 'STAFF_REPORTED' | 'CUSTOMER_FIRST_PARTY'; fileRef?: string; notes?: string; document?: { filename: string; mimeType: string; extension: string; size: number; fileHash: string; charCount: number; extractedText: string } }

function sourceFileInfo(fileRef?: string) {
  try { const value = JSON.parse(fileRef || ''); return value?.storage === 'TEMPORARY' ? value as { original_filename: string; file_type: string; size: number } : null } catch { return null }
}

function sourceFailureMessage(error: unknown, phase: 'save' | 'ai' = 'ai') {
  const code = (error as { serverCode?: string; code?: string })?.serverCode || (error as { code?: string })?.code
  return phase === 'save' || (typeof code === 'string' && code.startsWith('FEISHU_')) ? persistenceFailureMessage({ code }) : aiFailureMessage({ code })
}
function onDemandAiStatusMessage(error: unknown) {
  const code = (error as { serverCode?: string; code?: string })?.serverCode || (error as { code?: string })?.code
  if (code === 'ON_DEMAND_AI_DISABLED' || code === 'ON_DEMAND_AI_AUTO_TRIGGER_DISABLED') return '资料已保存，AI 整理暂未开启'
  if (code === 'ON_DEMAND_AI_DAILY_LIMIT_REQUIRED' || code === 'ON_DEMAND_AI_DAILY_LIMIT_REACHED') return '资料已保存，AI 整理暂不可用，请稍后手动整理。'
  return sourceFailureMessage(error)
}
function customerSaveFailureMessage(error: unknown) {
  const code = (error as { serverCode?: string; code?: string })?.serverCode || (error as { code?: string })?.code
  const matches = (error as { matches?: Array<{ matchedBy?: string }> })?.matches || []
  const matchedBy = new Set(matches.map((match) => match.matchedBy))
  if (code === 'CUSTOMER_SAVE_UNKNOWN') return '保存结果暂时无法确认，原内容仍保留。请稍后查询或重试。'
  if (code === 'CUSTOMER_SAVE_CONFIRMED_FAILED') return '客户保存已确认失败，填写内容仍保留，请修正后重试。'
  if (code === 'CUSTOMER_SAVE_COMMITTED_RESULT_UNAVAILABLE') return '客户保存已确认，但客户已有后续更新，请刷新后查看。'
  if (code === 'IDENTITY_CONFLICT') return '手机号和微信号分别匹配到了不同客户，请核对两项联系方式后再保存。'
  if (code === 'CUSTOMER_DUPLICATE') {
    const identity = (error as { identity?: { match_reasons?: string[] } })?.identity
    const reasons = identity?.match_reasons || []
    if (reasons.includes('PHONE_EXACT') && reasons.includes('WECHAT_EXACT')) return '联系方式已对应已有客户，请打开原档案更新。'
    if (reasons.includes('PHONE_EXACT')) return '手机号已被使用，请打开原档案更新。'
    if (reasons.includes('WECHAT_EXACT')) return '微信号已被使用，请打开原档案更新。'
    if (matchedBy.has('phone_and_wechat')) return '手机号和微信号已对应已有客户。'
    if (matchedBy.has('phone')) return '手机号已被使用。'
    if (matchedBy.has('wechat')) return '微信号已被使用。'
    return '联系方式已被系统占用，无法创建重复客户。'
  }
  if (code === 'REQUEST_TIMEOUT' || code === 'NETWORK_UNREACHABLE' || code === 'CORS_PREFLIGHT_FAILED' || code === 'CORS_ERROR') return '保存结果暂未确认，原内容仍保留。请稍后重试，系统会继续使用同一操作编号核对，避免重复创建客户。'
  return sourceFailureMessage(error, 'save')
}

function Avatar({ staff, size = 'md' }: { staff?: Staff; size?: 'sm' | 'md' | 'lg' }) { return <span className={`avatar avatar-${size}`}>{accountAvatar(staff?.name)}</span> }
function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'blue' | 'green' | 'amber' | 'rose' | 'dark' }) { return <span className={`badge badge-${tone}`}>{children}</span> }
function ButtonSpinner() { return <span className="button-spinner" aria-hidden="true" /> }
function GradeBadge({ grade }: { grade: CustomerGrade }) { return <span className={`grade grade-${grade}`}>{grade}</span> }
function SectionTitle({ title, action }: { title: string; action?: ReactNode }) { return <div className="section-title"><h2>{title}</h2>{action}</div> }
function roleName(staff: Staff) { return accountRoleLabel(staff.permissionRole) }
function staffStatusLabel(status: Staff['status']) { return status === 'ACTIVE' ? '在职' : '已停用' }
const DASHBOARD_TTL_MS = 90_000
const MENTOR_TTL_MS = 180_000
const DATABASE_TTL_MS = 45_000
const LOADING_DELAY_MS = 200
const SESSION_SNAPSHOT_TTL_MS = 30 * 60 * 1000
const appStartedAt = typeof performance === 'undefined' ? 0 : performance.now()
const cacheRefreshRevisionKey = (cacheKey: string) => `${cacheKey}:refresh-revision`
function shouldForceCacheRefresh(cache: ResourceCache, cacheKey: string, revision: number) {
  return revision > (cache.get<number>(cacheRefreshRevisionKey(cacheKey)) ?? -1)
}
function markCacheRefreshRevision(cache: ResourceCache, cacheKey: string, revision: number) {
  cache.set(cacheRefreshRevisionKey(cacheKey), revision)
}
type StaffSnapshot = Pick<Staff, 'id' | 'name' | 'role' | 'permissionRole' | 'status' | 'loginEnabled' | 'displayRole' | 'title' | 'specialty' | 'avatar'> & { authVersion: number }
function staffSessionIdentity(staffId: string) {
  const tokenIdentity = readAccessTokenIdentity()
  const authVersion = tokenIdentity?.staffId === staffId ? tokenIdentity.authVersion : 0
  return `${staffId}:${authVersion}`
}
const dashboardCacheKey = (staffId: string) => `dashboard:${staffSessionIdentity(staffId)}`
const basicDashboardCacheKey = (staffId: string) => `dashboard-basic:${staffSessionIdentity(staffId)}:scoped`
const mentorCacheKey = (staffId: string, status = '') => `mentors:${staffSessionIdentity(staffId)}:${status || 'all'}`
const staffSnapshotKey = (staffId: string) => `asva:session:staff:${staffSessionIdentity(staffId)}`
const basicDashboardSnapshotKey = (staffId: string) => `asva:session:dashboard:${staffSessionIdentity(staffId)}:scoped`
const mentorSnapshotKey = (staffId: string) => `asva:session:mentors:${staffSessionIdentity(staffId)}:all`
const customerDetailCacheKey = (staffId: string, customerId: string) => `customer-detail:${staffSessionIdentity(staffId)}:${customerId}`
const customerResourceScope = (staffId: string, permissionRole: string) => `${staffSessionIdentity(staffId)}:${permissionRole || 'UNKNOWN'}`
const customerOneLineUnderstandingCacheKey = (staffId: string, permissionRole: string, customerId: string, clientFingerprint: string) => `customer-one-line-understanding:${customerResourceScope(staffId, permissionRole)}:${customerId}:client-${clientFingerprint}`
const customerUnderstandingCacheKey = (staffId: string, permissionRole: string, customerId: string, clientFingerprint: string) => `customer-understanding:${customerResourceScope(staffId, permissionRole)}:${customerId}:client-${clientFingerprint}`
const customerSalesUnderstandingCacheKey = (staffId: string, permissionRole: string, customerId: string, clientFingerprint: string) => `customer-sales-understanding:${customerResourceScope(staffId, permissionRole)}:${customerId}:client-${clientFingerprint}`
const customerProfileCacheKey = (staffId: string, permissionRole: string, customerId: string, dataVersion = 0) => `customer-profile:${customerResourceScope(staffId, permissionRole)}:${customerId}:v${dataVersion}`
const sourceWorkspaceCacheKey = (staffId: string, permissionRole: string, customerId: string) => `source-workspace:${customerResourceScope(staffId, permissionRole)}:${customerId}`
function mergeCustomerDetail(directory: Database, detail: Database, customerId: string): Database {
  const replaceCustomerScoped = <T extends { customerId: string }>(current: T[], next: T[]) => [...current.filter((item) => item.customerId !== customerId), ...next]
  const detailCustomer = detail.customers.find((item) => item.id === customerId)
  return {
    ...directory,
    customers: detailCustomer ? directory.customers.map((item) => item.id === customerId ? detailCustomer : item) : directory.customers,
    appointments: replaceCustomerScoped(directory.appointments, detail.appointments),
    sessions: replaceCustomerScoped(directory.sessions, detail.sessions),
    enrollments: replaceCustomerScoped(directory.enrollments, detail.enrollments),
    profileChanges: replaceCustomerScoped(directory.profileChanges, detail.profileChanges),
    staff: detail.staff.length ? detail.staff : directory.staff,
    products: detail.products.length ? detail.products : directory.products,
  }
}
function mergeDirectoryCustomer(current: Customer | undefined, next: Customer): Customer {
  if (!current) return next
  const merged = { ...current, ...next }
  const detailOnlyKeys: Array<keyof Customer> = ['profileFields', 'profileFieldMeta', 'profileMaterialization', 'profileMaterializationLoaded', 'understanding', 'understandingStatus', 'understandingMeta', 'oneLineUnderstanding', 'oneLineUnderstandingStatus', 'oneLineUnderstandingMeta', 'salesUnderstanding', 'salesUnderstandingStatus', 'salesUnderstandingMeta', 'safety', 'safetyStatus', 'safetyMeta', 'brief']
  for (const key of detailOnlyKeys) {
    if (current[key] !== undefined && (next[key] === undefined || (key === 'profileMaterializationLoaded' && current[key] === true))) merged[key] = current[key] as never
  }
  return merged
}
function mergeDirectoryDatabase(current: Database | null, next: Database): Database {
  if (!current) return next
  return { ...next, customers: next.customers.map((item) => mergeDirectoryCustomer(current.customers.find((candidate) => candidate.id === item.id), item)) }
}
function emptyDirectoryDatabase(staff: Staff): Database {
  return { staff: [staff], customers: [], appointments: [], sessions: [], followups: [], products: [], enrollments: [], profileChanges: [] }
}
function toStaffSnapshot(staff: Staff): StaffSnapshot { return { id: staff.id, name: staff.name, role: staff.role, permissionRole: staff.permissionRole, status: staff.status, loginEnabled: staff.loginEnabled, displayRole: staff.displayRole, title: staff.title, specialty: staff.specialty, avatar: staff.avatar, authVersion: Number((staff as Staff & { authVersion?: number }).authVersion || readAccessTokenIdentity()?.authVersion || 0) } }
function fromStaffSnapshot(snapshot: StaffSnapshot): Staff { return { ...snapshot, phone: '' } }
function logAppPerformance(metric: string, extra: Record<string, unknown> = {}) { if (import.meta.env.DEV) console.info('[ASVA_PERF]', JSON.stringify({ metric, value_ms: Math.round(performance.now() - appStartedAt), ...extra })) }
function useDelayedLoading(active: boolean, delayMs = LOADING_DELAY_MS) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!active) { setVisible(false); return undefined }
    const timer = window.setTimeout(() => setVisible(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [active, delayMs])
  return active && visible
}
function AppBootLoading({ error, onRetry }: { error?: string; onRetry?: () => void }) { return <main className="login-page app-boot-loading" aria-busy="true"><section className="login-card"><div className="eyebrow">ASVA</div><h1>正在进入工作台…</h1><p>{error || '正在准备工作台，请稍候。'}</p>{error && onRetry && <button className="primary-button full-width" type="button" onClick={onRetry}>重新连接</button>}</section></main> }
function AppDataLoading({ error, onRetry }: { error?: string; onRetry?: () => void }) { const visible = useDelayedLoading(true); return <section className={`surface app-data-loading ${visible ? '' : 'app-data-loading-quiet'}`} aria-busy="true">{visible && <><div className="inline-loading-mark" aria-hidden="true" /><h2>{error ? '工作台数据暂时无法更新' : '正在加载…'}</h2>{error ? <><p>{error}</p>{onRetry && <button className="secondary-button small" type="button" onClick={onRetry}>重新加载</button>}</> : <p>页面很快就会准备好。</p>}</>}</section> }
function workflowStatus(appointment: Appointment): AppointmentWorkflowStatus { return appointment.status as AppointmentWorkflowStatus }
function Login({ api, onLogin }: { api: WorkbenchApi; onLogin: (account: Staff & { mustChangePassword?: boolean }) => void }) {
  const [phone, setPhone] = useState(() => readLastLoginPhone())
  const [password, setPassword] = useState(appEnv === 'mock' ? '888888' : '')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const submit = async (event: FormEvent) => { event.preventDefault(); setLoading(true); setError(''); try { const normalizedPhone = phone.trim(); const account = await api.login(normalizedPhone, password); writeLastLoginPhone(normalizedPhone); onLogin(account) } catch (loginError) { setError(loginError instanceof Error ? loginError.message : '登录失败') } finally { setLoading(false) } }
  return <main className="login-page"><div className="login-orbit orbit-one" /><div className="login-orbit orbit-two" /><section className="login-card"><div className="brand-lockup"><img className="brand-logo" src={`${import.meta.env.BASE_URL}assets/asva-logo.png`} alt="ASVA" /><div><strong>ASVA</strong><span>客户关怀系统</span></div></div><div className="login-copy"><div className="eyebrow">SERVICE FLOW</div><h1>看见客户，<br /><em>传递空静爱。</em></h1><p>资料进入，管理员从客户档案开始工作。</p></div><form onSubmit={submit} className="login-form"><label>手机号<input value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="numeric" autoComplete="username" /></label><label>密码<div className="code-row"><input type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" /><button type="button" className="text-button" onClick={() => setShowPassword((value) => !value)}>{showPassword ? '隐藏' : '显示'}</button></div></label>{(error || runtimeConfig.configurationError) && <p className="form-error">{error || runtimeConfig.configurationError}</p>}<button className="primary-button full-width" type="submit" disabled={loading}>{loading && <ButtonSpinner />}{loading ? '正在验证…' : '进入工作台'} <span>→</span></button></form>{appEnv === 'mock' ? <div className="login-hint">仅 Mock：请使用本地演示密码</div> : <div className="login-hint">密码只在服务端校验，不会写入浏览器。</div>}</section></main>
}

function ChangePassword({ api, onComplete }: { api: WorkbenchApi; onComplete: () => void }) {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [newPasswordError, setNewPasswordError] = useState('')
  const [confirmPasswordError, setConfirmPasswordError] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const nextError = validatePasswordInput(newPassword)
    const confirmError = !confirmPassword ? '请再次输入新密码' : getConfirmPasswordError(newPassword, confirmPassword)
    setNewPasswordError(nextError)
    setConfirmPasswordError(confirmError)
    setError('')
    if (nextError || confirmError) return
    setLoading(true)
    try { await api.changePassword('', newPassword); onComplete() } catch (changeError) { setNewPasswordError(passwordErrorMessage(changeError)) } finally { setLoading(false) }
  }
  return <main className="login-page"><section className="login-card"><div className="eyebrow">FIRST LOGIN</div><h1>设置新密码</h1><p className="modal-lede">为了账号安全，请设置自己的登录密码。{PASSWORD_POLICY_HINT} 新密码不能与初始密码相同。</p><form onSubmit={submit} className="login-form"><label>新密码<input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => { setNewPassword(event.target.value); setNewPasswordError(''); setError(''); setConfirmPasswordError(getConfirmPasswordError(event.target.value, confirmPassword)) }} />{newPasswordError && <span className="form-error">{newPasswordError}</span>}</label><label>确认新密码<input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => { setConfirmPassword(event.target.value); setConfirmPasswordError(getConfirmPasswordError(newPassword, event.target.value)); setError('') }} />{confirmPasswordError && <span className="form-error">{confirmPasswordError}</span>}</label>{error && <p className="form-error">{error}</p>}<button className="primary-button full-width" type="submit" disabled={loading}>{loading && <ButtonSpinner />}{loading ? '保存中…' : '确认修改'} <span>→</span></button></form></section></main>
}

function WorkbenchApp() {
  const [loggedInStaffId, setLoggedInStaffId] = useState<string | null>(() => {
    if (appEnv === 'mock') return staffStorage.getItem('asva-demo-staff-v2')
    const tokenIdentity = readAccessTokenIdentity()
    return tokenIdentity?.staffId || (readAccessToken() ? staffStorage.getItem('asva-demo-staff-v2') : null)
  })
  const [currentStaff, setCurrentStaff] = useState<Staff | null>(() => {
    if (!isRemoteStaff) return loggedInStaffId ? api.staff(loggedInStaffId) ?? null : null
    if (!loggedInStaffId) return null
    const snapshot = readSessionSnapshot<StaffSnapshot>(staffSnapshotKey(loggedInStaffId), SESSION_SNAPSHOT_TTL_MS)
    return snapshot ? fromStaffSnapshot(snapshot) : null
  })
  const dataCacheRef = useRef<ResourceCache | null>(null)
  if (!dataCacheRef.current) {
    dataCacheRef.current = createResourceCache()
    if (loggedInStaffId) {
      const dashboardSnapshot = readSessionSnapshot<BasicDashboard>(basicDashboardSnapshotKey(loggedInStaffId), SESSION_SNAPSHOT_TTL_MS)
      if (dashboardSnapshot) dataCacheRef.current.set(basicDashboardCacheKey(loggedInStaffId), dashboardSnapshot)
      const mentorSnapshot = readSessionSnapshot<Awaited<ReturnType<WorkbenchApi['teamSnapshot']>>>(mentorSnapshotKey(loggedInStaffId), SESSION_SNAPSHOT_TTL_MS)
      if (mentorSnapshot) dataCacheRef.current.set(mentorCacheKey(loggedInStaffId), mentorSnapshot)
    }
  }
  const dataCache = dataCacheRef.current
  const [mustChangePassword, setMustChangePassword] = useState(() => staffStorage.getItem('asva-password-change-required') === 'true')
  const [authRestoring, setAuthRestoring] = useState(() => isRemoteStaff && Boolean(readAccessToken()) && !currentStaff)
  const [identityLoading, setIdentityLoading] = useState(Boolean(loggedInStaffId && isRemoteStaff))
  const [identityError, setIdentityError] = useState('')
  const validatedStaffRef = useRef<string | null>(null)
  const shellPerformanceLoggedRef = useRef(false)
  const [mePanel, setMePanel] = useState<MePanel>('account')
  const location = useLocation()
  const navigate = useNavigate()
  const routeCustomerMatch = location.pathname.match(/^\/customers\/([^/]+)/)
  const selectedCustomerId = routeCustomerMatch ? decodeURIComponent(routeCustomerMatch[1]) : null
  const view = location.pathname.startsWith('/customers') ? 'customers' : location.pathname === '/me' ? 'me' : 'home'
  const [manualCustomerOpen, setManualCustomerOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [database, setDatabase] = useState<Database | null>(() => {
    if (remoteBaseUrl || dataMode === 'production') return null
    if (!loggedInStaffId) return null
    try { return api.dashboard(loggedInStaffId) } catch { return null }
  })
  const [loadError, setLoadError] = useState('')
  const [onDemandAiAvailability, setOnDemandAiAvailability] = useState({ manual: false, auto: false })

  useEffect(() => {
    let cancelled = false
    const frontendMetaUrl = `${import.meta.env.BASE_URL}build-meta.json`
    Promise.all([
      workbenchApi.health(),
      fetch(frontendMetaUrl).then((response) => response.ok ? response.json() : null).catch(() => null),
    ]).then(([backend, frontend]) => {
      if (cancelled) return
      const flags = backend.featureFlags || {}
      const guarded = flags.onDemandAiProcessing === true && Number(flags.onDemandAiDailyLimit || 0) > 0
      const manual = guarded
      // This remains false by default. A saved source can use AUTO only after
      // the separate switch and non-empty scoped canary are intentionally
      // R048.17: Canary whitelist removed — AUTO is available to all authorized mentors
      const auto = guarded && flags.onDemandAiAutoTrigger === true
      setOnDemandAiAvailability({ manual, auto })
      const frontendRelease = frontend?.release || 'UNKNOWN'
      const backendRelease = backend.release || 'UNKNOWN'
      const versionCompatible = releasesMatch(frontend, backend)
      const handshake = {
        'Frontend Environment': appEnv,
        'Frontend Release': frontendRelease,
        'API Base': remoteBaseUrl || 'UNSET',
        'Backend Reachable': 'YES',
        'Backend Environment': backend.appEnv || backend.environment || 'UNKNOWN',
        'Backend Release': backendRelease,
        'Version Compatible': versionCompatible === null ? 'UNKNOWN' : versionCompatible ? 'YES' : 'NO',
        'Auth Mode': backend.authMode || 'UNKNOWN',
        'Data Mode': backend.dataMode || 'UNKNOWN',
      }
      console.info('[ASVA][ENVIRONMENT_HANDSHAKE]', handshake)
      const mismatches = [
        runtimeConfig.configurationError ? 'FRONTEND_CONFIGURATION' : '',
        backend.appEnv && appEnv !== 'invalid' && backend.appEnv !== appEnv ? 'ENVIRONMENT_MISMATCH' : '',
        versionCompatible === false ? 'VERSION_MISMATCH' : '',
        appEnv !== 'mock' && backend.dataMode !== 'production' ? 'DATA_MODE_MISMATCH' : '',
      ].filter(Boolean)
      if (mismatches.length) console.warn('[ASVA][ENVIRONMENT_MISMATCH]', { mismatches, handshake })
    }).catch((error: unknown) => {
      if (!cancelled) console.warn('[ASVA][ENVIRONMENT_HANDSHAKE]', { 'Backend Reachable': 'NO', code: (error as { code?: string })?.code || 'UNKNOWN', message: error instanceof Error ? error.message : 'health check failed' })
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (authRestoring) return
    if (!loggedInStaffId) {
      setCurrentStaff(null)
      setIdentityLoading(false)
      return
    }
    if (!isRemoteStaff && currentStaff?.id === loggedInStaffId) {
      setIdentityLoading(false)
      return
    }
    if (validatedStaffRef.current === loggedInStaffId) {
      setIdentityLoading(false)
      return
    }
    let cancelled = false
    validatedStaffRef.current = loggedInStaffId
    setIdentityLoading(true)
    setIdentityError('')
    const loadCurrentStaff = isRemoteStaff ? workbenchApi.staff(loggedInStaffId) : Promise.resolve(api.staff(loggedInStaffId))
    loadCurrentStaff.then((profile) => {
      if (cancelled) return
      if (!profile) throw new Error('账号不存在')
      writeSessionSnapshot(staffSnapshotKey(profile.id), toStaffSnapshot(profile))
      setCurrentStaff(profile)
      setDatabase(dataCache.get<Database>(dashboardCacheKey(profile.id)) ?? null)
      setMePanel('account')
      setIdentityLoading(false)
    }).catch((error: Error) => {
      if (cancelled) return
      clearSessionSnapshots()
      dataCache.invalidatePrefix('')
      setCurrentStaff(null)
      setLoggedInStaffId(null)
      setIdentityError(error.message || '登录状态已失效，请重新登录')
      setIdentityLoading(false)
    })
    return () => { cancelled = true }
  }, [authRestoring, currentStaff?.id, dataCache, loggedInStaffId])

  useEffect(() => {
    if (!authRestoring) return undefined
    let cancelled = false
    setIdentityLoading(true)
    workbenchApi.staff('').then((profile) => {
      if (cancelled) return
      if (!profile) throw new Error('账号不存在')
      writeSessionSnapshot(staffSnapshotKey(profile.id), toStaffSnapshot(profile))
      validatedStaffRef.current = profile.id
      setCurrentStaff(profile)
      setDatabase(dataCache.get<Database>(dashboardCacheKey(profile.id)) ?? null)
      setLoggedInStaffId(profile.id)
      setAuthRestoring(false)
      setIdentityLoading(false)
    }).catch((error: Error) => {
      if (cancelled) return
      clearAccessToken()
      clearSessionSnapshots()
      clearAssistantHistory()
      dataCache.invalidatePrefix('')
      staffStorage.removeItem('asva-demo-staff-v2')
      staffStorage.removeItem('asva-password-change-required')
      setCurrentStaff(null)
      setLoggedInStaffId(null)
      setMustChangePassword(false)
      setAuthRestoring(false)
      setIdentityError(error.message || '登录状态已失效，请重新登录')
      setIdentityLoading(false)
    })
    return () => { cancelled = true }
  }, [authRestoring, dataCache])

  const activeStaff = currentStaff
  const canSeeAll = activeStaff?.permissionRole === 'ADMIN'
  const [customerSaveToast, setCustomerSaveToast] = useState<{ text: string; tone: 'success' | 'warning' } | null>(null)
  const customerSaveToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showCustomerSaveToast = (text: string, tone: 'success' | 'warning') => {
    setCustomerSaveToast({ text, tone })
  }

  useEffect(() => {
    if (!customerSaveToast) return undefined
    if (customerSaveToastTimerRef.current) clearTimeout(customerSaveToastTimerRef.current)
    customerSaveToastTimerRef.current = setTimeout(() => {
      customerSaveToastTimerRef.current = null
      setCustomerSaveToast(null)
    }, 3500)
    return () => {
      if (customerSaveToastTimerRef.current) {
        clearTimeout(customerSaveToastTimerRef.current)
        customerSaveToastTimerRef.current = null
      }
    }
  }, [customerSaveToast])

  useEffect(() => {
    if (!activeStaff || authRestoring || identityLoading) return undefined
    const pending = readPendingCustomerMutation()
    if (!pending) return undefined
    if (pending.actorId !== activeStaff.id) { clearPendingCustomerMutation(pending.operationId); return undefined }
    let cancelled = false
    workbenchApi.customerSaveStatus(activeStaff.id, pending.operationId, pending.customerId).then((status) => {
      if (cancelled) return
      if ((status.status === 'PERSISTED' || status.status === 'COMMITTED') && status.customer) {
        applyCustomerMutation({ customer: status.customer, enrollments: status.enrollments || [], profileChanges: status.profileChanges || [], createdCustomerId: status.createdCustomerId || status.customerId, customerCreated: status.customerCreated === true, persistenceStatus: status.persistenceStatus || 'COMMITTED', enrollmentStatus: status.enrollmentStatus || status.mutation?.enrollmentStatus || 'COMPLETED', enrollmentMessage: status.enrollmentMessage, mutation: status.mutation })
        void refreshCustomerInputHistory(status.customer.id)
        clearPendingCustomerMutation(pending.operationId)
        showCustomerSaveToast('资料已保存，请到档案变更历史里查询', 'success')
      } else if (status.status === 'UNKNOWN') {
        showCustomerSaveToast('上一笔客户保存结果暂时无法确认，原操作仍保留，请稍后重试。', 'warning')
      } else if (status.status === 'FAILED') {
        clearPendingCustomerMutation(pending.operationId)
        showCustomerSaveToast('上一笔客户保存已确认失败，原操作内容需要重新提交。', 'warning')
      }
    }).catch(() => { if (!cancelled) showCustomerSaveToast('上一笔客户保存结果暂时无法确认，请稍后查询。', 'warning') })
    return () => { cancelled = true }
  }, [activeStaff?.id, authRestoring, identityLoading])

  useEffect(() => {
    if (!activeStaff || shellPerformanceLoggedRef.current) return
    shellPerformanceLoggedRef.current = true
    logAppPerformance('APP_SHELL_VISIBLE_MS', { warm_staff_snapshot: true })
  }, [activeStaff])

  useEffect(() => {
    if (view !== 'customers' || !loggedInStaffId || !currentStaff || authRestoring || identityLoading) return
    let cancelled = false
    const staffId = currentStaff.id
    const dashboardKey = dashboardCacheKey(staffId)
    const cachedDatabase = dataCache.get<Database>(dashboardKey)
    const startedAt = performance.now()
    setDatabase(cachedDatabase ?? null)
    setLoadError('')
    const forceRefresh = revision > 0
    dataCache.load(dashboardKey, () => workbenchApi.customerDirectory(staffId), { ttlMs: DATABASE_TTL_MS, force: forceRefresh }).then((next) => { if (!cancelled) { setDatabase((current) => mergeDirectoryDatabase(current, next)); logAppPerformance('CUSTOMER_DIRECTORY_READY_MS', { duration_ms: Math.round(performance.now() - startedAt), from_cache: Boolean(cachedDatabase) }) } }).catch((error: Error) => { if (!cancelled && !dataCache.get<Database>(dashboardKey)) { setDatabase(emptyDirectoryDatabase(currentStaff)); setLoadError(error.message) } })
    const basicDashboardKey = basicDashboardCacheKey(staffId)
    void dataCache.load(basicDashboardKey, () => workbenchApi.basicDashboard(staffId), { ttlMs: DASHBOARD_TTL_MS, force: forceRefresh }).then(() => { markCacheRefreshRevision(dataCache, basicDashboardKey, revision) }).catch(() => undefined)
    const prefetchMentors = () => { if (currentStaff.permissionRole === 'ADMIN') void dataCache.load(mentorCacheKey(staffId), () => workbenchApi.teamSnapshot(staffId), { ttlMs: MENTOR_TTL_MS }).catch(() => undefined) }
    const idleApi = window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void }
    const hasIdleCallback = typeof idleApi.requestIdleCallback === 'function'
    const idleWindow = hasIdleCallback ? idleApi.requestIdleCallback(prefetchMentors, { timeout: 1200 }) : window.setTimeout(prefetchMentors, 200)
    return () => { cancelled = true; if (typeof idleApi.cancelIdleCallback === 'function' && hasIdleCallback) idleApi.cancelIdleCallback(idleWindow); else window.clearTimeout(idleWindow) }
  }, [authRestoring, currentStaff, dataCache, identityLoading, loggedInStaffId, revision, view])

  useEffect(() => {
    if (!currentStaff || !database || !selectedCustomerId || !database.customers.some((item) => item.id === selectedCustomerId)) return undefined
    const key = customerDetailCacheKey(currentStaff.id, selectedCustomerId)
    let cancelled = false
    const startedAt = performance.now()
    const cachedDetail = dataCache.get<Database>(key)
    dataCache.load(key, () => workbenchApi.customerDetail(currentStaff.id, selectedCustomerId), { ttlMs: DATABASE_TTL_MS }).then((detail) => {
      if (cancelled) return
      setDatabase((current) => current ? mergeCustomerDetail(current, detail, selectedCustomerId) : current)
      logAppPerformance('CUSTOMER_DETAIL_READY_MS', { duration_ms: Math.round(performance.now() - startedAt), from_cache: Boolean(cachedDetail) })
    }).catch((error: Error) => {
      if (!cancelled && import.meta.env.DEV) console.warn('[ASVA_PERF]', JSON.stringify({ metric: 'CUSTOMER_DETAIL_ERROR', message: error.message }))
    })
    return () => { cancelled = true }
  }, [currentStaff?.id, database?.customers.length, dataCache, selectedCustomerId])

  useEffect(() => {
    const expire = () => {
      staffStorage.removeItem('asva-demo-staff-v2')
      staffStorage.removeItem('asva-password-change-required')
      clearAccessToken()
      clearSessionSnapshots()
      dataCache.invalidatePrefix('')
      setCurrentStaff(null)
      setDatabase(null)
      setMePanel('account')
      setLoggedInStaffId(null)
      setMustChangePassword(false)
      setAuthRestoring(false)
    }
    window.addEventListener('asva-auth-expired', expire)
    return () => window.removeEventListener('asva-auth-expired', expire)
  }, [dataCache])

  const finishLogin = (account: Staff & { mustChangePassword?: boolean }) => { clearSessionSnapshots(); clearAssistantHistory(); dataCache.invalidatePrefix(''); writeSessionSnapshot(staffSnapshotKey(account.id), toStaffSnapshot(account)); validatedStaffRef.current = account.id; staffStorage.setItem('asva-demo-staff-v2', account.id); i…52079 tokens truncated…ntStatus}</p></div><div className="review-block"><span>下一步建议</span><p>{aiDraft?.nextStep}</p></div><div className="review-block"><span>将保存的信息</span><p>核心需求：{coreNeed}。付费：{paid ? '是' : '否'}。SABC：{grade}。意向课程：{course || '尚未判断'}。</p></div><div className="review-actions"><button type="button" className="secondary-button" onClick={() => setStep('form')}>返回修改</button><button type="button" className="primary-button" onClick={confirm}>确认并完成 <span>→</span></button></div></>}</form></div>
}


function activeProductForManualEntry(product: Product) { return product.active !== false && product.status === '在售' }

function ManualCustomerDialog({ database, onClose, onPreview, onCreate, onUpdate, onOpenCustomer, onToast }: { database: Database; onClose: () => void; onPreview: (input: ManualCustomerInput) => Promise<CustomerDraftPreview>; onCreate: (input: ManualCustomerInput) => Promise<void>; onUpdate: (customerId: string, input: ManualCustomerInput) => Promise<void>; onOpenCustomer: (customerId: string) => void; onToast: (text: string) => void }) {
  const products = sortProductsForSelection(database.products.filter(activeProductForManualEntry))
  const [step, setStep] = useState<'form' | 'duplicate'>('form')
  const [nickname, setNickname] = useState('')
  const [phone, setPhone] = useState('')
  const [wechat, setWechat] = useState('')
  const [contactErrors, setContactErrors] = useState<{ phone?: string; wechat?: string; contact?: string }>({})
  const [introducer, setIntroducer] = useState('')
  const [situation, setSituation] = useState('')
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([])
  const [productMenuOpen, setProductMenuOpen] = useState(false)
  const [productQuery, setProductQuery] = useState('')
  const [draft, setDraft] = useState<CustomerDraftPreview>({ duplicates: [], updates: [] })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [savePhase, setSavePhase] = useState<'SUBMITTING' | 'VERIFYING'>('SUBMITTING')
  const operationIdRef = useRef(`customer-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  useEffect(() => {
    const onSaveState = (event: Event) => {
      const detail = (event as CustomEvent<{ operationId?: string; status?: string }>).detail
      if (detail?.operationId !== operationIdRef.current) return
      if (detail.status === 'VERIFYING') setSavePhase('VERIFYING')
      if (detail.status === 'PROCESSING') setSavePhase('SUBMITTING')
    }
    window.addEventListener('asva-customer-save-state', onSaveState)
    return () => window.removeEventListener('asva-customer-save-state', onSaveState)
  }, [])
  const input = (): ManualCustomerInput => {
    const enrollments: EnrollmentDraft[] = selectedProductIds.map((productId) => ({ productId }))
    return { operationId: operationIdRef.current, nickname, phone, wechat, introducer, situation, needsFollowup: false, mentorId: null, source: '管理员手动录入', caseSource: 'ADMIN_MANUAL', enrollments, confirmedNotSame: step === 'duplicate' && draft.identity?.result === 'POSSIBLE_MATCH' }
  }
  const toggleProduct = (productId: string) => setSelectedProductIds((ids) => ids.includes(productId) ? ids.filter((id) => id !== productId) : [...ids, productId])
  const visibleProducts = products.filter((product) => product.name.toLowerCase().includes(productQuery.trim().toLowerCase()))
  const validateContacts = (showRequired = true) => {
    const result = validateCustomerContacts({ phone, wechat }) as { ok: boolean; field: string; message: string }
    if (result.ok) { setContactErrors({}); return true }
    if (!showRequired && result.field === 'contact') { setContactErrors({}); return true }
    setContactErrors(result.field === 'phone' ? { phone: result.message } : result.field === 'wechat' ? { wechat: result.message } : { contact: result.message })
    return false
  }
  // R048.11: 移除 preview 调用，直接提交创建请求
  // 服务端负责重复检测，返回结构化错误
  const preview = async (event: FormEvent) => { event.preventDefault(); if (!canStartCustomerSave(saving) || !validateContacts()) return; setError(''); setSaving(true); const payload = input(); try { await onCreate(payload) } catch (submitError) { const error = submitError as { serverCode?: string; matches?: any[]; identity?: any }; const message = customerSaveFailureMessage(submitError); onToast(message); if (isCustomerIdentityConfirmationError(error)) { setDraft({ duplicates: error.matches || [], identity: error.identity, updates: [] }); setStep('duplicate') } else setError(message) } finally { setSaving(false) } }
  const submit = async (payload = input()) => { if (!canStartCustomerSave(saving) || !validateContacts()) return; setSaving(true); setSavePhase('SUBMITTING'); setError(''); try { await onCreate(payload) } catch (submitError) { const message = customerSaveFailureMessage(submitError); onToast(message); setError(message) } finally { setSaving(false) } }
  const updateExisting = async (customerId: string) => { const match = draft.duplicates.find((item) => item.customer.id === customerId); if (!match || !canStartCustomerSave(saving) || !validateContacts()) return; setSaving(true); setSavePhase('SUBMITTING'); setError(''); try { await onUpdate(match.customer.id, input()) } catch (submitError) { const message = customerSaveFailureMessage(submitError); onToast(message); setError(message) } finally { setSaving(false) } }
  const selectedProductNames = selectedProductIds.map((id) => products.find((product) => product.id === id)?.name).filter(Boolean)
  return <div className="modal-backdrop"><form className="modal-card form-modal manual-customer-modal" onSubmit={preview}><button type="button" className="modal-close" onClick={onClose} disabled={saving}>×</button>{step === 'form' ? <><div className="eyebrow">NEW CUSTOMER</div><h2>新增客户</h2><p className="modal-lede">先录入客户基础信息，课程报名详情可在客户详情页继续维护；新增客户不会自动创建预约。</p><label>客户昵称 *<input value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="例如：阿布" autoFocus /></label><div className="form-two-col contact-row"><label>手机号<input value={phone} onChange={(event) => { setPhone(event.target.value); setContactErrors((current) => ({ ...current, phone: undefined, contact: undefined })) }} onBlur={() => validateContacts(false)} inputMode="numeric" />{contactErrors.phone && <span className="form-error">{contactErrors.phone}</span>}</label><label>微信号<input value={wechat} onChange={(event) => { setWechat(event.target.value); setContactErrors((current) => ({ ...current, wechat: undefined, contact: undefined })) }} onBlur={() => validateContacts(false)} />{contactErrors.wechat && <span className="form-error">{contactErrors.wechat}</span>}</label></div><p className="field-hint contact-hint">手机号和微信号至少填写一项，便于后续联系和客户去重。</p>{contactErrors.contact && <p className="form-error">{contactErrors.contact}</p>}<label>介绍人（选填）<input value={introducer} onChange={(event) => setIntroducer(event.target.value)} placeholder="例如：王老师" /></label><label>目前已报名课程<div className="multi-select"><button type="button" className="multi-select-trigger" aria-expanded={productMenuOpen} onClick={() => setProductMenuOpen((open) => !open)}>{selectedProductNames.length ? <span className="selected-tags">{selectedProductNames.map((name) => <span className="selected-tag" key={name}>{name}</span>)}</span> : <span className="multi-select-placeholder">请选择已报名课程</span>}<span className="multi-select-chevron">⌄</span></button>{productMenuOpen && <div className="multi-select-menu"><input value={productQuery} onChange={(event) => setProductQuery(event.target.value)} placeholder="搜索课程名称" aria-label="搜索课程名称" autoFocus />{visibleProducts.length ? <div className="multi-select-options">{visibleProducts.map((product) => <label className="multi-select-option" key={product.id}><input type="checkbox" checked={selectedProductIds.includes(product.id)} onChange={() => toggleProduct(product.id)} /><span>{product.name}</span></label>)}</div> : <span className="inline-empty">没有找到匹配课程。</span>}</div>}</div>{!products.length && <span className="field-hint">暂无启用课程，请先在「ASVA 产品」中启用课程。</span>}</label><label>客户情况<textarea value={situation} onChange={(event) => setSituation(event.target.value)} placeholder="描述客户当前的困扰、目标或背景。" /><small className="field-hint input-method-voice-hint">🎙 语音录入：点击输入框，使用手机键盘上的麦克风说话，即可转换成文字。</small></label>{error && <p className="form-error">{error}</p>}<div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>取消</button><button className="primary-button" type="submit" disabled={saving}>{saving ? (savePhase === 'VERIFYING' ? '确认保存结果…' : '保存中…') : '保存'}</button></div></> : <><div className="eyebrow">DUPLICATE CONTACT</div><h2>联系方式已被使用</h2><p className="modal-lede">同名不会阻止创建；以下联系方式已对应已有客户。你只能查看当前账号有权访问的客户档案。</p>{draft.duplicates.map((match) => <div className="review-block" key={match.customer.id}><strong>{match.customer.name}</strong><span>{match.matchedBy === 'phone' ? '手机号相同' : match.matchedBy === 'wechat' ? '微信号相同' : match.matchedBy === 'phone_and_wechat' ? '手机号和微信号相同' : match.matchedBy === 'nickname_exact' ? '昵称相同' : '昵称相近'} · {match.customer.need || '暂无当前困扰'}</span><div className="review-actions"><button type="button" className="secondary-button small" onClick={() => onOpenCustomer(match.customer.id)}>查看客户</button>{canUpdateCustomerFromIdentityReview(draft.identity) && <button type="button" className="secondary-button small" onClick={() => void updateExisting(match.customer.id)}>更新已有客户</button>}</div></div>)}{error && <p className="form-error">{error}</p>}<div className="review-actions"><button type="button" className="secondary-button" onClick={() => setStep('form')}>返回修改</button></div></>}</form></div>
}

function AssignDialog({ appointment, database, staffId, api, onClose, onAssign }: { appointment: Appointment; database: Database; staffId: string; api: WorkbenchApi; onClose: () => void; onAssign: (appointment: Appointment, mentorId: string) => Promise<void> }) {
  const [mentors, setMentors] = useState<Staff[]>([])
  const [mentorId, setMentorId] = useState(appointment.assignedMentorId ?? '')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const customer = database.customers.find((item) => item.id === appointment.customerId)
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    api.teamSnapshot(staffId, 'ACTIVE').then((items) => {
      if (cancelled) return
      const liveMentors = items.map((item) => item.mentor).filter((mentor) => mentor.status === 'ACTIVE')
      setMentors(liveMentors)
      setMentorId((current) => current && liveMentors.some((mentor) => mentor.id === current) ? current : liveMentors[0]?.id ?? '')
    }).catch((loadError) => { if (!cancelled) setError(loadError instanceof Error ? loadError.message : '读取可分配导师失败') }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [api, staffId])
  const submit = async () => { if (!mentorId || submitting) return; setSubmitting(true); setError(''); try { await onAssign(appointment, mentorId) } catch (submitError) { setError(submitError instanceof Error ? submitError.message : '分配失败') } finally { setSubmitting(false) } }
  return <div className="modal-backdrop" onMouseDown={() => { if (!submitting) onClose() }}><section className="modal-card compact-modal" onMouseDown={(event) => event.stopPropagation()}><button className="modal-close" onClick={onClose} disabled={submitting}>×</button><div className="eyebrow">ASSIGN MENTOR</div><h2>{appointment.assignedMentorId ? '更换导师' : '分配导师'}</h2><p className="modal-lede">为 <strong>{customer?.name}</strong> 选择负责导师。分配后会写入预约和客户当前导师。</p>{loading ? <div className="inline-empty">正在读取最新的 ACTIVE 导师…</div> : mentors.length ? <><div className="mentor-choice-list">{mentors.map((mentor) => <button type="button" key={mentor.id} className={`mentor-choice ${mentor.id === mentorId ? 'selected' : ''}`} disabled={submitting} onClick={() => setMentorId(mentor.id)}><Avatar staff={mentor} /><span><strong>{mentor.name}</strong><small>{mentor.specialty || '导师'}</small></span><span className="choice-check">{mentor.id === mentorId ? '✓' : ''}</span></button>)}</div>{appointment.status === 'WAIT_FEEDBACK' && <p className="panel-note">该预约已进入待反馈，更换导师只调整后续业务归属，不会回退流程状态。</p>}{error && <p className="form-error">{error}</p>}<button className="primary-button full-width" disabled={!mentorId || submitting} aria-busy={submitting} onClick={() => void submit()}>{submitting && <ButtonSpinner />}{submitting ? (appointment.assignedMentorId ? '更换中…' : '分配中…') : <>确认{appointment.assignedMentorId ? '更换' : '分配'} <span>→</span></>}</button></> : <div className="inline-empty">{error || '当前没有可分配的 ACTIVE 导师。'}</div>}</section></div>
}

function MePage({ staff, panel, onPanel, api, cache, dataReady, onLogout }: { staff: Staff; panel: MePanel; onPanel: (panel: MePanel) => void; api: WorkbenchApi; cache: ResourceCache; dataReady: boolean; onLogout: () => void }) {
  const isAdmin = staff.permissionRole === 'ADMIN'
  const effectivePanel = accountPanelFor(staff.permissionRole, panel) as MePanel
  const [accountStats, setAccountStats] = useState<BasicDashboard | null>(() => cache.get<BasicDashboard>(basicDashboardCacheKey(staff.id)) ?? null)
  const [accountStatsLoading, setAccountStatsLoading] = useState(() => !cache.get<BasicDashboard>(basicDashboardCacheKey(staff.id)))
  const [accountStatsError, setAccountStatsError] = useState('')
  const accountStatsStartedAt = useRef(performance.now())

  useEffect(() => {
    if (!dataReady) return undefined
    const cacheKey = basicDashboardCacheKey(staff.id)
    const cached = cache.get<BasicDashboard>(cacheKey)
    if (cached) {
      setAccountStats(cached)
      setAccountStatsLoading(false)
    } else {
      setAccountStatsLoading(true)
    }
    setAccountStatsError('')
    let cancelled = false
    cache.load(cacheKey, () => api.basicDashboard(staff.id), { ttlMs: DASHBOARD_TTL_MS }).then((next) => {
      if (cancelled) return
      writeSessionSnapshot(basicDashboardSnapshotKey(staff.id), next)
      setAccountStats(next)
      setAccountStatsLoading(false)
      console.info('[ASVA_PERF]', JSON.stringify({ metric: 'ME_CUSTOMER_COUNT_READY_MS', value_ms: Math.round(performance.now() - accountStatsStartedAt.current), from_cache: Boolean(cached) }))
    }).catch((error: Error) => {
      if (cancelled) return
      setAccountStatsError(error.message || '账号统计暂时无法更新')
      setAccountStatsLoading(false)
    })
    return () => { cancelled = true }
  }, [api, cache, dataReady, staff.id])

  useEffect(() => {
    console.info('[ASVA_PERF]', JSON.stringify({ metric: 'ME_SHELL_VISIBLE_MS', value_ms: Math.round(performance.now() - accountStatsStartedAt.current) }))
    console.info('[ASVA_PERF]', JSON.stringify({ metric: 'ME_ACCOUNT_VISIBLE_MS', value_ms: Math.round(performance.now() - accountStatsStartedAt.current) }))
  }, [])

  return <div className="me-page"><div className="profile-hero"><Avatar staff={staff} size="lg" /><div><div className="eyebrow">MY ACCOUNT</div><h1>{staff.name}</h1><p>{roleName(staff)}</p></div></div>{isAdmin && <div className="me-switcher"><button className={effectivePanel === 'account' ? 'active' : ''} onClick={() => onPanel('account')}>账号信息</button>{dataReady && <button className={effectivePanel === 'team' ? 'active' : ''} onClick={() => onPanel('team')}>导师管理</button>}</div>}{effectivePanel === 'account' && <AccountPanel staff={staff} accountStats={accountStats} accountStatsLoading={accountStatsLoading} accountStatsError={accountStatsError} api={api} />}{effectivePanel === 'team' && dataReady && <TeamPanel staffId={staff.id} api={api} cache={cache} />}<button className="logout-button" onClick={onLogout}>退出当前账号</button></div>
}

function AccountPanel({ staff, accountStats, accountStatsLoading, accountStatsError, api }: { staff: Staff; accountStats: BasicDashboard | null; accountStatsLoading: boolean; accountStatsError: string; api: WorkbenchApi }) {
  const [open, setOpen] = useState(false)
  const customerCount = staff.permissionRole === 'MENTOR' ? accountStats ? `${accountStats.customer_total} 位负责客户` : accountStatsLoading ? '正在读取…' : accountStatsError ? '暂时无法更新' : '暂无客户' : '全部客户'
  return <><section className="surface settings-card"><div className="settings-row"><span>显示身份</span><Badge tone="blue">{roleName(staff)}</Badge></div><div className="settings-row"><span>权限角色</span><strong>{staff.permissionRole}</strong></div><div className="settings-row"><span>可查看客户</span><strong>{customerCount}</strong></div><div className="settings-row"><span>数据权限</span><small>{staff.permissionRole === 'MENTOR' ? '仅当前导师负责的客户档案' : '全部客户与导师数据'}</small></div><div className="settings-row"><span>登录安全</span><button className="secondary-button small" type="button" onClick={() => setOpen(true)}>修改个人密码</button></div></section>{open && <SelfPasswordDialog api={api} onClose={() => setOpen(false)} />}</>
}

function maskPhone(phone: string) { return phone.length >= 7 ? phone.slice(0, 3) + '****' + phone.slice(-4) : phone }

function TeamPanel({ staffId, api, cache }: { staffId: string; api: WorkbenchApi; cache: ResourceCache }) {
  const cacheKey = mentorCacheKey(staffId)
  const [teams, setTeams] = useState<Awaited<ReturnType<WorkbenchApi['teamSnapshot']>> | null>(() => cache.get(cacheKey) ?? null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [formMentor, setFormMentor] = useState<Staff | 'create' | null>(null)
  const [deactivateTarget, setDeactivateTarget] = useState<Awaited<ReturnType<WorkbenchApi['teamSnapshot']>>[number] | null>(null)
  const [resetTarget, setResetTarget] = useState<Staff | null>(null)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [temporaryCredential, setTemporaryCredential] = useState<TemporaryMentorCredential | null>(null)
  const loadingVisible = useDelayedLoading(!teams && !error)
  const teamStartedAt = useRef(performance.now())

  const reload = async (force = false) => {
    setError('')
    const cached = cache.get<Awaited<ReturnType<WorkbenchApi['teamSnapshot']>>>(cacheKey)
    if (cached) setTeams(cached)
    else setTeams(null)
    try {
      const items = await cache.load(cacheKey, () => api.teamSnapshot(staffId), { ttlMs: MENTOR_TTL_MS, force })
      writeSessionSnapshot(mentorSnapshotKey(staffId), items.map((item) => ({ ...item, mentor: { ...item.mentor, phone: '' } })))
      setTeams(items)
      setSelectedId((current) => current && items.some((item) => item.mentor.id === current) ? current : items[0]?.mentor.id ?? null)
      console.info('[ASVA_PERF]', JSON.stringify({ metric: 'ME_TEAM_LIST_VISIBLE_MS', value_ms: Math.round(performance.now() - teamStartedAt.current), from_cache: Boolean(cached) }))
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '读取导师列表失败')
    }
  }

  useEffect(() => { void reload() }, [api, cache, cacheKey, staffId])

  const selected = teams?.find((item) => item.mentor.id === selectedId)
  const applyTeams = (items: Awaited<ReturnType<WorkbenchApi['teamSnapshot']>>) => {
    setTeams(items)
    setSelectedId((current) => current && items.some((item) => item.mentor.id === current) ? current : items[0]?.mentor.id ?? null)
  }
  const refreshAfterMutation = (preserve?: Awaited<ReturnType<WorkbenchApi['teamSnapshot']>>[number]) => {
    void cache.refresh(cacheKey, () => api.teamSnapshot(staffId)).then((items) => {
      const next = reconcileMentorSnapshot(items, preserve)
      writeSessionSnapshot(mentorSnapshotKey(staffId), next.map((item) => ({ ...item, mentor: { ...item.mentor, phone: '' } })))
      cache.set(cacheKey, next)
      applyTeams(next)
    }).catch(() => {
      if (preserve) setError('列表后台更新暂时失败，已保留刚创建的导师。')
    })
  }
  const copyMentor = async (mentor: Staff, password?: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
      const baseUrl = `${window.location.origin}${import.meta.env.BASE_URL}`
      await navigator.clipboard.writeText(buildMentorCopyText(mentor, baseUrl, password))
      if (password) setTemporaryCredential((current) => current?.mentor.id === mentor.id ? { ...current, password: undefined, copied: true } : current)
      setFeedback(password ? '登录信息已复制' : '账号信息已复制')
    } catch {
      setFeedback('复制失败，请手动复制')
    }
  }
  const save = async (input: { name: string; phone: string; initialPassword?: string }): Promise<MentorAccountResult> => {
    let result: MentorAccountResult
    if (formMentor === 'create') result = await api.createMentor(staffId, input)
    else if (formMentor) result = await api.updateMentor(staffId, formMentor.id, input)
    else throw new Error('导师表单已关闭')
    if (formMentor === 'create') {
      const mentor = publicMentorSummary(result)
      const optimistic = { mentor, customerCount: 0 }
      const next = insertMentorSnapshot(teams || [], result)
      cache.set(cacheKey, next)
      cache.invalidate(basicDashboardCacheKey(staffId))
      cache.invalidate(dashboardCacheKey(staffId))
      setTemporaryCredential({ mentor, password: result.initialPassword, copied: false })
      setFeedback('导师账号已创建')
      setFormMentor(null)
      applyTeams(next.length ? next : [optimistic])
      refreshAfterMutation(optimistic)
    } else {
      setFormMentor(null)
      cache.invalidate(cacheKey)
      refreshAfterMutation()
    }
    return result
  }
  const deactivate = async () => {
    if (!deactivateTarget) return
    await api.deactivateMentor(staffId, deactivateTarget.mentor.id)
    setDeactivateTarget(null)
    cache.invalidate(cacheKey)
    await reload(true)
  }

  if (!teams) return <div className="management-panel">{error ? <p>{error}</p> : loadingVisible ? <p>正在加载导师列表…</p> : null}</div>
  return <div className="management-panel">
    <SectionTitle title="导师管理" action={<button className="primary-button small" type="button" onClick={() => setFormMentor('create')}>新增导师</button>} />
    {feedback && <p className="panel-success">{feedback}</p>}
    {error && <p className="form-error">{error}</p>}
    <p className="panel-note">新增导师会生成一次性初始密码；首次登录后必须设置个人密码。</p>
    <div className="team-list">{teams.map((item) => <button type="button" key={item.mentor.id} className={'team-row ' + (selectedId === item.mentor.id ? 'selected' : '')} onClick={() => setSelectedId(item.mentor.id)}>
      <Avatar staff={item.mentor} size="sm" />
      <span><strong>{item.mentor.name}</strong><small>{maskPhone(item.mentor.phone)} · 负责客户 {item.customerCount}</small></span>
      <span className="team-counts"><Badge tone={item.mentor.status === 'ACTIVE' ? 'green' : 'neutral'}>{item.mentor.status === 'ACTIVE' ? '在职' : '已停用'}</Badge><b>{item.customerCount}</b><small>负责客户</small></span>
    </button>)}</div>
    {selected && <section className="mentor-detail">
      <div className="mentor-detail-heading"><div><h3>{selected.mentor.name}</h3><p>{selected.mentor.phone} · {staffStatusLabel(selected.mentor.status)}</p></div><Badge tone={selected.mentor.status === 'ACTIVE' ? 'green' : 'neutral'}>{staffStatusLabel(selected.mentor.status)}</Badge></div>
      <p>负责客户 {selected.customerCount}</p>
      {(selected.customerPreviews || []).map((customer) => <div className="mini-customer" key={customer.id}><span>{customer.initials}</span><strong>{customer.name}</strong><small>{customer.need}</small></div>)}
      {selected.mentor.status === 'ACTIVE' ? <div className="mentor-actions"><button className="secondary-button small" type="button" onClick={() => void copyMentor(selected.mentor)}>复制账号</button>{temporaryCredential?.mentor.id === selected.mentor.id && temporaryCredential.password ? <button className="primary-button small" type="button" onClick={() => void copyMentor(selected.mentor, temporaryCredential.password)}>复制登录信息</button> : temporaryCredential?.mentor.id === selected.mentor.id && temporaryCredential.copied ? <span className="copy-success">已复制</span> : null}<button className="secondary-button small" type="button" onClick={() => setFormMentor(selected.mentor)}>编辑账号</button><button className="secondary-button small" type="button" onClick={() => setResetTarget(selected.mentor)}>重置密码</button><button className="secondary-button small danger-button" type="button" onClick={() => setDeactivateTarget(selected)}>停用账号</button></div> : <small className="mentor-readonly">该账号已停用，保留用于历史记录。</small>}
    </section>}
    {formMentor && <MentorFormDialog mentor={formMentor === 'create' ? undefined : formMentor} api={api} actorId={staffId} onClose={() => setFormMentor(null)} onSubmit={save} />}
    {resetTarget && <PasswordResetDialog staff={resetTarget} api={api} actorId={staffId} onClose={() => setResetTarget(null)} onComplete={(password) => { setTemporaryCredential({ mentor: resetTarget, password, copied: false }); setResetTarget(null); setFeedback('密码已重置，可复制新的登录信息。') }} />}
    {deactivateTarget && <MentorDeactivateDialog snapshot={deactivateTarget} onClose={() => setDeactivateTarget(null)} onConfirm={deactivate} />}
  </div>
}

function PasswordResetDialog({ staff, api, actorId, onClose, onComplete }: { staff: Staff; api: WorkbenchApi; actorId: string; onClose: () => void; onComplete: (initialPassword: string) => void }) {
  const [initialPassword, setInitialPassword] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event: FormEvent) => { event.preventDefault(); setSaving(true); setError(''); try { const result = await api.resetPassword(actorId, staff.id); setInitialPassword(result.initialPassword || ''); onComplete(result.initialPassword || '') } catch (resetError) { setError(resetError instanceof Error ? resetError.message : '重置密码失败') } finally { setSaving(false) } }
  return <div className="modal-backdrop"><form className="modal-card compact-modal" onSubmit={submit}><button type="button" className="modal-close" onClick={onClose} disabled={saving}>×</button><div className="eyebrow">RESET PASSWORD</div><h2>重置{staff.name}的密码</h2><p className="modal-lede">系统会生成新的随机临时密码；旧 Session 会立即失效，重置成功后可在导师卡片中复制新的登录信息。</p>{error && <p className="form-error">{error}</p>}<div className="review-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>取消</button><button className="primary-button" type="submit" disabled={saving}>{saving && <ButtonSpinner />}{saving ? '重置中…' : '生成并重置'}</button></div></form></div>
}

function SelfPasswordDialog({ api, onClose }: { api: WorkbenchApi; onClose: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [newPasswordError, setNewPasswordError] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const nextError = validatePasswordInput(newPassword)
    const nextConfirmError = !confirm ? '请再次输入新密码' : getConfirmPasswordError(newPassword, confirm)
    setNewPasswordError(nextError)
    setConfirmError(nextConfirmError)
    setError('')
    if (nextError || nextConfirmError) return
    setSaving(true)
    try { await api.changePassword(currentPassword, newPassword); onClose() } catch (changeError) {
      const message = passwordErrorMessage(changeError)
      if ((changeError as { code?: string })?.code === 'PASSWORD_INVALID') setError(message)
      else setNewPasswordError(message)
    } finally { setSaving(false) }
  }
  return <div className="modal-backdrop"><form className="modal-card compact-modal" onSubmit={submit}><button type="button" className="modal-close" onClick={onClose} disabled={saving}>×</button><div className="eyebrow">CHANGE PASSWORD</div><h2>修改密码</h2><p className="modal-lede">{PASSWORD_POLICY_HINT}</p><label>当前密码<input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => { setCurrentPassword(event.target.value); setError('') }} /></label><label>新密码<input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => { setNewPassword(event.target.value); setNewPasswordError(''); setConfirmError(getConfirmPasswordError(event.target.value, confirm)) }} />{newPasswordError && <span className="form-error">{newPasswordError}</span>}</label><label>确认新密码<input type="password" autoComplete="new-password" value={confirm} onChange={(event) => { setConfirm(event.target.value); setConfirmError(getConfirmPasswordError(newPassword, event.target.value)); setError('') }} />{confirmError && <span className="form-error">{confirmError}</span>}</label>{error && <p className="form-error">{error}</p>}<div className="review-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>取消</button><button className="primary-button" type="submit" disabled={saving}>{saving && <ButtonSpinner />}{saving ? '保存中…' : '保存新密码'}</button></div></form></div>
}

function MentorFormDialog({ mentor, api, actorId, onClose, onSubmit }: { mentor?: Staff; api: WorkbenchApi; actorId: string; onClose: () => void; onSubmit: (input: { name: string; phone: string; initialPassword?: string }) => Promise<MentorAccountResult> }) {
  const [name, setName] = useState(mentor?.name ?? '')
  const [phone, setPhone] = useState(mentor?.phone ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    try { await onSubmit({ name: name.trim(), phone: phone.trim() }) } catch (submitError) { setError(submitError instanceof Error ? submitError.message : '保存失败') } finally { setSaving(false) }
  }
  return <div className="modal-backdrop"><form className="modal-card compact-modal form-modal" onSubmit={submit}><button type="button" className="modal-close" onClick={onClose} disabled={saving}>×</button><div className="eyebrow">MENTOR ACCOUNT</div><h2>{mentor ? '编辑导师' : '新增导师'}</h2><p className="modal-lede">只需填写昵称和手机号。系统会生成一次性初始密码，账号创建成功后可立即复制。</p><label>导师昵称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：王老师" autoFocus /></label><label>手机号<input value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="numeric" placeholder="11 位手机号" /></label>{error && <p className="form-error">{error}</p>}<button className="primary-button full-width" type="submit" disabled={saving || !name.trim() || !phone.trim()} aria-busy={saving}>{saving && <ButtonSpinner />}{saving ? '保存中…' : '保存账号'} <span>→</span></button></form></div>
}

function MentorDeactivateDialog({ snapshot, onClose, onConfirm }: { snapshot: Awaited<ReturnType<WorkbenchApi['teamSnapshot']>>[number]; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const confirm = async () => { setSaving(true); setError(''); try { await onConfirm() } catch (confirmError) { setError(confirmError instanceof Error ? confirmError.message : '停用失败') } finally { setSaving(false) } }
  return <div className="modal-backdrop"><section className="modal-card compact-modal"><button type="button" className="modal-close" onClick={onClose} disabled={saving}>×</button><div className="eyebrow">DEACTIVATE ACCOUNT</div><h2>停用{snapshot.mentor.name}？</h2><p className="modal-lede">停用后关闭账号，历史客户记录保留。</p>{error && <p className="form-error">{error}</p>}<div className="review-actions"><button className="secondary-button" type="button" onClick={onClose} disabled={saving}>取消</button><button className="primary-button" type="button" disabled={saving} aria-busy={saving} onClick={confirm}>{saving && <ButtonSpinner />}{saving ? '停用中…' : '确认停用'}</button></div></section></div>
}

function FeedbackForm({ appointment, customer, database: _database, onClose, onSubmit, onGenerateSummary, onGenerateProfile }: { appointment: Appointment; customer: Customer; database: Database; onClose: () => void; onSubmit: (feedback: FeedbackInput) => void | Promise<void>; onGenerateSummary: (input: FeedbackDraftInput) => Promise<{ summary: string; currentStatus: string; nextStep: string }>; onGenerateProfile: (customerId: string, text: string) => Promise<ProfileDraft> }) {
  const [step, setStep] = useState<'form' | 'review'>('form')
  const [situation, setSituation] = useState('')
  const [profileText, setProfileText] = useState('')
  const [result, setResult] = useState('继续跟进')
  const [aiDraft, setAiDraft] = useState<{ summary: string; currentStatus: string; nextStep: string } | null>(null)
  const [profileDraft, setProfileDraft] = useState<ProfileDraft>({ updates: [] })
  const [aiLoading, setAiLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!situation.trim() && !profileText.trim()) return
    setAiLoading(true)
    try {
      const input = { topic: situation.trim() || profileText.trim(), result, coreNeed: customer.need, paid: customer.paid, grade: customer.grade, intendedCourse: customer.intendedCourse, notes: situation.trim(), expectation: customer.helpExpectation }
      const [summary, profile] = await Promise.all([onGenerateSummary(input), profileText.trim() ? onGenerateProfile(customer.id, profileText.trim()) : Promise.resolve({ updates: [] })])
      setAiDraft(summary)
      setProfileDraft(profile)
      setStep('review')
    } finally { setAiLoading(false) }
  }
  const finish = async (updates: ProfileUpdate[]) => { if (saving) return; setSaving(true); setSaveError(''); try { await onSubmit({ appointmentId: appointment.id, topic: situation.trim() || profileText.trim() || '本次沟通', result, coreNeed: customer.need, paid: customer.paid, grade: customer.grade, intendedCourse: customer.intendedCourse, notes: situation.trim(), profileText: profileText.trim(), profileUpdates: updates, aiSummary: aiDraft?.summary, aiStatus: aiDraft?.currentStatus, aiNextStep: aiDraft?.nextStep }) } catch (saveErrorValue) { setSaveError(saveErrorValue instanceof Error ? saveErrorValue.message : '保存服务记录失败') } finally { setSaving(false) } }
  return <div className="modal-backdrop"><form className="modal-card form-modal" onSubmit={submit}><button type="button" className="modal-close" onClick={onClose} disabled={saving}>×</button>{step === 'form' ? <><div className="eyebrow">SERVICE RECORD</div><h2>记录本次沟通</h2><p className="modal-lede">{customer.name} · 用几句话记录事实，AI 帮你整理。</p><label>本次主要聊了什么？<textarea value={situation} onChange={(event) => setSituation(event.target.value)} placeholder="例如：客户说最近工作压力变大，想先把每天的节奏稳住。" autoFocus /></label><label>说说这个客户现在的情况<textarea value={profileText} onChange={(event) => setProfileText(event.target.value)} placeholder="例如：36 岁，住在杭州，从事设计，已婚，有一个女儿，喜欢瑜伽和旅行。" /><small className="field-hint input-method-voice-hint">🎙 语音录入：点击输入框，使用手机键盘上的麦克风说话，即可转换成文字。</small></label><label>本次结果<div className="option-grid">{['继续跟进', '暂时结束', '有课程 / 服务意向', '需要转介'].map((item) => <button type="button" key={item} className={result === item ? 'option-button selected' : 'option-button'} disabled={aiLoading || saving} onClick={() => setResult(item)}>{item}</button>)}</div></label><button className="primary-button full-width" type="submit" disabled={aiLoading || saving || (!situation.trim() && !profileText.trim())} aria-busy={aiLoading}>{aiLoading && <ButtonSpinner />}{aiLoading ? '正在整理…' : '生成 AI 整理'} <span>→</span></button></> : <><div className="eyebrow">CONFIRM RECORD</div><h2>确认本次整理</h2><p className="modal-lede">AI 只提供整理建议；画像更新在你确认后才会写入客户档案。</p>{saveError && <p className="form-error">{saveError}</p>}<div className="review-block"><span>本次总结</span><p>{aiDraft?.summary}</p></div><div className="review-block"><span>当前客户状态</span><p>{aiDraft?.currentStatus}</p></div><div className="review-block"><span>下一步跟进建议</span><p>{aiDraft?.nextStep}</p></div><div className="review-block"><span>本次发现 · {profileDraft.updates.length} 项</span>{profileDraft.updates.length ? <div className="profile-update-list">{profileDraft.updates.map((update) => <div className={`profile-update ${update.conflict ? 'conflict' : ''}`} key={update.field}><strong>{profileUpdateLabel(update)}</strong><span>{update.conflict ? `${displayProfileValue(update.previousValue ?? null)} → ` : ''}{displayProfileValue(update.value)}</span><small>{profileSourceLabel(update.source || 'MENTOR_OBSERVATION')} · {update.conflict ? '与已有记录不同，请确认' : '待确认'}</small></div>)}</div> : <p>没有识别到新的画像信息，本次只保存服务记录。</p>}</div><div className="review-actions"><button type="button" className="secondary-button" onClick={() => setStep('form')} disabled={saving}>返回修改</button><button type="button" className="secondary-button" onClick={() => void finish([])} disabled={saving}>{saving && <ButtonSpinner />}忽略画像更新</button><button type="button" className="primary-button" onClick={() => void finish(profileDraft.updates)} disabled={saving} aria-busy={saving}>{saving && <ButtonSpinner />}{saving ? '保存中…' : '全部确认并完成'} <span>→</span></button></div></>}</form></div>
}

export default function App() { return <HashRouter><WorkbenchApp /></HashRouter> }
