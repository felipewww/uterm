<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'

/** One filter: a pill that shows what is chosen and opens the choices. The first option means "no filter". */
const props = defineProps<{ modelValue: string; options: Array<{ value: string; label: string; color?: string; hint?: string }>; note?: string; label: string; icon: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const root = ref<HTMLElement | null>(null)
const search = ref<HTMLInputElement | null>(null)
const open = ref(false)
const query = ref('')
const chosen = computed(() => props.options.find((o) => o.value === props.modelValue) ?? props.options[0]!)
const active = computed(() => props.modelValue !== props.options[0]!.value)
const shown = computed(() => props.options.filter((o) => o.label.toLowerCase().includes(query.value.trim().toLowerCase())))

const outside = (e: PointerEvent): void => { if (!root.value?.contains(e.target as Node)) close() }
function close(): void { open.value = false; document.removeEventListener('pointerdown', outside, true) }
async function toggle(): Promise<void> {
  if (open.value) { close(); return }
  open.value = true; query.value = ''
  document.addEventListener('pointerdown', outside, true)
  await nextTick(); search.value?.focus()
}
function pick(value: string): void { emit('update:modelValue', value); close() }
function first(): void { if (shown.value[0]) pick(shown.value[0].value) }
onBeforeUnmount(close)
</script>

<template>
  <div ref="root" class="tkf-menu" :class="{ active, open }" @keydown.esc.stop="close">
    <button type="button" class="tkf-pill" :aria-label="`${label}: ${chosen.label}`" :aria-expanded="open" @click="toggle">
      <i v-if="chosen.color" class="tkf-dot" :style="{ background: chosen.color }"></i>
      <svg v-else viewBox="0 0 16 16" aria-hidden="true"><path :d="icon" /></svg>
      <span>{{ chosen.label }}</span>
      <svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.500 6.500 8 10l3.500-3.500" /></svg>
    </button>
    <div v-if="open" class="tkf-pop">
      <input v-if="options.length > 8" ref="search" v-model="query" class="tkf-find" :placeholder="`Find ${label.toLowerCase()}`" :aria-label="`Find ${label.toLowerCase()}`" @keydown.enter.prevent="first" />
      <ul>
        <li v-for="o in shown" :key="o.value">
          <button type="button" :aria-pressed="o.value === modelValue" @click="pick(o.value)">
            <i class="tkf-dot" :style="{ background: o.color ?? 'transparent' }"></i><span>{{ o.label }}<small v-if="o.hint">{{ o.hint }}</small></span><b v-if="o.value === modelValue">✓</b>
          </button>
        </li>
      </ul>
      <p v-if="note" class="tkf-note">{{ note }}</p>
    </div>
  </div>
</template>
