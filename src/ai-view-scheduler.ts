type RetryableTaskError = { code?: string; serverCode?: string; status?: number; httpStatus?: number }

const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 4000]

function isConcurrencyRejection(error: unknown) {
  const value = error as RetryableTaskError
  const code = String(value?.serverCode || value?.code || '')
  return code === 'ON_DEMAND_AI_CONCURRENCY_REACHED'
    || code === 'AI_BUDGET_CONCURRENCY_REACHED'
    || (value?.status === 429 || value?.httpStatus === 429) && code.includes('CONCURRENCY')
}

export function createAiViewScheduler({ concurrency = 2, retryDelaysMs = DEFAULT_RETRY_DELAYS_MS } = {}) {
  const pending = new Map<string, Promise<unknown>>()
  const queue: Array<() => void> = []
  let active = 0

  const pump = () => {
    while (active < concurrency && queue.length) {
      const next = queue.shift()
      next?.()
    }
  }

  const run = <T>(key: string, task: () => Promise<T>) => {
    const existing = pending.get(key) as Promise<T> | undefined
    if (existing) return existing

    const promise = new Promise<T>((resolve, reject) => {
      const start = () => {
        active += 1
        const attempt = async (retryIndex: number): Promise<void> => {
          try {
            resolve(await task())
          } catch (error) {
            if (isConcurrencyRejection(error) && retryIndex < retryDelaysMs.length) {
              await new Promise<void>((continueTask) => setTimeout(continueTask, retryDelaysMs[retryIndex]))
              return attempt(retryIndex + 1)
            }
            reject(error)
          }
        }
        void attempt(0).finally(() => {
          active -= 1
          pending.delete(key)
          pump()
        })
      }
      queue.push(start)
      pump()
    })
    pending.set(key, promise)
    return promise
  }

  return { run, pendingCount: () => queue.length + active, activeCount: () => active }
}

export const isAiConcurrencyRejection = isConcurrencyRejection
