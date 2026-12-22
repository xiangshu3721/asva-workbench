import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config.mjs', () => ({ config: { appEnv: 'test', deepseek: { apiKey: 'synthetic-test-key', model: 'legacy-model', evidenceModel: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' } } }))

const { classifyDeepSeekResponse, createCustomerUnderstanding, createCustomerOneLineUnderstanding, createCustomerSalesUnderstanding, createEvidenceCandidates, CUSTOMER_UNDERSTANDING_MAX_TOKENS, CUSTOMER_UNDERSTANDING_THINKING, CUSTOMER_ONE_LINE_UNDERSTANDING_TIMEOUT_MS, CUSTOMER_ONE_LINE_UNDERSTANDING_MAX_TOKENS, EVIDENCE_EXTRACT_TIMEOUT_MS, EVIDENCE_EXTRACT_MAX_ATTEMPTS, EVIDENCE_EXTRACT_MAX_TOKENS } = await import('./deepseek.mjs')

describe('DeepSeek processing diagnostics', () => {
  it('keeps Evidence extraction within the CloudBase request budget', () => {
    expect(EVIDENCE_EXTRACT_TIMEOUT_MS).toBe(25_000)
    expect(EVIDENCE_EXTRACT_MAX_ATTEMPTS).toBe(1)
    expect(EVIDENCE_EXTRACT_TIMEOUT_MS * EVIDENCE_EXTRACT_MAX_ATTEMPTS).toBeLessThan(60_000)
  })

  it('classifies timeout and provider throttling separately', () => {
    expect(classifyDeepSeekResponse({ aborted: true })).toBe('DEEPSEEK_TIMEOUT')
    expect(classifyDeepSeekResponse({ status: 429 })).toBe('DEEPSEEK_RATE_LIMIT')
    expect(classifyDeepSeekResponse({ status: 503 })).toBe('DEEPSEEK_UNAVAILABLE')
    expect(classifyDeepSeekResponse({ status: 430, providerError: { type: 'SERVER', message: 'Service is too busy' } })).toBe('DEEPSEEK_UPSTREAM_OVERLOADED')
    expect(classifyDeepSeekResponse({ status: 400, providerError: { code: 'service_unavailable_error' } })).toBe('DEEPSEEK_UPSTREAM_OVERLOADED')
  })

  it('preserves only non-sensitive provider diagnostics for an overloaded upstream', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ request_id: 'req-synthetic-430', error: { type: 'SERVER', code: 'service_unavailable_error', message: 'Service is too busy' } }), { status: 430, headers: { 'content-type': 'application/json', 'retry-after': '7' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createEvidenceCandidates({ text: '合成资料。', sourceRole: 'STAFF_REPORTED', sourcePerspective: 'STAFF_REPORTED' })).rejects.toMatchObject({
      code: 'DEEPSEEK_UPSTREAM_OVERLOADED',
      httpStatus: 430,
      providerType: 'SERVER',
      providerCode: 'service_unavailable_error',
      providerRequestId: 'req-synthetic-430',
      retryAfter: '7',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('classifies successful HTTP responses with invalid content', () => {
    expect(classifyDeepSeekResponse({ invalidJson: true })).toBe('DEEPSEEK_INVALID_RESPONSE')
    expect(classifyDeepSeekResponse({ emptyContent: true })).toBe('DEEPSEEK_INVALID_RESPONSE')
  })

  it('classifies an AbortError while reading the response body as a timeout', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => { throw Object.assign(new Error('body read aborted'), { name: 'AbortError' }) },
    }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createCustomerUnderstanding({ context: { current_snapshot: {}, evidence_refs: [] } })).rejects.toMatchObject({ code: 'DEEPSEEK_TIMEOUT', status: 504 })
  })

  it('classifies a non-JSON response-body read failure separately from invalid JSON', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => { throw Object.assign(new Error('socket closed'), { name: 'TypeError' }) },
    }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createCustomerUnderstanding({ context: { current_snapshot: {}, evidence_refs: [] } })).rejects.toMatchObject({ code: 'DEEPSEEK_RESPONSE_READ_FAILED', status: 502 })
  })

  it('sets explicit structured-understanding thinking and output-token controls', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ knowledge_gaps: [{ question: '待确认事项' }] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await createCustomerUnderstanding({ context: { current_snapshot: {}, evidence_refs: [] } })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.thinking).toEqual(CUSTOMER_UNDERSTANDING_THINKING)
    expect(body.max_tokens).toBe(CUSTOMER_UNDERSTANDING_MAX_TOKENS)
    expect(body.response_format).toEqual({ type: 'json_object' })
  })

  it('keeps one-line understanding as a small independent model call with no assessment payload', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ text: '一位在杭州生活的自由职业者，正在探索职业方向，并希望改善伴侣沟通。', evidence_ids: ['E1'], confidence: 'MEDIUM', type: 'FACT_BASED' }) } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createCustomerOneLineUnderstanding({
      context: {
        current_snapshot: { age: 38, city: '杭州', occupation: '自由职业' },
        recorded_context: { current_need: '探索职业方向' },
        current_issue_candidates: { evidence: [{ text: '希望改善伴侣沟通', evidence_ids: ['EVD-1'] }], provisional: [] },
        top_life_events: [],
        evidence_refs: [{ evidence_id: 'EVD-1', display_text: '客户明确表示希望改善伴侣沟通', excerpt: '希望改善伴侣沟通', evidence_type: 'FACT', review_status: 'CONFIRMED' }],
        assessment_summaries: [{ private_assessment_payload: 'MUST_NOT_BE_SENT' }],
        consultation_input_snapshot: { raw_note: 'RAW_CONSULTATION_SNAPSHOT_MUST_NOT_BE_SENT' },
      },
      redactValues: ['13800138000'],
    })
    expect(result).toMatchObject({ text: expect.stringContaining('自由职业者'), evidence_ids: ['EVD-1'], confidence: 'MEDIUM', type: 'FACT_BASED' })
    expect(CUSTOMER_ONE_LINE_UNDERSTANDING_TIMEOUT_MS).toBe(12_000)
    expect(CUSTOMER_ONE_LINE_UNDERSTANDING_MAX_TOKENS).toBe(512)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.max_tokens).toBe(512)
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.response_format).toEqual({ type: 'json_object' })
    const promptInput = JSON.parse(body.messages.find((message) => message.role === 'user').content)
    const serialized = JSON.stringify(promptInput)
    expect(promptInput.evidence_refs).toEqual([expect.objectContaining({ evidence_ref: 'E1' })])
    expect(serialized).not.toContain('MUST_NOT_BE_SENT')
    expect(serialized).not.toContain('RAW_CONSULTATION_SNAPSHOT_MUST_NOT_BE_SENT')
  })

  it('sends existing service catalog and bounded matching guidance to sales analysis', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await createCustomerSalesUnderstanding({ context: { available_services: [{ name: '合成课程', description: '合成课程说明' }], evidence_refs: [] } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    const input = JSON.parse(body.messages.find((message) => message.role === 'user').content)
    expect(input.available_services).toEqual([{ name: '合成课程', description: '合成课程说明' }])
    expect(body.messages.filter((message) => message.role === 'system').map((message) => message.content).join(' ')).toContain('目录未说明的适用人群、效果和承诺不得补写')
  })

  it('fails closed on empty and truncated structured-understanding output', async () => {
    const emptyFetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '   ' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', emptyFetch)
    await expect(createCustomerUnderstanding({ context: { current_snapshot: {}, evidence_refs: [] } })).rejects.toMatchObject({ code: 'DEEPSEEK_INVALID_RESPONSE' })

    const truncatedFetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"knowledge_gaps":[' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', truncatedFetch)
    await expect(createCustomerUnderstanding({ context: { current_snapshot: {}, evidence_refs: [] } })).rejects.toMatchObject({ code: 'DEEPSEEK_OUTPUT_TRUNCATED' })
  })

  it('uses an evidence-only JSON contract without changing the general model settings', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: [{ field_key: 'age', value: 29, source_excerpt: '29岁' }] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createEvidenceCandidates({ text: '合成客户29岁。', sourceRole: 'STAFF_REPORTED', sourcePerspective: 'STAFF_REPORTED' })).resolves.toHaveLength(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.model).toBe('deepseek-flash')
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.max_tokens).toBe(EVIDENCE_EXTRACT_MAX_TOKENS)
    expect(body.stream).toBe(false)
    const promptInput = JSON.parse(body.messages.find((message) => message.role === 'user').content)
    expect(promptInput.writable_customer_fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'sleep', meaning: '睡眠情况' }),
      expect.objectContaining({ key: 'relationship_conflicts', meaning: '关系冲突' }),
      expect.objectContaining({ key: 'career_goal', meaning: '职业目标' }),
    ]))
    expect(promptInput.writable_customer_fields.find((item) => item.key === 'city').boundary).toContain('工作地点不得填入')
    expect(promptInput.writable_customer_fields.find((item) => item.key === 'current_core_issue').boundary).toContain('不是客户想达到的结果')
    expect(promptInput.writable_customer_fields.find((item) => item.key === 'current_goal').boundary).toContain('不是当前困扰')
    expect(promptInput.writable_customer_fields.find((item) => item.key === 'current_expectation').boundary).toContain('从导师或服务中获得')
    expect(promptInput.writable_customer_fields.find((item) => item.key === 'support_system').boundary).toContain('不要重复同一条原文')
    expect(body.messages.find((message) => message.role === 'system').content).toContain('工作地点没有独立物理字段时field_key留空')
  })

  it('does not send the full consultation snapshot or raw service text to CustomerUnderstanding', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ knowledge_gaps: [{ question: '待确认事项' }] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await createCustomerUnderstanding({
      context: {
        current_snapshot: { occupation: '设计师' },
        current_issue_candidates: { evidence: [], provisional: [] },
        evidence_refs: [{ evidence_id: 'EVD-1', display_text: '必要摘要', excerpt: '必要摘录', occurred_at: null, evidence_type: 'FACT', source_perspective: 'CUSTOMER_FIRST_PARTY' }],
        consultation_input_snapshot: { current: { notes: { text: 'RAW_SNAPSHOT_NOTE_13800138000' } }, all_evidence: [{ source_excerpt: 'RAW_EVIDENCE_EXCERPT' }] },
        communication_records: [{ source_text: 'RAW_SERVICE_RECORD' }],
        consultation_topics: { topics: [{ excerpt: 'RAW_TOPIC_SOURCE_RECORD_12345678901' }] },
        context_density: { classification: 'SPARSE' },
      },
      redactValues: ['13800138000'],
    })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    const promptInput = JSON.parse(body.messages.find((message) => message.role === 'user').content)
    const serialized = JSON.stringify(promptInput)
    expect(promptInput.current_snapshot).toEqual({ occupation: '设计师' })
    expect(promptInput.evidence_refs).toEqual([expect.objectContaining({ evidence_ref: 'E1', display_text: '必要摘要', excerpt: '必要摘录' })])
    expect(serialized).not.toContain('consultation_input_snapshot')
    expect(serialized).not.toContain('RAW_SNAPSHOT_NOTE_13800138000')
    expect(serialized).not.toContain('RAW_EVIDENCE_EXCERPT')
    expect(serialized).not.toContain('RAW_SERVICE_RECORD')
    expect(serialized).not.toContain('consultation_topics')
    expect(serialized).not.toContain('RAW_TOPIC_SOURCE_RECORD_12345678901')
    expect(serialized).not.toContain('13800138000')
  })

  it('clears a model-misclassified work location before evidence normalization', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: [
      { evidence_type: 'FACT', semantic_kind: 'PROFILE_FIELD', field_key: 'city', value: '杭州', display_text: '所在城市：杭州', source_excerpt: '在杭州工作', confidence: .9 },
      { evidence_type: 'HYPOTHESIS', semantic_kind: 'GOAL', field_key: 'career_goal', value: '心理咨询', display_text: '考虑转向心理咨询', source_excerpt: '考虑转向心理咨询相关方向', confidence: .6 },
    ] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createEvidenceCandidates({ text: '我在杭州工作，考虑转向心理咨询相关方向。', sourceRole: 'STAFF_REPORTED', sourcePerspective: 'STAFF_REPORTED' })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ field_key: '', semantic_kind: 'EVENT', source_excerpt: '在杭州工作' }),
      expect.objectContaining({ field_key: 'career_goal', evidence_type: 'HYPOTHESIS' }),
    ]))
  })

  it('removes an exact family-support duplicate from the broader support field', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: [
      { evidence_type: 'FACT', semantic_kind: 'RELATIONSHIP', field_key: 'support_system', value: '父母支持我', display_text: '支持系统：父母支持我', source_excerpt: '父母支持我', confidence: .8 },
      { evidence_type: 'FACT', semantic_kind: 'RELATIONSHIP', field_key: 'family_support_level', value: '父母支持我', display_text: '家庭支持：父母支持我', source_excerpt: '父母支持我', confidence: .8 },
    ] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createEvidenceCandidates({ text: '父母支持我。', sourceRole: 'STAFF_REPORTED', sourcePerspective: 'STAFF_REPORTED' })).resolves.toEqual([
      expect.objectContaining({ field_key: 'family_support_level' }),
    ])
  })

  it('fails closed on truncated evidence output without burning extra DeepSeek attempts', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"items":[' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createEvidenceCandidates({ text: '合成资料。', sourceRole: 'STAFF_REPORTED', sourcePerspective: 'STAFF_REPORTED' })).rejects.toMatchObject({ code: 'DEEPSEEK_OUTPUT_TRUNCATED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('honors the one-attempt and output-token limits used by on-demand processing', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'synthetic unavailable' } }), { status: 503, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createEvidenceCandidates({ text: '合成资料。', sourceRole: 'STAFF_REPORTED', sourcePerspective: 'STAFF_REPORTED', operation: 'on-demand.source.process', maxAttempts: 1, maxTokens: 512, timeoutMs: 1000 })).rejects.toMatchObject({ code: 'DEEPSEEK_UNAVAILABLE' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).max_tokens).toBe(512)
  })

  it('rejects an oversized final on-demand prompt before any provider request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(createEvidenceCandidates({
      text: '合成资料。',
      sourceRole: 'STAFF_REPORTED',
      sourcePerspective: 'STAFF_REPORTED',
      current: { notes: '甲'.repeat(8_000) },
      operation: 'on-demand.source.process',
      maxPromptChars: 4_000,
    })).rejects.toMatchObject({ code: 'ON_DEMAND_AI_PROMPT_TOO_LARGE', status: 413 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends S2 consultation V2 instructions and credibility_tier, restores evidence_ids, and strips ungrounded SPARSE V2 items', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({
            current_emotion_state: [
              { summary: '近期因失眠感到疲惫紧绷', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: ['E1'], as_of: '2026-12-18' },
              { summary: '无依据的情绪猜测', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: [] },
            ],
            interaction_patterns: [
              { summary: '倾向先独自扛压力再沟通', basis_type: 'AI_HYPOTHESIS', confirmation_status: 'NEEDS_VERIFICATION', evidence_ids: ['E1'], verification_question: '面对压力时您更习惯先自己消化吗？' },
            ],
            knowledge_gaps: [{ question: '待确认目前家庭支持情况' }],
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await createCustomerUnderstanding({
      context: {
        current_snapshot: {},
        context_density: { classification: 'SPARSE' },
        evidence_refs: [{ evidence_id: 'EVD-1', display_text: '连续两周失眠', excerpt: '连续两周失眠很累', occurred_at: '2026-12-18', evidence_type: 'SELF_MEANING', review_status: 'CONFIRMED', credibility_tier: 'CONFIRMED_SELF_MEANING' }],
      },
    })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    const systemText = body.messages.filter((m) => m.role === 'system').map((m) => m.content).join(' ')
    const userPayload = JSON.parse(body.messages.find((m) => m.role === 'user').content)
    expect(systemText).toContain('current_emotion_state')
    expect(systemText).toContain('interaction_patterns')
    expect(userPayload.evidence_refs[0].credibility_tier).toBe('CONFIRMED_SELF_MEANING')
    expect(result.current_emotion_state).toHaveLength(2)
    expect(result.current_emotion_state[0].evidence_ids).toEqual(['EVD-1'])
    expect(result.current_emotion_state[1].basis_type).toBe('AI_HYPOTHESIS')
    expect(result.current_emotion_state[1].confirmation_status).toBe('NEEDS_VERIFICATION')
    expect(result.interaction_patterns[0].evidence_ids).toEqual(['EVD-1'])
  })

  it('sends S3 sales V2 schema with D5 catalog guidance, restores V2 evidence_ids, and clears conversion_path under safety pause', async () => {
    const mockPayload = {
      strategy: 'EXPERIENCE_NURTURE',
      sales_timing: 'NURTURE',
      summary: '先对齐节奏与时间约束。',
      decision_factors: [{ summary: '每周可投入不超过2小时', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', evidence_ids: ['E1'] }],
      objections: [{ summary: '担心工作忙难以坚持', kind: 'CONCERN', basis_type: 'CUSTOMER_EXPLICIT', confirmation_status: 'CONFIRMED', stop_condition: '近期无精力则暂缓', evidence_ids: ['E1'] }],
      communication_guidance: { prefer_framing: ['先确认时间安排再决定'], avoid_framing: ['避免催促报名'], evidence_ids: ['E1'] },
      conversion_path: [{ step: '轻体验对齐', entry_condition: '客户主动询问', next_action: '发送体验说明', pause_condition: '时间不合适则暂缓', evidence_ids: ['E1'] }],
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(mockPayload) } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const normalResult = await createCustomerSalesUnderstanding({
      context: {
        customer_snapshot: { context_density: { classification: 'MEDIUM' } },
        available_services: [{ name: '合成课程', description: '合成课程说明' }],
        evidence_refs: [{ evidence_id: 'EVD-1', display_text: '每周最多2小时', excerpt: '每周最多腾出2小时', evidence_type: 'FACT' }],
      },
    })
    const systemText = JSON.parse(fetchMock.mock.calls[0][1].body).messages.filter((m) => m.role === 'system').map((m) => m.content).join(' ')
    expect(systemText).toContain('decision_factors')
    expect(systemText).toContain('conversion_path')
    expect(systemText).toContain('目录未说明的适用人群、效果和承诺不得补写')
    expect(normalResult.decision_factors[0].evidence_ids).toEqual(['EVD-1'])
    expect(normalResult.objections[0].evidence_ids).toEqual(['EVD-1'])
    expect(normalResult.communication_guidance.evidence_ids).toEqual(['EVD-1'])
    expect(normalResult.conversion_path[0].evidence_ids).toEqual(['EVD-1'])

    const pausedResult = await createCustomerSalesUnderstanding({
      context: {
        customer_snapshot: { context_density: { classification: 'MEDIUM' } },
        safety: { risk_level: 'R3', service_gate: 'SAFETY_FIRST', commercial_block: 'HARD_BLOCK' },
        evidence_refs: [{ evidence_id: 'EVD-1', display_text: '每周最多2小时', excerpt: '每周最多腾出2小时', evidence_type: 'FACT' }],
      },
    })
    expect(pausedResult.strategy).toBe('STABILIZE_BEFORE_SALE')
    expect(pausedResult.sales_timing).toBe('PAUSE')
    expect(pausedResult.conversion_path).toEqual([])
  })
})

afterEach(() => vi.unstubAllGlobals())


