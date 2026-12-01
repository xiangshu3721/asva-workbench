import * as React from 'react'
import type { ReactNode } from 'react'

export function assessmentDisplayText(value: any): string {
  if (value == null) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(assessmentDisplayText).filter(Boolean).join('、')
  if (typeof value === 'object') {
    for (const key of ['name', 'label', 'text', 'title', 'id', 'code', 'value', 'description']) {
      const text = assessmentDisplayText(value[key])
      if (text) return text
    }
  }
  return ''
}

export function AssessmentMetricsPreview({ metrics, variant = 'card' }: { metrics: any[]; variant?: 'card' | 'import' }) {
  const safeMetrics = Array.isArray(metrics) ? metrics : []
  const isImport = variant === 'import'
  return <>{safeMetrics.map((metric, index) => <div key={index} className={isImport ? 'assessment-preview-metric' : 'assessment-card-metric'}>
    <span className={isImport ? 'assessment-metric-name' : undefined}>{assessmentDisplayText(metric?.name)}{isImport ? '' : '：'}</span>
    <span className={isImport ? 'assessment-metric-labels' : undefined}>{Array.isArray(metric?.labels) ? metric.labels.map(assessmentDisplayText).filter(Boolean).join('、') : assessmentDisplayText(metric?.labels)}</span>
  </div>)}</>
}

export class AssessmentCardErrorBoundary extends React.Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error) { console.warn('[ASSESSMENT_CARD_RENDER]', error.message) }
  render() {
    return this.state.failed
      ? <div className="assessment-card-render-error" role="status">这份测评暂时无法显示，工作台其他内容仍可正常使用。</div>
      : this.props.children
  }
}

function AssessmentRadar({ items, color }: { items: any[]; color: string }) {
  const size = 184, center = size / 2, radius = 62
  const max = items[0]?.maxScore
  const polar = (index: number, scale: number) => {
    const angle = (index * 2 * Math.PI / items.length) - Math.PI / 2
    return { x: center + Math.cos(angle) * radius * scale, y: center + Math.sin(angle) * radius * scale }
  }
  const grid = [0.25, 0.5, 0.75, 1].map((scale) => items.map((_, index) => { const point = polar(index, scale); return `${point.x},${point.y}` }).join(' '))
  const points = items.map((item, index) => { const point = polar(index, Math.max(0, Math.min(1, item.score / max))); return `${point.x},${point.y}` }).join(' ')
  const labels = items.map((item, index) => ({ ...polar(index, 1.32), name: item.name, score: item.score }))
  return <svg className="assessment-source-radar" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="测评维度雷达图">
    {grid.map((polygon, index) => <polygon key={index} points={polygon} className="assessment-source-radar-grid" />)}
    {items.map((_, index) => { const p = polar(index, 1); return <line key={index} x1={center} y1={center} x2={p.x} y2={p.y} className="assessment-source-radar-axis" /> })}
    <polygon points={points} fill={`${color}28`} stroke={color} strokeWidth="2" />
    {items.map((item, index) => { const p = polar(index, Math.max(0, Math.min(1, item.score / max))); return <circle key={index} cx={p.x} cy={p.y} r="2.8" fill={color} /> })}
    {labels.map((label, index) => <text key={index} x={label.x} y={label.y} textAnchor="middle" dominantBaseline="central" className="assessment-source-radar-label">{label.name} {label.score}</text>)}
  </svg>
}

function AssessmentRootModule({ module }: { module: any }) {
  const size = 64, center = 32, radius = 25, circumference = 2 * Math.PI * radius
  const score = Math.max(0, Math.min(100, Number(module.score) || 0))
  const dash = (score / 100) * circumference
  return <div className="assessment-root-module" style={{ '--root-module-color': module.color } as React.CSSProperties}>
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${module.name} ${score}分，满分100`}>
      <circle cx={center} cy={center} r={radius} className="assessment-root-module-track" />
      <circle cx={center} cy={center} r={radius} className="assessment-root-module-progress" strokeDasharray={`${dash} ${circumference - dash}`} />
      <text x={center} y={center + 1} textAnchor="middle" dominantBaseline="central">{score}</text>
    </svg>
    <strong>{module.name}</strong>
    <small>{assessmentDisplayText(module.levelLabel) || '成长状态未标注'}</small>
  </div>
}

export function AssessmentCardVisualization({ displayPayload, assessmentId }: { displayPayload: any; assessmentId: string }) {
  const kind = displayPayload.kind || ''

  // Star hexagram: SVG hexagram (two triangles) + drive/pursue word lists
  // Matches mindtest-web star report visual structure
  if (kind === 'star-hexagram') {
    const drive = displayPayload.drive?.words || []
    const pursue = displayPayload.pursue?.words || []
    const keywords = displayPayload.keywords || []
    return (
      <div className="assessment-card-viz assessment-card-viz-star">
        <div className="star-hexagram-layout">
          <div className="star-dimension drive">
            <span className="star-dimension-label drive-name">底层动力</span>
            <ol className="star-word-list">{drive.map((w: string, i: number) => <li key={i} className="star-word-tag drive">{w}</li>)}</ol>
          </div>
          <svg className="star-mark" viewBox="0 0 100 100" aria-hidden="true">
            <polygon className="up" points="50,8 86.4,71 13.6,71" />
            <polygon className="down" points="50,92 13.6,29 86.4,29" />
          </svg>
          <div className="star-dimension pursue">
            <span className="star-dimension-label pursue-name">现实追求</span>
            <ol className="star-word-list">{pursue.map((w: string, i: number) => <li key={i} className="star-word-tag pursue">{w}</li>)}</ol>
          </div>
        </div>
        {keywords.length > 0 && (
          <div className="star-keywords">
            {keywords.map((kw: string, i: number) => <span key={i} className="star-keyword-tag">#{kw}</span>)}
          </div>
        )}
      </div>
    )
  }

  // Beattie gauge: score + level + sub-scale bars
  // Matches mindtest-web beattie result-score / score-grid / bar-track visual structure
  if (kind === 'beattie-gauge') {
    const pct = displayPayload.percentage ?? null
    const color = displayPayload.color || '#9e9e9e'
    const level = displayPayload.level || ''
    const subScales = displayPayload.subScales || []
    return (
      <div className="assessment-card-viz assessment-card-viz-beattie">
        <div className="beattie-gauge-header">
          <span className="beattie-level" style={{ color }}>{level}</span>
          {displayPayload.total != null && (
            <span className="beattie-score">{displayPayload.total}{displayPayload.maxPossible != null ? `/${displayPayload.maxPossible}` : ''}</span>
          )}
          {displayPayload.chapter && <span className="beattie-chapter">第{displayPayload.chapter}章</span>}
        </div>
        {pct != null && (
          <div className="beattie-bar-track">
            <div className="beattie-bar-fill" style={{ width: `${Math.min(100, pct)}%`, backgroundColor: color }} />
          </div>
        )}
        {subScales.length > 0 && (
          <div className="beattie-sub-scales">
            {subScales.map((s: any, i: number) => (
              <div key={i} className="beattie-sub-scale">
                <span className="beattie-sub-name">{s.name}</span>
                <div className="beattie-sub-bar-track">
                  <div className="beattie-sub-bar-fill" style={{ width: s.maxScore ? `${Math.min(100, ((s.score || 0) / s.maxScore) * 100)}%` : '0%', backgroundColor: color, opacity: 0.7 }} />
                </div>
                <span className="beattie-sub-score">{s.score ?? '-'}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  if (kind === 'loves5-bars') {
    const rows = Array.isArray(displayPayload.rows) ? displayPayload.rows : []
    const names: Record<string, string> = { A: '肯定的言词', B: '精心的时刻', C: '接受礼物', D: '服务的行动', E: '身体的接触' }
    const primaries = Array.isArray(displayPayload.primaries) ? displayPayload.primaries : []
    return <div className="assessment-card-viz assessment-card-viz-loves5">
      {primaries.length > 0 && <p className="assessment-viz-highlight">主要爱语：{primaries.map((code: string) => names[code] || code).join('、')}</p>}
      {rows.map((row: any) => <div className="assessment-source-bar-row" key={row.code}>
        <span>{row.name || names[row.code] || row.code}</span>
        <div className="assessment-source-bar-track"><i style={{ width: `${Math.max(0, Math.min(100, (row.score / 12) * 100))}%` }} /></div>
        <strong>{row.score}/12</strong>
      </div>)}
      {!rows.length && <p className="assessment-viz-missing">原报告暂未提供可识别的五项分数。</p>}
    </div>
  }

  if (kind === 'root-radar') {
    const modules = Array.isArray(displayPayload.rootModules) ? displayPayload.rootModules : []
    const abilities = Array.isArray(displayPayload.rootAbilities) ? displayPayload.rootAbilities : []
    return <div className="assessment-card-viz assessment-card-viz-root">
      {displayPayload.headline && <p className="assessment-viz-highlight">{assessmentDisplayText(displayPayload.headline)}</p>}
      <section className="assessment-root-life-modules" aria-label="四大生命能力">
        {modules.map((module: any) => <AssessmentRootModule key={module.id} module={module} />)}
        {!modules.length && <p className="assessment-viz-missing">原报告暂未提供四大生命能力得分。</p>}
      </section>
      <section className="assessment-root-abilities" aria-label="八维核心能力">
        <h4>八维核心能力</h4>
        {abilities.length === 8 ? <AssessmentRadar items={abilities} color="#426957" /> : <p className="assessment-viz-missing">原报告未提供完整的八维核心能力得分。</p>}
      </section>
    </div>
  }

  if (['scl90-bars', 'pdq-scales', 'ecr-quadrant', 'holland-radar', 'zhenai-pyramid', 'root-radar', 'gcd-battery-radar', 'sensmap-radar', 'juying-bars'].includes(kind)) {
    const items = (Array.isArray(displayPayload.items) ? displayPayload.items : []).filter((item: any) => item && Number.isFinite(item.score))
    const canScale = items.length > 0 && items.every((item: any) => Number.isFinite(item.maxScore) && item.maxScore > 0)
    return <div className={`assessment-card-viz assessment-card-viz-data ${kind}`}>
      {displayPayload.headline && <p className="assessment-viz-highlight">{assessmentDisplayText(displayPayload.headline)}</p>}
      {kind === 'holland-radar' && displayPayload.hollandCode && <p className="assessment-viz-highlight">核心职业兴趣代码：{assessmentDisplayText(displayPayload.hollandCode)}{Array.isArray(displayPayload.hollandTopDimensions) && displayPayload.hollandTopDimensions.length > 0 ? ` · 主要维度：${displayPayload.hollandTopDimensions.map(assessmentDisplayText).filter(Boolean).join(' · ')}` : ''}</p>}
      {kind === 'juying-bars' && displayPayload.total != null && <p className="assessment-viz-highlight">总分：{assessmentDisplayText(displayPayload.total)}{displayPayload.totalMax != null ? `/${assessmentDisplayText(displayPayload.totalMax)}` : ''}</p>}
      {kind === 'gcd-battery-radar' && displayPayload.total != null && <div className="assessment-gcd-meter"><span>当前电量</span><strong>{displayPayload.total}{displayPayload.totalMax != null ? `/${displayPayload.totalMax}` : ''}</strong>{canScale && <div className="assessment-source-bar-track"><i style={{ width: `${Math.max(0, Math.min(100, (displayPayload.total / displayPayload.totalMax) * 100))}%`, backgroundColor: displayPayload.colors }} /></div>}</div>}
      {kind === 'ecr-quadrant' && items.length === 2 && canScale ? <div className="assessment-ecr-map" role="img" aria-label={`ECR依恋四象限：回避均分${items[0].score}，焦虑均分${items[1].score}，1至7分，中点4分`}>
        <span className="assessment-ecr-axis-x">回避 1–7</span><span className="assessment-ecr-axis-y">焦虑 1–7</span>
        <i style={{ left: `${Math.max(0, Math.min(100, ((items[0].score - (items[0].minScore ?? 1)) / (items[0].maxScore - (items[0].minScore ?? 1))) * 100))}%`, top: `${100 - Math.max(0, Math.min(100, ((items[1].score - (items[1].minScore ?? 1)) / (items[1].maxScore - (items[1].minScore ?? 1))) * 100))}%`, backgroundColor: displayPayload.colors }} />
        <small>{items[0].name} {items[0].score} · {items[1].name} {items[1].score}（中点 4）</small>
      </div>
        : ['holland-radar', 'root-radar', 'sensmap-radar', 'gcd-battery-radar'].includes(kind) && items.length >= 3 && canScale && items.every((item: any) => item.maxScore === items[0].maxScore) ? <AssessmentRadar items={items} color={displayPayload.colors || '#52745d'} />
        : kind === 'zhenai-pyramid' ? <>
          {items.length >= 3 && canScale && items.every((item: any) => item.maxScore === items[0].maxScore) && <AssessmentRadar items={items} color={displayPayload.colors || '#52745d'} />}
          <div className="assessment-pyramid-stack">{items.map((item: any, index: number) => <div key={`${item.name}-${index}`} className="assessment-pyramid-level" style={{ width: `${Math.max(38, 100 - index * (items.length > 1 ? 48 / (items.length - 1) : 0))}%`, borderColor: displayPayload.colors }}><span>{item.name}</span><strong>{item.score}{item.maxScore != null ? `/${item.maxScore}` : ''}</strong></div>)}</div>
        </> : items.map((item: any, index: number) => <div className="assessment-source-bar-row" key={`${item.name}-${index}`}>
        <span>{item.name}</span>
        <div className="assessment-source-bar-track">{canScale && <i style={{ width: `${Math.max(0, Math.min(100, (item.score / item.maxScore) * 100))}%`, backgroundColor: displayPayload.colors }} />}{item.threshold != null && canScale && <b style={{ left: `${Math.max(0, Math.min(100, (item.threshold / item.maxScore) * 100))}%` }} />}</div>
        <strong>{item.score}{item.maxScore != null ? `/${item.maxScore}` : ''}</strong>
      </div>)}
      {kind === 'ecr-quadrant' && (displayPayload.ecrResultLabel || displayPayload.ecrDiscriminantType || displayPayload.ecrQuadrantResult || displayPayload.ecrParallelResults?.length || displayPayload.ecrInterpretation) && <div className="assessment-ecr-details">
        {displayPayload.ecrResultLabel && <p><strong>原版结果：</strong>{assessmentDisplayText(displayPayload.ecrResultLabel)}</p>}
        {displayPayload.ecrDiscriminantType && <p><strong>判别类型：</strong>{assessmentDisplayText(displayPayload.ecrDiscriminantType)}</p>}
        {displayPayload.ecrQuadrantResult && <p><strong>四象限结果：</strong>{assessmentDisplayText(displayPayload.ecrQuadrantResult)}</p>}
        {displayPayload.ecrParallelResults?.length > 0 && <p><strong>并列结果：</strong>{displayPayload.ecrParallelResults.map(assessmentDisplayText).filter(Boolean).join('、')}</p>}
        {displayPayload.ecrInterpretation && <p><strong>原版解释：</strong>{assessmentDisplayText(displayPayload.ecrInterpretation)}</p>}
      </div>}
      {displayPayload.band && !String(displayPayload.headline || '').includes(assessmentDisplayText(displayPayload.band)) && <p className="assessment-viz-highlight">分档：{assessmentDisplayText(displayPayload.band)}</p>}
      {kind === 'juying-bars' && displayPayload.psychologicalFeatures?.length > 0 && <p className="assessment-viz-highlight">心理特征：{displayPayload.psychologicalFeatures.map(assessmentDisplayText).filter(Boolean).join('、')}</p>}
      {kind === 'juying-bars' && displayPayload.behavioralFeatures?.length > 0 && <p className="assessment-viz-highlight">行为特征：{displayPayload.behavioralFeatures.map(assessmentDisplayText).filter(Boolean).join('、')}</p>}
      {kind === 'juying-bars' && displayPayload.interpretation && <p className="assessment-viz-note">{assessmentDisplayText(displayPayload.interpretation)}</p>}
      {!items.length && <p className="assessment-viz-missing">原报告暂未提供可识别的数值指标。</p>}
      {items.some((item: any) => item.positive === true) && <small className="assessment-viz-note">筛查量表的分数只反映本次自评，不代表诊断。</small>}
    </div>
  }

  // SEFS radar: SVG radar chart with fixed max score per dimension
  // Uses fixed scale (maxScorePerDim), not normalized to current max
  if (kind === 'sefs-radar') {
    const axes = displayPayload.radarAxes || []
    const maxScore = displayPayload.maxScorePerDim || 30
    const top3 = displayPayload.top3 || []

    // SVG radar chart calculation
    const cx = 100, cy = 100, r = 70
    const n = axes.length
    const angleStep = n > 0 ? (2 * Math.PI) / n : 0

    const polarToCart = (angle: number, radius: number) => ({
      x: cx + radius * Math.cos(angle - Math.PI / 2),
      y: cy + radius * Math.sin(angle - Math.PI / 2),
    })

    // Grid rings at 25%, 50%, 75%, 100%
    const rings = [0.25, 0.5, 0.75, 1.0]
    const gridLines = rings.map(ring => {
      const pts = axes.map((_: any, i: number) => {
        const pt = polarToCart(i * angleStep, r * ring)
        return `${pt.x},${pt.y}`
      })
      return pts.join(' ')
    })

    // Axis lines from center to each vertex
    const axisLines = axes.map((_: any, i: number) => {
      const pt = polarToCart(i * angleStep, r)
      return { x1: cx, y1: cy, x2: pt.x, y2: pt.y }
    })

    // Data polygon
    const dataPoints = axes.map((axis: any, i: number) => {
      const ratio = maxScore > 0 ? Math.min(1, (axis.score || 0) / maxScore) : 0
      const pt = polarToCart(i * angleStep, r * ratio)
      return `${pt.x},${pt.y}`
    })
    const dataPolygon = dataPoints.join(' ')

    // Axis labels
    const labels = axes.map((axis: any, i: number) => {
      const pt = polarToCart(i * angleStep, r + 16)
      return { x: pt.x, y: pt.y, name: axis.name || '', score: axis.score ?? 0 }
    })

    return (
      <div className="assessment-card-viz assessment-card-viz-sefs">
        {displayPayload.total != null && <div className="sefs-total">总分：<strong>{displayPayload.total}</strong></div>}
        {top3.length > 0 && (
          <div className="sefs-top-dims">
            <span className="sefs-top-label">关键维度</span>
            {top3.map((d: any, i: number) => (
              <span key={i} className="sefs-dim-tag">{d.name}{d.score != null ? ` (${d.score})` : ''}</span>
            ))}
          </div>
        )}
        {n >= 3 && (
          <svg className="sefs-radar-svg" viewBox="0 0 200 200" aria-hidden="true">
            {/* Grid rings */}
            {gridLines.map((pts, i) => (
              <polygon key={`ring-${i}`} points={pts} className="sefs-radar-ring" />
            ))}
            {/* Axis lines */}
            {axisLines.map((line: { x1: number; y1: number; x2: number; y2: number }, i: number) => (
              <line key={`axis-${i}`} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} className="sefs-radar-axis" />
            ))}
            {/* Data polygon */}
            <polygon points={dataPolygon} className="sefs-radar-data" />
            {/* Data points */}
            {axes.map((axis: any, i: number) => {
              const ratio = maxScore > 0 ? Math.min(1, (axis.score || 0) / maxScore) : 0
              const pt = polarToCart(i * angleStep, r * ratio)
              return <circle key={`dot-${i}`} cx={pt.x} cy={pt.y} r="3" className="sefs-radar-dot" />
            })}
            {/* Axis labels */}
            {labels.map((label: { x: number; y: number; name: string }, i: number) => (
              <text key={`label-${i}`} x={label.x} y={label.y} className="sefs-radar-label" textAnchor="middle" dominantBaseline="central">
                {label.name}
              </text>
            ))}
          </svg>
        )}
      </div>
    )
  }

  // Fallback: render keyMetrics as before
  return (
    <div className="assessment-card-preview">
      {(displayPayload.keyMetrics || []).map((m: any, i: number) => (
        <div key={i} className="assessment-card-metric">
          <span>{m.name}：</span>
          <span>{m.labels?.join('、')}</span>
        </div>
      ))}
      {displayPayload.headline && <p className="assessment-card-headline">{displayPayload.headline}</p>}
    </div>
  )
}

