import type { NodeStyle } from '@shared/diagrams'

/** An element's own look as CSS variables; whatever is not set falls back to the colour's look in the stylesheet. */
export function styleVars(s?: NodeStyle | null): Record<string, string> {
  const v: Record<string, string> = {}
  if (!s) return v
  if (s.fill) v['--fill'] = s.fill
  if (s.stroke) v['--stroke'] = s.stroke
  if (s.ink) v['--ink'] = s.ink
  if (s.text) v['--tx'] = s.text
  if (s.line === 'none') v['--sw'] = '0px'
  else {
    if (s.width != null) v['--sw'] = `${s.width}px`
    if (s.line) v['--ss'] = s.line
    // a border that was asked for in a colour but not a width gets a visible one
    if (s.stroke && s.width == null) v['--sw'] = '1.5px'
  }
  return v
}
export const isPlain = (s?: NodeStyle | null) => !s || Object.values(s).every((x) => x == null)
