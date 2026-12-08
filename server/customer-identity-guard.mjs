import crypto from 'node:crypto'

export class CustomerIdentityGuardError extends Error {
  constructor(message, code, status = 503, cause) {
    super(message, { cause })
    this.code = code
    this.status = status
  }
}

function unavailable(error) {
  if (error instanceof CustomerIdentityGuardError) return error
  return new CustomerIdentityGuardError('客户联系方式唯一性存储不可用，已停止本次保存。', 'CUSTOMER_IDENTITY_STORE_UNAVAILABLE', 503, error)
}

/**
 * Durable identity reservation through the existing CloudBase PostgreSQL RPC
 * gateway. The database owns the transaction and unique constraint; this
 * process never uses an in-memory lock as the source of truth.
 */
export class CloudBaseCustomerIdentityGuard {
  constructor({
    collection = process.env.CUSTOMER_IDENTITY_COLLECTION || 'asva_customer_identity_v1',
    envId = process.env.TCB_ENV || process.env.SCF_NAMESPACE || process.env.TCB_ENV_ID || '',
    apiKey = process.env.CLOUDBASE_APIKEY || '',
    hashSecret = process.env.CUSTOMER_IDENTITY_HASH_SECRET || '',
    rpcBaseUrl = process.env.CUSTOMER_IDENTITY_RPC_BASE_URL || '',
    rpcFunction = process.env.CUSTOMER_IDENTITY_RPC_FUNCTION || 'asva_customer_identity_guard',
    fetchImpl = globalThis.fetch,
    clock = () => new Date(),
  } = {}) {
    this.collection = String(collection || '').trim()
    this.envId = String(envId || '').trim()
    this.apiKey = String(apiKey || '').trim()
    this.hashSecret = String(hashSecret || '').trim()
    this.rpcBaseUrl = String(rpcBaseUrl || (this.envId ? `https://${this.envId}.api.tcloudbasegateway.com/v1/rdb/rest/rpc` : '')).replace(/\/$/, '')
    this.rpcFunction = String(rpcFunction || '').trim()
    this.fetchImpl = fetchImpl
    this.clock = clock
  }

  configured() {
    return Boolean(this.collection && this.rpcBaseUrl && this.rpcFunction && this.apiKey && this.hashSecret && typeof this.fetchImpl === 'function')
  }

  identityKey(type, value) {
    const normalized = String(value || '').trim().toLowerCase()
    return normalized ? crypto.createHmac('sha256', this.hashSecret).update(`${type}:${normalized}`).digest('hex') : ''
  }

  identityKeys({ phone = '', wechat = '' } = {}) {
    return [
      ['phone', this.identityKey('phone', phone)],
      ['wechat', this.identityKey('wechat', wechat)],
    ].filter(([, hash]) => hash).map(([type, hash]) => ({ type, hash }))
  }

  async rpc(action, payload = {}) {
    if (!this.configured()) throw new CustomerIdentityGuardError('客户联系方式唯一性存储尚未完成服务端配置。', 'CUSTOMER_IDENTITY_STORE_UNCONFIGURED', 409)
    const url = `${this.rpcBaseUrl}/${encodeURIComponent(this.rpcFunction)}`
    let response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ request: { action, table: this.collection, ...payload } }),
      })
    } catch (error) { throw unavailable(error) }
    let body = null
    try { body = await response.json() } catch {}
    const data = body?.data ?? body?.result ?? body
    if (!response.ok) {
      const error = body?.error || body || {}
      throw new CustomerIdentityGuardError(error.message || '客户联系方式唯一性 RPC 请求失败。', error.code || 'CUSTOMER_IDENTITY_STORE_UNAVAILABLE', Number(error.status || response.status || 503), error)
    }
    if (data?.error) {
      const error = data.error
      throw new CustomerIdentityGuardError(error.message || '客户联系方式唯一性 RPC 请求失败。', error.code || 'CUSTOMER_IDENTITY_STORE_UNAVAILABLE', Number(error.status || 503), error)
    }
    return data
  }

  async claim({ operationId, customerId, actorId, phone = '', wechat = '' }) {
    if (!operationId || !customerId || !actorId) throw new CustomerIdentityGuardError('客户联系方式唯一性占用参数无效。', 'CUSTOMER_IDENTITY_CLAIM_INVALID', 400)
    const keys = this.identityKeys({ phone, wechat })
    if (!keys.length) throw new CustomerIdentityGuardError('至少需要一个联系方式。', 'CUSTOMER_IDENTITY_CLAIM_INVALID', 400)
    try {
      const result = await this.rpc('claim', { operationId, customerId, actorId, keys, now: this.clock().toISOString() })
      if (!['CLAIMED', 'IDEMPOTENT', 'DUPLICATE', 'CONFLICT', 'OPERATION_CONFLICT'].includes(result?.status)) throw new CustomerIdentityGuardError('客户联系方式占用结果无法确认。', 'CUSTOMER_IDENTITY_CLAIM_UNKNOWN', 503)
      return { ...result, keys, operationId, customerId }
    } catch (error) { throw unavailable(error) }
  }

  async status({ operationId, customerId, actorId }) {
    if (!operationId || !customerId || !actorId) throw new CustomerIdentityGuardError('客户联系方式状态查询参数无效。', 'CUSTOMER_IDENTITY_STATUS_INVALID', 400)
    try {
      const result = await this.rpc('status', { operationId, customerId, actorId, now: this.clock().toISOString() })
      if (!['FOUND', 'NOT_FOUND', 'OPERATION_CONFLICT'].includes(result?.status)) throw new CustomerIdentityGuardError('客户联系方式状态无法确认。', 'CUSTOMER_IDENTITY_STATUS_UNKNOWN', 503)
      return result
    } catch (error) { throw unavailable(error) }
  }

  async commit({ operationId, customerId, actorId = '', retainKeys = [], releaseCustomerContacts = false }) {
    if (!operationId || !customerId) throw new CustomerIdentityGuardError('客户联系方式提交参数无效。', 'CUSTOMER_IDENTITY_COMMIT_INVALID', 400)
    try {
      const result = await this.rpc('commit', { operationId, customerId, actorId, retainKeys, releaseCustomerContacts, now: this.clock().toISOString() })
      if (!['COMMITTED', 'OPERATION_CONFLICT'].includes(result?.status)) throw new CustomerIdentityGuardError('客户联系方式提交结果无法确认。', 'CUSTOMER_IDENTITY_COMMIT_UNKNOWN', 503)
      return result
    } catch (error) { throw unavailable(error) }
  }

  async release({ operationId, customerId, actorId = '', keys = [], reclaimExpired = false, verifiedAbsent = false }) {
    if (!operationId || !customerId) throw new CustomerIdentityGuardError('客户联系方式释放参数无效。', 'CUSTOMER_IDENTITY_RELEASE_INVALID', 400)
    try {
      const result = await this.rpc('release', { operationId, customerId, actorId, keys, reclaimExpired, verifiedAbsent, now: this.clock().toISOString() })
      if (result?.status !== 'RELEASED') throw new CustomerIdentityGuardError('客户联系方式释放结果无法确认。', 'CUSTOMER_IDENTITY_RELEASE_UNKNOWN', 503)
      return result
    } catch (error) { throw unavailable(error) }
  }
}

export const createCustomerIdentityGuard = (features = {}) => new CloudBaseCustomerIdentityGuard({
  collection: features.collection || features.customerIdentityCollection,
  apiKey: features.apiKey || features.customerIdentityApiKey,
  hashSecret: features.hashSecret || features.customerIdentityHashSecret,
  rpcBaseUrl: features.rpcBaseUrl || features.customerIdentityRpcBaseUrl,
  rpcFunction: features.rpcFunction || features.customerIdentityRpcFunction,
})
