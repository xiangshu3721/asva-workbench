import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { assertReleaseSafe, buildMigrationReport, parseMigrationFilename, parseMigrationHistory, parseMigrationPreview, parseRemoteHistory, parseSchemaAudit, schemaEvidence, validateMigrationFilenames } from './asva-migration-audit.mjs'

const migrationFiles = [
  '20261121150000_asva_ai_budget_rpc.sql',
  '20261122160000_asva_ai_budget_v_two_limits_and_monitoring.sql',
  '20261208120000_asva_customer_identity_guard.sql',
  '20261208150000_asva_ai_budget_queue.sql',
]

const schema = {
  relations: { asva_ai_budget_v1: true, asva_assessment_bindings: true },
  columns: [
    { table: 'asva_ai_budget_v1', column: 'input_tokens', type: 'integer', nullable: 'NO' },
    { table: 'asva_ai_budget_v1', column: 'output_tokens', type: 'integer', nullable: 'NO' },
    { table: 'asva_ai_budget_v1', column: 'estimated_cost_usd', type: 'numeric', nullable: 'NO' },
    { table: 'asva_ai_budget_v1', column: 'completed_at', type: 'timestamptz', nullable: 'YES' },
  ],
  indexes: [],
  functions: [
    { name: 'asva_ai_budget_guard', args: 'request jsonb', signature: 'asva_ai_budget_guard(request jsonb)', returns: 'jsonb', securityDefiner: false, language: 'plpgsql', markers: { has_ai_budget_monitoring: true } },
  ],
}

const emptyRemoteHistory = { data: { remote: { total: 0, latestVersion: '', items: [] } } }

function historyPayload({ remoteVersions = [], localVersions = migrationFiles.map((file) => parseMigrationFilename(file).version) } = {}) {
  const remote = new Set(remoteVersions)
  const local = new Set(localVersions)
  const versions = [...new Set([...remote, ...local])].sort()
  return {
    data: {
      remote: { total: remote.size, latestVersion: [...remote].sort().at(-1) ?? '', items: [...remote].sort().map((version) => ({ version })) },
      local: [...local].sort().map((version) => ({ version })),
      merged: versions.map((version) => ({ version, local: local.has(version), remote: remote.has(version) })),
    },
  }
}

function previewPayload({ pending = [], applied = [], executable = true, conflicts = [] } = {}) {
  return { data: { executable, pending: pending.map((version) => ({ Version: version })), applied: applied.map((version) => ({ Version: version })), conflicts } }
}

describe('ASVA migration audit', () => {
  it('matches CloudBase CLI filename rules and rejects the old digit suffix names', () => {
    expect(parseMigrationFilename('20261208150000_asva_ai_budget_queue.sql')).toMatchObject({ version: '20261208150000', name: 'asva_ai_budget_queue' })
    expect(parseMigrationFilename('20261122160000_asva_ai_budget_v2_limits_and_monitoring.sql')).toBeNull()
    expect(validateMigrationFilenames(migrationFiles).invalid).toEqual([])
    expect(validateMigrationFilenames(['bad.sql']).invalid).toEqual(['bad.sql', 'no SQL migrations found'])
  })

  it('compares remote history by version without assuming a fixed pending list', () => {
    const history = parseMigrationHistory(historyPayload({ remoteVersions: ['20261121150000'] }), { data: { remote: { total: 1, latestVersion: '20261121150000', items: [{ version: '20261121150000' }] } } })
    expect(history.remoteVersions).toEqual(['20261121150000'])
    expect(history.pending).toEqual(['20261122160000', '20261208120000', '20261208150000'])
    expect(history.remoteOnly).toEqual([])
    expect(parseRemoteHistory({ data: { remote: { total: 1, latestVersion: '20261121150000', items: [{ version: '20261121150000' }] } } }).versions).toEqual(['20261121150000'])
  })

  it('parses CloudBase execute and dry-run envelopes without reading business rows', () => {
    const schemaPayload = { data: { Rows: [[JSON.stringify(schema)]] } }
    expect(parseSchemaAudit(schemaPayload)).toMatchObject({ relations: { asva_ai_budget_v1: true } })
    expect(parseMigrationPreview({ data: { executable: true, pending: [{ Version: '20261208150000', Name: 'asva_ai_budget_queue', Reason: 'not_applied' }], applied: [], conflicts: [] } }).pending).toEqual([{ version: '20261208150000', name: 'asva_ai_budget_queue', reason: 'not_applied', status: '' }])
  })

  it('separates schema evidence from migration history and keeps unreconciled work unsafe', () => {
    const history = parseMigrationHistory(historyPayload(), emptyRemoteHistory)
    const report = buildMigrationReport({ filenames: validateMigrationFilenames(migrationFiles), history, preview: parseMigrationPreview(previewPayload({ pending: migrationFiles.map((file) => parseMigrationFilename(file).version) })), schema })
    expect(schemaEvidence(schema).map((item) => item.version)).toEqual(['20261121150000', '20261122160000'])
    expect(report.historyApplied).toEqual([])
    expect(report.schemaEvidence.map((item) => item.version)).toEqual(['20261121150000', '20261122160000'])
    expect(report.pendingWithoutSchemaEvidence).toEqual(['20261208120000', '20261208150000'])
  })

  it('inherits V1.4.1 evidence from the V1.4.2 successor marker', () => {
    const successorSchema = {
      ...schema,
      functions: [{ ...schema.functions[0], name: 'asva_assessment_guard', args: 'request jsonb', signature: 'asva_assessment_guard(request jsonb)', markers: { has_assessment_v142: true } }],
    }
    const evidence = schemaEvidence(successorSchema).map((item) => item.version)
    expect(evidence).toContain('20261201120000')
    expect(evidence).toContain('20261201160000')
    expect(schemaEvidence(successorSchema).find((item) => item.version === '20261201120000')?.reason).toMatch(/successor/)
  })

  it('fails closed when migration history fields are missing or remote-only disagrees', () => {
    expect(() => parseMigrationHistory({ data: { remote: { total: 0, latestVersion: '' }, local: [], merged: [] } }, emptyRemoteHistory)).toThrow(/remote\.items/)
    expect(() => parseMigrationHistory({ data: { remote: { items: [], latestVersion: '' }, local: [], merged: [] } }, emptyRemoteHistory)).toThrow(/remote\.total/)
    expect(() => parseMigrationHistory({ data: { remote: { total: 0, items: [] }, local: [], merged: [] } }, emptyRemoteHistory)).toThrow(/remote\.latestVersion/)
    const full = historyPayload({ remoteVersions: ['20261121150000'], localVersions: [] })
    expect(() => parseMigrationHistory(full, emptyRemoteHistory)).toThrow(/remote-only migration history/)
    expect(() => parseMigrationHistory({ data: { remote: { total: 0, latestVersion: '', items: [] }, local: [] } }, emptyRemoteHistory)).toThrow(/merged/)
    expect(() => parseMigrationHistory({ data: { remote: { total: 1, latestVersion: '20261121150000', items: [{ version: '20261121150000' }] }, local: [], merged: [] } }, { data: { remote: { total: 1, latestVersion: '20261121150000', items: [{ version: '20261121150000' }] } } })).toThrow(/merged does not cover/)
  })

  it('fails closed for malformed preview and schema audit input', () => {
    expect(() => parseMigrationPreview({ data: { executable: true, conflicts: [] } })).toThrow(/pending/)
    expect(() => parseMigrationPreview({ data: { executable: true, pending: [], applied: [] } })).toThrow(/conflicts/)
    expect(() => parseMigrationPreview({ data: { pending: [], applied: [], conflicts: [] } })).toThrow(/executable/)
    for (const field of ['relations', 'columns', 'indexes', 'functions']) {
      const incomplete = { relations: {}, columns: [], indexes: [], functions: [] }
      delete incomplete[field]
      expect(() => parseSchemaAudit({ data: incomplete })).toThrow(new RegExp(field))
    }
    expect(() => parseSchemaAudit({ data: { relations: {}, columns: [], indexes: [], functions: [] } })).not.toThrow()
  })

  it('blocks when remote history and schema evidence disagree in either direction', () => {
    const version = '20261121150000'
    const appliedReport = buildMigrationReport({
      filenames: validateMigrationFilenames([`${version}_asva_ai_budget_rpc.sql`]),
      history: parseMigrationHistory(historyPayload({ remoteVersions: [version], localVersions: [version] }), { data: { remote: { total: 1, latestVersion: version, items: [{ version }] } } }),
      preview: parseMigrationPreview(previewPayload({ applied: [version] })),
      schema: { relations: {}, columns: [], indexes: [], functions: [] },
    })
    expect(appliedReport.schemaMissingForHistory).toEqual([version])
    expect(() => assertReleaseSafe(appliedReport)).toThrow(/missing schema evidence/)

    const schemaEvidenceReport = buildMigrationReport({
      filenames: validateMigrationFilenames([`${version}_asva_ai_budget_rpc.sql`]),
      history: parseMigrationHistory(historyPayload({ localVersions: [version] }), emptyRemoteHistory),
      preview: parseMigrationPreview(previewPayload({ pending: [version] })),
      schema,
    })
    expect(schemaEvidenceReport.historyMissingForSchema.map((item) => item.version)).toEqual([version])
    expect(() => assertReleaseSafe(schemaEvidenceReport)).toThrow(/missing from remote history/)
  })

  it('accepts only a fully consistent, explicitly executable audit', () => {
    expect(assertReleaseSafe({
      filenameErrors: [],
      remoteOnly: [],
      localRuleMissing: [],
      schemaMissingForHistory: [],
      historyMissingForSchema: [],
      pendingByHistory: [],
      previewExecutable: true,
      previewPending: [],
      previewApplied: [],
      remoteVersions: [],
      previewConflicts: [],
    })).toBe(true)
  })

  it('keeps workflow interpolation and release migration safety guards intact', () => {
    const auditWorkflow = readFileSync(new URL('../.github/workflows/asva-postgres-migrations.yml', import.meta.url), 'utf8')
    const releaseWorkflow = readFileSync(new URL('../.github/workflows/cloudbase-api-release.yml', import.meta.url), 'utf8')
    expect(auditWorkflow).not.toContain('\\${#files[@]}')
    expect(auditWorkflow).toContain('node scripts/asva-migration-audit.mjs gate')
    expect(auditWorkflow).toContain('--remote-history-file "$RUNNER_TEMP/asva-remote-migration-history.json"')
    expect(releaseWorkflow).not.toContain('expectedPendingVersions')
    expect(releaseWorkflow).not.toMatch(/run: tcb db pg migration up -e .* --json\s*$/m)
    expect(releaseWorkflow).toContain('--remote-history-file "$RUNNER_TEMP/asva-remote-migration-history.json"')
    expect(releaseWorkflow).toContain('this workflow never applies migrations')
  })
})
