import { computed, inject, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { NodeFx } from '@shared/diagrams'

/**
 * The motion of an element while the diagram is playing: a class that starts its CSS animation, and for how long. With a pause between runs
 * the class is switched on for `seconds`, then off for `every` seconds, again and again; without one the animation just repeats.
 */
export function useFx(get: () => NodeFx | null | undefined) {
  const playing = inject<Ref<boolean>>('dc-playing', ref(false))
  const active = ref(false)
  let timer: number | undefined
  const stop = (): void => { clearTimeout(timer); active.value = false }
  function run(): void {
    const fx = get()
    if (!playing.value || !fx) { active.value = false; return }
    active.value = true
    if (fx.every <= 0) return
    timer = window.setTimeout(() => { active.value = false; timer = window.setTimeout(run, fx.every * 1000) }, fx.seconds * 1000)
  }
  watch([playing, () => JSON.stringify(get() ?? null)], () => { stop(); run() }, { immediate: true })
  onBeforeUnmount(stop)
  const fxClass = computed(() => { const fx = get(); return fx && active.value ? `fx-${fx.type}` : '' })
  const fxStyle = computed(() => { const fx = get(); return fx ? { '--fx-s': `${fx.seconds}s`, '--fx-n': fx.every <= 0 ? 'infinite' : '1' } : {} })
  return { fxClass, fxStyle }
}
