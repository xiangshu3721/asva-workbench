import { describe, expect, it } from 'vitest'
import { canUpdateCustomerFromIdentityReview, isCustomerIdentityConfirmationError } from './customer-identity-errors'

describe('customer identity confirmation routing', () => {
  it('routes exact-contact duplicates and conflicts to the identity review', () => {
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_DUPLICATE', matches: [{ customer: { id: 'CUS-1' } }] })).toBe(true)
    expect(isCustomerIdentityConfirmationError({ serverCode: 'IDENTITY_CONFLICT', matches: [{ customer: { id: 'CUS-2' } }] })).toBe(true)
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_POSSIBLE_MATCH', matches: [{ customer: { id: 'CUS-3' } }] })).toBe(false)
  })

  it('only offers update-existing when an exact contact identifies the customer', () => {
    expect(canUpdateCustomerFromIdentityReview({ result: 'EXACT_MATCH' })).toBe(true)
    expect(canUpdateCustomerFromIdentityReview({ result: 'POSSIBLE_MATCH' })).toBe(false)
    expect(canUpdateCustomerFromIdentityReview({ result: 'CONFLICT' })).toBe(false)
    expect(canUpdateCustomerFromIdentityReview(undefined)).toBe(false)
  })

  it('does not treat incomplete errors as identity review', () => {
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_POSSIBLE_MATCH', matches: [] })).toBe(false)
    expect(isCustomerIdentityConfirmationError({ serverCode: 'CUSTOMER_POSSIBLE_MATCH' })).toBe(false)
  })
})
