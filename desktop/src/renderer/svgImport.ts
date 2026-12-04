/**
 * Turns an SVG file you picked into a safe, small SVG to keep: only drawing elements, no scripts, no links out, no event handlers.
 * It is shown through an <img> (a data URL), which cannot run scripts or load anything either; this is a second lock.
 */
const ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'use', 'symbol', 'title', 'desc'])
const MAX_BYTES = 100_000

export function sanitizeSvg(source: string): string {
  if (source.length > MAX_BYTES) throw new Error('That SVG is larger than 100 KB.')
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (doc.querySelector('parsererror') || root.localName.toLowerCase() !== 'svg') throw new Error('That file is not a valid SVG.')
  const clean = (el: Element): void => {
    for (const child of [...el.children]) {
      const name = child.localName.toLowerCase()
      if (name === 'a') { child.replaceWith(...child.childNodes); clean(el); return } // a link wrapper: keep the drawing, drop the link
      if (!ELEMENTS.has(name)) { child.remove(); continue }
      if (name === 'use' && !(child.getAttribute('href') ?? child.getAttribute('xlink:href') ?? '').startsWith('#')) { child.remove(); continue }
      clean(child)
    }
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase(); const value = a.value
      const external = /url\(\s*['"]?(?!#)/i.test(value) || /^\s*(javascript|data|https?):/i.test(value)
      const link = name === 'href' || name === 'xlink:href'
      if (name.startsWith('on') || name === 'style' && external || (link && !value.startsWith('#')) || (name !== 'href' && name !== 'xlink:href' && external)) el.removeAttribute(a.name)
    }
  }
  clean(root)
  if (!root.getAttribute('viewBox')) {
    const w = parseFloat(root.getAttribute('width') ?? ''); const h = parseFloat(root.getAttribute('height') ?? '')
    if (w > 0 && h > 0) root.setAttribute('viewBox', `0 0 ${w} ${h}`)
    else throw new Error('That SVG has no size (no viewBox).')
  }
  root.removeAttribute('width'); root.removeAttribute('height')
  root.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  return new XMLSerializer().serializeToString(root)
}
export const svgUrl = (svg: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
