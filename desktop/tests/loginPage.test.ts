import { describe, expect, it } from 'vitest'
import { loginPage } from '../src/main/cloud/loginPage'

describe('the page shown in the browser when the sign-in ends', () => {
  it('says what happened for each outcome', () => {
    expect(loginPage('ok')).toContain('You are signed in')
    expect(loginPage('cancelled')).toContain('Sign-in cancelled')
    expect(loginPage('foreign')).toContain('was not started by uTerm')
  })
  it('is one self-contained document: no script, no outside request', () => {
    for (const kind of ['ok', 'cancelled', 'foreign'] as const) {
      const html = loginPage(kind)
      expect(html).not.toMatch(/<script|<link|<img|src=|href=|@import|url\(http/i)
      expect(html.startsWith('<!doctype html>')).toBe(true)
    }
  })
})
