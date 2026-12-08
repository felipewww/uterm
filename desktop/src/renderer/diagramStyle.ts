import { ref, watch } from 'vue'
import { EDGE_SHAPES, type EdgeShape, type NodeStyle } from '@shared/diagrams'

/** How arrows with no shape of their own are drawn, in every diagram. */
const SHAPE_KEY = 'uterm.diagram.line'
const stored = (): EdgeShape => { try { const v = localStorage.getItem(SHAPE_KEY) as EdgeShape; return EDGE_SHAPES.includes(v) ? v : 'step' } catch { return 'step' } }
export const defaultShape = ref<EdgeShape>(stored())
watch(defaultShape, (v) => { try { localStorage.setItem(SHAPE_KEY, v) } catch { /* ignore */ } })

/** An element's own look as CSS variables; whatever is not set falls back to the colour's look in the stylesheet. */
export function styleVars(s?: NodeStyle | null): Record<string, string> {
  const v: Record<string, string> = {}
  if (!s) return v
  if (s.fill) v['--fill'] = s.fill
  if (s.stroke) v['--stroke'] = s.stroke
  if (s.ink) v['--ink'] = s.ink
  if (s.text) v['--tx'] = s.text
  if (s.fillOpacity != null) v['--fa'] = `${s.fillOpacity}%`
  if (s.strokeOpacity != null) v['--sa'] = `${s.strokeOpacity}%`
  if (s.size != null) v['--fs'] = `${s.size}px`
  if (s.bold) v['--fw'] = '700'
  if (s.italic) v['--fst'] = 'italic'
  // a chosen border replaces the soft ring the element wears by itself, which would show behind dashes and dots
  if (s.line || s.width != null || s.stroke) v['--ring'] = 'transparent'
  if (s.line === 'none') v['--sw'] = '0px'
  else {
    if (s.width != null) v['--sw'] = `${s.width}px`
    if (s.line) v['--ss'] = s.line
    // a border that was asked for in a colour but not a width gets a visible one
    if ((s.stroke || s.line) && s.width == null) v['--sw'] = '1.5px'
  }
  return v
}
export const isPlain = (s?: NodeStyle | null) => !s || Object.values(s).every((x) => x == null)
