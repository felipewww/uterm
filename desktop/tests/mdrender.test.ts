import { describe, expect, it } from 'vitest'
import { renderDoc } from '../src/renderer/mdrender'

const html = (text: string) => renderDoc(text, { projectId: 'p', docs: [], dir: '' })
const boxes = (text: string) => html(text).match(/<input type="checkbox"[^>]*>/g) ?? []

describe('checklists in the preview', () => {
  it('accepts the ways people type them', () => {
    const found = boxes('- [ ] a\n- [x] b\n-[] c\n[ ] d\n[x] e\n- [] f\n- [ ]')
    expect(found).toHaveLength(7)
    expect(found.filter((b) => b.includes('checked'))).toHaveLength(2)
  })
  it('leaves code, links and plain brackets alone', () => {
    expect(boxes('```\n[ ] code\n```\n\n[x](https://example.com)\n\na [ ] in the middle')).toHaveLength(0)
  })
})
