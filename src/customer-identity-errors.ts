export function isCustomerIdentityConfirmationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { serverCode?: string; code?: string; matches?: unknown[] }
  const code = value.serverCode || value.code
  return ['CUSTOMER_POSSIBLE_MATCH', 'CUSTOMER_DUPLICATE', 'IDENTITY_CONFLICT'].includes(String(code))
    && Array.isArray(value.matches)
    && value.matches.length > 0
}

export function canUpdateCustomerFromIdentityReview(identity: unknown): boolean {
  if (!identity || typeof identity !== 'object') return false
  return (identity as { result?: string }).result === 'EXACT_MATCH'
}
