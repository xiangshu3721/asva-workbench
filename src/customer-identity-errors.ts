export function isCustomerIdentityConfirmationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { serverCode?: string; code?: string; matches?: unknown[] }
  const code = value.serverCode || value.code
  return (code === 'CUSTOMER_DUPLICATE' || code === 'CUSTOMER_POSSIBLE_MATCH')
    && Array.isArray(value.matches)
    && value.matches.length > 0
}
