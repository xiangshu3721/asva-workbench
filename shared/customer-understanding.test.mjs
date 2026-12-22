import { describe, expect, it } from 'vitest'
import { applyCurrentIssuePolicy, applyUnderstandingGroundingPolicy, buildCustomerUnderstandingContext, classifyUnderstandingContextDensity, createLocalCustomerUnderstanding, normalizeCustomerUnderstanding, normalizeCustomerOneLineUnderstanding, qualityCheckCustomerUnderstanding, qualityCheckCustomerOneLineUnderstanding, CUSTOMER_ONE_LINE_UNDERSTANDING_PROMPT_VERSION, understandingInputFingerprint } from './customer-understanding.mjs'

const customer = { id: 'CUS-1', profileVersion: 2, need: '最近工作节奏很乱', helpExpectation: '先找到能执行的一步', profileFields: { city: '杭州', occupation: '自由职业', current_goal: '稳定作息', phone: '15000000000' } }
const fact = (overrides = {}) => ({ id: 'EVD-1', sourceId: 'SRC-1', customerId: 'CUS-1', evidenceType: 'FACT', semanticKind: 'CURRENT_STATE', fieldKey: 'current_goal', standardValue: '稳定作息', displayText: '目前希望稳定作息', sourceExcerpt: '我希望先稳定作息', confidence: 0.9, reviewStatus: 'CONFIRMED', ...overrides })

describe('CustomerUnderstandingV1 contract', () => {
  it('builds a structured, redacted context with current and historical separation', () => {
    const context = buildCustomerUnderstandingContext({ customer, evidenceItems: [fact(), fact({ id: 'EVD-2', semanticKind: 'EVENT', fieldKey: 'occupation', displayText: '后来转为自由职业', occurredAt: '2025' }), fact({ id: 'EVD-3', evidenceType: 'HYPOTHESIS', displayText: '可能存在某种人格类型', reviewStatus: 'CONFIRMED' })] })
    expect(context.current_snapshot.phone).toBeUndefined()
    expect(context.current_goals[0].evidence_ids).toContain('EVD-1')
    expect(context.top_life_events[0].evidence_ids).toContain('EVD-2')
    expect(context.working_hypotheses[0].evidence_ids).toContain('EVD-3')
    expect(context.evidence_refs.map((item) => item.evidence_id)).toEqual(expect.arrayContaining(['EVD-1', 'EVD-2', 'EVD-3']))
  })

  it('does not promote pending Evidence into current facts or goals', () => {
    const context = buildCustomerUnderstandingContext({
      customer: { id: 'CUS-1', profileVersion: 1, profileFields: {} },
      evidenceItems: [fact({ id: 'EVD-PENDING', reviewStatus: 'PENDING_REVIEW', standardValue: '可能想创业', displayText: '可能想创业', fieldKey: 'current_goal' })],
    })
    expect(context.current_snapshot.current_goal).not.toBe('可能想创业')
    expect(context.current_goals).toEqual([])
    expect(context.current_needs).toEqual([])
    expect(context.evidence_refs.find((item) => item.evidence_id === 'EVD-PENDING').verification_status).toBeNull()
  })

  it('does not promote AI-written unconfirmed profile fields into current facts', () => {
    const context = buildCustomerUnderstandingContext({
      customer: {
        id: 'CUS-1',
        profileFields: { city: '深圳', occupation: '自由职业', education: '本科' },
        profileFieldMeta: {
          city: { confirmed: false, source: 'AI_EXTRACTED' },
          occupation: { confirmed: true, source: 'HUMAN_CONFIRMED' },
        },
      },
      evidenceItems: [],
    })
    expect(context.current_snapshot.city).toBeUndefined()
    expect(context.current_snapshot.occupation).toBe('自由职业')
    expect(context.current_snapshot.education).toBe('本科')
  })

  it('changes fingerprint when confirmed evidence changes', () => {
    expect(understandingInputFingerprint({ customer, evidenceItems: [fact()] })).not.toBe(understandingInputFingerprint({ customer, evidenceItems: [fact({ id: 'EVD-2' })] }))
  })

  it('keeps assessment sources traceable and changes fingerprint when authorization changes', () => {
    const assessment = { assessment_id: 'ecr', assessment_name: 'ECR 成人依恋', assessment_evidence_ref: 'ASM-123456', authorization_basis: 'CUSTOMER_CONSENT', content_hash: 'hash-1', assessment_version: 'ecr-v1', completed_at: '2026-12-01' }
    const active = { purpose: 'CUSTOMER_UNDERSTANDING_CONSULTATION', status: 'ACTIVE', grantedAt: '2026-12-04T00:00:00Z' }
    const context = buildCustomerUnderstandingContext({ customer, assessmentSummaries: [assessment], assessmentAuthorization: active, assessmentTotalCount: 9 })
    expect(context.assessment_count).toBe(1)
    expect(context.assessment_total_count).toBe(9)
    expect(context.assessment_evidence_refs[0]).toMatchObject({ evidence_id: 'ASM-123456', evidence_type: 'ASSESSMENT_SELF_REPORT', source_id: 'assessment:ecr' })
    expect(context.evidence_refs.map((item) => item.evidence_id)).toContain('ASM-123456')
    expect(context.input_fingerprint).not.toBe(buildCustomerUnderstandingContext({ customer, assessmentSummaries: [assessment], assessmentAuthorization: { ...active, status: 'REVOKED' } }).input_fingerprint)

    const globalPolicy = {
      purpose: 'CUSTOMER_UNDERSTANDING_CONSULTATION',
      status: 'ACTIVE',
      policyScope: 'ALL_CUSTOMERS',
      policyVersion: 'assessment-ai-global-default-v1',
      effectiveAt: '2026-12-04T12:00:00Z',
    }
    const globalContext = buildCustomerUnderstandingContext({
      customer,
      assessmentSummaries: [{ ...assessment, authorization_basis: 'GLOBAL_POLICY' }],
      assessmentAuthorization: globalPolicy,
      assessmentTotalCount: 9,
    })
    expect(globalContext.assessment_authorization).toMatchObject({
      source: 'GLOBAL_POLICY',
      policy_scope: 'ALL_CUSTOMERS',
      policy_version: 'assessment-ai-global-default-v1',
    })
    expect(globalContext.input_fingerprint).not.toBe(context.input_fingerprint)
  })

  it('does not invalidate customers without eligible assessments when the global policy is active', () => {
    const globalPolicy = {
      purpose: 'CUSTOMER_UNDERSTANDING_CONSULTATION',
      status: 'ACTIVE',
      policyScope: 'ALL_CUSTOMERS',
      policyVersion: 'assessment-ai-global-default-v1',
      effectiveAt: '2026-12-04T12:00:00Z',
    }
    const withoutPolicy = understandingInputFingerprint({ customer, evidenceItems: [] })
    const withPolicy = understandingInputFingerprint({ customer, evidenceItems: [], assessmentSummaries: [], assessmentAuthorization: globalPolicy })
    expect(withPolicy).toBe(withoutPolicy)
    const context = buildCustomerUnderstandingContext({ customer, assessmentAuthorization: globalPolicy })
    expect(context.assessment_authorization).toBeNull()
  })

  it('keeps v4 understanding fingerprints stable while snapshot-only records change', () => {
    const customers = [
      { id: 'CUS-LEGACY-A', profileVersion: 4, notes: '旧客户A：关注职业转型', need: '理清工作方向', goal: '完成转型计划', helpExpectation: '先确定下周行动', source: '转介绍', profileFields: { occupation: '设计师' }, supplementaryItems: [{ id: 'SUP-A', text: '已参加首次沟通', source: 'MANUAL', status: 'ACTIVE', verificationStatus: 'HUMAN_VERIFIED' }] },
      { id: 'CUS-LEGACY-B', profileVersion: 2, notes: '旧客户B：最近家庭沟通压力增加', need: '改善家庭沟通', goal: '安排一次家庭讨论', helpExpectation: '找到沟通切入点', source: '老客户转介', profileFields: { city: '上海' }, supplementaryItems: [] },
      { id: 'CUS-NEW-C', profileVersion: 0, notes: '新客户资料', need: '', goal: '', helpExpectation: '', source: '线上报名', profileFields: {} },
    ]
    const evidenceItems = [
      fact({ id: 'EVD-A', customerId: 'CUS-LEGACY-A', standardValue: { plan: '完成转型计划' }, occurredAt: '2026-10-01' }),
      fact({ id: 'EVD-B', customerId: 'CUS-LEGACY-B', evidenceType: 'SELF_MEANING', semanticKind: 'NEED', fieldKey: 'current_core_issue', standardValue: '改善家庭沟通', occurredAt: '2026-10-02' }),
    ]
    const sourceRecords = [{ id: 'SRC-A', customerId: 'CUS-LEGACY-A', title: '新增资料', sourceType: 'NOTE', processingStatus: 'COMPLETED' }]
    const sessions = [{ id: 'SRV-A', customerId: 'CUS-LEGACY-A', date: '2026-11-01', note: '新增服务记录' }]
    const expected = { 'CUS-LEGACY-A': 'b7092c0e', 'CUS-LEGACY-B': '4d27215c', 'CUS-NEW-C': '3eded470' }

    for (const item of customers) {
      const scopedEvidence = evidenceItems.filter((evidence) => evidence.customerId === item.id)
      const legacyFingerprint = understandingInputFingerprint({ customer: item, evidenceItems: scopedEvidence, sourceRecords, sessions })
      const context = buildCustomerUnderstandingContext({ customer: item, evidenceItems: scopedEvidence, sourceRecords, sessions })
      expect(legacyFingerprint).toBe(expected[item.id])
      expect(context.input_fingerprint).toBe(legacyFingerprint)
    }

    const before = buildCustomerUnderstandingContext({ customer: customers[0], evidenceItems: [evidenceItems[0]], sourceRecords, sessions })
    const after = buildCustomerUnderstandingContext({ customer: customers[0], evidenceItems: [evidenceItems[0]], sourceRecords: [...sourceRecords, { id: 'SRC-A-2', customerId: 'CUS-LEGACY-A', title: '另一份资料', sourceType: 'NOTE', processingStatus: 'PENDING' }], sessions })
    expect(after.consultation_input_snapshot.input_fingerprint).not.toBe(before.consultation_input_snapshot.input_fingerprint)
    expect(after.input_fingerprint).toBe(before.input_fingerprint)
    expect(understandingInputFingerprint({ customer: { ...customers[0], need: '已明确的新需求' }, evidenceItems: [evidenceItems[0]] })).not.toBe(before.input_fingerprint)
  })

  it('includes recorded customer notes and needs in the understanding context and fingerprint', () => {
    const withNotes = { ...customer, notes: '最近睡眠变差，希望先理清工作安排。', need: '降低工作压力', goal: '恢复稳定节奏', helpExpectation: '先找到一小步' }
    const context = buildCustomerUnderstandingContext({ customer: withNotes, evidenceItems: [] })
    expect(context.recorded_context).toMatchObject({ notes: '最近睡眠变差，希望先理清工作安排。', current_need: '降低工作压力', current_goal: '恢复稳定节奏', help_expectation: '先找到一小步' })
    expect(context.current_needs.map((item) => item.text)).toEqual(expect.arrayContaining(['降低工作压力', '恢复稳定节奏']))
    expect(understandingInputFingerprint({ customer, evidenceItems: [] })).not.toBe(understandingInputFingerprint({ customer: withNotes, evidenceItems: [] }))
  })

  it('keeps a sparse customer understandable without inventing a confirmed fact', () => {
    const local = createLocalCustomerUnderstanding({ generated_at: '2026-01-01T00:00:00.000Z', recorded_context: { current_need: '降低工作压力' }, current_needs: [], resources: [], top_life_events: [], coverage_gaps: [], evidence_refs: [] })
    expect(local.one_line_understanding.text).toBe('降低工作压力')
    expect(local.one_line_understanding.confidence).toBe('LOW')
    expect(local.one_line_understanding.evidence_ids).toEqual([])
  })

  it('uses existing notes in the conservative local one-line fallback', () => {
    const value = createLocalCustomerUnderstanding({ generated_at: '2026-01-01T00:00:00.000Z', recorded_context: { notes: '29岁，在杭州工作，最近对职业方向感到困惑。' }, evidence_refs: [], coverage_gaps: ['职业事业'] })
    expect(value.one_line_understanding.text).toContain('29岁，在杭州工作')
    expect(value.one_line_understanding.confidence).toBe('LOW')
    expect(value.one_line_understanding.evidence_ids).toEqual([])
  })

  it('forms a conservative one-line understanding from recorded customer facts without evidence', () => {
    const context = buildCustomerUnderstandingContext({ customer: { ...customer, need: '最近工作压力很大', goal: '找到下一步方向' }, evidenceItems: [] })
    const local = createLocalCustomerUnderstanding(context)
    expect(local.one_line_understanding.text).toBe('最近工作压力很大')
    expect(local.one_line_understanding.evidence_ids).toEqual([])
    expect(local.one_line_understanding.confidence).toBe('LOW')
  })

  it('uses notes for a sparse customer instead of treating the record as empty', () => {
    const context = buildCustomerUnderstandingContext({ customer: { ...customer, need: '', goal: '', helpExpectation: '', notes: '客户正在考虑职业转型。' }, evidenceItems: [] })
    const local = createLocalCustomerUnderstanding(context)
    expect(local.one_line_understanding.text).toContain('已录入资料：客户正在考虑职业转型。')
    expect(local.one_line_understanding.confidence).toBe('LOW')
  })

  it('rejects unsupported diagnosis and unknown evidence references', () => {
    const normalized = normalizeCustomerUnderstanding({ one_line_understanding: { text: '这是抑郁症', evidence_ids: ['NOPE'], confidence: 'HIGH', type: 'SYNTHESIS' }, knowledge_gaps: [{ text: '待确认' }] }, { evidenceIds: ['EVD-1'] })
    const result = qualityCheckCustomerUnderstanding(normalized, { evidenceIds: ['EVD-1'] })
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(expect.arrayContaining(['UNSUPPORTED_DIAGNOSIS', 'UNKNOWN_EVIDENCE_REF']))
  })

  it('keeps an explicit unknown path in the deterministic fallback', () => {
    const local = createLocalCustomerUnderstanding({ generated_at: '2026-01-01T00:00:00.000Z', current_needs: [], resources: [], top_life_events: [], coverage_gaps: ['当前状态'], evidence_refs: [] })
    expect(local.knowledge_gaps.length).toBeGreaterThan(0)
    expect(local.one_line_understanding.confidence).toBe('LOW')
  })

  it('uses tension sides as the title and preserves an actionable conversation entry', () => {
    const normalized = normalizeCustomerUnderstanding({
      key_tensions: [{ text: '待进一步确认', side_a: '熟悉职业路径', side_b: '探索新方向', evidence_ids: ['EVD-1'], confidence: 'MEDIUM', type: 'SYNTHESIS' }],
      next_conversation: [{ focus: '还原最近一次争吵的变化过程', why_now: '先找到可观察的触发点', suggested_entry: '她持续说你的时候，你最先发生了什么变化？', evidence_ids: ['EVD-1'], confidence: 'HIGH', type: 'SYNTHESIS' }],
      knowledge_gaps: [{ question: '伴侣如何理解这次冲突？' }],
    }, { evidenceIds: ['EVD-1'] })
    expect(normalized.key_tensions[0].text).toBe('熟悉职业路径 ↔ 探索新方向')
    expect(normalized.next_conversation[0].focus).toBe('还原最近一次争吵的变化过程')
    expect(normalized.next_conversation[0].suggested_entry).toContain('你最先发生了什么变化')
  })

  it('classifies sparse context only when at least two sparse signals are present', () => {
    expect(classifyUnderstandingContextDensity({ profileCoverage: 20, confirmedEvidenceCount: 4, sourceCount: 1, knownDomainCount: 2, lifeEventCount: 0 }).classification).toBe('SPARSE')
    expect(classifyUnderstandingContextDensity({ profileCoverage: 55, confirmedEvidenceCount: 16, sourceCount: 2, knownDomainCount: 5, lifeEventCount: 2 }).classification).toBe('MEDIUM')
    expect(classifyUnderstandingContextDensity({ profileCoverage: 90, confirmedEvidenceCount: 30, sourceCount: 5, knownDomainCount: 9, lifeEventCount: 4 }).classification).toBe('RICH')
    expect(classifyUnderstandingContextDensity({ profileCoverage: 90, confirmedEvidenceCount: 30, sourceCount: 5, knownDomainCount: 9, lifeEventCount: 4 }).policy_version).toBe('DENSITY_V1')
  })

  it('keeps basic demographics out of current core issues', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-BASE', profileFields: { gender: '女性', age: 31 } }, evidenceItems: [] })
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('uses one confirmed explicit concern as the primary local issue', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-ONE', profileFields: {} }, evidenceItems: [fact({ id: 'EVD-ONE', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '最近项目交付反复拖延，影响收入', standardValue: '最近项目交付反复拖延，影响收入' })] })
    const local = createLocalCustomerUnderstanding(context)
    expect(local.top_issues[0]).toMatchObject({ text: '最近项目交付反复拖延，影响收入', evidence_ids: ['EVD-ONE'] })
    expect(local.next_conversation[0]).toMatchObject({ focus: '围绕最近项目交付反复拖延，影响收入了解最需要优先处理的部分' })
  })

  it('keeps a clear raw consultation topic as a provisional direction with a matching entry point', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-DIRECTION', need: '更多咨询情感问题', profileFields: {} }, evidenceItems: [] })
    const local = createLocalCustomerUnderstanding(context)
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(context.current_issue_candidates.provisional).toEqual([expect.objectContaining({ title: '情感关系方面的咨询需求', evidence_ids: [] })])
    expect(local.top_issues).toEqual([expect.objectContaining({ title: '情感关系方面的咨询需求', confidence: 'LOW', evidence_ids: [] })])
    expect(local.next_conversation[0]).toMatchObject({ focus: '围绕情感关系方面的咨询需求了解客户最想优先谈的事情' })
    expect(local.next_conversation[0].suggested_entry).toContain('情感关系')
  })

  it('turns stated life-stage and career-transition exploration into provisional issues without psychological claims', () => {
    const lifeStage = createLocalCustomerUnderstanding(buildCustomerUnderstandingContext({ customer: { id: 'CUS-LIFE-STAGE', need: '46岁，处在二次生命诞生的过程，面对的问题接下来如何度过自己的人生', profileFields: {} }, evidenceItems: [] }))
    const career = createLocalCustomerUnderstanding(buildCustomerUnderstandingContext({ customer: { id: 'CUS-CAREER-TRANSITION', need: '做人力资源十年时间，喜欢心理学，想要做职业转型', profileFields: {} }, evidenceItems: [] }))
    expect(lifeStage.top_issues).toEqual([expect.objectContaining({ title: '人生转型与下一阶段生活方向', confidence: 'LOW', evidence_ids: [] })])
    expect(lifeStage.next_conversation[0].suggested_entry).toContain('人生下一阶段')
    expect(career.top_issues).toEqual([expect.objectContaining({ title: '职业转型与未来发展方向探索', confidence: 'LOW', evidence_ids: [] })])
    expect(career.next_conversation[0].suggested_entry).toContain('职业转型')
    expect(JSON.stringify({ lifeStage, career })).not.toMatch(/焦虑|创伤|倦怠/)
  })

  it('treats a legacy work-discussion note as a provisional topic, not an invented confirmed distress', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-LEGACY-WORK', notes: '从事幼教老师；已记录：对于目前工作的探讨，以及未来的发展。', profileFields: {} }, evidenceItems: [] })
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(context.current_issue_candidates.provisional).toEqual([expect.objectContaining({ title: '职业发展方面的咨询需求', evidence_ids: [] })])
    const local = createLocalCustomerUnderstanding(context)
    expect(local.top_issues[0]).toMatchObject({ title: '职业发展方面的咨询需求', confidence: 'LOW' })
    expect(local.next_conversation[0].suggested_entry).toContain('职业发展')
  })

  it('uses an explicit consultation request in a pending AI-extracted supplementary item only as a provisional topic', () => {
    const customer = { id: 'CUS-LEGACY-RELATION', profileFields: { marital_status: '离异', occupation: '作家村秘书长' }, supplementaryItems: [{ id: 'ITEM-1', text: '目前38岁，有一个男朋友，更多咨询情感问题。', source: 'AI_EXTRACTED', status: 'PENDING_REVIEW', verificationStatus: 'UNKNOWN' }] }
    const context = buildCustomerUnderstandingContext({ customer, evidenceItems: [] })
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(context.current_issue_candidates.provisional).toEqual([expect.objectContaining({ title: '情感关系方面的咨询需求', evidence_ids: [] })])
    expect(createLocalCustomerUnderstanding(context).top_issues[0]).toMatchObject({ title: '情感关系方面的咨询需求', confidence: 'LOW' })
    const changed = { ...customer, supplementaryItems: [{ ...customer.supplementaryItems[0], text: '目前38岁，有一个男朋友，想谈职业发展。' }] }
    expect(understandingInputFingerprint({ customer, evidenceItems: [] })).not.toBe(understandingInputFingerprint({ customer: changed, evidenceItems: [] }))
  })

  it('does not create a topic from pending AI inference or mere relationship demographics', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-NO-ASSUMPTION', profileFields: { marital_status: '离异' }, supplementaryItems: [{ id: 'ITEM-2', text: 'AI 总结：更多咨询情感问题', informationNature: 'AI_INFERENCE', source: 'AI_EXTRACTED' }] }, evidenceItems: [] })
    expect(context.current_issue_candidates.provisional).toEqual([])
  })

  it('keeps a verified provisional direction even when the model returns no topic and a generic opening', () => {
    const value = applyCurrentIssuePolicy({ top_issues: [], next_conversation: [{ text: '先弄清楚客户是谁', focus: '建立基本了解', suggested_entry: '可以说说最近的生活吗？', confidence: 'LOW', evidence_ids: [] }] }, { currentIssueCandidates: [{ title: '职业发展方面的咨询需求', evidence_ids: [], provisional: true }] })
    expect(value.top_issues).toEqual([expect.objectContaining({ title: '职业发展方面的咨询需求', confidence: 'LOW' })])
    expect(value.next_conversation[0].suggested_entry).toContain('职业发展')
    expect(value.next_conversation[0].suggested_entry).not.toContain('客户是谁')
  })

  it('keeps a confirmed consultation topic provisional until it states a concrete current problem or impact', () => {
    const topicOnly = buildCustomerUnderstandingContext({ customer: { id: 'CUS-CONFIRMED-TOPIC', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-TOPIC', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '更多咨询情感问题', standardValue: '更多咨询情感问题' }),
    ] })
    const concreteIssue = buildCustomerUnderstandingContext({ customer: { id: 'CUS-CONCRETE-ISSUE', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-CONCRETE', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '最近与伴侣频繁冲突，已经影响睡眠', standardValue: '最近与伴侣频繁冲突，已经影响睡眠' }),
    ] })
    expect(topicOnly.current_issue_candidates.evidence).toEqual([])
    expect(topicOnly.current_issue_candidates.provisional).toEqual([expect.objectContaining({ title: '情感关系方面的咨询需求', evidence_ids: ['EVD-TOPIC'] })])
    expect(createLocalCustomerUnderstanding(topicOnly).top_issues).toEqual([expect.objectContaining({ confidence: 'LOW', title: '情感关系方面的咨询需求' })])
    expect(concreteIssue.current_issue_candidates.evidence).toEqual([expect.objectContaining({ evidence_ids: ['EVD-CONCRETE'] })])
    expect(concreteIssue.current_issue_candidates.provisional).toEqual([])
    expect(createLocalCustomerUnderstanding(concreteIssue).top_issues).toEqual([expect.objectContaining({ confidence: 'HIGH', evidence_ids: ['EVD-CONCRETE'] })])
  })

  it('does not infer a consultation direction from relationship, family, or work background alone', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-BACKGROUND', profileFields: { marital_status: '离异', relationship_status: '有男朋友', occupation: '工作繁忙' }, notes: '已记录婚姻、家庭和职业背景。' }, evidenceItems: [] })
    expect(context.current_issue_candidates.provisional).toEqual([])
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('does not turn resolved history or ungrounded AI inference into a provisional direction', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-NO-DIRECTION', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-RESOLVED', semanticKind: 'EVENT', displayText: '过去咨询过情感问题，目前已解决', standardValue: '过去咨询过情感问题，目前已解决' }),
      fact({ id: 'EVD-AI', evidenceType: 'HYPOTHESIS', reviewStatus: 'PENDING_REVIEW', semanticKind: 'NEED', displayText: 'AI 推测存在情感困扰', standardValue: 'AI 推测存在情感困扰' }),
    ] })
    expect(context.current_issue_candidates.provisional).toEqual([])
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('excludes AI-derived topics and unsourced notes from provisional direction candidates', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-AI-TOPIC', notes: 'AI 总结：更多咨询情感问题', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-HYPOTHESIS-TOPIC', evidenceType: 'HYPOTHESIS', reviewStatus: 'PENDING_REVIEW', semanticKind: 'NEED', displayText: 'AI 推测客户想咨询情感问题', standardValue: 'AI 推测客户想咨询情感问题' }),
      fact({ id: 'EVD-INFERENCE-TOPIC', evidenceType: 'AI_INFERENCE', reviewStatus: 'CONFIRMED', semanticKind: 'NEED', displayText: 'AI 推断客户想咨询情感问题', standardValue: 'AI 推断客户想咨询情感问题' }),
    ] })
    expect(context.current_issue_candidates.provisional).toEqual([])
  })

  it('keeps only the vetted topic and safe confirmation wording for provisional directions', () => {
    const filtered = applyCurrentIssuePolicy({ top_issues: [{ title: '情感关系方面的咨询需求', text: '情感关系方面的咨询需求', detail: '模型推测客户长期回避亲密关系', why_it_matters: '已造成关系冲突和工作受影响', trigger: '伴侣沟通减少', evidence_ids: ['EVD-TOPIC'], confidence: 'LOW', type: 'SYNTHESIS' }] }, {
      currentIssueCandidates: [{ title: '情感关系方面的咨询需求', evidence_ids: ['EVD-TOPIC'], provisional: true }],
    })
    expect(filtered.top_issues).toEqual([expect.objectContaining({ title: '情感关系方面的咨询需求', detail: '原始资料已提及该咨询主题，具体情况待客户确认。', why_it_matters: '', trigger: '', evidence_ids: ['EVD-TOPIC'], confidence: 'LOW' })])
    expect(JSON.stringify(filtered.top_issues)).not.toContain('长期回避')
    expect(JSON.stringify(filtered.top_issues)).not.toContain('关系冲突')
  })

  it('marks only current rule-generated provisional directions for safe display', () => {
    const current = createLocalCustomerUnderstanding(buildCustomerUnderstandingContext({ customer: { id: 'CUS-CURRENT-DIRECTION', need: '更多咨询情感问题', profileFields: {} }, evidenceItems: [] }))
    const legacy = applyCurrentIssuePolicy({ top_issues: [{ title: '情感关系方面的咨询需求', evidence_ids: [], confidence: 'LOW', type: 'SYNTHESIS' }] })
    expect(current.top_issues[0]).toMatchObject({ detail: '原始资料已提及该咨询主题，具体情况待客户确认。' })
    expect(legacy.top_issues).toEqual([])
  })

  it('does not turn goals, service expectations, or ordinary current states into core issues', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-NON-ISSUE', goal: '稳定作息', helpExpectation: '先找到能执行的一步', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-GOAL', semanticKind: 'GOAL', fieldKey: 'current_goal', displayText: '希望稳定作息', standardValue: '希望稳定作息' }),
      fact({ id: 'EVD-EXPECTATION', semanticKind: 'NEED', fieldKey: 'current_expectation', displayText: '希望获得一个行动建议', standardValue: '希望获得一个行动建议' }),
      fact({ id: 'EVD-STATE', semanticKind: 'CURRENT_STATE', fieldKey: 'sleep', displayText: '近期睡眠为六小时', standardValue: '近期睡眠为六小时' }),
    ] })
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('allows a confirmed current fact only when it states a concrete impact', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-IMPACT', profileFields: {} }, evidenceItems: [fact({ id: 'EVD-IMPACT', semanticKind: 'CURRENT_STATE', fieldKey: 'sleep', displayText: '连续两周睡眠不足，白天无法完成工作', standardValue: '连续两周睡眠不足，白天无法完成工作' })] })
    expect(context.current_issue_candidates.evidence.map((item) => item.evidence_ids[0])).toEqual(['EVD-IMPACT'])
    expect(createLocalCustomerUnderstanding(context).top_issues[0]).toMatchObject({ evidence_ids: ['EVD-IMPACT'], confidence: 'HIGH' })
  })

  it('ranks an explicit customer concern ahead of related current states', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-RANK', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-STATE', fieldKey: 'sleep', displayText: '近期睡眠不稳', standardValue: '近期睡眠不稳', confidence: 0.7 }),
      fact({ id: 'EVD-NEED', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '希望先处理工作压力对收入的影响', standardValue: '希望先处理工作压力对收入的影响', sourcePerspective: 'CUSTOMER_FIRST_PARTY', confidence: 0.7 }),
    ] })
    expect(context.current_issue_candidates.evidence[0].evidence_ids).toEqual(['EVD-NEED'])
    expect(createLocalCustomerUnderstanding(context).top_issues[0].text).toBe('希望先处理工作压力对收入的影响')
  })

  it('does not treat a resolved historical event as a current issue', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-HISTORY', profileFields: {} }, evidenceItems: [fact({ id: 'EVD-OLD', semanticKind: 'EVENT', fieldKey: 'past_issue', displayText: '2024 年的失业经历已解决', standardValue: '2024 年的失业经历已解决', occurredAt: '2024-03-01' })] })
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('moves conflicting current facts out of issue candidates instead of choosing one', () => {
    const current = fact({ id: 'EVD-CURRENT', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '仍受职业选择困扰', standardValue: '仍受职业选择困扰' })
    const historical = fact({ id: 'EVD-HISTORY', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '职业选择已经明确', standardValue: '职业选择已经明确' })
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-CONFLICT', profileFields: {} }, evidenceItems: [current, historical], conflicts: [{ status: 'OPEN', fieldKey: 'current_core_issue', currentEvidenceId: 'EVD-CURRENT', newEvidenceId: 'EVD-HISTORY' }] })
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('keeps unconfirmed AI hypotheses out of current core issues', () => {
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-HYPOTHESIS', profileFields: {} }, evidenceItems: [fact({ id: 'EVD-HYPOTHESIS', evidenceType: 'HYPOTHESIS', reviewStatus: 'PENDING_REVIEW', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: 'AI 推测存在关系焦虑', standardValue: 'AI 推测存在关系焦虑' })] })
    expect(context.current_issue_candidates.evidence).toEqual([])
    expect(createLocalCustomerUnderstanding(context).top_issues).toEqual([])
  })

  it('deduplicates repeated or highly similar issue output', () => {
    const filtered = applyCurrentIssuePolicy({ top_issues: [
      { title: '项目拖延影响收入', text: '项目拖延影响收入', evidence_ids: ['EVD-1'], confidence: 'HIGH', type: 'FACT_BASED' },
      { title: '项目反复拖延，收入受影响', text: '项目反复拖延，收入受影响', evidence_ids: ['EVD-1'], confidence: 'HIGH', type: 'FACT_BASED' },
      { title: '伴侣沟通减少', text: '伴侣沟通减少', evidence_ids: ['EVD-1'], confidence: 'MEDIUM', type: 'FACT_BASED' },
    ] }, { currentIssueEvidenceIds: ['EVD-1'] })
    expect(filtered.top_issues.map((item) => item.title)).toEqual(['项目拖延影响收入', '伴侣沟通减少'])
  })

  it('removes low-confidence and unverified references from both new and legacy issue output', () => {
    const filtered = applyCurrentIssuePolicy({ top_issues: [
      { title: '低可信度议题', text: '低可信度议题', evidence_ids: ['EVD-CURRENT'], confidence: 'LOW', type: 'SYNTHESIS' },
      { title: '混合引用的当前困扰', text: '混合引用的当前困扰', evidence_ids: ['EVD-CURRENT', 'EVD-HISTORY', 'EVD-CONFLICT'], confidence: 'HIGH', type: 'FACT_BASED' },
      { title: '仅历史资料的强结论', text: '仅历史资料的强结论', evidence_ids: ['EVD-HISTORY'], confidence: 'HIGH', type: 'FACT_BASED' },
    ] }, { currentIssueEvidenceIds: ['EVD-CURRENT'] })
    expect(filtered.top_issues).toEqual([expect.objectContaining({ title: '混合引用的当前困扰', evidence_ids: ['EVD-CURRENT'] })])
  })

  it('changes the issue context and fingerprint when new current information arrives', () => {
    const before = buildCustomerUnderstandingContext({ customer: { id: 'CUS-UPDATE', profileFields: {} }, evidenceItems: [fact({ id: 'EVD-BEFORE', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '希望稳定作息', standardValue: '希望稳定作息' })] })
    const afterEvidence = fact({ id: 'EVD-AFTER', customerId: 'CUS-UPDATE', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '近期合同中断，优先处理收入安排', standardValue: '近期合同中断，优先处理收入安排', sourcePerspective: 'CUSTOMER_FIRST_PARTY', confidence: 0.99 })
    const after = buildCustomerUnderstandingContext({ customer: { id: 'CUS-UPDATE', profileFields: {} }, evidenceItems: [fact({ id: 'EVD-BEFORE', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '希望稳定作息', standardValue: '希望稳定作息' }), afterEvidence] })
    expect(after.input_fingerprint).not.toBe(before.input_fingerprint)
    expect(createLocalCustomerUnderstanding(after).top_issues[0].text).toBe('近期合同中断，优先处理收入安排')
  })

  it('keeps an important current concern in the prompt context with many Evidence records', () => {
    const background = Array.from({ length: 30 }, (_, index) => fact({ id: `EVD-BULK-${index}`, semanticKind: 'CURRENT_STATE', fieldKey: `state_${index}`, displayText: `一般当前状态 ${index}`, standardValue: `一般当前状态 ${index}`, confidence: 0.1, occurredAt: `2026-01-${String((index % 28) + 1).padStart(2, '0')}` }))
    const important = fact({ id: 'EVD-IMPORTANT', semanticKind: 'NEED', fieldKey: 'current_core_issue', displayText: '合同刚中断，收入安排需要尽快确认', standardValue: '合同刚中断，收入安排需要尽快确认', sourcePerspective: 'CUSTOMER_FIRST_PARTY', confidence: 0.99 })
    const context = buildCustomerUnderstandingContext({ customer: { id: 'CUS-BULK', profileFields: {} }, evidenceItems: [...background, important] })
    expect(context.current_issue_candidates.evidence.map((item) => item.evidence_ids[0])).toContain('EVD-IMPORTANT')
    expect(context.evidence_refs.map((item) => item.evidence_id)).toContain('EVD-IMPORTANT')
  })

  it('normalizes legacy understanding data without requiring new issue fields', () => {
    const legacy = normalizeCustomerUnderstanding({ top_issues: [{ text: '工作压力增大', evidence_ids: ['EVD-1'], confidence: 'MEDIUM', type: 'SYNTHESIS' }], knowledge_gaps: [{ text: '近期现实影响' }] }, { evidenceIds: ['EVD-1'] })
    expect(legacy.top_issues[0].text).toBe('工作压力增大')
    expect(legacy.knowledge_gaps[0].text).toBe('近期现实影响')
  })

  it('keeps legacy high-confidence grounded issues but leaves legacy low-confidence issues empty', () => {
    const legacy = normalizeCustomerUnderstanding({ top_issues: [
      { text: '已确认的当前困扰', evidence_ids: ['EVD-1'], confidence: 'MEDIUM', type: 'FACT_BASED' },
      { text: '待确认的旧议题', evidence_ids: ['EVD-1'], confidence: 'LOW', type: 'SYNTHESIS' },
    ], knowledge_gaps: [{ text: '近期现实影响' }] }, { evidenceIds: ['EVD-1'] })
    const filtered = applyCurrentIssuePolicy(legacy, { currentIssueEvidenceIds: ['EVD-1'] })
    expect(filtered.top_issues).toEqual([expect.objectContaining({ text: '已确认的当前困扰', confidence: 'MEDIUM' })])
  })
})


describe('Stage 6A evidence-grounded confidence boundary', () => {
  it('demotes unsupported strong insights without throwing away recorded narrative or changing the input', () => {
    const original = {
      one_line_understanding: { text: '可能需要重新认识自己的选择', confidence: 'HIGH', type: 'FACT_BASED', evidence_ids: [] },
      current_life_phase: { text: '处于转型期', confidence: 'MEDIUM', type: 'SELF_MEANING_BASED', evidence_ids: [] },
      current_needs: [{ text: '希望理清方向', confidence: 'HIGH', type: 'FACT_BASED', evidence_ids: [] }],
      core_blocks: [{ text: '暂待核实的模式', confidence: 'HIGH', type: 'SYNTHESIS', evidence_ids: [] }],
      resources_and_strengths: [], key_tensions: [],
      next_conversation: [{ suggested_entry: '这周想先谈什么？', confidence: 'HIGH', type: 'FACT_BASED', evidence_ids: [] }],
      service_cautions: [{ text: '先确认再解释', confidence: 'MEDIUM', type: 'SYNTHESIS', evidence_ids: [] }],
      working_hypotheses: [],
      meta: { overall_confidence: 'HIGH', evidence_count: 0 },
    }
    const adjusted = applyUnderstandingGroundingPolicy(original, { confirmedEvidenceIds: [] })
    expect(adjusted.one_line_understanding).toMatchObject({ text: original.one_line_understanding.text, confidence: 'LOW', type: 'SYNTHESIS' })
    expect(adjusted.current_life_phase).toMatchObject({ confidence: 'LOW', type: 'SYNTHESIS' })
    expect(adjusted.current_needs[0]).toMatchObject({ confidence: 'LOW', type: 'SYNTHESIS' })
    expect(adjusted.core_blocks[0].confidence).toBe('LOW')
    expect(adjusted.next_conversation[0]).toMatchObject({ suggested_entry: '这周想先谈什么？', confidence: 'LOW', type: 'SYNTHESIS' })
    expect(adjusted.service_cautions[0].confidence).toBe('LOW')
    expect(adjusted.meta.overall_confidence).toBe('LOW')
    expect(original.one_line_understanding.confidence).toBe('HIGH')
    expect(original.meta.overall_confidence).toBe('HIGH')
  })

  it('preserves HIGH/MEDIUM evidence-based insights and a justified overall confidence', () => {
    const original = {
      one_line_understanding: { text: '客户明确表达近期项目压力', confidence: 'HIGH', type: 'FACT_BASED', evidence_ids: ['EVD-CONFIRMED'] },
      current_life_phase: null,
      top_issues: [{ text: '项目交付反复拖延，影响收入', confidence: 'HIGH', type: 'FACT_BASED', evidence_ids: ['EVD-CONFIRMED'] }],
      current_needs: [{ text: '希望重新排期', confidence: 'MEDIUM', type: 'SELF_MEANING_BASED', evidence_ids: ['EVD-CONFIRMED'] }],
      next_conversation: [],
      service_cautions: [],
      working_hypotheses: [],
      meta: { overall_confidence: 'HIGH', evidence_count: 1 },
    }
    const adjusted = applyUnderstandingGroundingPolicy(original, { confirmedEvidenceIds: ['EVD-CONFIRMED'] })
    expect(adjusted.one_line_understanding.confidence).toBe('HIGH')
    expect(adjusted.one_line_understanding.type).toBe('FACT_BASED')
    expect(adjusted.current_needs[0]).toMatchObject({ confidence: 'MEDIUM', type: 'SELF_MEANING_BASED' })
    expect(adjusted.top_issues).toEqual(original.top_issues)
    expect(adjusted.meta.overall_confidence).toBe('HIGH')
  })

  it('does not let a hypothesis citation justify a verified claim or become a diagnosis', () => {
    const original = {
      one_line_understanding: { text: '客户可能担心被拒绝', confidence: 'HIGH', type: 'FACT_BASED', evidence_ids: ['EVD-HYPOTHESIS'] },
      top_issues: [],
      working_hypotheses: [{ text: '可能回避表达', evidence_ids: ['EVD-HYPOTHESIS'], confidence: 'HIGH', type: 'FACT_BASED' }],
      meta: { overall_confidence: 'HIGH' },
    }
    const adjusted = applyUnderstandingGroundingPolicy(original, { confirmedEvidenceIds: [] })
    expect(adjusted.one_line_understanding).toMatchObject({ confidence: 'LOW', type: 'SYNTHESIS' })
    expect(adjusted.working_hypotheses[0]).toMatchObject({ confidence: 'LOW', type: 'WORKING_HYPOTHESIS' })
    expect(adjusted.meta.overall_confidence).toBe('LOW')
  })

  it('keeps a provisional consultation direction separate from unsupported claims', () => {
    const provisional = { title: '情感关系方面的咨询需求', confidence: 'LOW', evidence_ids: [], type: 'SYNTHESIS' }
    const original = { top_issues: [provisional], next_conversation: [{ suggested_entry: '你想先聊情感关系中的哪件事？', confidence: 'LOW', evidence_ids: [] }] }
    const adjusted = applyUnderstandingGroundingPolicy(original)
    expect(adjusted.top_issues).toEqual([provisional])
    expect(adjusted.next_conversation[0].suggested_entry).toContain('哪件事')
    expect(adjusted.meta.overall_confidence).toBe('LOW')
  })

  it('marks confirmed versus unreviewed evidence in context without changing legacy fingerprint', () => {
    const data = { customer: { id: 'CUS-STAGE6-A', profileFields: {} }, evidenceItems: [
      fact({ id: 'EVD-C', customerId: 'CUS-STAGE6-A', reviewStatus: 'CONFIRMED' }),
      fact({ id: 'EVD-P', customerId: 'CUS-STAGE6-A', reviewStatus: 'PENDING_REVIEW' }),
      fact({ id: 'EVD-H', customerId: 'CUS-STAGE6-A', evidenceType: 'HYPOTHESIS', reviewStatus: 'CONFIRMED' }),
    ] }
    const before = understandingInputFingerprint(data)
    const context = buildCustomerUnderstandingContext(data)
    expect(context.evidence_refs.find((item) => item.evidence_id === 'EVD-C').review_status).toBe('CONFIRMED')
    expect(context.evidence_refs.find((item) => item.evidence_id === 'EVD-P').review_status).toBe('PENDING_REVIEW')
    expect(context.evidence_refs.find((item) => item.evidence_id === 'EVD-H').review_status).toBe('CONFIRMED')
    expect(understandingInputFingerprint(data)).toBe(before)
  })
})

describe('stage 2 consultation topic bridge', () => {
  it('makes reusable signals available without changing the v4 AI freshness key', () => {
    const person = { id: 'CUS-TOPIC-BRIDGE', profileVersion: 2, notes: '更多咨询情感问题', profileFields: {} }
    const beforeFingerprint = understandingInputFingerprint({ customer: person, evidenceItems: [] })
    const context = buildCustomerUnderstandingContext({ customer: person, evidenceItems: [] })
    expect(context.consultation_topics).toMatchObject({
      customer_id: 'CUS-TOPIC-BRIDGE',
      status: 'HAS_SIGNALS',
      topics: [expect.objectContaining({ title: '亲密关系方面的咨询方向', kind: 'PROVISIONAL_DIRECTION' })],
    })
    expect(context.input_fingerprint).toBe(beforeFingerprint)
    expect(context.consultation_input_snapshot.input_fingerprint).toBe(context.consultation_topics.source_fingerprint)
  })
})
describe('独立的一句话理解 V1', () => {
  it('normalizes only known evidence references and keeps the dedicated prompt version', () => {
    const result = normalizeCustomerOneLineUnderstanding({
      text: '一位在杭州生活的自由职业者，正在探索职业方向。',
      evidence_ids: ['E1', 'UNKNOWN'],
      confidence: 'MEDIUM',
      type: 'FACT_BASED',
    }, { evidenceIds: ['E1'] })
    expect(CUSTOMER_ONE_LINE_UNDERSTANDING_PROMPT_VERSION).toBe('one-line-understanding-v1.0')
    expect(result).toMatchObject({ text: expect.stringContaining('自由职业者'), evidence_ids: ['E1'], confidence: 'MEDIUM', type: 'FACT_BASED' })
  })

  it('rejects diagnosis, direct identifiers, unknown references, and unsupported confidence', () => {
    const valid = { text: '客户正在探索职业方向，并希望改善沟通。', evidence_ids: ['E1'], confidence: 'MEDIUM', type: 'FACT_BASED' }
    expect(qualityCheckCustomerOneLineUnderstanding(valid, { evidenceIds: ['E1'] }).ok).toBe(true)
    expect(qualityCheckCustomerOneLineUnderstanding({ ...valid, text: '客户患有抑郁症。' }, { evidenceIds: ['E1'] }).errors).toContain('UNSUPPORTED_DIAGNOSIS')
    expect(qualityCheckCustomerOneLineUnderstanding({ ...valid, text: '客户手机号13800138000，正在探索职业方向。' }, { evidenceIds: ['E1'] }).errors).toContain('DIRECT_IDENTIFIER')
    expect(qualityCheckCustomerOneLineUnderstanding({ ...valid, evidence_ids: ['UNKNOWN'] }, { evidenceIds: ['E1'] }).errors).toContain('UNKNOWN_EVIDENCE_REF')
    expect(qualityCheckCustomerOneLineUnderstanding({ ...valid, evidence_ids: [], confidence: 'HIGH' }, { evidenceIds: [] }).errors).toContain('UNGROUNDED_CONFIDENCE')
  })

  it('stratifies evidence_refs credibility_tier and marks recorded_context_meta as unverified raw record', () => {
    const context = buildCustomerUnderstandingContext({
      customer: { id: 'CUS-CRED', need: '想梳理职业方向', notes: '待核实原始备注', profileFields: {} },
      evidenceItems: [
        { id: 'EVD-FACT', sourceId: 'SRC-1', evidenceType: 'FACT', semanticKind: 'CURRENT_STATE', reviewStatus: 'CONFIRMED', displayText: '目前在互联网公司工作' },
        { id: 'EVD-PEND', sourceId: 'SRC-1', evidenceType: 'OBSERVATION', semanticKind: 'CURRENT_STATE', reviewStatus: 'PENDING_REVIEW', displayText: '待确认观察记录' },
        { id: 'EVD-HYP', sourceId: 'SRC-1', evidenceType: 'HYPOTHESIS', semanticKind: 'NEED', reviewStatus: 'CONFIRMED', displayText: 'AI 假设线索' },
      ],
      sourceRecords: [{ id: 'SRC-1', customerId: 'CUS-CRED', title: '初次记录' }],
      assessmentSummaries: [{ assessment_id: 'star', assessment_name: '职业六芒星', assessment_evidence_ref: 'ASM-STAR-1', headline: '创造性', content_hash: 'h1' }],
    })
    const tierById = Object.fromEntries(context.evidence_refs.map((item) => [item.evidence_id, item.credibility_tier]))
    expect(tierById['EVD-FACT']).toBe('CONFIRMED_FACT')
    expect(tierById['EVD-PEND']).toBe('UNCONFIRMED_PENDING')
    expect(tierById['EVD-HYP']).toBe('AI_HYPOTHESIS')
    expect(tierById['ASM-STAR-1']).toBe('ASSESSMENT_SELF_REPORT')
    expect(context.recorded_context_meta).toMatchObject({
      credibility_tier: 'UNVERIFIED_RAW_RECORD',
      requires_verification: true,
    })
    expect(context.recorded_context_meta.fields_present).toEqual(expect.arrayContaining(['notes', 'current_need']))
  })

  it('enforces S2 consultation V2 gates: blocks personality labels, unknown refs, and ungrounded CONFIRMED V2 claims', () => {
    const labeled = normalizeCustomerUnderstanding({
      interaction_patterns: [{ summary: '客户属于典型的回避型依恋与讨好型人格', basis_type: 'AI_HYPOTHESIS', confirmation_status: 'NEEDS_VERIFICATION', evidence_ids: ['EVD-1'] }],
      knowledge_gaps: [{ question: '待核实近期关系变化' }],
    }, { evidenceIds: ['EVD-1'] })
    expect(qualityCheckCustomerUnderstanding(labeled, { evidenceIds: ['EVD-1'] }).errors).toContain('UNSUPPORTED_DIAGNOSIS')

    const ungroundedConfirmed = {
      one_line_understanding: { text: '测试', evidence_ids: [], confidence: 'LOW', type: 'SYNTHESIS' },
      top_issues: [],
      current_life_phase: null,
      current_needs: [],
      current_emotion_state: [{ summary: '近期非常焦虑', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: [] }],
      core_blocks: [],
      resources_and_strengths: [],
      key_tensions: [],
      knowledge_gaps: [{ question: '待核实近期情绪' }],
      next_conversation: [],
      service_cautions: [],
      working_hypotheses: [],
      meta: { overall_confidence: 'LOW', evidence_count: 0 },
    }
    expect(qualityCheckCustomerUnderstanding(ungroundedConfirmed, { evidenceIds: [] }).errors).toContain('UNGROUNDED_V2_INSIGHT')

    const validV2 = normalizeCustomerUnderstanding({
      current_emotion_state: [{ summary: '近期感到紧绷但仍希望保持表面平静', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: ['EVD-1'], as_of: '2026-12-18' }],
      interaction_patterns: [{ summary: '遇到冲突时倾向先独自消化，较少主动求助', basis_type: 'AI_HYPOTHESIS', confirmation_status: 'NEEDS_VERIFICATION', evidence_ids: ['EVD-1'], verification_question: '面对压力时您通常更习惯先自己处理吗？' }],
      current_needs: [{ need: '希望获得被尊重且不催促的沟通空间', level: 'INFERRED', basis_type: 'AI_HYPOTHESIS', confirmation_status: 'NEEDS_VERIFICATION', verification_question: '这次交流您更希望先倾听梳理还是先讨论行动？', evidence_ids: ['EVD-1'], confidence: 'LOW', type: 'WORKING_HYPOTHESIS' }],
      knowledge_gaps: [{ question: '待了解目前家庭支持系统的具体情况' }],
    }, { evidenceIds: ['EVD-1'] })
    expect(qualityCheckCustomerUnderstanding(validV2, { evidenceIds: ['EVD-1'] }).ok).toBe(true)
  })
})


