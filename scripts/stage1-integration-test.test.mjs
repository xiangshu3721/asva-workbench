import { describe, expect, it } from 'vitest'
import fs from 'node:fs'

describe('Stage 1 integration script contract', () => {
  it('uses the created same-name result and emits the current summary field', () => {
    const source = fs.readFileSync(new URL('./stage1-integration-test.mjs', import.meta.url), 'utf8')
    expect(source).toContain('nicknameCreated.customers')
    expect(source).toContain('sameNameDifferentContactCreated')
    expect(source).not.toContain('nicknameConfirmed')
    expect(source).not.toContain('nicknamePossibleMatch')
  })
})
