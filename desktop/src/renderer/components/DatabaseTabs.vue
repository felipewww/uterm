<script setup lang="ts">
import { dbs, closeQuery, connectionOf, showQuery } from '../databases'
import { inDatabases } from '../store'

/** The open SQL tabs, along the top, in the order they were opened. The strip belongs to the database module only. */
defineEmits<{ create: [] }>()
const on = (id: string) => inDatabases.value && dbs.current === id
</script>

<template>
  <div class="tabbar databases">
    <div class="tabs" role="tablist" aria-label="Open SQL tabs">
      <div
        v-for="t in dbs.tabs" :key="t.id" class="tab db-tab" role="tab" tabindex="0" :aria-selected="on(t.id)" :class="{ active: on(t.id) }" :title="`${t.title} · ${connectionOf(t.connId)?.name ?? 'deleted connection'}`"
        @click="showQuery(t.id)" @keydown.enter="showQuery(t.id)" @auxclick.middle.prevent="closeQuery(t.id)"
      >
        <i v-if="t.running" class="spin"></i>
        <i v-else class="drv" :class="connectionOf(t.connId)?.driver ?? 'postgres'">{{ connectionOf(t.connId)?.driver === 'mysql' ? 'My' : 'Pg' }}</i>
        <span class="tab-title">{{ t.title }}</span>
        <button class="tab-close" title="Close this tab" aria-label="Close this tab" @click.stop="closeQuery(t.id)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
      </div>
    </div>
    <button class="tab-new" title="New connection" aria-label="New connection" @click="$emit('create')">
      <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>
    </button>
  </div>
</template>
