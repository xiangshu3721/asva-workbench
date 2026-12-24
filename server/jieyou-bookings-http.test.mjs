import { once } from 'node:events'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ calls: [] }))

class SyntheticRepository {
  async staff(staffId) {
    return {
      id: staffId,
      name: staffId === 'ADMIN-1' ? '管理员' : '导师A',
      permissionRole: staffId === 'ADMIN-1' ? 'ADMIN' : 'MENTOR',
      status: 'ACTIVE',
      loginEnabled: true,
    }
  }

  async validateSession() {
    throw Object.assign(new Error('session not used in synthetic HTTP test'), { code: 'AUTH_REQUIRED', status: 401 })
  }

  async adminJieyouBookings(actorId) {
    state.calls.push(actorId)
    return {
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
          customer_id: 'C-1',
          customer_name: '林小舟',
          phone: '13800001111',
          wechat: 'linxz',
          topic: '职业选择',
          description: '最近对换工作非常纠结',
          expectation: '希望有人帮忙梳理优先级',
          status: 'WAIT_ASSIGN',
          assigned_mentor_id: null,
          assigned_mentor_name: '',
          submitted_at: '2026-12-23T02:00:00.000Z',
          created_at: '2026-12-23T02:00:00.000Z',
          completed_at: null,
          source: 'JIEYOU_APPOINTMENT',
        },
      ],
    }
  }
}

vi.mock('./repository.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, FeishuRepository: SyntheticRepository }
})

process.env.APP_ENV = 'mock'
process.env.ASVA_ENVIRONMENT = 'mock'
process.env.DATA_MODE = 'mock'
process.env.HOST = '127.0.0.1'
process.env.PORT = '0'
process.env.ASVA_FRONTEND_ORIGIN = 'https://xiangshu3721.github.io'

const { server } = await import('./index.mjs?jieyou-bookings-http-test')
const { buildAdminJieyouBookings } = await import('./repository.mjs')
if (!server.listening) await once(server, 'listening')
const address = server.address()
const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`

async function request(path, staffId) {
  const headers = { Origin: 'https://xiangshu3721.github.io' }
  if (staffId) headers['X-Staff-Id'] = staffId
  const response = await fetch(`${baseUrl}${path}`, { headers })
  const payload = await response.json()
  return { response, payload }
}

beforeEach(() => {
  state.calls.length = 0
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

describe('GET /api/admin/jieyou/bookings', () => {
  it('returns booking summary and list for ADMIN', async () => {
    const { response, payload } = await request('/api/admin/jieyou/bookings', 'ADMIN-1')
    expect(response.status).toBe(200)
    expect(state.calls).toEqual(['ADMIN-1'])
    expect(payload.summary).toMatchObject({ total: 2, today_count: 1, wait_assign: 1, wait_follow_up: 1 })
    expect(payload.items).toHaveLength(1)
    expect(payload.items[0]).toMatchObject({ id: 'A-20261223-01', customer_name: '林小舟', status: 'WAIT_ASSIGN' })
  })

  it('rejects MENTOR with 403 ADMIN_REQUIRED without invoking repository', async () => {
    const { response, payload } = await request('/api/admin/jieyou/bookings', 'MENTOR-1')
    expect(response.status).toBe(403)
    expect(payload.code).toBe('ADMIN_REQUIRED')
    expect(state.calls).toHaveLength(0)
  })
})

describe('buildAdminJieyouBookings', () => {
  it('aggregates Beijing-time today/7d counts, status counts, and joins customer & mentor names', () => {
    const result = buildAdminJieyouBookings({
      now: new Date('2026-12-23T06:00:00.000Z'), // 2026-12-23 14:00 +08:00
      customers: [
        { id: 'C-1', name: '张同学', phone: '13900001111', wechat: 'zhang_wx' },
        { id: 'C-2', name: '李同学', phone: '', wechat: 'li_wx' },
      ],
      staff: [{ id: 'M-1', name: '王导师' }],
      appointments: [
        {
          id: 'A-OLD',
          customerId: 'C-2',
          description: '10天前困扰',
          expectation: '长期陪伴',
          status: 'COMPLETED',
          assignedMentorId: 'M-1',
          submittedAt: '2026-12-10 10:00',
        },
        {
          id: 'A-TODAY',
          customerId: 'C-1',
          description: '今天刚提交的困扰',
          expectation: '希望尽快聊一次',
          status: 'WAIT_ASSIGN',
          assignedMentorId: null,
          submittedAt: '2026-12-23 09:30',
        },
        {
          id: 'A-3D',
          customerId: 'C-2',
          description: '三天前的预约',
          expectation: '职业规划',
          status: 'WAIT_FOLLOW_UP',
          assignedMentorId: 'M-1',
          submittedAt: '2026-12-20 18:00',
        },
      ],
    })

    expect(result.summary).toMatchObject({
      total: 3,
      today_count: 1,
      last_7d_count: 2,
      wait_assign: 1,
      wait_follow_up: 1,
      wait_feedback: 0,
      completed: 1,
    })
    expect(result.items.map((item) => item.id)).toEqual(['A-TODAY', 'A-3D', 'A-OLD'])
    expect(result.items[0]).toMatchObject({
      customer_name: '张同学',
      phone: '13900001111',
      wechat: 'zhang_wx',
      assigned_mentor_name: '',
    })
    expect(result.items[1]).toMatchObject({
      customer_name: '李同学',
      assigned_mentor_name: '王导师',
    })
  })

  it('falls back to appointment row nickname, contactMethod, and mentorName when customerId is empty', () => {
    const result = buildAdminJieyouBookings({
      now: new Date('2026-12-24T06:00:00.000Z'),
      customers: [],
      staff: [],
      appointments: [
        {
          id: '7cc1efde-e0ee-4fc8-9d3f-049a7b1278dc',
          customerId: '',
          nickname: '解忧访客小美',
          contactMethod: 'wx_xiaomei_88',
          mentorName: '林导师',
          description: '最近很烦躁',
          expectation: '疏导，开阔',
          status: 'WAIT_ASSIGN',
          assignedMentorId: null,
          submittedAt: '2026-12-24 20:02',
        },
      ],
    })

    expect(result.items[0]).toMatchObject({
      customer_name: '解忧访客小美',
      contact_method: 'wx_xiaomei_88',
      assigned_mentor_name: '林导师',
      entry_source: '历史/未归因',
      clean_description: '最近很烦躁',
    })
  })

  it('parses 【来源｜最近抽卡｜自测】 prefix and computes source_breakdown', () => {
    const result = buildAdminJieyouBookings({
      now: new Date('2026-12-24T06:00:00.000Z'),
      customers: [],
      staff: [],
      appointments: [
        {
          id: 'A-1',
          customerId: '',
          nickname: '访客1',
          description: '【来源：卡牌聊天引导｜最近抽卡：高维牌·破维之眼】\n最近工作和关系都在消耗我。',
          expectation: '疏导',
          status: 'WAIT_ASSIGN',
          submittedAt: '2026-12-24 10:00',
        },
        {
          id: 'A-2',
          customerId: '',
          nickname: '访客2',
          description: '【来源：3分钟自测｜自测：焦虑状态自测（中度紧绷）】\n晚上总是睡不着。',
          expectation: '减压',
          status: 'WAIT_ASSIGN',
          submittedAt: '2026-12-24 11:00',
        },
        {
          id: 'A-3',
          customerId: '',
          nickname: '访客3',
          description: '【来源：卡牌聊天引导｜最近抽卡：情绪牌·静水｜自测：情绪消耗自测（轻度）】\n想聊聊关系边界。',
          expectation: '看清边界',
          status: 'WAIT_ASSIGN',
          submittedAt: '2026-12-24 12:00',
        },
        {
          id: 'A-4',
          customerId: '',
          nickname: '访客4',
          description: '没有前缀的历史困扰',
          expectation: '聊一聊',
          status: 'COMPLETED',
          submittedAt: '2026-12-23 09:00',
        },
      ],
    })

    const byId = Object.fromEntries(result.items.map((item) => [item.id, item]))
    expect(byId['A-1']).toMatchObject({
      entry_source: '卡牌聊天引导',
      recent_card: '高维牌·破维之眼',
      recent_quiz: '',
      clean_description: '最近工作和关系都在消耗我。',
    })
    expect(byId['A-2']).toMatchObject({
      entry_source: '3分钟自测',
      recent_card: '',
      recent_quiz: '焦虑状态自测（中度紧绷）',
      clean_description: '晚上总是睡不着。',
    })
    expect(byId['A-3']).toMatchObject({
      entry_source: '卡牌聊天引导',
      recent_card: '情绪牌·静水',
      recent_quiz: '情绪消耗自测（轻度）',
      clean_description: '想聊聊关系边界。',
    })
    expect(byId['A-4']).toMatchObject({
      entry_source: '历史/未归因',
      clean_description: '没有前缀的历史困扰',
    })
    expect(result.summary.source_breakdown).toEqual([
      { source: '卡牌聊天引导', count: 2, percentage: 50 },
      { source: '3分钟自测', count: 1, percentage: 25 },
      { source: '历史/未归因', count: 1, percentage: 25 },
    ])
  })
})
