import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const migrationSql = readFileSync(new URL('../cloudbase/migrations/20261204200000_v_one_five_one_global_assessment_ai_default.sql', import.meta.url), 'utf8')

describe('ASVA global assessment AI policy migration', () => {
  it('seeds one consultation-only policy for all customers', () => {
    expect(migrationSql).toContain('assessment-ai-global-default-v1')
    expect(migrationSql).toContain("'ALL_CUSTOMERS_ALL_ACTIVE_ASSESSMENTS'")
    expect(migrationSql).toContain("'CUSTOMER_UNDERSTANDING_CONSULTATION'")
    expect(migrationSql).toContain("'GLOBAL_POLICY_ACTIVATED'")
  })

  it('checks customer-specific records before falling back to the global default', () => {
    const customerLookup = migrationSql.indexOf('FROM public.asva_assessment_customer_ai_consents c')
    const globalFallback = migrationSql.indexOf('IF v_consent IS NULL THEN')
    expect(customerLookup).toBeGreaterThan(-1)
    expect(globalFallback).toBeGreaterThan(customerLookup)
    expect(migrationSql).toContain("p.status = 'ACTIVE'")
    expect(migrationSql).toContain("OR COALESCE(v_consent->>'status', '') = 'REVOKED'")
  })

  it('does not backfill or rewrite historical report-level consent fields', () => {
    expect(migrationSql).not.toMatch(/UPDATE\s+public\.asva_assessment_bindings/i)
    expect(migrationSql).not.toMatch(/SET\s+customer_consent\s*=/i)
  })
})
