<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { dbs, closeQuery, connectionOf, renameTab, showQuery } from '../databases'
import { inDatabases } from '../store'

/** The open SQL tabs, along the top, in the order they were opened. The strip belongs to the database module only. */
defineEmits<{ create: [] }>()
/** Double-click a tab to name it. Enter keeps the name, Esc leaves it as it was. */
const editing = ref<string | null>(null)
const text = ref('')
async function startRename(id: string, title: string): Promise<void> { editing.value = id; text.value = title; await nextTick(); const el = document.querySelector<HTMLInputElement>('.tab-rename'); el?.focus(); el?.select() }
function commit(): void { const id = editing.value; editing.value = null; if (id) renameTab(id, text.value) }
const on = (id: string) => inDatabases.value && dbs.current === id
</script>

<template>
  <div class="tabbar databases">
    <div class="tabs" role="tablist" aria-label="Open SQL tabs">
      <div
        v-for="t in dbs.tabs" :key="t.id" class="tab db-tab" role="tab" tabindex="0" :aria-selected="on(t.id)" :class="{ active: on(t.id) }" :title="`${t.title} · ${connectionOf(t.connId)?.name ?? 'deleted connection'}\nDouble-click to rename`"
        @click="showQuery(t.id)" @keydown.enter="showQuery(t.id)" @auxclick.middle.prevent="closeQuery(t.id)"
      >
        <i v-if="t.running" class="spin"></i>
        <i v-else class="drv" :class="connectionOf(t.connId)?.driver ?? 'postgres'">{{ connectionOf(t.connId)?.driver === 'mysql' ? 'My' : 'Pg' }}</i>
        <input v-if="editing === t.id" v-model="text" class="tab-rename" maxlength="40" aria-label="Tab name" @click.stop @dblclick.stop @mousedown.stop @keydown.enter.stop.prevent="commit" @keydown.esc.stop.prevent="editing = null" @blur="commit" />
        <span v-else class="tab-title" @dblclick.stop="startRename(t.id, t.title)">{{ t.title }}</span>
        <button class="tab-close" title="Close this tab" aria-label="Close this tab" @click.stop="closeQuery(t.id)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
      </div>
    </div>
    <button class="tab-new" title="New connection" aria-label="New connection" @click="$emit('create')">
      <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>
    </button>
  </div>
</template>
