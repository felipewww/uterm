<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { DbSchema } from '@shared/databases'

/** Which tables of a schema become the data model. Everything is picked at first; narrow it down by hand, or search and pick what the filter shows. */
const props = defineProps<{ schema: DbSchema; connection: string }>()
const emit = defineEmits<{ close: []; confirm: [pick: { tables: string[] | undefined; related: boolean; name: string }] }>()
const names = computed(() => props.schema.tables.filter((t) => t.kind === 'table').map((t) => t.name))
const chosen = ref(new Set(names.value))
const q = ref('')
const related = ref(true)
const name = ref(`${props.connection} · ${props.schema.name}`.slice(0, 120))
const shown = computed(() => names.value.filter((n) => n.toLowerCase().includes(q.value.trim().toLowerCase())))
const toggle = (n: string) => { const s = new Set(chosen.value); if (s.has(n)) s.delete(n); else s.add(n); chosen.value = s }
const setShown = (on: boolean) => { const s = new Set(chosen.value); for (const n of shown.value) { if (on) s.add(n); else s.delete(n) } chosen.value = s }
const all = computed(() => chosen.value.size === names.value.length)
const go = () => emit('confirm', { tables: all.value ? undefined : [...chosen.value], related: !all.value && related.value, name: name.value.trim() || props.schema.name })
const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')">
      <div class="modal exm" role="dialog" :aria-label="`Export ${schema.name} to a data model`">
        <header><h2>Export to a data model</h2><p>Pick the tables of <strong>{{ schema.name }}</strong> to draw in Diagrams. The columns, keys and relations come with them.</p></header>
        <label class="exm-field"><span>Name of the model</span><input v-model="name" maxlength="120" spellcheck="false" /></label>
        <div class="exm-tools">
          <input v-model="q" class="exm-search" placeholder="Filter tables…" spellcheck="false" aria-label="Filter tables" />
          <button class="btn small" @click="setShown(true)">{{ q ? 'Pick shown' : 'Pick all' }}</button>
          <button class="btn small" @click="setShown(false)">{{ q ? 'Clear shown' : 'Clear' }}</button>
        </div>
        <div class="exm-list" role="group" aria-label="Tables">
          <label v-for="n in shown" :key="n" class="exm-row" :class="{ on: chosen.has(n) }"><input type="checkbox" :checked="chosen.has(n)" @change="toggle(n)" /><span>{{ n }}</span></label>
          <p v-if="!shown.length" class="exm-none">{{ names.length ? 'No table matches.' : 'This schema has no tables.' }}</p>
        </div>
        <label v-if="!all" class="exm-opt"><input v-model="related" type="checkbox" /><span>Also bring the tables they are related to <small>(one step, through foreign keys)</small></span></label>
        <footer>
          <span class="exm-count">{{ chosen.size }} of {{ names.length }} picked</span>
          <button class="btn" @click="emit('close')">Cancel</button>
          <button class="btn primary" :disabled="!chosen.size" @click="go">Create model</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
