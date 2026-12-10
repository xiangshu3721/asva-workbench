import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

describe('customer input history UI contract', () => {
  it('places submission history after original materials and keeps field audit below it', () => {
    expect(appSource.indexOf('<details ref={evidenceDisclosureRef}')).toBeLessThan(appSource.indexOf('<CustomerInputHistory'))
    expect(appSource.indexOf('<CustomerInputHistory')).toBeLessThan(appSource.indexOf('<ProfileChangeHistory'))
    expect(appSource).toContain('资料已保存，请到档案变更历史里查询')
    expect(appSource).toContain('setWorkspaceSnapshot({ ...workspaceRef.current, sources: [source')
  })

  it('hides only the redundant supplementary profile section', () => {
    expect(appSource).toContain("const hiddenSupplementarySection = '客户补充信息'")
    expect(appSource).toContain('profileMaterialization')
    expect(appSource).toContain('补充档案')
  })
})
