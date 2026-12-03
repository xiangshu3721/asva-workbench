import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const serverIndexPath = resolve(__dirname, '..', 'server', 'index.mjs')
const appPath = resolve(__dirname, 'App.tsx')
const visualizationPath = resolve(__dirname, 'AssessmentCardVisualization.tsx')

describe('V1.3 — share-url based navigation', () => {
  const appSource = readFileSync(appPath, 'utf8')

  it('frontend opens blank tab without noopener for navigation', () => {
    // Must open about:blank without noopener (so we get a reference to navigate)
    expect(appSource).toContain("window.open('about:blank', '_blank')")
    // Must NOT use noopener which causes null reference
    expect(appSource).not.toContain("window.open(openUrl, '_blank', 'noopener")
  })

  it('frontend calls share-url API with Bearer token for auth', () => {
    // Uses the existing authenticated API (not a direct URL with token)
    expect(appSource).toContain('getAssessmentShareUrl')
    // Navigates the already-opened tab to the share URL
    expect(appSource).toContain('newTab.location.href = result.shareUrl')
  })

  it('frontend disconnects opener for security after navigation', () => {
    expect(appSource).toContain('newTab.opener = null')
  })

  it('frontend closes blank tab on error', () => {
    expect(appSource).toContain('newTab.close()')
  })

  it('frontend does NOT put token in URL', () => {
    // Token stays in Authorization header via the API call
    expect(appSource).not.toContain('token=')
    expect(appSource).not.toContain('access_token=')
  })

  it('frontend does NOT use server-side 302 redirect endpoint', () => {
    // The open-original endpoint was removed — auth can't be carried via 302
    expect(appSource).not.toContain('/open-original')
  })
})

describe('V1.3 — server enrichment from snapshot', () => {
  const serverSource = readFileSync(serverIndexPath, 'utf8')

  it('server enriches preview from snapshot for existing reports', () => {
    expect(serverSource).toContain('enrichPreviewFromSnapshot')
    expect(serverSource).toContain('displayPayload')
  })

  it('server strips snapshot before sending to frontend', () => {
    // snapshot must not be returned to the client
    expect(serverSource).toContain("snapshot: _omit")
  })

  it('server still uses share-url endpoint (not open-original)', () => {
    expect(serverSource).toContain('/share-url')
    // open-original was removed
    expect(serverSource).not.toContain('/open-original')
  })
})

describe('V1.3 — frontend button rules', () => {
  const appSource = readFileSync(appPath, 'utf8')
  const visualizationSource = readFileSync(visualizationPath, 'utf8')

  it('frontend reads H5 capability from the unified registry', () => {
    expect(appSource).toContain('hasH5ShareCapability')
    expect(appSource).not.toContain('const H5_CAPABLE_ASSESSMENT_IDS')
  })

  it('frontend shows "查看原报告" whenever the binding has a stored source URL', () => {
    expect(appSource).toContain('{hasStoredUrl && (')
    expect(appSource).toContain('查看原报告')
  })

  it('frontend shows "补充原报告链接" for H5-capable reports without a stored URL', () => {
    expect(appSource).toContain('isH5Capable && !hasStoredUrl')
    expect(appSource).toContain('补充原报告链接')
  })

  it('frontend has AssessmentCardVisualization component', () => {
    expect(appSource).toContain('AssessmentCardVisualization')
    expect(visualizationSource).toContain('star-hexagram')
    expect(visualizationSource).toContain('beattie-gauge')
    expect(visualizationSource).toContain('sefs-radar')
  })

  it('SEFS radar uses SVG with fixed max score', () => {
    expect(visualizationSource).toContain('sefs-radar-svg')
    expect(visualizationSource).toContain('maxScorePerDim')
    // Must NOT normalize to current max
    expect(visualizationSource).not.toContain('axis.normalized')
  })

  it('Star uses SVG hexagram (two triangles)', () => {
    expect(visualizationSource).toContain('star-mark')
    expect(visualizationSource).toContain('polygon')
    expect(visualizationSource).toContain('points="50,8 86.4,71 13.6,71"')
  })
})

describe('V1.3 — SEFS adapter fix', () => {
  const adapterSource = readFileSync(resolve(__dirname, '..', 'server', 'assessment-adapters.mjs'), 'utf8')

  it('SEFS adapter reads from reportContent.viewModel (not just score/viewModel)', () => {
    expect(adapterSource).toContain("report.reportContent?.viewModel || report.score || report.viewModel")
  })

  it('SEFS adapter supports items array as alternative to dimensions', () => {
    expect(adapterSource).toContain('view.items')
  })

  it('SEFS adapter uses fixed max score per dimension (not current max)', () => {
    expect(adapterSource).toContain('dimMax')
    expect(adapterSource).toContain('maxScorePerDim')
    // Must NOT normalize to current max
    expect(adapterSource).not.toContain('Math.max(...sortedDims')
  })

  it('SEFS adapter preserves original dimension order for radar chart', () => {
    expect(adapterSource).toContain('orderedDims')
  })
})
