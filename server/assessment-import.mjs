// Assessment report import proxy.
// ASVA calls assessmentReportDev's public endpoints to read reports
// using the linkSecret extracted from the user's pasted share URL.
// No importKey is needed — security is provided by the linkSecret.

import { parseStarShareUrl } from '../shared/assessment-import-star-contract.mjs'
import { getAssessmentAdapter, isAssessmentSupported } from './assessment-adapters.mjs'
import { hasValidAssessmentResult } from '../shared/assessment-registry.mjs'
import { createHash } from 'node:crypto'

// assessmentReportDev service base URL (same CloudBase environment)
// This is the ONLY trusted endpoint. Never allow user-controlled URLs.
const TRUSTED_REPORT_SERVICE_BASE = 'https://root-journey-prod-d4d7pzd0a8f805-1304965105.ap-shanghai.app.tcloudbase.com/assessment-report-dev'

const READ_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 256 * 1024 // 256 KB

/**
 * Read a report from assessmentReportDev's public /v1/results/read endpoint.
 * The caller must have extracted reportId and linkSecret from the user's share URL.
 * 
 * Security properties:
 * - Fixed trusted endpoint URL (not user-controllable)
 * - redirect: 'error' — never follows redirects to untrusted hosts
 * - 15s timeout enforced via AbortController
 * - 256KB size limit enforced during streaming (not after download)
 * - linkSecret is only used as read credential, never stored
 * - Sensitive data (linkSecret, ownerToken) never logged
 * 
 * @param {string} reportId - The report ID (e.g., rpt_xxx)
 * @param {string} linkSecret - The link secret from the share URL
 * @param {object} options - Optional overrides (fetch for testing)
 * @returns {Promise<object>} The report data
 */
export async function readAssessmentReport(reportId, linkSecret, options = {}) {
  // Always use the trusted fixed URL — no env var override for security
  const serviceBase = TRUSTED_REPORT_SERVICE_BASE
  
  if (!reportId || !linkSecret) {
    throw Object.assign(new Error('缺少报告标识或链接密钥'), { code: 'INVALID_ARGUMENTS' })
  }

  const url = `${serviceBase}/v1/results/read`
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS)

  try {
    const fetchImpl = options.fetch || globalThis.fetch
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportId, linkSecret }),
      signal: controller.signal,
      redirect: 'error', // Never follow redirects — fixed trusted endpoint only
    })

    if (response.status === 404) {
      throw Object.assign(new Error('报告不存在或链接密钥不正确'), { code: 'REPORT_NOT_FOUND' })
    }
    if (!response.ok) {
      throw Object.assign(new Error(`报告服务返回 ${response.status}`), { code: 'SERVICE_ERROR', status: response.status })
    }

    // Read with size limit
    const reader = response.body.getReader()
    const chunks = []
    let totalBytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > MAX_RESPONSE_BYTES) {
        throw Object.assign(new Error('报告数据超出大小限制'), { code: 'RESPONSE_TOO_LARGE' })
      }
      chunks.push(value)
    }

    const decoder = new TextDecoder()
    const text = chunks.map(chunk => decoder.decode(chunk)).join('')
    const report = JSON.parse(text)

    // Validate basic structure
    if (!report || typeof report !== 'object' || !report.reportId) {
      throw Object.assign(new Error('报告数据格式不正确'), { code: 'INVALID_RESPONSE' })
    }

    // Verify the reportId matches what was requested
    if (report.reportId !== reportId) {
      throw Object.assign(new Error('报告标识不匹配'), { code: 'REPORT_ID_MISMATCH' })
    }

    return report
  } catch (error) {
    if (error.name === 'AbortError') {
      throw Object.assign(new Error('报告服务请求超时'), { code: 'TIMEOUT' })
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

/** Parse supported H5 links. Most reports are read by the fixed report service;
 * the existing 5loves page carries its five scores directly in ?r=.
 */
export function parseAssessmentShareUrl(shareUrl, customerId = '') {
  try {
    return { ...parseStarShareUrl(shareUrl), provider: 'mindtest-web' }
  } catch {}

  let url
  try { url = new URL(shareUrl) } catch {
    throw Object.assign(new Error('分享链接格式不正确，请使用受支持测评的完整 H5 分享链接'), { code: 'INVALID_SHARE_URL' })
  }
  if (url.protocol !== 'https:' || url.origin !== 'https://xiangshu3721.github.io' || url.pathname !== '/5loves/' || url.hash || url.username || url.password || url.searchParams.getAll('r').length !== 1 || [...url.searchParams.keys()].some((key) => key !== 'r')) {
    throw Object.assign(new Error('分享链接格式不正确，请使用受支持测评的完整 H5 分享链接'), { code: 'INVALID_SHARE_URL' })
  }
  if (!customerId) throw Object.assign(new Error('导入爱的 5 种语言结果时需要先选择目标客户'), { code: 'INVALID_ARGUMENTS' })
  const raw = url.searchParams.get('r') || ''
  const parts = raw.split('-')
  const values = parts.map((part) => /^\d{1,2}$/.test(part) ? Number(part) : NaN)
  if (values.length !== 5 || values.some((value) => !Number.isInteger(value) || value < 0 || value > 12) || values.reduce((sum, value) => sum + value, 0) !== 30) {
    throw Object.assign(new Error('爱的 5 种语言分享结果无效，请重新复制结果链接'), { code: 'INVALID_SHARE_URL' })
  }
  const scores = Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((code, index) => [code, values[index]]))
  const ranked = ['A', 'B', 'C', 'D', 'E'].sort((a, b) => scores[b] - scores[a] || a.localeCompare(b))
  const maximum = Math.max(...values)
  const primaries = ['A', 'B', 'C', 'D', 'E'].filter((code) => scores[code] === maximum)
  const id = createHash('sha256').update(`${customerId}\n${values.join('-')}`).digest('hex').slice(0, 24)
  const report = {
    reportId: `rpt_${id}`,
    provider: '5loves-h5',
    assessmentId: 'loves5',
    assessmentName: '爱的 5 种语言',
    assessmentVersion: '5loves-h5-v1',
    schemaVersion: '1.0.0',
    nickname: '',
    completedAt: '',
    reportContent: { viewModel: { scores, primaries, ranked } },
    result: { scores, primaries, ranked },
    extensionData: { score: { scores, primaries, ranked } },
    source: { provider: '5loves-h5', pageUrl: `${url.origin}${url.pathname}` },
  }
  return { reportId: report.reportId, provider: '5loves-h5', localReport: report }
}

/**
 * Import an assessment report from a share URL.
 * Parses the URL, reads the report, and generates a safe preview.
 * 
 * @param {string} shareUrl - The full share URL (https://...mindtest-web/r/#...)
 * @param {object} options - Optional overrides
 * @returns {Promise<object>} Safe preview data for the mentor to confirm
 */
export async function importAssessmentFromShareUrl(shareUrl, options = {}) {
  // Parse the share URL (validates format, extracts reportId + linkSecret)
  const parsed = parseAssessmentShareUrl(shareUrl, options.customerId || '')

  const { reportId, linkSecret } = parsed

  // Read the report from assessmentReportDev
  const report = parsed.localReport || await readAssessmentReport(reportId, linkSecret, options)

  // Get the assessment-specific adapter
  const assessmentId = report.assessmentId
  if (!assessmentId) {
    throw Object.assign(new Error('报告缺少测评类型标识'), { code: 'INVALID_REPORT_CONTENT' })
  }

  const adapter = getAssessmentAdapter(assessmentId)
  if (!adapter) {
    throw Object.assign(
      new Error(`暂不支持该测评类型: ${assessmentId}`), 
      { code: 'UNSUPPORTED_ASSESSMENT', assessmentId }
    )
  }

  // Generate a safe preview using the assessment-specific adapter
  let preview
  try {
    preview = adapter.parsePreview(report)
  } catch (error) {
    throw Object.assign(
      new Error(`报告内容解析失败: ${error.message}`), 
      { code: 'INVALID_REPORT_CONTENT', cause: error }
    )
  }
  if (!hasValidAssessmentResult(preview)) {
    throw Object.assign(new Error('报告缺少可验证的测评结果字段'), { code: 'ASSESSMENT_RESULT_MISSING' })
  }

  return {
    reportId: preview.reportId,
    assessmentId: preview.assessmentId,
    assessmentName: preview.assessmentName,
    assessmentVersion: preview.assessmentVersion,
    completedAt: preview.completedAt,
    nickname: preview.nickname,
    keyMetrics: preview.keyMetrics,
    headline: preview.headline,
    summary: preview.summary,
    caution: preview.caution,
    displayPayload: preview.displayPayload || null,
    schemaVersion: report.schemaVersion || '',
    // Note: shareUrl is intentionally NOT included. The caller should use
    // the original URL they have; we never return credentials.
    source: 'assessment-import',
    provider: parsed.provider,
    importedAt: new Date().toISOString(),
  }
}

/**
 * Build the full share URL for a report (for display/link purposes).
 * Note: This does NOT validate the linkSecret — it's just formatting.
 */
export function buildShareUrl(reportId, linkSecret) {
  if (!reportId || !linkSecret) return null
  const id = reportId.startsWith('rpt_') ? reportId.slice(4) : reportId
  return `https://xiangshu3721.github.io/mindtest-web/r/#${id}.${linkSecret}`
}
