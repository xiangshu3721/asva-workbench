import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConsultationDeepLayer, SalesActionV2Layer, SalesDeepV2Layer } from './UnderstandingV2Sections'
import type { CustomerSalesUnderstandingV1, CustomerUnderstandingV1 } from './domain'
// @ts-expect-error Shared runtime module intentionally stays framework-neutral.
import { normalizeCustomerUnderstanding, applyUnderstandingDensityPolicy } from '../shared/customer-understanding.mjs'
// @ts-expect-error Shared runtime module intentionally stays framework-neutral.
import { normalizeCustomerSalesUnderstanding, qualityCheckCustomerSalesUnderstanding } from '../shared/customer-sales-understanding.mjs'

const baseRefs = [
  { evidence_id: 'EVD-1', source_id: 'SRC-1', source_title: '初次沟通', display_text: '最近睡眠差且压力大', excerpt: '最近两周经常失眠，压力很大', occurred_at: '2026-12-18', evidence_type: 'SELF_MEANING' },
  { evidence_id: 'EVD-2', source_id: 'SRC-1', source_title: '初次沟通', display_text: '希望每周投入不超过2小时', excerpt: '我现在工作很忙，每周最多腾出2小时', occurred_at: '2026-12-18', evidence_type: 'FACT' },
]

function baseUnderstanding(overrides: Partial<CustomerUnderstandingV1> = {}): CustomerUnderstandingV1 {
  return {
    schema_version: 'customer-understanding-v1.5',
    generated_at: '2026-12-20T00:00:00Z',
    one_line_understanding: { text: '测试客户', evidence_ids: [], confidence: 'LOW', type: 'SYNTHESIS' },
    top_issues: [],
    current_life_phase: null,
    current_needs: [],
    core_blocks: [],
    resources_and_strengths: [],
    key_tensions: [],
    knowledge_gaps: [],
    next_conversation: [],
    service_cautions: [],
    working_hypotheses: [],
    meta: { overall_confidence: 'LOW', evidence_count: 0 },
    ...overrides,
  }
}

function baseSales(overrides: Partial<CustomerSalesUnderstandingV1> = {}): CustomerSalesUnderstandingV1 {
  return {
    schema_version: 'customer-sales-understanding-v1',
    generated_at: '2026-12-20T00:00:00Z',
    strategy: 'DISCOVER_BEFORE_SALE',
    sales_timing: 'NURTURE',
    summary: '先了解客户需求。',
    follow_up_focus: ['确认当前最想解决的问题'],
    do_not_do: ['不要催促决策'],
    pain_points: [],
    aspirations: [],
    willingness_to_pay: { level: 'UNKNOWN', explanation: '待确认', positive_signals: [], negative_signals: [], unknowns: [], evidence_ids: [] },
    ability_to_pay: { level: 'UNKNOWN', explanation: '待确认', known_financial_signals: [], unknowns: [], evidence_ids: [] },
    meta: { overall_confidence: 'LOW', evidence_count: 0 },
    ...overrides,
  }
}

describe('S1 Understanding & Sales V2 two-layer H5 prototype', () => {
  it('always renders all consultation and sales V2 sections with explicit placeholders when data is empty', () => {
    const legacyConsultationHtml = renderToStaticMarkup(<ConsultationDeepLayer understanding={baseUnderstanding()} refs={[]} />)
    expect(legacyConsultationHtml).toContain('心理特征（互动与应对特征）')
    expect(legacyConsultationHtml).toContain('当下情绪状态')
    expect(legacyConsultationHtml).toContain('背后的情感需要')
    expect(legacyConsultationHtml).toContain('暂无数据')
    expect(legacyConsultationHtml.indexOf('心理特征（互动与应对特征）')).toBeLessThan(legacyConsultationHtml.indexOf('当下情绪状态'))
    expect(legacyConsultationHtml.indexOf('当下情绪状态')).toBeLessThan(legacyConsultationHtml.indexOf('背后的情感需要'))

    const legacySalesActionHtml = renderToStaticMarkup(<SalesActionV2Layer sales={baseSales()} refs={[]} />)
    expect(legacySalesActionHtml).toContain('合适的沟通语言')
    expect(legacySalesActionHtml).toContain('销转路径')
    expect(legacySalesActionHtml).toContain('当前资料尚不足以规划明确销转路径')

    const legacySalesDeepHtml = renderToStaticMarkup(<SalesDeepV2Layer sales={baseSales()} refs={[]} />)
    expect(legacySalesDeepHtml).toContain('购买动机与决策因素')
    expect(legacySalesDeepHtml).toContain('抗拒点与顾虑')
    expect(legacySalesDeepHtml).toContain('暂无数据')
  })

  it('renders collapsible consultation deep layer cards with summary preview, basis pill, as_of, and verification question', () => {
    const understanding = baseUnderstanding({
      current_emotion_state: [{
        summary: '近期处于紧绷与疲惫交织的状态',
        detail: '自述连续两周睡眠较差',
        basis_type: 'CUSTOMER_EXPLICIT',
        confirmation_status: 'CONFIRMED',
        evidence_ids: ['EVD-1'],
        as_of: '2026-12-18',
      }],
      interaction_patterns: [{
        summary: '面对压力时倾向先独自扛着，较晚求助',
        basis_type: 'AI_HYPOTHESIS',
        confirmation_status: 'NEEDS_VERIFICATION',
        evidence_ids: [],
        verification_question: '当压力很大时，您通常更习惯先自己消化，还是会找人聊聊？',
      }],
      current_needs: [{
        text: '希望获得被理解且不催促的安全沟通空间',
        level: 'INFERRED',
        evidence_ids: ['EVD-1'],
        confidence: 'LOW',
        type: 'WORKING_HYPOTHESIS',
        verification_question: '在接下来的沟通里，您更希望我多倾听梳理，还是多给结构化建议？',
      }],
    })
    const html = renderToStaticMarkup(<ConsultationDeepLayer understanding={understanding} refs={baseRefs} />)
    expect(html).toContain('深度理解层')
    expect(html).toContain('心理特征（互动与应对特征）')
    expect(html).toContain('当下情绪状态')
    expect(html).toContain('背后的情感需要')
    expect(html).toContain('记录时间 2026-12-18')
    expect(html).toContain('待核实提问')
    expect(html).toContain('客户自述')
    expect(html).toContain('AI 待核实假设')
  })

  it('renders sales action V2 layer and deep layer, and shows safety-pause placeholder instead of steps when safety-paused', () => {
    const richSales = baseSales({
      strategy: 'EXPERIENCE_NURTURE',
      sales_timing: 'NURTURE',
      conversion_path: [{
        step: '第一步：轻体验对齐',
        entry_condition: '客户明确表达想先试听一次',
        next_action: '邀请参加 30 分钟免费体验交流',
        pause_condition: '若客户反馈近期时间紧张则暂停推进',
        evidence_ids: ['EVD-2'],
      }],
      communication_guidance: {
        prefer_framing: ['先确认每周可投入时间，再一起看是否合适'],
        avoid_framing: ['避免强调名额有限或限时优惠'],
        evidence_ids: ['EVD-2'],
      },
      decision_factors: [{
        summary: '每周可投入时间不超过 2 小时',
        basis_type: 'CUSTOMER_EXPLICIT',
        confirmation_status: 'CONFIRMED',
        evidence_ids: ['EVD-2'],
      }],
      objections: [{
        summary: '担心工作太忙无法坚持',
        kind: 'CONCERN',
        basis_type: 'CUSTOMER_EXPLICIT',
        confirmation_status: 'CONFIRMED',
        evidence_ids: ['EVD-2'],
        stop_condition: '若明确表示近两月无精力则暂缓跟进',
      }],
    })
    const actionHtml = renderToStaticMarkup(<SalesActionV2Layer sales={richSales} refs={baseRefs} />)
    expect(actionHtml).toContain('销转路径')
    expect(actionHtml).toContain('合适的沟通语言')
    expect(actionHtml).toContain('推荐表达')
    expect(actionHtml).toContain('避免表达')

    const deepHtml = renderToStaticMarkup(<SalesDeepV2Layer sales={richSales} refs={baseRefs} />)
    expect(deepHtml).toContain('购买动机与决策因素')
    expect(deepHtml).toContain('抗拒点与顾虑')
    expect(deepHtml).toContain('现实顾虑')
    expect(deepHtml).toContain('停止推进条件')

    // Safety-paused sales keeps the section visible with an explicit pause placeholder, never showing advancing steps
    const pausedHtml = renderToStaticMarkup(<SalesActionV2Layer sales={{ ...richSales, strategy: 'STABILIZE_BEFORE_SALE', sales_timing: 'PAUSE' }} refs={baseRefs} />)
    expect(pausedHtml).toContain('销转路径')
    expect(pausedHtml).toContain('暂不展示商业销转步骤')
    expect(pausedHtml).not.toContain('第一步：轻体验对齐')
    expect(pausedHtml).toContain('合适的沟通语言')
  })

  it('enforces V2 schema grounding downgrade, SPARSE stripping, and safety override in shared normalizers', () => {
    const normalizedConsultation = normalizeCustomerUnderstanding({
      current_emotion_state: [
        { summary: '有依据的情绪', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: ['EVD-1'] },
        { summary: '无依据的情绪', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: [] },
      ],
    }, { evidenceIds: ['EVD-1'] })
    expect(normalizedConsultation.current_emotion_state[1].basis_type).toBe('AI_HYPOTHESIS')
    expect(normalizedConsultation.current_emotion_state[1].confirmation_status).toBe('NEEDS_VERIFICATION')

    const sparse = applyUnderstandingDensityPolicy(normalizedConsultation, { classification: 'SPARSE' })
    expect(sparse.current_emotion_state).toHaveLength(2)
    expect(sparse.current_emotion_state[0].summary).toBe('有依据的情绪')
    expect(sparse.current_emotion_state[1].basis_type).toBe('AI_HYPOTHESIS')
    expect(sparse.current_emotion_state[1].confirmation_status).toBe('NEEDS_VERIFICATION')

    const safetySales = normalizeCustomerSalesUnderstanding({
      strategy: 'COGNITIVE_GROWTH_READY',
      sales_timing: 'READY',
      conversion_path: [{ step: '推进报名', entry_condition: '有需求', next_action: '发送报名链接', evidence_ids: ['EVD-2'] }],
      communication_guidance: { prefer_framing: ['介绍长期课程'], avoid_framing: ['避免催单'] },
    }, { evidenceIds: ['EVD-2'], safetyAssessment: { risk_level: 'R3', service_gate: 'SAFETY_FIRST', commercial_block: 'HARD_BLOCK' }, contextDensity: 'MEDIUM' })
    expect(safetySales.strategy).toBe('STABILIZE_BEFORE_SALE')
    expect(safetySales.sales_timing).toBe('PAUSE')
    expect(safetySales.conversion_path).toEqual([])
    expect(qualityCheckCustomerSalesUnderstanding(safetySales, { evidenceIds: ['EVD-2'], safetyAssessment: { risk_level: 'R3', service_gate: 'SAFETY_FIRST', commercial_block: 'HARD_BLOCK' } }).ok).toBe(true)
  })
})
