<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { minuteOf, type MinuteRow } from '@shared/minutes'
import { addDays, weekStart } from '@shared/stats'
import { AGENT_LABELS, type AgentType } from '@shared/types'
import { projects } from '../projects'
import PersonalView from './PersonalView.vue'

/** Where the time went: on one project, grouped by agent, or on all of them (no `projectId`), grouped by project. Read while on screen, again every minute. */
const props = defineProps<{ projectId?: string }>()
const all = shallowRef<MinuteRow[] | null>(null)
const now = ref(new Date())
const failed = ref('')
const label = (a: string): string => (a === 'shell' ? 'Terminals' : AGENT_LABELS[a as AgentType]?.label ?? a)
// the view groups by top folder: here the "folder" of a minute is its agent, or its project
const rows = computed(() => all.value?.flatMap((r) => {
  let group: { id: string; name: string }
  if (props.projectId) { if (r.projectId !== props.projectId) return []; group = { id: r.agentType, name: label(r.agentType) } }
  else { const p = projects.list.find((x) => x.id === r.projectId); if (!p) return []; group = { id: p.id, name: p.name } }
  return [{ ...r, folderId: group.id, folderPath: [group] }]
}))
let timer: number | undefined
async function load() {
  if (document.visibilityState === 'hidden') return
  const at = new Date()
  try {
    // as far back as the calendar shows: 26 weeks, the current one included
    all.value = await window.echo.time.range({ from: minuteOf(addDays(weekStart(at), -7 * 25).getTime()), to: minuteOf(at.getTime()) + 1 }) as MinuteRow[]
    now.value = at
    failed.value = ''
  } catch (e) { failed.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
}
onMounted(() => { void load(); timer = window.setInterval(load, 60_000) })
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <PersonalView v-if="rows" :rows="rows" :now="now" :title="projectId ? 'Statistics' : 'All projects'" />
  <p v-else class="pv-wait">{{ failed ? `Could not read the statistics: ${failed}` : 'Reading the time…' }}</p>
</template>
