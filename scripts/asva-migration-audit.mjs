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

function objectValue(value, label) {
  const current = unwrap(value)
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error(`${label} must be a JSON object`)
  return current
}

function dataOf(payload, label) {
  const root = objectValue(payload, label)
  return Object.prototype.hasOwnProperty.call(root, 'data') ? objectValue(root.data, `${label}.data`) : root
}

function requiredArray(value, label) {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value
}

function requiredVersion(item, label) {
  const record = objectValue(item, label)
  const version = String(record.version ?? record.Version ?? '')
  if (!/^\d{14}$/.test(version)) throw new Error(`${label}.version must be a 14-digit migration version`)
  return version
}

function uniqueVersions(items, label) {
  const versions = items.map((item, index) => requiredVersion(item, `${label}[${index}]`))
  if (new Set(versions).size !== versions.length) throw new Error(`${label} contains duplicate migration versions`)
  return versions
}

export function parseRemoteHistory(payload) {
  const data = dataOf(payload, 'remote migration history')
  if (!data.remote || typeof data.remote !== 'object' || Array.isArray(data.remote)) throw new Error('remote migration history.remote is required')
  if (!Object.prototype.hasOwnProperty.call(data.remote, 'items')) throw new Error('remote migration history.remote.items is required')
  if (!Object.prototype.hasOwnProperty.call(data.remote, 'total')) throw new Error('remote migration history.remote.total is required')
  if (!Object.prototype.hasOwnProperty.call(data.remote, 'latestVersion')) throw new Error('remote migration history.remote.latestVersion is required')
  const remoteItems = requiredArray(data.remote.items, 'remote migration history.remote.items')
  if (!Number.isInteger(data.remote.total) || data.remote.total < 0) throw new Error('remote migration history.remote.total must be a non-negative integer')
  if (data.remote.total !== remoteItems.length) throw new Error('remote migration history.remote.total does not match remote.items')
  if (typeof data.remote.latestVersion !== 'string') throw new Error('remote migration history.remote.latestVersion must be a string')
  const versions = uniqueVersions(remoteItems, 'remote migration history.remote.items').sort()
  if (versions.length && data.remote.latestVersion !== versions.at(-1)) throw new Error('remote migration history.remote.latestVersion does not match remote.items')
  if (!versions.length && data.remote.latestVersion !== '') throw new Error('remote migration history.remote.latestVersion must be empty when remote.items is empty')
  return { total: data.remote.total, latestVersion: data.remote.latestVersion, versions }
}

export function parseMigrationHistory(payload, remoteOnlyPayload) {
  const data = dataOf(payload, 'migration history')
  if (!data.remote || typeof data.remote !== 'object' || Array.isArray(data.remote)) throw new Error('migration history.remote is required')
  if (!Object.prototype.hasOwnProperty.call(data.remote, 'items')) throw new Error('migration history.remote.items is required')
  if (!Object.prototype.hasOwnProperty.call(data.remote, 'total')) throw new Error('migration history.remote.total is required')
  if (!Object.prototype.hasOwnProperty.call(data.remote, 'latestVersion')) throw new Error('migration history.remote.latestVersion is required')
  if (!Object.prototype.hasOwnProperty.call(data, 'local')) throw new Error('migration history.local is required')
  if (!Object.prototype.hasOwnProperty.call(data, 'merged')) throw new Error('migration history.merged is required')
  const remoteItems = requiredArray(data.remote.items, 'migration history.remote.items')
  const localItems = requiredArray(data.local, 'migration history.local')
  const merged = requiredArray(data.merged, 'migration history.merged')
  if (!Number.isInteger(data.remote.total) || data.remote.total < 0) throw new Error('migration history.remote.total must be a non-negative integer')
  if (data.remote.total !== remoteItems.length) throw new Error('migration history.remote.total does not match remote.items')
  if (typeof data.remote.latestVersion !== 'string') throw new Error('migration history.remote.latestVersion must be a string')
  const remoteVersionList = uniqueVersions(remoteItems, 'migration history.remote.items').sort()
  if (remoteVersionList.length && data.remote.latestVersion !== remoteVersionList.at(-1)) throw new Error('migration history.remote.latestVersion does not match remote.items')
  if (!remoteVersionList.length && data.remote.latestVersion !== '') throw new Error('migration history.remote.latestVersion must be empty when remote.items is empty')
  const remoteVersions = new Set(remoteVersionList)
  const localVersions = new Set(uniqueVersions(localItems, 'migration history.local'))
  const mergedVersions = []
  for (const [index, item] of merged.entries()) {
    const record = objectValue(item, `migration history.merged[${index}]`)
    const version = requiredVersion(record, `migration history.merged[${index}]`)
    if (typeof record.local !== 'boolean' || typeof record.remote !== 'boolean') throw new Error(`migration history.merged[${index}] local/remote flags are required booleans`)
    const expectedLocal = localVersions.has(version)
    const expectedRemote = remoteVersions.has(version)
    if (record.local !== expectedLocal || record.remote !== expectedRemote) throw new Error(`migration history.merged[${index}] does not match local/remote history`)
    mergedVersions.push(version)
  }
  const expectedMerged = [...new Set([...localVersions, ...remoteVersions])].sort()
  if (new Set(mergedVersions).size !== mergedVersions.length || JSON.stringify([...mergedVersions].sort()) !== JSON.stringify(expectedMerged)) throw new Error('migration history.merged does not cover local and remote versions exactly')
  const remoteOnlyHistory = parseRemoteHistory(remoteOnlyPayload)
  if (JSON.stringify(remoteOnlyHistory.versions) !== JSON.stringify([...remoteVersions].sort())) throw new Error('remote-only migration history does not match migration history.remote.items')
  const pending = merged
    .filter((item) => item.local === true && item.remote !== true)
    .map((item) => requiredVersion(item, 'migration history.merged'))
  const remoteOnlyVersions = merged
    .filter((item) => item.local !== true && item.remote === true)
    .map((item) => requiredVersion(item, 'migration history.merged'))
  return {
    remoteTotal: data.remote.total,
    remoteLatestVersion: data.remote.latestVersion,
    remoteVersions: [...remoteVersions].sort(),
    localVersions: [...localVersions].sort(),
    pending: pending.sort(),
    remoteOnly: remoteOnlyVersions.sort(),
    remoteOnlyVersions: remoteOnlyHistory.versions,
    merged,
  }
}

export function parseMigrationPreview(payload) {
  const data = dataOf(payload, 'migration preview')
  if (typeof data.executable !== 'boolean') throw new Error('migration preview.executable is required and must be boolean')
  if (!Object.prototype.hasOwnProperty.call(data, 'pending')) throw new Error('migration preview.pending is required')
  if (!Object.prototype.hasOwnProperty.call(data, 'applied')) throw new Error('migration preview.applied is required')
  if (!Object.prototype.hasOwnProperty.call(data, 'conflicts')) throw new Error('migration preview.conflicts is required')
  const pending = requiredArray(data.pending, 'migration preview.pending')
  const applied = requiredArray(data.applied, 'migration preview.applied')
  const conflicts = requiredArray(data.conflicts, 'migration preview.conflicts')
  return {
    executable: data.executable,
    pending: pending.map((item, index) => ({
      version: requiredVersion(item, `migration preview.pending[${index}]`),
      name: String(item.Name ?? item.name ?? ''),
      reason: String(item.Reason ?? item.reason ?? ''),
      status: String(item.Status ?? item.status ?? ''),
    })),
    applied: applied.map((item, index) => requiredVersion(item, `migration preview.applied[${index}]`)).sort(),
    conflicts,
  }
}

export function parseSchemaAudit(payload) {
  let current = dataOf(payload, 'schema audit')
  if (current?.Rows?.[0]) current = unwrap(current.Rows[0])
  if (Array.isArray(current)) current = unwrap(current[0])
  if (current?.audit) current = unwrap(current.audit)
  if (Array.isArray(current)) current = unwrap(current[0])
  if (typeof current === 'string') current = unwrap(current)
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('Production schema audit did not return an object')
  for (const field of ['relations', 'columns', 'indexes', 'functions']) {
    if (!Object.prototype.hasOwnProperty.call(current, field)) throw new Error(`Production schema audit.${field} is required`)
  }
  if (!current.relations || typeof current.relations !== 'object' || Array.isArray(current.relations)) throw new Error('Production schema audit.relations must be an object')
  const columns = requiredArray(current.columns, 'Production schema audit.columns')
  const indexes = requiredArray(current.indexes, 'Production schema audit.indexes')
  const functions = requiredArray(current.functions, 'Production schema audit.functions')
  for (const [index, item] of columns.entries()) {
    const record = objectValue(item, `Production schema audit.columns[${index}]`)
    if (!record.table || !record.column || !record.type || !record.nullable) throw new Error(`Production schema audit.columns[${index}] is incomplete`)
  }
  for (const [index, item] of indexes.entries()) {
    const record = objectValue(item, `Production schema audit.indexes[${index}]`)
    if (!record.table || !record.name || !record.definition) throw new Error(`Production schema audit.indexes[${index}] is incomplete`)
  }
  for (const [index, item] of functions.entries()) {
    const record = objectValue(item, `Production schema audit.functions[${index}]`)
    if (!record.name || !record.args || !record.signature || !record.returns || typeof record.securityDefiner !== 'boolean' || !record.language || !record.markers || typeof record.markers !== 'object' || Array.isArray(record.markers)) throw new Error(`Production schema audit.functions[${index}] is incomplete`)
  }
  return { relations: current.relations, columns, indexes, functions }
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
  // V1.4.2 deliberately replaces every V1.4.1 marker in the deployed RPC.
  // Treat the successor marker as evidence for both migrations; otherwise a
  // valid upgrade is incorrectly reported as a missing V1.4.1 side effect.
  { version: '20261201120000', reason: 'v1.4.1 marker or its v1.4.2 successor exists in the deployed function', check: (s) => hasMarker(s, 'has_assessment_v141') || hasMarker(s, 'has_assessment_v142') },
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
  const schemaEvidenceItems = schemaEvidence(schema).filter((item) => localVersions.has(item.version))
  const schemaEvidenceVersions = new Set(schemaEvidenceItems.map((item) => item.version))
  const historyApplied = history.remoteVersions.filter((version) => localVersions.has(version))
  const pendingByHistory = history.pending.filter((version) => localVersions.has(version))
  const schemaMissingForHistory = historyApplied.filter((version) => !schemaEvidenceVersions.has(version))
  const historyMissingForSchema = schemaEvidenceItems.filter((item) => !history.remoteVersions.includes(item.version))
  const localRuleMissing = [...localVersions].filter((version) => !SCHEMA_EVIDENCE_RULES.some((rule) => rule.version === version)).sort()
  return {
    filenameErrors: filenames.invalid,
    localVersions: [...localVersions].sort(),
    historyApplied,
    pendingByHistory,
    remoteOnly: history.remoteOnly,
    schemaEvidence: schemaEvidenceItems,
    schemaMissingForHistory,
    historyMissingForSchema,
    localRuleMissing,
    pendingWithoutSchemaEvidence: pendingByHistory.filter((version) => !schemaEvidenceVersions.has(version)),
    previewPending: preview.pending.map((item) => item.version).filter(Boolean).sort(),
    previewApplied: preview.applied,
    previewConflicts: preview.conflicts,
    previewExecutable: preview.executable,
    remoteVersions: history.remoteVersions,
    remoteTotal: history.remoteTotal,
    remoteLatestVersion: history.remoteLatestVersion,
  }
}

export function assertReleaseSafe(report) {
  const failures = []
  if (report.filenameErrors.length) failures.push(`invalid migration filenames: ${report.filenameErrors.join(', ')}`)
  if (report.remoteOnly.length) failures.push(`remote migrations missing locally: ${report.remoteOnly.join(', ')}`)
  if (report.localRuleMissing.length) failures.push(`local migrations missing schema evidence rules: ${report.localRuleMissing.join(', ')}`)
  if (report.schemaMissingForHistory.length) failures.push(`remote history migrations missing schema evidence: ${report.schemaMissingForHistory.join(', ')}`)
  if (report.historyMissingForSchema.length) failures.push(`schema evidence missing from remote history: ${report.historyMissingForSchema.map((item) => item.version).join(', ')}`)
  if (report.pendingByHistory.length) failures.push(`unreconciled migrations: ${report.pendingByHistory.join(', ')}`)
  if (!report.previewExecutable) failures.push('CloudBase migration preview is not executable')
  if (JSON.stringify(report.previewPending) !== JSON.stringify(report.pendingByHistory)) failures.push('CloudBase history and dry-run pending sets differ')
  if (JSON.stringify(report.previewApplied) !== JSON.stringify(report.remoteVersions)) failures.push('CloudBase history and dry-run applied sets differ')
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
    const history = parseMigrationHistory(await readJson(arg('--history-file')), await readJson(arg('--remote-history-file')))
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
  throw new Error('Usage: node scripts/asva-migration-audit.mjs validate <migration files...> | report|gate --history-file <json> --remote-history-file <json> --preview-file <json> --schema-file <json> --migration-list <file> [--output-file <file>]')
}

if (import.meta.url === new URL(process.argv[1], 'file:').href) main().catch((error) => { console.error(error.message); process.exitCode = 1 })
