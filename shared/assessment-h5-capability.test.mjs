import { describe, expect, it } from 'vitest'
import { hasH5ShareCapability, H5_CAPABLE_ASSESSMENT_IDS } from './assessment-h5-capability.mjs'

describe('V1.3 — H5 share capability', () => {
  it('star has H5 share capability', () => {
    expect(hasH5ShareCapability('star')).toBe(true)
  })

  it('all 6 beattie assessments have H5 share capability', () => {
    const beattieIds = [
      'beattie-emotional-health',
      'beattie-anger',
      'beattie-fear',
      'beattie-drama',
      'beattie-guilt',
      'beattie-grief',
    ]
    for (const id of beattieIds) {
      expect(hasH5ShareCapability(id)).toBe(true)
    }
  })

  it('uses one H5 share-capability registry for all confirmed share-report pages', () => {
    expect(H5_CAPABLE_ASSESSMENT_IDS.size).toBe(16)
    for (const id of ['scl90', 'pdq4', 'loves5', 'holland', 'zhenai', 'sensmap', 'ecr', 'root']) expect(hasH5ShareCapability(id)).toBe(true)
  })

  it('ECR and root journey both use their verified report share links', () => {
    expect(hasH5ShareCapability('ecr')).toBe(true)
    expect(hasH5ShareCapability('root')).toBe(true)
  })

  it('sefs has H5 share capability (real H5 report exists)', () => {
    expect(hasH5ShareCapability('sefs')).toBe(true)
  })

  it('unknown assessment IDs do NOT have H5 share capability', () => {
    expect(hasH5ShareCapability('unknown-assessment')).toBe(false)
    expect(hasH5ShareCapability('')).toBe(false)
  })
})
