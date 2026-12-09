import { readFile, writeFile } from 'node:fs/promises'

export const MIGRATION_FILENAME_PATTERN = /^(\d{14})_([a-z_]+)\.sql$/

export function parseMigrationFilename(file) {
  const name = String(file || '').split('/').pop()
  const match = MIGRATION_FILENAME_PATTERN.exec(name)
  if (!match) return null
  return { version: match[1], name: match[2], file: name }
}

export function validateMigrationFilenames(files) {
  const migrations = []
  const invalid = []
  const versions = new Map()
  for (const file of [...files].sort()) {
    const parsed = parseMigrationFilename(file)
    if (!parsed) {
      invalid.push(String(file))
      continue
    }
    if (versions.has(parsed.version)) {
      invalid.push(`${parsed.file} (duplicate version of ${versions.get(parsed.version)})`)
      continue
    }
    versions.set(parsed.version, parsed.file)
    migrations.push(parsed)
  }
  if (!migrations.length) invalid.push('no SQL migrations found')
  return { migrations: migrations.sort((a, b) => a.version.localeCompare(b.version)), invalid }
}

function unwrap(value) {
  let current = value
  for (let i = 0; i < 4; i += 1) {
    if (typeof current !== 'string') return current
    const trimmed = current.trim()
    if (!trimmed) return current
    try { current = JSON.parse(trimmed) } catch { return current }
  }
  return current
}

function dataOf(payload) {
  return unwrap(payload)?.data ?? unwrap(payload)
}

export function parseMigrationHistory(payload) {
  const data = dataOf(payload) || {}
  const remoteItems = Array.isArray(data.remote?.items) ? data.remote.items : []
  const localItems = Array.isArray(data.local) ? data.local : []
  const merged = Array.isArray(data.merged) ? data.merged : []
  const remoteVersions = new Set(remoteItems.map((item) => String(item.version ?? item.Version ?? '')).filter(Boolean))
  const localVersions = new Set(localItems.map((item) => String(item.version ?? item.Version ?? '')).filter(Boolean))
  const pending = merged
    .filter((item) => item.local === true && item.remote !== true)
    .map((item) => String(item.version ?? item.Version ?? ''))
    .filter(Boolean)
  const remoteOnly = merged
    .filter((item) => item.local !== true && item.remote === true)
    .map((item) => String(item.version ?? item.Version ?? ''))
    .filter(Boolean)
  return {
    remoteTotal: Number(data.remote?.total ?? remoteItems.length ?? 0),
    remoteLatestVersion: String(data.remote?.latestVersion ?? ''),
    remoteVersions: [...remoteVersions].sort(),
    localVersions: [...localVersions].sort(),
    pending: [...new Set(pending)].sort(),
    remoteOnly: [...new Set(remoteOnly)].sort(),
    merged,
  }
}

export function parseMigrationPreview(payload) {
  const data = dataOf(payload) || {}
  return {
    executable: data.executable !== false,
    pending: Array.isArray(data.pending) ? data.pending.map((item) => ({
      version: String(item.Version ?? item.version ?? ''),
      name: String(item.Name ?? item.name ?? ''),
      reason: String(item.Reason ?? item.reason ?? ''),
      status: String(item.Status ?? item.status ?? ''),
    })) : [],
    applied: Array.isArray(data.applied) ? data.applied : [],
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  }
}

export function parseSchemaAudit(payload) {
  let current = dataOf(payload)
  if (current?.Rows?.[0]) current = unwrap(current.Rows[0])
  if (Array.isArray(current)) current = unwrap(current[0])
  if (current?.audit) current = unwrap(current.audit)
  if (Array.isArray(current)) current = unwrap(current[0])
  if (typeof current === 'string') current = unwrap(current)
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('Production schema audit did not return an object')
  return {
    relations: current.relations && typeof current.relations === 'object' ? current.relations : {},
    columns: Array.isArray(current.columns) ? current.columns : [],
    indexes: Array.isArray(current.indexes) ? current.indexes : [],
    functions: Array.isArray(current.functions) ? current.functions : [],
  }
}

function hasRelation(schema, name) {
  return schema.relations?.[name] === true || schema.relations?.[name] === 'true'
}

function hasColumn(schema, table, column) {
  return schema.columns.some((item) => item.table === table && item.column === column)
}

function hasFunction(schema, signature) {
  return schema.functions.some((item) => item.signature === signature || `${item.name}(${item.args})` === signature)
}

function hasMarker(schema, marker) {
  return schema.functions.some((item) => Object.entries(item.markers || {}).some(([key, value]) => key === marker && value === true))
}

export const SCHEMA_EVIDENCE_RULES = [
  { version: '20261121150000', reason: 'budget table and guard RPC exist', check: (s) => hasRelation(s, 'asva_ai_budget_v1') && hasFunction(s, 'asva_ai_budget_guard(request jsonb)') },
  { version: '20261122160000', reason: 'budget monitoring columns and guard marker exist', check: (s) => hasColumn(s, 'asva_ai_budget_v1', 'input_tokens') && hasColumn(s, 'asva_ai_budget_v1', 'output_tokens') && hasColumn(s, 'asva_ai_budget_v1', 'estimated_cost_usd') && hasColumn(s, 'asva_ai_budget_v1', 'completed_at') && hasMarker(s, 'has_ai_budget_monitoring') },
  { version: '20261124180000', reason: 'assessment binding/event tables and guard RPC exist', check: (s) => hasRelation(s, 'asva_assessment_bindings') && hasRelation(s, 'asva_assessment_events') && hasFunction(s, 'asva_assessment_guard(request jsonb)') },
  { version: '20261125200000', reason: 'encrypted share URL column and share-url marker exist', check: (s) => hasColumn(s, 'asva_assessment_bindings', 'encrypted_share_url') && hasMarker(s, 'has_assessment_share_url') },
  { version: '20261126120000', reason: 'configuration table and encryption-key marker exist', check: (s) => hasRelation(s, 'asva_config') && hasMarker(s, 'has_assessment_encryption_config') },
  { version: '20261128100000', reason: 'assessment list snapshot marker exists', check: (s) => hasMarker(s, 'has_assessment_snapshot_list') },
  { version: '20261130190000', reason: 'assessment preview repair marker exists', check: (s) => hasMarker(s, 'has_assessment_repair_preview') },
  { version: '20261201120000', reason: 'v1.4.1 marker remains in the deployed function', check: (s) => hasMarker(s, 'has_assessment_v141') },
  { version: '20261201160000', reason: 'v1.4.2 marker exists in the deployed function', check: (s) => hasMarker(s, 'has_assessment_v142') },
  { version: '20261204120000', reason: 'customer consent tables exist', check: (s) => hasRelation(s, 'asva_assessment_customer_ai_consents') && hasRelation(s, 'asva_assessment_customer_ai_consent_events') },
  { version: '20261204200000', reason: 'global assessment policy tables exist', check: (s) => hasRelation(s, 'asva_assessment_global_ai_policy') && hasRelation(s, 'asva_assessment_global_ai_policy_events') },
  { version: '20261208120000', reason: 'customer identity table and guard RPC exist', check: (s) => hasRelation(s, 'asva_customer_identity_v1') && hasFunction(s, 'asva_customer_identity_guard(request jsonb)') },
  { version: '20261208130000', reason: 'identity operation table and recovery marker exist', check: (s) => hasRelation(s, 'asva_customer_identity_operation_v1') && hasMarker(s, 'has_identity_operation') },
  { version: '20261208150000', reason: 'AI budget queue RPC exists', check: (s) => hasFunction(s, 'asva_ai_budget_guard_queue(request jsonb)') && hasMarker(s, 'has_ai_budget_queue') },
]

export function schemaEvidence(schema) {
  return SCHEMA_EVIDENCE_RULES.filter((rule) => rule.check(schema)).map(({ version, reason }) => ({ version, reason }))
}

export function buildMigrationReport({ filenames, history, preview, schema }) {
  const localVersions = new Set(filenames.migrations.map((item) => item.version))
  const historyApplied = history.remoteVersions.filter((version) => localVersions.has(version))
  const pendingByHistory = history.pending.filter((version) => localVersions.has(version))
  const schemaConfirmed = schemaEvidence(schema).filter((item) => pendingByHistory.includes(item.version))
  const schemaConfirmedVersions = new Set(schemaConfirmed.map((item) => item.version))
  return {
    filenameErrors: filenames.invalid,
    localVersions: [...localVersions].sort(),
    historyApplied,
    pendingByHistory,
    remoteOnly: history.remoteOnly,
    schemaConfirmed,
    pendingWithoutSchemaEvidence: pendingByHistory.filter((version) => !schemaConfirmedVersions.has(version)),
    previewPending: preview.pending.map((item) => item.version).filter(Boolean).sort(),
    previewConflicts: preview.conflicts,
    previewExecutable: preview.executable,
    remoteTotal: history.remoteTotal,
    remoteLatestVersion: history.remoteLatestVersion,
  }
}

export function assertReleaseSafe(report) {
  const failures = []
  if (report.filenameErrors.length) failures.push(`invalid migration filenames: ${report.filenameErrors.join(', ')}`)
  if (report.remoteOnly.length) failures.push(`remote migrations missing locally: ${report.remoteOnly.join(', ')}`)
  if (report.pendingByHistory.length) failures.push(`unreconciled migrations: ${report.pendingByHistory.join(', ')}`)
  if (!report.previewExecutable) failures.push('CloudBase migration preview is not executable')
  if (JSON.stringify(report.previewPending) !== JSON.stringify(report.pendingByHistory)) failures.push('CloudBase history and dry-run pending sets differ')
  if (report.previewConflicts.length) failures.push('CloudBase migration preview reported conflicts')
  if (failures.length) throw new Error(`Production migration gate failed: ${failures.join('; ')}`)
  return true
}

async function readJson(file) {
  const source = await readFile(file, 'utf8')
  const jsonStart = source.indexOf('{')
  if (jsonStart < 0) throw new Error(`Expected JSON in ${file}`)
  return JSON.parse(source.slice(jsonStart))
}

async function main() {
  const [, , command, ...args] = process.argv
  if (command === 'validate') {
    const files = args.filter((item) => item.endsWith('.sql'))
    const result = validateMigrationFilenames(files)
    console.log(JSON.stringify(result, null, 2))
    if (result.invalid.length) process.exitCode = 1
    return
  }
  const arg = (name) => { const index = args.indexOf(name); return index < 0 ? '' : args[index + 1] || '' }
  if (command === 'report' || command === 'gate') {
    const history = parseMigrationHistory(await readJson(arg('--history-file')))
    const preview = parseMigrationPreview(await readJson(arg('--preview-file')))
    const schema = parseSchemaAudit(await readJson(arg('--schema-file')))
    const filenames = validateMigrationFilenames((await readFile(arg('--migration-list'), 'utf8')).split('\n').filter(Boolean))
    const report = buildMigrationReport({ filenames, history, preview, schema })
    const outputFile = arg('--output-file')
    if (outputFile) await writeFile(outputFile, JSON.stringify(report, null, 2), { mode: 0o600 })
    console.log(JSON.stringify(report, null, 2))
    if (command === 'gate') assertReleaseSafe(report)
    return
  }
  throw new Error('Usage: node scripts/asva-migration-audit.mjs validate <migration files...> | report|gate --history-file <json> --preview-file <json> --schema-file <json> --migration-list <file> [--output-file <file>]')
}

if (import.meta.url === new URL(process.argv[1], 'file:').href) main().catch((error) => { console.error(error.message); process.exitCode = 1 })
