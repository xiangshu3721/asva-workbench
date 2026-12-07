import { describe, expect, it } from 'vitest'
import { isCustomerIdentityConfirmationError } from './customer-identity-errors'

describe('customer identity confirmation routing', () => {
  it('routes both exact-contact duplicates and same-name possibilities to the identity review', () => {
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_DUPLICATE', matches: [{ customer: { id: 'CUS-1' } }] })).toBe(true)
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_POSSIBLE_MATCH', matches: [{ customer: { id: 'CUS-2' } }] })).toBe(true)
  })

  it('does not treat contact conflicts or incomplete errors as same-name confirmation', () => {
    expect(isCustomerIdentityConfirmationError({ serverCode: 'IDENTITY_CONFLICT', matches: [{ customer: { id: 'CUS-1' } }] })).toBe(false)
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_POSSIBLE_MATCH', matches: [] })).toBe(false)
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_POSSIBLE_MATCH' })).toBe(false)
  })
})
