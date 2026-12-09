import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildMigrationReport, parseMigrationFilename, parseMigrationHistory, parseMigrationPreview, parseSchemaAudit, schemaEvidence, validateMigrationFilenames } from './asva-migration-audit.mjs'

const migrationFiles = [
  '20261121150000_asva_ai_budget_rpc.sql',
  '20261122160000_asva_ai_budget_v_two_limits_and_monitoring.sql',
  '20261208120000_asva_customer_identity_guard.sql',
  '20261208150000_asva_ai_budget_queue.sql',
]

const schema = {
  relations: { asva_ai_budget_v1: true, asva_assessment_bindings: true },
  columns: [
    { table: 'asva_ai_budget_v1', column: 'input_tokens' },
    { table: 'asva_ai_budget_v1', column: 'output_tokens' },
    { table: 'asva_ai_budget_v1', column: 'estimated_cost_usd' },
    { table: 'asva_ai_budget_v1', column: 'completed_at' },
  ],
  indexes: [],
  functions: [
    { signature: 'asva_ai_budget_guard(request jsonb)', markers: { has_ai_budget_monitoring: true } },
  ],
}

describe('ASVA migration audit', () => {
  it('matches CloudBase CLI filename rules and rejects the old digit suffix names', () => {
    expect(parseMigrationFilename('20261208150000_asva_ai_budget_queue.sql')).toMatchObject({ version: '20261208150000', name: 'asva_ai_budget_queue' })
    expect(parseMigrationFilename('20261122160000_asva_ai_budget_v2_limits_and_monitoring.sql')).toBeNull()
    expect(validateMigrationFilenames(migrationFiles).invalid).toEqual([])
    expect(validateMigrationFilenames(['bad.sql']).invalid).toEqual(['bad.sql', 'no SQL migrations found'])
  })

  it('compares remote history by version without assuming a fixed pending list', () => {
    const history = parseMigrationHistory({ data: { remote: { total: 1, latestVersion: '20261121150000', items: [{ version: '20261121150000' }] }, local: migrationFiles.map((file) => parseMigrationFilename(file)), merged: migrationFiles.map((file) => ({ version: parseMigrationFilename(file).version, local: true, remote: file.startsWith('20261121150000') })) } })
    expect(history.remoteVersions).toEqual(['20261121150000'])
    expect(history.pending).toEqual(['20261122160000', '20261208120000', '20261208150000'])
    expect(history.remoteOnly).toEqual([])
  })

  it('parses CloudBase execute and dry-run envelopes without reading business rows', () => {
    const schemaPayload = { data: { Rows: [[JSON.stringify(schema)]] } }
    expect(parseSchemaAudit(schemaPayload)).toMatchObject({ relations: { asva_ai_budget_v1: true } })
    expect(parseMigrationPreview({ data: { executable: true, pending: [{ Version: '20261208150000', Name: 'asva_ai_budget_queue', Reason: 'not_applied' }], conflicts: [] } }).pending).toEqual([{ version: '20261208150000', name: 'asva_ai_budget_queue', reason: 'not_applied', status: '' }])
  })

  it('separates schema evidence from migration history and keeps unreconciled work unsafe', () => {
    const history = parseMigrationHistory({ data: { remote: { total: 0, items: [] }, local: migrationFiles.map((file) => parseMigrationFilename(file)), merged: migrationFiles.map((file) => ({ version: parseMigrationFilename(file).version, local: true, remote: false })) } })
    const report = buildMigrationReport({ filenames: validateMigrationFilenames(migrationFiles), history, preview: parseMigrationPreview({ data: { pending: migrationFiles.map((file) => ({ Version: parseMigrationFilename(file).version })), conflicts: [] } }), schema })
    expect(schemaEvidence(schema).map((item) => item.version)).toEqual(['20261121150000', '20261122160000'])
    expect(report.historyApplied).toEqual([])
    expect(report.schemaConfirmed.map((item) => item.version)).toEqual(['20261121150000', '20261122160000'])
    expect(report.pendingWithoutSchemaEvidence).toEqual(['20261208120000', '20261208150000'])
  })

  it('keeps workflow interpolation and release migration safety guards intact', () => {
    const auditWorkflow = readFileSync(new URL('../.github/workflows/asva-postgres-migrations.yml', import.meta.url), 'utf8')
    const releaseWorkflow = readFileSync(new URL('../.github/workflows/cloudbase-api-release.yml', import.meta.url), 'utf8')
    expect(auditWorkflow).not.toContain('\\${#files[@]}')
    expect(auditWorkflow).toContain('node scripts/asva-migration-audit.mjs gate')
    expect(releaseWorkflow).not.toContain('expectedPendingVersions')
    expect(releaseWorkflow).not.toMatch(/run: tcb db pg migration up -e .* --json\s*$/m)
    expect(releaseWorkflow).toContain('this workflow never applies migrations')
  })
})
