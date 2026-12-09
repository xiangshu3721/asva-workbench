export type CustomerInitialArchiveSource = {
  id: string
  customerId: string
  contentHash?: string
  processingStatus: string
  processingError?: string | null
}

export type CustomerInitialArchiveInput = {
  customerId: string
  rawText: string
  manualAvailable: boolean
  onSourceWorkspace: (customerId: string) => Promise<{ sources: CustomerInitialArchiveSource[] }>
  onCreateSource: (input: {
    customerId: string
    sourceType: 'TEXT_INPUT'
    rawText: string
    operationId: string
    dialogueConfirmation: string
    archiveIntent: 'CUSTOMER_UPDATE'
    sourcePerspective: 'STAFF_REPORTED'
  }) => Promise<CustomerInitialArchiveSource>
  onProcessSource: (sourceId: string, trigger: 'MANUAL') => Promise<{ source: CustomerInitialArchiveSource }>
  onRefreshProfile: () => Promise<void>
}

export async function sha256CustomerContentHash(value: string): Promise<string> {
  const normalized = String(value || '').replace(/\r\n/g, '\n').trim()
  if (!globalThis.crypto?.subtle) throw new Error('当前浏览器不支持安全摘要，无法可靠检查资料是否重复。')
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function archiveCustomerInitialNotes(input: CustomerInitialArchiveInput): Promise<{ sourceId: string; status: string }> {
  const rawText = String(input.rawText || '').replace(/\r\n/g, '\n').trim()
  if (!rawText) throw new Error('该客户没有可整理的原始资料。')
  if (!input.manualAvailable) throw new Error('AI手动整理暂未开启。')

  const contentHash = await sha256CustomerContentHash(rawText)
  let workspace = await input.onSourceWorkspace(input.customerId)
  let source = workspace.sources.find((item) => item.customerId === input.customerId && item.contentHash === contentHash)

  if (!source) {
    const operationId = `customer-initial-profile-${input.customerId}-${contentHash.slice(0, 24)}`
    try {
      source = await input.onCreateSource({
        customerId: input.customerId,
        sourceType: 'TEXT_INPUT',
        rawText,
        operationId,
        dialogueConfirmation: '',
        archiveIntent: 'CUSTOMER_UPDATE',
        sourcePerspective: 'STAFF_REPORTED',
      })
    } catch (createError) {
      workspace = await input.onSourceWorkspace(input.customerId)
      source = workspace.sources.find((item) => item.customerId === input.customerId && item.contentHash === contentHash)
      if (!source) throw createError
    }
  }

  if (!source) throw new Error('原始资料保存结果暂时无法确认，请稍后重试。')
  // A completed/review-required source may already have Evidence while its
  // customer profile was never materialized. The server-side on-demand path
  // reconciles that state without another model call. Only an in-flight
  // source must not be submitted again.
  if (source.processingStatus !== 'PROCESSING') {
    const result = await input.onProcessSource(source.id, 'MANUAL')
    source = result.source
    if (source.processingStatus === 'FAILED') throw new Error(source.processingError || 'AI整理未能完成，请稍后重试。')
  }

  await input.onRefreshProfile()
  return { sourceId: source.id, status: source.processingStatus }
}
