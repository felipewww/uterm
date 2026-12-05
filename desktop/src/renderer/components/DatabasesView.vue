<script setup lang="ts">
import { computed } from 'vue'
import { dbs } from '../databases'
import DatabasesHome from './DatabasesHome.vue'
import QueryPane from './QueryPane.vue'
import TableEditor from './TableEditor.vue'

/** The SQL tab on screen, or the home of the module when none is. */
defineEmits<{ create: [] }>()
const tab = computed(() => dbs.tabs.find((t) => t.id === dbs.current) ?? null)
</script>

<template>
  <div class="dv">
    <div class="dv-main">
      <TableEditor v-if="tab?.table" :key="tab.id" :tab="tab" />
      <QueryPane v-else-if="tab" :key="tab.id" :tab="tab" />
      <DatabasesHome v-else @create="$emit('create')" />
    </div>
  </div>
</template>
