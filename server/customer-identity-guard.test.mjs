import { describe, expect, it, vi } from 'vitest'
import { CloudBaseCustomerIdentityGuard } from './customer-identity-guard.mjs'

describe('customer identity guard', () => {
  it('sends only HMAC identity keys and preserves the RPC transition contract', async () => {
    const requests = []
    const fetchImpl = vi.fn(async (_url, options) => {
      requests.push(JSON.parse(options.body))
      const action = JSON.parse(options.body).request.action
      return { ok: true, status: 200, json: async () => ({ data: { status: action === 'commit' ? 'COMMITTED' : action === 'release' ? 'RELEASED' : action === 'status' ? 'FOUND' : 'CLAIMED', reservationStatus: 'RESERVED', keys: [{ type: 'phone', hash: 'hash' }] } }) }
    })
    const guard = new CloudBaseCustomerIdentityGuard({
      collection: 'asva_customer_identity_v1',
      rpcBaseUrl: 'https://rpc.test/v1/rdb/rest/rpc',
      rpcFunction: 'asva_customer_identity_guard',
      apiKey: 'test-api-key',
      hashSecret: 'test-hash-secret',
      fetchImpl,
      clock: () => new Date('2026-12-08T00:00:00.000Z'),
    })

    await expect(guard.claim({ operationId: 'op-1', customerId: 'CUS-1', actorId: 'MENTOR-1', phone: '138 0000 0001', wechat: 'WX_ABC123' })).resolves.toMatchObject({ status: 'CLAIMED' })
    const request = requests[0].request
    expect(request.action).toBe('claim')
    expect(request.table).toBe('asva_customer_identity_v1')
    expect(request.keys).toHaveLength(2)
    expect(JSON.stringify(request)).not.toContain('13800000001')
    expect(JSON.stringify(request)).not.toContain('wx_abc123')

    await expect(guard.commit({ operationId: 'op-1', customerId: 'CUS-1', actorId: 'MENTOR-1', retainKeys: [{ type: 'phone', hash: 'hash' }] })).resolves.toMatchObject({ status: 'COMMITTED' })
    await expect(guard.status({ operationId: 'op-1', customerId: 'CUS-1', actorId: 'MENTOR-1' })).resolves.toMatchObject({ status: 'FOUND' })
    await expect(guard.release({ operationId: 'op-1', customerId: 'CUS-1', actorId: 'MENTOR-1', keys: [{ type: 'phone', hash: 'hash' }] })).resolves.toMatchObject({ status: 'RELEASED' })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it('fails closed when production identity storage is not configured', async () => {
    const guard = new CloudBaseCustomerIdentityGuard({ fetchImpl: vi.fn() })
    expect(guard.configured()).toBe(false)
    await expect(guard.claim({ operationId: 'op-2', customerId: 'CUS-2', actorId: 'MENTOR-1', phone: '13800000002' })).rejects.toMatchObject({ code: 'CUSTOMER_IDENTITY_STORE_UNCONFIGURED', status: 409 })
  })
})
