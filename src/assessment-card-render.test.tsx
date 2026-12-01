import React from 'react'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
// @ts-expect-error Runtime assessment adapter module is framework-neutral.
import { getAssessmentAdapter } from '../server/assessment-adapters.mjs'
import { AssessmentCardVisualization, AssessmentMetricsPreview } from './AssessmentCardVisualization'

const base = { assessmentId: 'juying', reportId: 'render-contract' }

describe('assessment visualizations render real source-shaped payloads in React', () => {
  it('renders a giant-baby band object as text, preserving score, features, and original interpretation', () => {
    const preview = getAssessmentAdapter('juying').parsePreview({
      ...base,
      result: {
        total: 68,
        band: { id: 'partial', min: 60, max: 79, name: '部分巨婴特质', range: '60–79', source: '原版分档' },
        dimensions: [{ id: 'responsibility', name: '责任承担', score: 12, max: 20 }],
        psychologicalFeatures: [{ id: 'dependency', name: '依赖外部认可' }],
        behavioralFeatures: [{ id: 'avoidance', name: '压力下回避承担' }],
        coreInterpretation: '原版核心解释：练习承担选择及其后果。',
      },
    })
    const html = renderToStaticMarkup(<AssessmentCardVisualization displayPayload={preview.displayPayload} assessmentId="juying" />)
    expect(html).toContain('68')
    expect(html).toContain('部分巨婴特质')
    expect(html).toContain('依赖外部认可')
    expect(html).toContain('压力下回避承担')
    expect(html).toContain('原版核心解释')
    expect(html).not.toContain('[object Object]')
  })

  it('renders object-valued import-preview and legacy card metrics as safe text', () => {
    const metrics = [{ name: { id: 'band', name: '分档' }, labels: [{ id: 'partial', name: '部分巨婴特质', min: 60, max: 79 }] }]
    const importHtml = renderToStaticMarkup(<AssessmentMetricsPreview metrics={metrics} variant="import" />)
    const cardHtml = renderToStaticMarkup(<AssessmentMetricsPreview metrics={metrics} variant="card" />)
    expect(importHtml).toContain('分档')
    expect(importHtml).toContain('部分巨婴特质')
    expect(cardHtml).toContain('部分巨婴特质')
    expect(importHtml).not.toContain('[object Object]')
    expect(cardHtml).not.toContain('[object Object]')
  })

  it('renders six Holland dimensions as a colored SVG radar with exact RIASEC labels and code', () => {
    const preview = getAssessmentAdapter('holland').parsePreview({
      assessmentId: 'holland', reportId: 'holland-render-contract',
      dimensions: [
        { id: 'R', score: 63 }, { id: 'I', score: 84 }, { id: 'A', score: 91 },
        { id: 'S', score: 52 }, { id: 'E', score: 70 }, { id: 'C', score: 41 },
      ],
      reportContent: { viewModel: { holland_code: 'AIR', top_dimensions: ['A', 'I', 'R'] } },
    })
    const html = renderToStaticMarkup(<AssessmentCardVisualization displayPayload={preview.displayPayload} assessmentId="holland" />)
    expect(html).toContain('<svg')
    expect(html).toContain('现实型 63')
    expect(html).toContain('研究型 84')
    expect(html).toContain('艺术型 91')
    expect(html).toContain('社会型 52')
    expect(html).toContain('企业型 70')
    expect(html).toContain('常规型 41')
    expect(html).toContain('核心职业兴趣代码：AIR · 主要维度：A · I · R')
    expect(html).toContain('#354b78')
  })
})
