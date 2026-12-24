import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { JieyouBookingsView } from './JieyouBookingsPanel'
import { createLocalApi } from './api'
import { createLocalAsyncApi, type AdminJieyouBookingsResponse } from './clientApi'
import { createLocalRepository } from './repositories'

const sampleResponse: AdminJieyouBookingsResponse = {
  generated_at: '2026-12-23T08:00:00.000Z',
  summary: {
    total: 2,
    today_count: 1,
    last_7d_count: 2,
    wait_assign: 1,
    wait_follow_up: 1,
    wait_feedback: 0,
    completed: 0,
  },
  items: [
    {
      id: 'A-20261223-01',
      customer_id: 'C-100',
      customer_name: '陈小星',
      phone: '13800001234',
      wechat: 'chen_wx',
      topic: '职业方向',
      description: '工作三年后感到迷茫，想聊聊转行可能',
      expectation: '希望能厘清下一步行动',
      status: 'WAIT_ASSIGN',
      assigned_mentor_id: null,
      assigned_mentor_name: '',
      submitted_at: '2026-12-23T02:30:00.000Z',
      created_at: '2026-12-23T02:30:00.000Z',
      completed_at: null,
      source: 'JIEYOU_APPOINTMENT',
    },
  ],
}

describe('JieyouBookingsView', () => {
  it('renders summary metrics, status filters, and booking detail cards', () => {
    const html = renderToStaticMarkup(
      <JieyouBookingsView
        data={sampleResponse}
        loading={false}
        error=""
        onRefresh={vi.fn()}
        onOpenCustomer={vi.fn()}
      />,
    )

    expect(html).toContain('解忧小屋 · 预约真人')
    expect(html).toContain('来自飞书预约表的真人预约明细（按提交单数统计），仅管理员可见')
    expect(html).toContain('总预约数')
    expect(html).toContain('待分配')
    expect(html).toContain('陈小星')
    expect(html).toContain('13800001234')
    expect(html).toContain('chen_wx')
    expect(html).toContain('工作三年后感到迷茫，想聊聊转行可能')
    expect(html).toContain('希望能厘清下一步行动')
    expect(html).toContain('查看档案')

    const fallbackHtml = renderToStaticMarkup(
      <JieyouBookingsView
        data={{
          ...sampleResponse,
          summary: {
            ...sampleResponse.summary,
            source_breakdown: [{ source: '卡牌聊天引导', count: 1, percentage: 100 }],
          },
          items: [{
            ...sampleResponse.items[0],
            customer_id: '',
            phone: '',
            wechat: '',
            contact_method: 'wx_direct_123',
            entry_source: '卡牌聊天引导',
            recent_card: '高维牌·破维之眼',
            recent_quiz: '焦虑状态自测（中度紧绷）',
            clean_description: '去掉前缀后的困扰正文',
          }],
        }}
        loading={false}
        error=""
        onRefresh={vi.fn()}
        onOpenCustomer={vi.fn()}
      />,
    )
    expect(fallbackHtml).toContain('联系方式 wx_direct_123')
    expect(fallbackHtml).toContain('预约来源归因分布')
    expect(fallbackHtml).toContain('来源：卡牌聊天引导')
    expect(fallbackHtml).toContain('最近抽卡：高维牌·破维之眼')
    expect(fallbackHtml).toContain('自测：焦虑状态自测（中度紧绷）')
    expect(fallbackHtml).toContain('去掉前缀后的困扰正文')
  })

  it('renders empty state when there are no bookings', () => {
    const html = renderToStaticMarkup(
      <JieyouBookingsView
        data={{
          generated_at: '2026-12-23T08:00:00.000Z',
          summary: { total: 0, today_count: 0, last_7d_count: 0, wait_assign: 0, wait_follow_up: 0, wait_feedback: 0, completed: 0 },
          items: [],
        }}
        loading={false}
        error=""
        onRefresh={vi.fn()}
        onOpenCustomer={vi.fn()}
      />,
    )

    expect(html).toContain('当前筛选下暂无预约真人记录')
  })

  it('enforces ADMIN-only access in local async API', async () => {
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    })
    try {
      const asyncApi = createLocalAsyncApi(createLocalApi(createLocalRepository()))
      const adminResult = await asyncApi.adminJieyouBookings('staff-admin')
      expect(adminResult.summary.total).toBeGreaterThan(0)
      await expect(asyncApi.adminJieyouBookings('mentor-li')).rejects.toThrow('仅管理员可查看解忧小屋预约真人数据')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
