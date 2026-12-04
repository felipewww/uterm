<script setup lang="ts">
import { computed } from 'vue'
import { dbs } from '../databases'
import DatabasesHome from './DatabasesHome.vue'
import QueryPane from './QueryPane.vue'

/** The SQL tab on screen, or the home of the module when none is. */
defineEmits<{ create: [] }>()
const tab = computed(() => dbs.tabs.find((t) => t.id === dbs.current) ?? null)
</script>

<template>
  <div class="dv">
    <div class="dv-main">
      <QueryPane v-if="tab" :key="tab.id" :tab="tab" />
      <DatabasesHome v-else @create="$emit('create')" />
    </div>
  </div>
</template>
