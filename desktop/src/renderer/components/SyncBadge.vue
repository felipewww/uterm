<script setup lang="ts">
import { computed } from 'vue'
import { stateLabel, sync, syncInfo, where } from '../sync'

/** The state of one diagram in the cloud (or the shared folder), as a small pill. Nothing is shown for a diagram that is only on this computer. */
const props = defineProps<{ id: string }>()
const info = computed(() => syncInfo(props.id))
const text = computed(() => {
  const i = info.value; if (!i) return ''
  if (i.state === 'conflict') return 'Conflict: choose a version'
  if (i.state === 'error') return `Not saved to ${where()}`
  if (i.state === 'offline') return 'Offline: saved here'
  if (i.state === 'saving') return 'Syncing…'
  if (i.state === 'deleting') return 'Removing…'
  return 'Synced'
})
function open(): void { if (info.value?.state === 'conflict') sync.conflictsOpen = true }
</script>

<template>
  <button v-if="info" type="button" class="sync-pill" :class="info.state" role="status" :title="info.error || stateLabel(info.state)" @click="open">
    <span class="sync-dot" :class="info.state" aria-hidden="true"></span>{{ text }}
  </button>
</template>
