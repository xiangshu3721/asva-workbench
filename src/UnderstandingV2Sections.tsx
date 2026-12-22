import type { CustomerSalesUnderstandingV1, CustomerUnderstandingV1, GroundedInsightItem, InsightBasisType, InsightConfirmationStatus, SalesCommunicationGuidance, SalesConversionStep, SalesObjectionItem } from './domain'
import type { CustomerUnderstandingResponse } from './clientApi'
import { sanitizeUserVisibleText } from './presentationCopy'

type EvidenceRef = CustomerUnderstandingResponse['evidence_refs'][number]

function basisLabel(basis?: InsightBasisType) {
  if (basis === 'CUSTOMER_EXPLICIT') return '客户自述'
  if (basis === 'MENTOR_OBSERVATION') return '导师观察'
  return 'AI 待核实假设'
}

function confirmationLabel(status?: InsightConfirmationStatus) {
  if (status === 'CONFIRMED') return '已有依据'
  if (status === 'INSUFFICIENT') return '信息不足'
  return '待核实'
}

function EvidenceSummary({ ids, refs }: { ids?: string[]; refs: EvidenceRef[] }) {
  const matched = (ids || []).map((id) => refs.find((ref) => ref.evidence_id === id)).filter(Boolean) as EvidenceRef[]
  if (!matched.length) return null
  return (
    <details className="understanding-evidence v2-evidence-details">
      <summary>依据（{matched.length} 条）</summary>
      <div>
        {matched.map((ref) => (
          <small key={ref.evidence_id}>
            {sanitizeUserVisibleText(ref.source_title)}：{sanitizeUserVisibleText(ref.excerpt || ref.display_text)}
          </small>
        ))}
      </div>
    </details>
  )
}

function GroundedItemCard({ item, refs, extraBadge, extraFooter }: { item: GroundedInsightItem; refs: EvidenceRef[]; extraBadge?: string; extraFooter?: string }) {
  return (
    <article className="v2-insight-item">
      <div className="v2-insight-badges">
        <span className={`v2-pill v2-pill-${item.basis_type.toLowerCase()}`}>{basisLabel(item.basis_type)}</span>
        <span className={`v2-pill v2-pill-status-${item.confirmation_status.toLowerCase()}`}>{confirmationLabel(item.confirmation_status)}</span>
        {extraBadge && <span className="v2-pill v2-pill-neutral">{extraBadge}</span>}
        {item.as_of && <span className="v2-pill v2-pill-time">记录时间 {sanitizeUserVisibleText(item.as_of)}</span>}
      </div>
      <strong>{sanitizeUserVisibleText(item.summary)}</strong>
      {item.detail && <p>{sanitizeUserVisibleText(item.detail)}</p>}
      {item.verification_question && (
        <p className="v2-verify-question">
          <span>待核实提问：</span>
          {sanitizeUserVisibleText(item.verification_question)}
        </p>
      )}
      {extraFooter && <small className="v2-stop-condition">{sanitizeUserVisibleText(extraFooter)}</small>}
      <EvidenceSummary ids={item.evidence_ids} refs={refs} />
    </article>
  )
}

export function ConsultationDeepLayer({ understanding, refs }: { understanding?: CustomerUnderstandingV1 | null; refs: EvidenceRef[] }) {
  const patterns = (understanding?.interaction_patterns || []).filter((item) => item?.summary)
  const emotions = (understanding?.current_emotion_state || []).filter((item) => item?.summary)
  const needs = (understanding?.current_needs || []).filter((item) => item?.text || item?.title)

  return (
    <div className="v2-deep-layer" aria-label="深度理解层">
      <div className="v2-layer-divider">
        <span>深度理解层</span>
        <small>点击展开查看详情，暂无依据的板块保留占位提示</small>
      </div>

      <details className="v2-deep-card" open={patterns.length > 0}>
        <summary>
          <div className="v2-deep-summary-head">
            <strong>心理特征（互动与应对特征）</strong>
            <span className={`v2-count-tag ${patterns.length === 0 ? 'v2-count-tag-empty' : ''}`}>{patterns.length > 0 ? `${patterns.length} 条` : '暂无数据'}</span>
          </div>
          <span className="v2-preview-text">{patterns.length > 0 ? sanitizeUserVisibleText(patterns[0].summary) : '暂无足够依据，点击“重新整理”或补充沟通记录后生成'}</span>
        </summary>
        <div className="v2-deep-body">
          {patterns.length > 0 ? patterns.map((item, idx) => (
            <GroundedItemCard key={`pattern-${idx}-${item.summary}`} item={item} refs={refs} />
          )) : (
            <p className="v2-empty-placeholder">当前资料尚不足以形成稳定的心理与互动应对特征判断，补充更多沟通记录或点击“重新整理”后生成。</p>
          )}
        </div>
      </details>

      <details className="v2-deep-card" open={emotions.length > 0}>
        <summary>
          <div className="v2-deep-summary-head">
            <strong>当下情绪状态</strong>
            <span className={`v2-count-tag ${emotions.length === 0 ? 'v2-count-tag-empty' : ''}`}>{emotions.length > 0 ? `${emotions.length} 条` : '暂无数据'}</span>
          </div>
          <span className="v2-preview-text">{emotions.length > 0 ? sanitizeUserVisibleText(emotions[0].summary) : '暂无近期情绪记录，点击“重新整理”或补充近期沟通后生成'}</span>
        </summary>
        <div className="v2-deep-body">
          {emotions.length > 0 ? emotions.map((item, idx) => (
            <GroundedItemCard key={`emotion-${idx}-${item.summary}`} item={item} refs={refs} />
          )) : (
            <p className="v2-empty-placeholder">当前暂无明确的情绪状态记录，待结合近期沟通补充或点击“重新整理”后生成。</p>
          )}
        </div>
      </details>

      <details className="v2-deep-card" open={needs.length > 0}>
        <summary>
          <div className="v2-deep-summary-head">
            <strong>背后的情感需要</strong>
            <span className={`v2-count-tag ${needs.length === 0 ? 'v2-count-tag-empty' : ''}`}>{needs.length > 0 ? `${needs.length} 条` : '暂无数据'}</span>
          </div>
          <span className="v2-preview-text">{needs.length > 0 ? sanitizeUserVisibleText(needs[0].text || needs[0].title || '') : '暂无明确情感需要线索，待沟通核实或点击“重新整理”后生成'}</span>
        </summary>
        <div className="v2-deep-body">
          {needs.length > 0 ? needs.map((item, idx) => {
            const summary = item.text || item.title || ''
            const basis: InsightBasisType = item.basis_type || (item.level === 'EXPLICIT' ? 'CUSTOMER_EXPLICIT' : 'AI_HYPOTHESIS')
            const status: InsightConfirmationStatus = item.confirmation_status || (item.evidence_ids?.length && item.confidence !== 'LOW' ? 'CONFIRMED' : 'NEEDS_VERIFICATION')
            return (
              <GroundedItemCard
                key={`need-${idx}-${summary}`}
                item={{
                  summary,
                  detail: item.detail || item.why_it_matters || undefined,
                  basis_type: basis,
                  confirmation_status: status,
                  evidence_ids: item.evidence_ids || [],
                  verification_question: item.verification_question,
                }}
                extraBadge={item.level === 'EXPLICIT' ? '明确表达' : item.level === 'INFERRED' ? '深层线索' : undefined}
                refs={refs}
              />
            )
          }) : (
            <p className="v2-empty-placeholder">当前尚未提炼出明确的情感需要线索，待进一步沟通确认或点击“重新整理”后生成。</p>
          )}
        </div>
      </details>
    </div>
  )
}

export function SalesActionV2Layer({ sales, refs }: { sales: CustomerSalesUnderstandingV1; refs: EvidenceRef[] }) {
  const isSafetyPaused = sales.strategy === 'STABILIZE_BEFORE_SALE' || sales.sales_timing === 'PAUSE'
  const steps: SalesConversionStep[] = isSafetyPaused ? [] : (sales.conversion_path || []).filter((item) => item?.step && item?.next_action)
  const guidance: SalesCommunicationGuidance | null = sales.communication_guidance && (sales.communication_guidance.prefer_framing?.length || sales.communication_guidance.avoid_framing?.length)
    ? sales.communication_guidance
    : null

  return (
    <div className="v2-sales-action-grid">
      <section className="sales-section v2-action-card">
        <h3>合适的沟通语言</h3>
        {guidance ? (
          <>
            {guidance.prefer_framing.length > 0 && (
              <div className="v2-framing-group">
                <span className="v2-framing-label v2-framing-prefer">推荐表达</span>
                {guidance.prefer_framing.map((line, idx) => (
                  <p key={`prefer-${idx}`}>• {sanitizeUserVisibleText(line)}</p>
                ))}
              </div>
            )}
            {guidance.avoid_framing.length > 0 && (
              <div className="v2-framing-group">
                <span className="v2-framing-label v2-framing-avoid">避免表达</span>
                {guidance.avoid_framing.map((line, idx) => (
                  <p key={`avoid-${idx}`}>• {sanitizeUserVisibleText(line)}</p>
                ))}
              </div>
            )}
            <EvidenceSummary ids={guidance.evidence_ids} refs={refs} />
          </>
        ) : (
          <p className="v2-empty-placeholder">当前暂无针对性沟通语言建议，可先围绕客户明确表达的困扰做开放式倾听，或点击“重新整理”生成。</p>
        )}
      </section>

      <section className="sales-section v2-action-card">
        <h3>销转路径</h3>
        {isSafetyPaused ? (
          <p className="v2-empty-placeholder v2-safety-pause-note">当前处于安全/稳定优先阶段（先稳后销 · 暂停推进），暂不展示商业销转步骤。</p>
        ) : steps.length > 0 ? (
          <ol className="v2-conversion-steps">
            {steps.map((step, idx) => (
              <li key={`step-${idx}-${step.step}`}>
                <strong>{sanitizeUserVisibleText(step.step)}</strong>
                <p>{sanitizeUserVisibleText(step.next_action)}</p>
                <small>进入条件：{sanitizeUserVisibleText(step.entry_condition)}</small>
                {step.pause_condition && <small className="v2-stop-condition">暂缓/停止条件：{sanitizeUserVisibleText(step.pause_condition)}</small>}
                <EvidenceSummary ids={step.evidence_ids} refs={refs} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="v2-empty-placeholder">当前资料尚不足以规划明确销转路径，请先了解客户核心诉求或点击“重新整理”生成。</p>
        )}
      </section>
    </div>
  )
}

export function SalesDeepV2Layer({ sales, refs }: { sales: CustomerSalesUnderstandingV1; refs: EvidenceRef[] }) {
  const factors = (sales.decision_factors || []).filter((item) => item?.summary)
  const objections: SalesObjectionItem[] = (sales.objections || []).filter((item) => item?.summary)

  return (
    <div className="v2-deep-layer" aria-label="决策因素与抗拒点">
      <div className="v2-layer-divider">
        <span>决策因素与抗拒点</span>
        <small>点击展开查看详情，暂无依据的板块保留占位提示</small>
      </div>

      <details className="v2-deep-card" open={factors.length > 0}>
        <summary>
          <div className="v2-deep-summary-head">
            <strong>购买动机与决策因素</strong>
            <span className={`v2-count-tag ${factors.length === 0 ? 'v2-count-tag-empty' : ''}`}>{factors.length > 0 ? `${factors.length} 条` : '暂无数据'}</span>
          </div>
          <span className="v2-preview-text">{factors.length > 0 ? sanitizeUserVisibleText(factors[0].summary) : '暂无明确购买动机、决策人或预算/时间约束记录'}</span>
        </summary>
        <div className="v2-deep-body">
          {factors.length > 0 ? factors.map((item, idx) => (
            <GroundedItemCard key={`factor-${idx}-${item.summary}`} item={item} refs={refs} />
          )) : (
            <p className="v2-empty-placeholder">当前暂无明确的购买动机、决策人或时间/预算约束记录，待沟通确认或点击“重新整理”后生成。</p>
          )}
        </div>
      </details>

      <details className="v2-deep-card" open={objections.length > 0}>
        <summary>
          <div className="v2-deep-summary-head">
            <strong>抗拒点与顾虑</strong>
            <span className={`v2-count-tag ${objections.length === 0 ? 'v2-count-tag-empty' : ''}`}>{objections.length > 0 ? `${objections.length} 条` : '暂无数据'}</span>
          </div>
          <span className="v2-preview-text">{objections.length > 0 ? sanitizeUserVisibleText(objections[0].summary) : '暂未识别到明确抗拒点或现实顾虑'}</span>
        </summary>
        <div className="v2-deep-body">
          {objections.length > 0 ? objections.map((item, idx) => (
            <GroundedItemCard
              key={`obj-${idx}-${item.summary}`}
              item={item}
              extraBadge={item.kind === 'EXPLICIT_REFUSAL' ? '明确拒绝' : '现实顾虑'}
              extraFooter={item.stop_condition ? `停止推进条件：${item.stop_condition}` : undefined}
              refs={refs}
            />
          )) : (
            <p className="v2-empty-placeholder">当前暂未识别到明确抗拒点或现实顾虑，待沟通中观察确认或点击“重新整理”后生成。</p>
          )}
        </div>
      </details>
    </div>
  )
}
