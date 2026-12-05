import { describe, expect, it } from 'vitest'
import { vBackdropClose } from '../src/renderer/backdropClose'

/** A stand-in for the backdrop element: it just keeps its listeners. */
function backdrop() {
  const handlers = new Map<string, (e: unknown) => void>()
  const el: any = { addEventListener: (t: string, h: (e: unknown) => void) => handlers.set(t, h), removeEventListener: (t: string) => handlers.delete(t) }
  const inner = {}
  let closed = 0
  vBackdropClose.mounted!(el, { value: () => { closed++ } } as never, null as never, null as never)
  const fire = (type: 'mousedown' | 'click', target: unknown) => handlers.get(type)?.({ target })
  return { el, inner, fire, closed: () => closed, handlers }
}

describe('closing a modal by clicking its backdrop', () => {
  it('closes when the press and the release are both on the backdrop', () => {
    const b = backdrop(); b.fire('mousedown', b.el); b.fire('click', b.el)
    expect(b.closed()).toBe(1)
  })
  it('does not close when you press inside the modal (to select text) and let go outside it', () => {
    const b = backdrop(); b.fire('mousedown', b.inner); b.fire('click', b.el) // the browser reports that click on the backdrop
    expect(b.closed()).toBe(0)
  })
  it('does not close when you press on the backdrop and let go inside', () => {
    const b = backdrop(); b.fire('mousedown', b.el); b.fire('click', b.inner)
    expect(b.closed()).toBe(0)
  })
  it('does not remember an earlier press: a stray click after a selection does not close it', () => {
    const b = backdrop(); b.fire('mousedown', b.el); b.fire('click', b.inner); b.fire('click', b.el)
    expect(b.closed()).toBe(0)
  })
  it('lets go of its listeners when the modal goes away', () => {
    const b = backdrop(); vBackdropClose.unmounted!(b.el, {} as never, null as never, null as never)
    expect(b.handlers.size).toBe(0)
  })
})
