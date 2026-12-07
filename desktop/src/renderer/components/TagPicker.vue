<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { COLOR_PRESETS } from '../design/theme'
import { setTagColor, tagColor } from '../tagColors'
import { allTags } from '../tasks'
import TagChip from './TagChip.vue'

/** Labels like on GitHub: tick the ones there are, or type a new name; each has a colour. */
const props = defineProps<{ modelValue: string[] }>()
const emit = defineEmits<{ 'update:modelValue': [tags: string[]] }>()
const open = ref(false)
const query = ref('')
const colouring = ref('')
const input = ref<HTMLInputElement | null>(null)
const name = computed(() => query.value.replace(/,/g, ' ').trim().slice(0, 40))
const known = computed(() => [...new Set([...allTags.value, ...props.modelValue])].sort())
const shown = computed(() => known.value.filter((t) => t.toLowerCase().includes(name.value.toLowerCase())))
const exists = computed(() => known.value.some((t) => t.toLowerCase() === name.value.toLowerCase()))

async function show(): Promise<void> {
  open.value = !open.value
  query.value = ''; colouring.value = ''
  if (open.value) { await nextTick(); input.value?.focus() }
}
function toggle(tag: string): void {
  if (props.modelValue.includes(tag)) emit('update:modelValue', props.modelValue.filter((t) => t !== tag))
  else if (props.modelValue.length < 20) emit('update:modelValue', [...props.modelValue, tag])
}
function enter(): void {
  if (!name.value) return
  const same = known.value.find((t) => t.toLowerCase() === name.value.toLowerCase())
  toggle(same ?? name.value)
  query.value = ''
}
function paint(tag: string, color: string): void { setTagColor(tag, color); colouring.value = '' }
function escape(e: KeyboardEvent): void { if (open.value) { e.preventDefault(); e.stopPropagation(); open.value = false } }
</script>

<template>
  <div class="tk-tags" @keydown.esc="escape">
    <div class="tk-tags-have">
      <button v-for="t in modelValue" :key="t" type="button" class="tk-tags-chip" :title="`Remove ${t}`" @click="toggle(t)"><TagChip :name="t" /></button>
      <button type="button" class="tk-tags-add" :aria-expanded="open" @click="show">+ Tag</button>
    </div>
    <div v-if="open" class="tk-tags-menu">
      <input ref="input" v-model="query" class="tk-tags-search" maxlength="40" placeholder="Find or create a tag" aria-label="Find or create a tag" @keydown.enter.exact.prevent="enter" />
      <ul>
        <li v-for="t in shown" :key="t">
          <div>
            <button type="button" class="tk-tags-dot" :style="{ background: tagColor(t) }" :aria-label="`Colour of ${t}`" title="Change colour" @click="colouring = colouring === t ? '' : t"></button>
            <button type="button" class="tk-tags-name" :aria-pressed="modelValue.includes(t)" @click="toggle(t)">{{ t }}<i v-if="modelValue.includes(t)">✓</i></button>
          </div>
          <div v-if="colouring === t" class="tk-tags-colors">
            <button v-for="c in COLOR_PRESETS" :key="c" type="button" :class="{ on: tagColor(t) === c }" :style="{ background: c }" :aria-label="`Colour ${c}`" @click="paint(t, c)"></button>
          </div>
        </li>
        <li v-if="name && !exists"><button type="button" class="tk-tags-name" @click="enter">Create <TagChip :name="name" /></button></li>
        <li v-if="!name && !known.length" class="tk-tags-none">Type a name and press Enter.</li>
      </ul>
    </div>
  </div>
</template>
