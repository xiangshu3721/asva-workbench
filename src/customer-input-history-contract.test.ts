import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

describe('customer input history UI contract', () => {
  it('places submission history after original materials and keeps field audit below it', () => {
    expect(appSource.indexOf('<details ref={evidenceDisclosureRef}')).toBeLessThan(appSource.indexOf('<CustomerInputHistory'))
    expect(appSource).not.toContain('<ProfileChangeHistory')
    expect(appSource).toContain('资料已保存，请到档案变更历史里查询')
    expect(appSource).toContain('setWorkspaceSnapshot({ ...workspaceRef.current, sources: [source')
  })

  it('removes only the redundant source row and keeps the structured category', () => {
    expect(appSource).toContain("source.title !== '客户补充资料'")
    expect(appSource).toContain('const displaySections = [...sections,')
    expect(appSource).toContain('onLoad={loadWorkspace}')
    expect(appSource).toContain('profileMaterialization')
    expect(appSource).toContain('补充档案')
  })
})
