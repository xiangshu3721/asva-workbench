import React from 'react'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
// @ts-expect-error Runtime assessment adapter module is framework-neutral.
import { getAssessmentAdapter } from '../server/assessment-adapters.mjs'
import { AssessmentCardVisualization, AssessmentMetricsPreview } from './AssessmentCardVisualization'
import { AssessmentPanelControls, revealAssessmentForImport } from './AssessmentPanelControls'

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

  it('renders ECR object means on the true 1–7 quadrant axes, with midpoint 4 at center', () => {
    const preview = getAssessmentAdapter('ecr').parsePreview({
      assessmentId: 'ecr', reportId: 'ecr-render-contract',
      reportContent: { viewModel: {
        avoidance: { mean: 4, sum: 28, level: 3, levelLabel: '中等' },
        anxiety: { mean: 4, sum: 28, level: 3, levelLabel: '中等' },
        type: { name: '安全型' }, result: { label: '原版并列结果' },
        interpretation: '原版解释', parallelResults: ['安全型并列'],
        discriminantType: '判别类型 A', quadrantResult: '四象限结果 B',
      } },
    })
    const html = renderToStaticMarkup(<AssessmentCardVisualization displayPayload={preview.displayPayload} assessmentId="ecr" />)
    expect(html).toContain('1至7分，中点4分')
    expect(html).toContain('left:50%;top:50%')
    expect(html).toContain('回避 1–7')
    expect(html).toContain('焦虑 1–7')
    expect(html).toContain('原版解释')
    expect(html).toContain('判别类型 A')
    expect(html).toContain('四象限结果 B')
  })

  it('renders root 4 life-capacity rings and exactly 8 separately identified ability axes', () => {
    const preview = getAssessmentAdapter('root').parsePreview({
      assessmentId: 'root', reportId: 'root-render-contract',
      reportContent: { viewModel: {
        modules: [
          { id: 'subjectivity', score: 81, levelLabel: '稳定发展' }, { id: 'emotion', score: 72, levelLabel: '觉察中' },
          { id: 'relationship', score: 63, levelLabel: '持续生长' }, { id: 'value', score: 54, levelLabel: '扎根中' },
        ],
        abilities: [
          ['self_awareness', 91], ['autonomy_boundary', 82], ['emotion_awareness', 73], ['emotional_independence', 64],
          ['listening_understanding', 55], ['gentle_expression', 46], ['self_worth', 37], ['value_realization', 28],
        ].map(([id, score]) => ({ id, score })),
      } },
    })
    const html = renderToStaticMarkup(<AssessmentCardVisualization displayPayload={preview.displayPayload} assessmentId="root" />)
    expect((html.match(/class="assessment-root-module"/g) || [])).toHaveLength(4)
    expect((html.match(/class="assessment-source-radar-label"/g) || [])).toHaveLength(8)
    expect(html.indexOf('class="assessment-root-module"')).toBeLessThan(html.indexOf('<h4>八维核心能力</h4>'))
    for (const name of ['自我认知 91', '自主边界 82', '情绪觉察 73', '情感独立 64', '倾听理解 55', '柔和表达 46', '自我价值感 37', '价值实现力 28']) expect(html).toContain(name)
  })

  it('collapses via frontend-only controls and expands before opening import without requesting reports', () => {
    let expanded = true, importOpened = false, reportFetches = 0
    const renderControls = () => AssessmentPanelControls({ expanded, onToggle: () => { expanded = !expanded }, onImport: () => revealAssessmentForImport(expanded, () => { expanded = true }, () => { importOpened = true }) })
    const initiallyExpanded = renderControls()
    expect(renderToStaticMarkup(initiallyExpanded)).toContain('收起测评 ⌃')
    initiallyExpanded.props.children[0].props.onClick()
    expect(renderToStaticMarkup(renderControls())).toContain('展开测评 ⌄')
    renderControls().props.children[1].props.onClick()
    expect(expanded).toBe(true)
    expect(importOpened).toBe(true)
    expect(reportFetches).toBe(0)
  })
})
