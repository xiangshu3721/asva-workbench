import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

describe('independent AI view contract', () => {
  it('starts all three view reads on customer detail entry', () => {
    expect(appSource).toContain('Promise.all([loadOneLineUnderstanding(), loadUnderstanding(), loadSalesUnderstanding()])')
  })

  it('uses separate cache keys and refresh handlers for each view', () => {
    expect(appSource).toContain('customerOneLineUnderstandingCacheKey')
    expect(appSource).toContain('customerUnderstandingCacheKey')
    expect(appSource).toContain('customerSalesUnderstandingCacheKey')
    expect(appSource).toContain('onRefreshOneLineUnderstanding(requestCustomerId, force)')
    expect(appSource).toContain('onRefreshUnderstanding(requestCustomerId, force)')
    expect(appSource).toContain('onRefreshSalesUnderstanding(requestCustomerId, force)')
  })

  it('does not clear previous sales results when a refresh fails', () => {
    expect(appSource).toContain("error: `重新整理失败：${error instanceof Error ? error.message : '请求未完成'}`")
    expect(appSource).toContain('value: response, loading: false, error: \'\'')
  })
})
