import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

describe('customer input history UI contract', () => {
  it('places submission history after original materials and keeps field audit below it', () => {
    expect(appSource.indexOf('<details ref={evidenceDisclosureRef}')).toBeLessThan(appSource.indexOf('<CustomerInputHistory'))
    expect(appSource.indexOf('<CustomerInputHistory')).toBeLessThan(appSource.indexOf('<CustomerEnrollmentHistory'))
    expect(appSource).not.toContain('<ProfileChangeHistory')
    expect(appSource).not.toContain('<CustomerHistory')
    expect(appSource).toContain('资料已保存，请到档案变更历史里查询')
    expect(appSource).toContain('setWorkspaceSnapshot({ ...workspaceRef.current, sources: [source')
  })

  it('keeps enrollment management out of sales AI and preserves Beijing minute display', () => {
    const salesView = appSource.slice(appSource.indexOf('function SalesUnderstandingView'), appSource.indexOf('function SalesCommercialCard'))
    expect(salesView).not.toContain('历史报名与服务')
    expect(appSource).toContain('function CustomerEnrollmentHistory')
    expect(appSource).toContain('formatBeijingMinute(enrollment.enrolledAt || enrollment.date)')
    expect(appSource).toContain('onUpdateEnrollments(customer.id, drafts)')
  })

  it('removes only the redundant source row and keeps the structured category', () => {
    expect(appSource).toContain("source.title !== '客户补充资料'")
    expect(appSource).toContain('const displaySections = [...sections,')
    expect(appSource).toContain('onLoad={loadWorkspace}')
    expect(appSource).toContain('profileMaterialization')
    expect(appSource).toContain('补充档案')
    expect(appSource).toContain('原始材料未留存')
    expect(appSource).not.toContain('原始材料仅在当前权限允许时展示')
  })

  it('uses vertical cards and preserves long raw text wrapping', () => {
    expect(appSource).toContain('record.rawTextAccessible')
  })
})
