import { describe, expect, it } from 'vitest'
import { PLAIN_SPEECH_INSTRUCTIONS, SPEECH_INSTRUCTIONS, UTERM_CONTEXT, withContext } from '../src/main/speechInstructions'

describe('speech instructions', () => {
  it('ask for expressive tags only in the full set', () => {
    expect(SPEECH_INSTRUCTIONS).toContain('[chuckle]')
    expect(PLAIN_SPEECH_INSTRUCTIONS).not.toMatch(/chuckle|Expressive tags|\[happy\]/)
  })
  it('keep the spoken summary rule either way', () => {
    expect(PLAIN_SPEECH_INSTRUCTIONS).toContain('<voice></voice>')
    expect(SPEECH_INSTRUCTIONS.startsWith(PLAIN_SPEECH_INSTRUCTIONS)).toBe(true)
  })
})

describe('uTerm context', () => {
  it('is always given, with the voice rules after it only when they are on', () => {
    expect(withContext(null)).toBe(UTERM_CONTEXT)
    expect(withContext(SPEECH_INSTRUCTIONS).startsWith(UTERM_CONTEXT)).toBe(true)
    expect(withContext(SPEECH_INSTRUCTIONS)).toContain('VOICE INTERFACE RULES')
  })
  it('names uTerm and the session variable, and promises no tool that does not exist', () => {
    expect(UTERM_CONTEXT).toContain('uTerm')
    expect(UTERM_CONTEXT).toContain('ECHO_TERM_SESSION_ID')
    expect(UTERM_CONTEXT).not.toMatch(/mcp__|you can call/i)
  })
})
