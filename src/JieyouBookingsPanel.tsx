import { useEffect, useState } from 'react'
import type { AdminJieyouBookingsResponse, JieyouBookingItem, WorkbenchApi } from './clientApi'
import type { AppointmentWorkflowStatus } from './domain'
import type { ResourceCache } from './app-data-cache'

type BookingStatusFilter = 'ALL' | AppointmentWorkflowStatus

const STATUS_LABELS: Record<AppointmentWorkflowStatus, string> = {
  WAIT_ASSIGN: '待分配',
  WAIT_FOLLOW_UP: '待跟进',
  WAIT_FEEDBACK: '待反馈',
  COMPLETED: '已完成',
}

const STATUS_TONES: Record<AppointmentWorkflowStatus, 'amber' | 'blue' | 'rose' | 'green'> = {
  WAIT_ASSIGN: 'amber',
  WAIT_FOLLOW_UP: 'blue',
  WAIT_FEEDBACK: 'rose',
  COMPLETED: 'green',
}

const BOOKINGS_TTL_MS = 60_000

function formatBookingTime(value: string) {
  const raw = String(value || '').trim()
  if (!raw) return '时间未知'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleString('zh-CN', {
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatContact(item: JieyouBookingItem) {
  const parts: string[] = []
  if (item.phone) parts.push(`手机 ${item.phone}`)
  if (item.wechat) parts.push(`微信 ${item.wechat}`)
  if (!parts.length && item.contact_method) parts.push(`联系方式 ${item.contact_method}`)
  return parts.length ? parts.join(' · ') : '未留联系方式'
}

export function JieyouBookingsView({
  data,
  loading,
  error,
  onRefresh,
  onOpenCustomer,
}: {
  data: AdminJieyouBookingsResponse | null
  loading: boolean
  error: string
  onRefresh: () => void
  onOpenCustomer: (customerId: string) => void
}) {
  const [statusFilter, setStatusFilter] = useState<BookingStatusFilter>('ALL')
  const [sourceFilter, setSourceFilter] = useState<string>('ALL')

  if (loading && !data) {
    return (
      <section className="surface task-surface jieyou-bookings-panel" aria-busy="true">
        <div className="operations-overview-heading">
          <div className="dashboard-heading">
            <div>
              <div className="section-title"><h2>解忧小屋 · 预约真人</h2></div>
              <p>来自飞书预约表的真人预约明细，仅管理员可见</p>
            </div>
          </div>
        </div>
        <div className="dashboard-skeleton" aria-label="预约真人数据加载中"><span /><span /><span /><span /></div>
      </section>
    )
  }

  if (!data) {
    return (
      <section className="surface task-surface jieyou-bookings-panel">
        <div className="operations-overview-heading">
          <div className="dashboard-heading">
            <div>
              <div className="section-title"><h2>解忧小屋 · 预约真人</h2></div>
              <p>来自飞书预约表的真人预约明细，仅管理员可见</p>
            </div>
          </div>
        </div>
        <div className="dashboard-error" role="alert">
          <p>{error || '暂时无法获取预约真人数据，请稍后重试。'}</p>
          <button className="secondary-button small" type="button" onClick={onRefresh}>重新加载</button>
        </div>
      </section>
    )
  }

  const { summary, items } = data
  const inProgressCount = summary.wait_follow_up + summary.wait_feedback
  const sourceBreakdown = Array.isArray(summary.source_breakdown) ? summary.source_breakdown : []
  const filteredItems = items.filter((item) => {
    if (statusFilter !== 'ALL' && item.status !== statusFilter) return false
    if (sourceFilter !== 'ALL' && (item.entry_source || '历史/未归因') !== sourceFilter) return false
    return true
  })
  const filterOptions: Array<{ key: BookingStatusFilter; label: string; count: number }> = [
    { key: 'ALL', label: '全部', count: summary.total },
    { key: 'WAIT_ASSIGN', label: '待分配', count: summary.wait_assign },
    { key: 'WAIT_FOLLOW_UP', label: '待跟进', count: summary.wait_follow_up },
    { key: 'WAIT_FEEDBACK', label: '待反馈', count: summary.wait_feedback },
    { key: 'COMPLETED', label: '已完成', count: summary.completed },
  ]

  return (
    <section className="surface task-surface jieyou-bookings-panel">
      <div className="operations-overview-heading">
        <div className="dashboard-heading">
          <div>
            <div className="section-title"><h2>解忧小屋 · 预约真人</h2></div>
            <p>来自飞书预约表的真人预约明细（按提交单数统计），仅管理员可见</p>
            <small className="operations-data-status">数据更新于 {formatBookingTime(data.generated_at)}</small>
          </div>
        </div>
        <button className="secondary-button small" type="button" onClick={onRefresh} disabled={loading}>
          {loading ? '刷新中…' : '刷新数据'}
        </button>
      </div>

      {error && (
        <div className="operations-inline-error" role="alert">
          <span>{error}</span>
          <button className="text-button" type="button" onClick={onRefresh}>重试</button>
        </div>
      )}

      <div className="dashboard-metric-grid">
        <div className="dashboard-metric">
          <span className="dashboard-metric-mark">01</span>
          <span className="dashboard-metric-label">总预约数</span>
          <strong>{summary.total}</strong>
          <small className="operations-metric-note">今日 {summary.today_count} · 近7天 {summary.last_7d_count}</small>
        </div>
        <div className="dashboard-metric">
          <span className="dashboard-metric-mark">02</span>
          <span className="dashboard-metric-label">待分配</span>
          <strong>{summary.wait_assign}</strong>
        </div>
        <div className="dashboard-metric">
          <span className="dashboard-metric-mark">03</span>
          <span className="dashboard-metric-label">跟进与反馈中</span>
          <strong>{inProgressCount}</strong>
          <small className="operations-metric-note">待跟进 {summary.wait_follow_up} · 待反馈 {summary.wait_feedback}</small>
        </div>
        <div className="dashboard-metric">
          <span className="dashboard-metric-mark">04</span>
          <span className="dashboard-metric-label">已完成</span>
          <strong>{summary.completed}</strong>
        </div>
      </div>

      {sourceBreakdown.length > 0 && (
        <section className="dashboard-chart-card jieyou-source-breakdown" aria-label="预约来源分布">
          <div className="dashboard-chart-title">
            <h3>预约来源归因分布</h3>
            <span>点击来源可筛选明细</span>
          </div>
          <div className="jieyou-source-bars">
            {sourceBreakdown.map((stat) => {
              const active = sourceFilter === stat.source
              return (
                <button
                  key={stat.source}
                  type="button"
                  className={`jieyou-source-bar-row ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => setSourceFilter(active ? 'ALL' : stat.source)}
                >
                  <div className="jieyou-source-bar-label">
                    <span>{stat.source}</span>
                    <strong>{stat.count} 单 · {stat.percentage}%</strong>
                  </div>
                  <div className="operations-category-track">
                    <i style={{ width: `${Math.max(4, Math.min(100, stat.percentage))}%` }} />
                  </div>
                </button>
              )
            })}
          </div>
        </section>
      )}

      <div className="jieyou-bookings-filters" role="group" aria-label="按状态筛选预约">
        {filterOptions.map((option) => (
          <button
            key={option.key}
            type="button"
            className={`jieyou-booking-filter-chip ${statusFilter === option.key ? 'active' : ''}`}
            aria-pressed={statusFilter === option.key}
            onClick={() => setStatusFilter(option.key)}
          >
            <span>{option.label}</span>
            <small>{option.count}</small>
          </button>
        ))}
        {sourceFilter !== 'ALL' && (
          <button
            type="button"
            className="jieyou-booking-filter-chip active"
            onClick={() => setSourceFilter('ALL')}
          >
            <span>来源：{sourceFilter}</span>
            <small>✕</small>
          </button>
        )}
      </div>

      {filteredItems.length === 0 ? (
        <div className="dashboard-empty">当前筛选下暂无预约真人记录</div>
      ) : (
        <div className="jieyou-bookings-list">
          {filteredItems.map((item) => {
            const displayDescription = item.clean_description !== undefined ? item.clean_description : item.description
            const entrySource = item.entry_source || ''
            return (
              <article className="jieyou-booking-card" key={item.id}>
                <div className="jieyou-booking-card-head">
                  <div className="jieyou-booking-title-group">
                    {item.customer_id ? (
                      <button
                        type="button"
                        className="jieyou-booking-customer-link"
                        onClick={() => onOpenCustomer(item.customer_id)}
                      >
                        {item.customer_name}
                      </button>
                    ) : (
                      <strong>{item.customer_name}</strong>
                    )}
                    <span className={`pill pill-${STATUS_TONES[item.status]}`}>
                      {STATUS_LABELS[item.status]}
                    </span>
                  </div>
                  <div className="jieyou-booking-head-actions">
                    <span className="jieyou-booking-time">{formatBookingTime(item.submitted_at)}</span>
                    {item.customer_id && (
                      <button
                        type="button"
                        className="secondary-button small"
                        onClick={() => onOpenCustomer(item.customer_id)}
                      >
                        查看档案
                      </button>
                    )}
                  </div>
                </div>

                {(entrySource || item.recent_card || item.recent_quiz) && (
                  <div className="jieyou-booking-attribution-row">
                    {entrySource && (
                      <span className={`jieyou-attribution-tag ${entrySource === '历史/未归因' ? 'muted' : 'source'}`}>
                        来源：{entrySource}
                      </span>
                    )}
                    {item.recent_card && (
                      <span className="jieyou-attribution-tag card">
                        最近抽卡：{item.recent_card}
                      </span>
                    )}
                    {item.recent_quiz && (
                      <span className="jieyou-attribution-tag quiz">
                        自测：{item.recent_quiz}
                      </span>
                    )}
                  </div>
                )}

                <div className="jieyou-booking-meta">
                  <span>{formatContact(item)}</span>
                  <span>负责导师：{item.assigned_mentor_name || '未分配'}</span>
                  <span>单号：{item.id}</span>
                </div>

                <div className="jieyou-booking-body">
                  <div>
                    <span className="jieyou-booking-field-label">当前困扰</span>
                    <p>{displayDescription || '暂未填写'}</p>
                  </div>
                  <div>
                    <span className="jieyou-booking-field-label">希望获得的帮助</span>
                    <p>{item.expectation || '暂未填写'}</p>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function JieyouBookingsDashboard({
  staffId,
  api,
  cache,
  cacheRevision,
  dataReady,
  onOpenCustomer,
}: {
  staffId: string
  api: WorkbenchApi
  cache: ResourceCache
  cacheRevision: number
  dataReady: boolean
  onOpenCustomer: (customerId: string) => void
}) {
  const cacheKey = `admin-jieyou-bookings:${staffId}`
  const [data, setData] = useState<AdminJieyouBookingsResponse | null>(() => cache.get<AdminJieyouBookingsResponse>(cacheKey) ?? null)
  const [loading, setLoading] = useState(() => !cache.get<AdminJieyouBookingsResponse>(cacheKey))
  const [error, setError] = useState('')

  useEffect(() => {
    if (!dataReady) return undefined
    let cancelled = false
    const cached = cache.get<AdminJieyouBookingsResponse>(cacheKey)
    if (cached) {
      setData(cached)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setError('')
    cache.load(cacheKey, () => api.adminJieyouBookings(staffId), { ttlMs: BOOKINGS_TTL_MS, force: cacheRevision > 0 })
      .then((next) => { if (!cancelled) setData(next) })
      .catch((loadError: Error) => { if (!cancelled) setError(loadError.message || '暂时无法获取预约真人数据') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [api, cache, cacheKey, cacheRevision, dataReady, staffId])

  const refresh = () => {
    setError('')
    setLoading(true)
    void cache.refresh(cacheKey, () => api.adminJieyouBookings(staffId))
      .then((next) => setData(next))
      .catch((loadError: Error) => setError(loadError.message || '暂时无法获取预约真人数据'))
      .finally(() => setLoading(false))
  }

  return (
    <JieyouBookingsView
      data={data}
      loading={!dataReady || loading}
      error={error}
      onRefresh={refresh}
      onOpenCustomer={onOpenCustomer}
    />
  )
}
