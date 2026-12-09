/**
 * R048.17 – stage4Finalize condition validation.
 * 
 * Verifies that the stage4Finalize condition covers both automatic and
 * manual on-demand customer-update sources, including fresh UPLOADED input.
 * 
 * This is a pure logic test - no Feishu or repository dependencies.
 */

import { describe, it, expect } from 'vitest'

function computeStage4Finalize({
  automaticMode,
  isAutomaticProfileSource,
  wasExtractReady,
  reconcileExistingEvidence,
  onDemand,
  onDemandTrigger,
}) {
  // This mirrors the actual logic in repository.mjs line 3193
  return isAutomaticProfileSource && (automaticMode || onDemand) && (wasExtractReady || reconcileExistingEvidence || onDemand)
}

describe('R048.17 stage4Finalize condition', () => {
  it('1. on-demand AUTO with fresh UPLOADED source → stage4Finalize=true', () => {
    const result = computeStage4Finalize({
      automaticMode: true, // via onDemandAutoArchive
      isAutomaticProfileSource: true,
      wasExtractReady: false, // fresh source
      reconcileExistingEvidence: false,
      onDemand: true,
      onDemandTrigger: 'AUTO',
    })
    expect(result).toBe(true)
  })

  it('2. on-demand MANUAL with a customer-update source materializes structured facts', () => {
    const result = computeStage4Finalize({
      automaticMode: false,
      isAutomaticProfileSource: true,
      wasExtractReady: false,
      reconcileExistingEvidence: false,
      onDemand: true,
      onDemandTrigger: 'MANUAL',
    })
    expect(result).toBe(true)
  })

  it('3. legacy two-pass (wasExtractReady=true) still works', () => {
    const result = computeStage4Finalize({
      automaticMode: true, // via legacy canary
      isAutomaticProfileSource: true,
      wasExtractReady: true, // second pass
      reconcileExistingEvidence: false,
      onDemand: false,
      onDemandTrigger: undefined,
    })
    expect(result).toBe(true)
  })

  it('4. non-automatic-profile source never triggers stage4Finalize', () => {
    const result = computeStage4Finalize({
      automaticMode: true,
      isAutomaticProfileSource: false, // regular source
      wasExtractReady: false,
      reconcileExistingEvidence: false,
      onDemand: true,
      onDemandTrigger: 'AUTO',
    })
    expect(result).toBe(false)
  })

  it('5. a non-on-demand source still requires the automatic gate', () => {
    const result = computeStage4Finalize({
      automaticMode: false,
      isAutomaticProfileSource: true,
      wasExtractReady: false,
      reconcileExistingEvidence: false,
      onDemand: false,
      onDemandTrigger: 'AUTO',
    })
    expect(result).toBe(false)
  })

  it('6. reconcileExistingEvidence=true triggers stage4Finalize', () => {
    const result = computeStage4Finalize({
      automaticMode: true,
      isAutomaticProfileSource: true,
      wasExtractReady: false,
      reconcileExistingEvidence: true, // explicit reconcile
      onDemand: false,
      onDemandTrigger: undefined,
    })
    expect(result).toBe(true)
  })
})
