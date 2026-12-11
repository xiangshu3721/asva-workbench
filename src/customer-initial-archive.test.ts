import { afterEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { archiveCustomerInitialNotes, sha256CustomerContentHash, type CustomerInitialArchiveSource } from './customer-initial-archive'

afterEach(() => vi.unstubAllGlobals())

describe('manual archive of customer initial notes', () => {
  it('reuses a source with the same content hash instead of creating a duplicate', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const rawText = '客户正在考虑职业转型。'
    const contentHash = await sha256CustomerContentHash(rawText)
    const existing: CustomerInitialArchiveSource = { id: 'SRC-EXISTING', customerId: 'CUS-1', contentHash, processingStatus: 'FAILED' }
    const onCreateSource = vi.fn()
    const onProcessSource = vi.fn(async () => ({ source: { ...existing, processingStatus: 'COMPLETED' } }))
    const onRefreshProfile = vi.fn(async () => {})

    const result = await archiveCustomerInitialNotes({
      customerId: 'CUS-1',
      rawText,
      manualAvailable: true,
      onSourceWorkspace: vi.fn(async () => ({ sources: [existing] })),
      onCreateSource,
      onProcessSource,
      onRefreshProfile,
    })

    expect(result).toEqual({ sourceId: 'SRC-EXISTING', status: 'COMPLETED' })
    expect(onCreateSource).not.toHaveBeenCalled()
    expect(onProcessSource).toHaveBeenCalledWith('SRC-EXISTING', 'MANUAL')
    expect(onRefreshProfile).toHaveBeenCalledOnce()
  })

  it('creates one deterministic source and runs the manual AI path', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const rawText = '客户希望改善亲子沟通。'
    const contentHash = await sha256CustomerContentHash(rawText)
    const created: CustomerInitialArchiveSource = { id: 'SRC-NEW', customerId: 'CUS-2', contentHash, processingStatus: 'UPLOADED' }
    const onCreateSource = vi.fn(async () => created)
    const onProcessSource = vi.fn(async () => ({ source: { ...created, processingStatus: 'COMPLETED' } }))

    const result = await archiveCustomerInitialNotes({
      customerId: 'CUS-2',
      rawText,
      manualAvailable: true,
      onSourceWorkspace: vi.fn(async () => ({ sources: [] })),
      onCreateSource,
      onProcessSource,
      onRefreshProfile: vi.fn(async () => {}),
    })

    expect(onCreateSource).toHaveBeenCalledWith(expect.objectContaining({
      customerId: 'CUS-2',
      rawText,
      sourceType: 'TEXT_INPUT',
      operationId: `customer-initial-profile-CUS-2-${contentHash.slice(0, 24)}`,
      sourcePerspective: 'STAFF_REPORTED',
      notes: 'AUTO_PROFILE_ORGANIZE:HISTORICAL_REPAIR',
    }))
    expect(onProcessSource).toHaveBeenCalledWith('SRC-NEW', 'MANUAL')
    expect(result).toEqual({ sourceId: 'SRC-NEW', status: 'COMPLETED' })
  })

  it('recovers a concurrent duplicate-create response by reading the matching source', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const rawText = '客户近期睡眠不规律。'
    const contentHash = await sha256CustomerContentHash(rawText)
    const existing: CustomerInitialArchiveSource = { id: 'SRC-RACE', customerId: 'CUS-3', contentHash, processingStatus: 'UPLOADED' }
    const onSourceWorkspace = vi.fn()
      .mockResolvedValueOnce({ sources: [] })
      .mockResolvedValueOnce({ sources: [existing] })
    const onCreateSource = vi.fn(async () => { throw Object.assign(new Error('duplicate source'), { code: 'SOURCE_DUPLICATE' }) })
    const onProcessSource = vi.fn(async () => ({ source: { ...existing, processingStatus: 'COMPLETED' } }))

    const result = await archiveCustomerInitialNotes({
      customerId: 'CUS-3',
      rawText,
      manualAvailable: true,
      onSourceWorkspace,
      onCreateSource,
      onProcessSource,
      onRefreshProfile: vi.fn(async () => {}),
    })

    expect(onSourceWorkspace).toHaveBeenCalledTimes(2)
    expect(onProcessSource).toHaveBeenCalledWith('SRC-RACE', 'MANUAL')
    expect(result.sourceId).toBe('SRC-RACE')
  })

  it('reconciles completed or review-required sources, but does not re-submit an in-flight source', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const rawText = '客户当前在调整工作节奏。'
    const contentHash = await sha256CustomerContentHash(rawText)
    for (const status of ['COMPLETED', 'REVIEW_REQUIRED']) {
      const source: CustomerInitialArchiveSource = { id: `SRC-${status}`, customerId: 'CUS-4', contentHash, processingStatus: status }
      const onProcessSource = vi.fn(async () => ({ source }))
      const onRefreshProfile = vi.fn(async () => {})
      const result = await archiveCustomerInitialNotes({
        customerId: 'CUS-4',
        rawText,
        manualAvailable: true,
        onSourceWorkspace: vi.fn(async () => ({ sources: [source] })),
        onCreateSource: vi.fn(),
        onProcessSource,
        onRefreshProfile,
      })
      expect(onProcessSource).toHaveBeenCalledWith(`SRC-${status}`, 'MANUAL')
      expect(result.status).toBe(status)
      expect(onRefreshProfile).toHaveBeenCalledOnce()
    }

    const processingSource: CustomerInitialArchiveSource = {
      id: 'SRC-PROCESSING',
      customerId: 'CUS-4',
      contentHash,
      processingStatus: 'PROCESSING',
    }
    const onProcessProcessing = vi.fn()
    await archiveCustomerInitialNotes({
      customerId: 'CUS-4',
      rawText,
      manualAvailable: true,
      onSourceWorkspace: vi.fn(async () => ({ sources: [processingSource] })),
      onCreateSource: vi.fn(),
      onProcessSource: onProcessProcessing,
      onRefreshProfile: vi.fn(async () => {}),
    })
    expect(onProcessProcessing).not.toHaveBeenCalled()
  })

  it('fails clearly when manual AI is disabled or no raw notes exist', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const dependencies = {
      customerId: 'CUS-5',
      rawText: '原始资料',
      manualAvailable: false,
      onSourceWorkspace: vi.fn(async () => ({ sources: [] })),
      onCreateSource: vi.fn(),
      onProcessSource: vi.fn(),
      onRefreshProfile: vi.fn(async () => {}),
    }
    await expect(archiveCustomerInitialNotes(dependencies)).rejects.toThrow('AI手动整理暂未开启')
    await expect(archiveCustomerInitialNotes({ ...dependencies, rawText: '   ', manualAvailable: true })).rejects.toThrow('没有可整理的原始资料')
    expect(dependencies.onCreateSource).not.toHaveBeenCalled()
  })

  it('surfaces a failed manual extraction and does not claim a successful refresh', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const rawText = '客户资料'
    const contentHash = await sha256CustomerContentHash(rawText)
    const source: CustomerInitialArchiveSource = { id: 'SRC-FAILED', customerId: 'CUS-6', contentHash, processingStatus: 'UPLOADED' }
    const onRefreshProfile = vi.fn(async () => {})
    await expect(archiveCustomerInitialNotes({
      customerId: 'CUS-6',
      rawText,
      manualAvailable: true,
      onSourceWorkspace: vi.fn(async () => ({ sources: [source] })),
      onCreateSource: vi.fn(),
      onProcessSource: vi.fn(async () => ({ source: { ...source, processingStatus: 'FAILED', processingError: '模拟模型失败' } })),
      onRefreshProfile,
    })).rejects.toThrow('模拟模型失败')
    expect(onRefreshProfile).not.toHaveBeenCalled()
  })
})
