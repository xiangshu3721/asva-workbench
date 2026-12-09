import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAiViewScheduler, isAiConcurrencyRejection } from './ai-view-scheduler'

afterEach(() => { vi.useRealTimers() })

describe('AI view scheduler', () => {
  it('keeps at most two view refreshes active and lets the third wait', async () => {
    const scheduler = createAiViewScheduler({ concurrency: 2 })
    let active = 0
    let peak = 0
    const release: Array<() => void> = []
    const task = () => new Promise<string>((resolve) => {
      active += 1
      peak = Math.max(peak, active)
      release.push(() => { active -= 1; resolve('done') })
    })
    const first = scheduler.run('one', task)
    const second = scheduler.run('two', task)
    const third = scheduler.run('three', task)
    expect(scheduler.pendingCount()).toBe(3)
    expect(release).toHaveLength(2)
    release.shift()?.()
    await Promise.resolve()
    expect(release).toHaveLength(1)
    release.shift()?.()
    await Promise.resolve()
    expect(release).toHaveLength(1)
    release.shift()?.()
    await expect(Promise.all([first, second, third])).resolves.toEqual(['done', 'done', 'done'])
    expect(peak).toBe(2)
  })

  it('coalesces the same stable view key', async () => {
    const scheduler = createAiViewScheduler({ concurrency: 1 })
    const task = vi.fn(async () => 'ok')
    await expect(Promise.all([scheduler.run('same', task), scheduler.run('same', task)])).resolves.toEqual(['ok', 'ok'])
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('retries only concurrency rejection with bounded backoff', async () => {
    vi.useFakeTimers()
    const scheduler = createAiViewScheduler({ concurrency: 1, retryDelaysMs: [100, 200] })
    const task = vi.fn()
      .mockRejectedValueOnce({ serverCode: 'ON_DEMAND_AI_CONCURRENCY_REACHED', status: 429 })
      .mockResolvedValueOnce('ok')
    const result = scheduler.run('retry', task)
    await vi.advanceTimersByTimeAsync(100)
    await expect(result).resolves.toBe('ok')
    expect(task).toHaveBeenCalledTimes(2)
    expect(isAiConcurrencyRejection({ serverCode: 'ON_DEMAND_AI_DAILY_LIMIT_REACHED', status: 429 })).toBe(false)
  })
})
