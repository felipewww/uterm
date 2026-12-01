<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { notify, selected } from '../store'
import { moveTab } from '../tabOrder'

/** Commands the user chose to keep for a plain terminal (only the commands, never the output). Nothing runs unless clicked. */
interface Cmd { id: string; label: string | null; command: string }
const list = ref<Cmd[]>([])
const text = ref('')
const label = ref('')
const s = computed(() => selected())
const isShell = computed(() => s.value?.agentType === 'shell')
const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

async function load() { list.value = isShell.value && s.value ? await window.echo.commands.list({ sessionId: s.value.id }) : [] }
watch(() => [s.value?.id, isShell.value], load, { immediate: true })

async function add() {
  if (!s.value || !text.value.trim()) return
  try { await window.echo.commands.add({ sessionId: s.value.id, command: text.value, label: label.value || null }); text.value = ''; label.value = ''; await load() } catch (e) { notify('error', clean(e), 5000) }
}
// drag a command to another place: above the middle of a card goes before it, below goes after
const dragId = ref<string | null>(null)
const drop = ref<{ id: string; after: boolean } | null>(null)
function onDragStart(e: DragEvent, c: Cmd) {
  e.dataTransfer?.setData('text/plain', c.id)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  setTimeout(() => { dragId.value = c.id }, 0) // after the browser took its drag image
}
function onDragOver(e: DragEvent, c: Cmd) {
  if (!dragId.value) return
  e.preventDefault()
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  drop.value = dragId.value === c.id ? null : { id: c.id, after: e.clientY > r.top + r.height / 2 }
}
function onDragEnd() { dragId.value = null; drop.value = null }
async function onDrop(e: DragEvent) {
  e.preventDefault()
  const d = drop.value; const id = dragId.value
  onDragEnd()
  if (!d || !id || !s.value) return
  const ids = moveTab(list.value.map((c) => c.id), id, d.id, d.after)
  list.value = ids.map((x) => list.value.find((c) => c.id === x)!) // show it at once
  try { await window.echo.commands.reorder({ sessionId: s.value.id, ids }) } catch (err) { notify('error', clean(err), 5000); await load() }
}
async function remove(c: Cmd) { await window.echo.commands.remove({ id: c.id }); await load() }
async function run(c: Cmd, go: boolean) {
  const ok = await window.echo.commands.run({ id: c.id, run: go })
  if (!ok) notify('info', 'Open the terminal first: commands are only sent to a running plain terminal.', 4000)
}
</script>

<template>
  <div class="cmds">
    <div v-if="!isShell" class="cmds-empty">Saved commands belong to plain terminals.<small>Open one with New session → New terminal.</small></div>
    <template v-else>
      <header class="cmds-head">
        <h3>Saved commands</h3>
        <small>For this terminal only. Output is never saved.</small>
      </header>

      <form class="cmd-form" @submit.prevent="add">
        <input v-model="label" class="cmd-input" placeholder="Title (optional)" aria-label="Title" />
        <div class="cmd-form-row">
          <input v-model="text" class="cmd-input mono" placeholder="Command, e.g. docker compose up mysql" aria-label="Command" />
          <button class="btn primary" type="submit" :disabled="!text.trim()">Save</button>
        </div>
      </form>

      <ul v-if="list.length" class="cmds-list">
        <li
          v-for="c in list" :key="c.id" class="cmd" draggable="true" title="Drag to reorder"
          :class="{ dragging: dragId === c.id, 'drop-before': drop?.id === c.id && !drop.after, 'drop-after': drop?.id === c.id && drop.after }"
          @dragstart="onDragStart($event, c)" @dragover="onDragOver($event, c)" @dragleave="drop = null" @drop="onDrop" @dragend="onDragEnd"
        >
          <div class="cmd-body">
            <span v-if="c.label" class="cmd-label">{{ c.label }}</span>
            <code class="cmd-code">{{ c.command }}</code>
          </div>
          <div class="cmd-actions">
            <button class="cmd-act paste" title="Paste into the terminal (you press Enter)" aria-label="Paste into the terminal" @click="run(c, false)">
              <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.75" /><path d="m4.75 6.5 1.9 1.6-1.9 1.6M8.25 9.9h3" /></svg>
            </button>
            <button class="cmd-act run" title="Run it now" aria-label="Run it now" @click="run(c, true)">
              <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M5.5 3.5v9l7-4.5z" /></svg>
            </button>
            <button class="cmd-act danger" title="Remove" aria-label="Remove command" @click="remove(c)">
              <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 5h9M6.5 5V3.5h3V5M5 5l.5 7.5h5L11 5" /></svg>
            </button>
          </div>
        </li>
      </ul>
      <div v-else class="cmds-empty">Nothing saved yet.<small>Add the commands you run often, like <code>npm run start:dev</code>.</small></div>
</template>
  </div>
</template>
