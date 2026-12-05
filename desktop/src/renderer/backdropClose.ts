import type { ObjectDirective } from 'vue'

/**
 * `v-backdrop-close="() => close()"` on a modal's backdrop: closes only when the press AND the release both happen on the backdrop itself.
 * (A plain `@click.self` also fires when you press inside the modal, to select text, and let go outside it: the browser reports that click on the
 * element that contains both.)
 */
/** Only what the directive uses of the element, so the file (and its test) needs no DOM types. */
interface Ev { target: unknown }
interface Host { addEventListener(type: string, h: (e: Ev) => void): void; removeEventListener(type: string, h: (e: Ev) => void): void; __bd?: { handler: () => void; downOnSelf: boolean; down: (e: Ev) => void; click: (e: Ev) => void } }

export const vBackdropClose: ObjectDirective<Host, () => void> = {
  mounted(el, binding) {
    const st = { handler: binding.value, downOnSelf: false, down: (e: Ev) => { st.downOnSelf = e.target === el }, click: (e: Ev) => { const ok = st.downOnSelf && e.target === el; st.downOnSelf = false; if (ok) st.handler() } }
    el.__bd = st
    el.addEventListener('mousedown', st.down)
    el.addEventListener('click', st.click)
  },
  updated(el, binding) { if (el.__bd) el.__bd.handler = binding.value },
  unmounted(el) {
    const st = el.__bd; if (!st) return
    el.removeEventListener('mousedown', st.down); el.removeEventListener('click', st.click); delete el.__bd
  }
}
