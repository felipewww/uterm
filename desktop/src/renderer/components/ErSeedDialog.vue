<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount } from 'vue'
import type { ErColumn } from '@shared/diagrams'

/** The seed rows of a domain table, edited as a grid: one row per record, one cell per column. Values are kept as text. */
const props = defineProps<{ name: string; columns: ErColumn[]; rows: Array<Record<string, string>> }>()
const emit = defineEmits<{ 'update:rows': [rows: Array<Record<string, string>>]; close: [] }>()
const MAX_ROWS = 500

const cols = computed(() => props.columns)
function set(i: number, col: string, value: string): void {
  const next = props.rows.map((r, j) => (j === i ? { ...r, [col]: value } : r))
  emit('update:rows', next)
}
function add(): void { if (props.rows.length < MAX_ROWS) emit('update:rows', [...props.rows, {}]) }
function remove(i: number): void { emit('update:rows', props.rows.filter((_, j) => j !== i)) }
const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')">
      <div class="modal seed-modal" role="dialog" :aria-label="`Seed data for ${name}`">
        <header class="seed-head">
          <div><h2>{{ name }}</h2><p>Rows inserted automatically when the database is created. Leave a cell empty for null or the column default.</p></div>
          <button class="icon-btn" aria-label="Close" @click="emit('close')"><svg class="x" viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
        </header>
        <p v-if="!cols.length" class="seed-none">This table has no columns yet. Add some to fill in data.</p>
        <div v-else class="seed-scroll">
          <table class="seed-grid">
            <thead>
              <tr>
                <th class="seed-n">#</th>
                <th v-for="c in cols" :key="c.id"><span>{{ c.name }}</span><small>{{ c.type }}</small></th>
                <th class="seed-x"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in rows" :key="i">
                <td class="seed-n">{{ i + 1 }}</td>
                <td v-for="c in cols" :key="c.id"><input :value="r[c.id] ?? ''" class="seed-cell" type="text" maxlength="400" :placeholder="c.autoIncrement ? 'auto' : ''" :aria-label="`${c.name}, row ${i + 1}`" @input="set(i, c.id, ($event.target as HTMLInputElement).value)"></td>
                <td class="seed-x"><button class="ep-ic del" title="Remove the row" aria-label="Remove the row" @click="remove(i)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" /></svg></button></td>
              </tr>
              <tr v-if="!rows.length"><td :colspan="cols.length + 2" class="seed-empty">No rows yet.</td></tr>
            </tbody>
          </table>
        </div>
        <footer class="seed-foot">
          <button class="ep-addcol seed-add" :disabled="rows.length >= MAX_ROWS || !cols.length" @click="add"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>Add row</button>
          <span class="seed-count">{{ rows.length }} {{ rows.length === 1 ? 'row' : 'rows' }}</span>
          <button class="btn primary" @click="emit('close')">Done</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
