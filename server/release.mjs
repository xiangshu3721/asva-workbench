import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import packageJson from '../package.json' with { type: 'json' }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} }
}

function git(command) {
  try { return execFileSync('git', command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return 'UNKNOWN' }
}

const root = path.resolve(process.env.ASVA_APP_ROOT || process.cwd())
const release = readJson(path.join(root, 'release.json'))
const built = readJson(path.join(root, 'build-meta.json'))
// Bundled build metadata is the release source of truth. Runtime environment
// variables remain a fallback for legacy deployments, but must not mask a
// newer candidate bundle and make health report an older release.
const counter = Number(built.releaseCounter ?? process.env.ASVA_RELEASE_COUNTER ?? release.releaseCounter ?? 0)
const patch = Number(built.releasePatch ?? process.env.ASVA_RELEASE_PATCH ?? release.releasePatch ?? 0)
const appEnv = process.env.APP_ENV || process.env.ASVA_ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'production' : 'development')
const releaseName = `R${String(counter).padStart(3, '0')}${patch > 0 ? `.${patch}` : ''}`

export const releaseMetadata = {
  appVersion: packageJson.version,
  releaseCounter: counter,
  releasePatch: patch,
  release: releaseName,
  gitCommit: built.gitCommit || process.env.ASVA_GIT_COMMIT || git(['rev-parse', 'HEAD']),
  gitBranch: built.gitBranch || process.env.ASVA_GIT_BRANCH || git(['branch', '--show-current']),
  buildTime: built.buildTime || process.env.ASVA_BUILD_TIME || null,
  appEnv,
  environment: process.env.ASVA_ENVIRONMENT || appEnv,
}

export function featureFlags() {
  return {
    externalAppointment: process.env.FEATURE_EXTERNAL_APPOINTMENT === 'true',
    automaticProfileArchiving: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING === 'true',
    automaticProfileArchivingMode: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_MODE || 'off',
    automaticProfileArchivingEnabledAt: process.env.AUTOMATIC_PROFILE_ARCHIVING_ENABLED_AT || null,
    automaticProfileArchivingCanary: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_CANARY === 'true',
    automaticProfileWorkerRuntime: 'UNVERIFIED',
    automaticProfileCronRuntime: 'UNVERIFIED',
    onDemandAiProcessing: process.env.FEATURE_ON_DEMAND_AI_PROCESSING === 'true',
    onDemandAiAutoTrigger: process.env.FEATURE_ON_DEMAND_AI_AUTO_TRIGGER === 'true',
    onDemandAiDailyLimit: Math.min(100, Math.max(0, Number(process.env.ON_DEMAND_AI_DAILY_LIMIT || 0) || 0)),
    onDemandAiMaxConcurrent: Math.min(2, Math.max(1, Number(process.env.ON_DEMAND_AI_MAX_CONCURRENT || 1) || 1)),
    onDemandAiBudgetStoreConfigured: Boolean(String(process.env.ON_DEMAND_AI_BUDGET_COLLECTION || '').trim() && String(process.env.ON_DEMAND_AI_BUDGET_RPC_BASE_URL || '').trim() && String(process.env.CLOUDBASE_APIKEY || '').trim()),
    // Expose only the boolean. Whitelist identifiers stay server-side.
    onDemandAiTestScopeEnabled: process.env.ON_DEMAND_AI_TEST_SCOPE_ENABLED === 'true',
    automaticProfileArchiving: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING === 'true',
    automaticProfileArchivingMode: String(process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_MODE || 'off').toLowerCase(),
    automaticProfileArchivingCanary: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_CANARY === 'true',
    automaticProfileArchivingEnabledAtConfigured: Boolean(String(process.env.AUTOMATIC_PROFILE_ARCHIVING_ENABLED_AT || '').trim()),
    automaticProfileEnvironmentConfigured: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING === 'true' && ['canary', 'production'].includes(String(process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_MODE || '').toLowerCase()) && Boolean(String(process.env.AUTOMATIC_PROFILE_ARCHIVING_ENABLED_AT || '').trim()),
    automaticProfileFunctionEnabled: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING === 'true',
    automaticProfileCanaryConfigValid: ['canary', 'production'].includes(String(process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_MODE || '').toLowerCase()),
    automaticProfileWorkerStatus: 'UNVERIFIED',
    automaticProfileCronStatus: 'UNVERIFIED',
    // Configuration completeness is not proof that CloudBase has a running
    // function or trigger. Runtime health is deliberately reported as
    // UNVERIFIED unless a separate authenticated operator check supplies it.
    automaticProfileRuntimeConfigComplete: process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING === 'true' && ['canary', 'production'].includes(String(process.env.FEATURE_AUTOMATIC_PROFILE_ARCHIVING_MODE || '').toLowerCase()) && Boolean(String(process.env.AUTOMATIC_PROFILE_ARCHIVING_ENABLED_AT || '').trim()),
    // Do not expose customer or mentor identifiers through public health.
    // R048.17: Canary whitelist removed — AUTO is available to all authorized mentors.
  }
}
