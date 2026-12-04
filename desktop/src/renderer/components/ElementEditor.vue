<script setup lang="ts">
import { computed, ref } from 'vue'
import type { NodeStyle } from '@shared/diagrams'
import { COLORS, itemOf } from '../diagramCatalog'
import { gallery } from '../diagramIcons'
import { icons, importedUrl, removeEntry, saveEntry, type ElementDraft } from '../diagramLibrary'
import { sanitizeSvg } from '../svgImport'

/** Make or change one of your own elements: pick an icon (from the gallery or an SVG you import), name it, give it its colours. */
const props = defineProps<{ draft: ElementDraft; editing: boolean }>()
const emit = defineEmits<{ save: [d: ElementDraft]; remove: [id: string]; close: [] }>()

const d = ref<ElementDraft>({ ...props.draft, style: { ...(props.draft.style ?? {}) } })
const query = ref('')
const problem = ref('')
const sure = ref<string | null>(null)
const file = ref<HTMLInputElement | null>(null)

const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = gallery().map((g) => ({ kind: `ic-${g.id}`, name: g.name, paths: g.paths, hay: `${g.name} ${g.words}`.toLowerCase() }))
  return q ? list.filter((i) => i.hay.includes(q)) : list
})
const mine = computed(() => icons().filter((i) => !query.value.trim() || i.name.toLowerCase().includes(query.value.trim().toLowerCase())))
const preview = computed(() => ({ ...itemOf(d.value.icon), color: d.value.color }))
const st = computed(() => d.value.style ?? {})
function setStyle(patch: Partial<NodeStyle>): void {
  const next = { ...st.value, ...patch } as Record<string, unknown>
  for (const k of Object.keys(next)) if (next[k] === null || next[k] === undefined || next[k] === '') delete next[k]
  d.value = { ...d.value, style: next }
}
const pv = computed(() => {
  const v: Record<string, string> = {}
  if (st.value.fill) v['--fill'] = st.value.fill
  if (st.value.stroke) { v['--stroke'] = st.value.stroke; v['--sw'] = `${st.value.width ?? 1.5}px` }
  if (st.value.ink) v['--ink'] = st.value.ink
  if (st.value.text) v['--tx'] = st.value.text
  return v
})

async function pick(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]; input.value = ''
  if (!f) return
  problem.value = ''
  try {
    const svg = sanitizeSvg(await f.text())
    const id = crypto.randomUUID()
    await saveEntry({ id, type: 'icon', name: f.name.replace(/\.svg$/i, '').slice(0, 60) || 'Icon', data: { svg } })
    d.value = { ...d.value, icon: `svg-${id}` }
  } catch (err) { problem.value = (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
}
async function dropIcon(id: string): Promise<void> {
  if (sure.value !== id) { sure.value = id; return }
  sure.value = null
  try { await removeEntry(id); if (d.value.icon === `svg-${id}`) d.value = { ...d.value, icon: 'ic-cloud' } } catch (err) { problem.value = (err as Error).message }
}
const ok = computed(() => d.value.name.trim().length > 0)
</script>

<template>
  <div class="ee-back" @mousedown.self="emit('close')" @keydown.esc.stop="emit('close')">
    <div class="ee" role="dialog" aria-modal="true" :aria-label="editing ? 'Edit element' : 'New element'">
      <header class="ee-head">{{ editing ? 'Edit element' : 'New element' }}</header>
      <div class="ee-body">
        <div class="ee-left">
          <div class="ee-preview" :class="`c-${d.color}`" :style="pv">
            <div class="fn-tile"><img v-if="preview.img" :src="preview.img" class="fn-img" alt=""><svg v-else aria-hidden="true" viewBox="0 0 24 24"><path v-for="(p, i) in preview.icon" :key="i" :d="p" /></svg></div>
            <div class="fn-name"><span class="fn-label">{{ d.name || 'Name' }}</span></div>
          </div>
          <label class="ee-field">Name<input v-model="d.name" class="dc-input" type="text" maxlength="60" placeholder="e.g. Cognito, Eligibility API" aria-label="Element name" autofocus @keydown.enter="ok && emit('save', d)"></label>
          <div class="ee-field">
Colour
            <div class="dc-swatches"><button v-for="c in COLORS" :key="c.id" class="dc-swatch" :class="[`c-${c.id}`, { on: d.color === c.id }]" :title="c.label" :aria-label="c.label" @click="d.color = c.id" /></div>
          </div>
          <div class="ee-field">
Fill, border, icon, text (optional)
            <div class="ee-pickers">
              <label>Fill<input type="color" :value="st.fill ?? '#8b919c'" @input="setStyle({ fill: ($event.target as HTMLInputElement).value })"><button v-if="st.fill" class="ds-auto" @click="setStyle({ fill: null })">reset</button></label>
              <label>Border<input type="color" :value="st.stroke ?? '#8b919c'" @input="setStyle({ stroke: ($event.target as HTMLInputElement).value })"><button v-if="st.stroke" class="ds-auto" @click="setStyle({ stroke: null })">reset</button></label>
              <label>Icon<input type="color" :value="st.ink ?? '#8b919c'" @input="setStyle({ ink: ($event.target as HTMLInputElement).value })"><button v-if="st.ink" class="ds-auto" @click="setStyle({ ink: null })">reset</button></label>
              <label>Text<input type="color" :value="st.text ?? '#8b919c'" @input="setStyle({ text: ($event.target as HTMLInputElement).value })"><button v-if="st.text" class="ds-auto" @click="setStyle({ text: null })">reset</button></label>
            </div>
          </div>
        </div>
        <div class="ee-right">
          <div class="ee-find"><input v-model="query" type="search" placeholder="Find an icon" aria-label="Find an icon"><button class="dc-btn" @click="file?.click()">Import SVG…</button><input ref="file" type="file" accept=".svg,image/svg+xml" hidden @change="pick"></div>
          <p v-if="problem" class="ee-problem" role="alert">{{ problem }}</p>
          <div class="ee-grid">
            <template v-if="mine.length">
              <div class="ee-sub">Imported</div>
              <div v-for="i in mine" :key="i.id" class="ee-ico-wrap">
                <button class="ee-ico" :class="{ on: d.icon === `svg-${i.id}` }" :title="i.name" @click="d.icon = `svg-${i.id}`"><img :src="importedUrl(`svg-${i.id}`)!" alt=""></button>
                <button class="ee-x" :class="{ ask: sure === i.id }" :title="sure === i.id ? 'Click again: diagrams using it will show a plain box' : 'Remove this imported icon'" :aria-label="`Remove ${i.name}`" @click="dropIcon(i.id)">{{ sure === i.id ? '?' : '×' }}</button>
              </div>
              <div class="ee-sub">Gallery</div>
            </template>
            <button v-for="i in shown" :key="i.kind" class="ee-ico" :class="{ on: d.icon === i.kind }" :title="i.name" @click="d.icon = i.kind"><svg aria-hidden="true" viewBox="0 0 24 24"><path v-for="(p, n) in i.paths" :key="n" :d="p" /></svg></button>
          </div>
        </div>
      </div>
      <footer class="ee-foot">
        <button v-if="editing" class="dc-btn danger" @click="emit('remove', d.id)">Delete</button>
        <span class="ee-spacer"></span>
        <button class="dc-btn" @click="emit('close')">Cancel</button>
        <button class="dc-btn primary" :disabled="!ok" @click="emit('save', d)">Save</button>
      </footer>
    </div>
  </div>
</template>
