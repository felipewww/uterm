<script setup lang="ts">
import { computed, watch } from 'vue'
import { inSessions, selected, sideTabNow, store } from '../store'
import ActivityPanel from './ActivityPanel.vue'
import CommandsPanel from './CommandsPanel.vue'
import ComputerPanel from './ComputerPanel.vue'
import DockerPanel from './DockerPanel.vue'

/** The right-hand side: Activity (the agent's structured feed and the voice composer) and Computer (machine and terminal resources). */

const TITLES = { activity: 'Activity', commands: 'Commands', computer: 'Computer', docker: 'Docker' } as const
const isShell = computed(() => selected()?.agentType === 'shell')
// A plain terminal has no agent activity: Activity is locked and Commands is the default. Agents keep their own tabs.
watch([() => selected()?.id, isShell], () => {
  if (!inSessions.value) return
  if (isShell.value && store.sideTab === 'activity') store.sideTab = 'commands'
  else if (!isShell.value && store.sideTab === 'commands') store.sideTab = 'activity'
}, { immediate: true })
</script>

<template>
  <aside class="activity side">
    <div class="side-title">{{ TITLES[sideTabNow] }}</div>
    <ActivityPanel v-show="sideTabNow === 'activity'" />
    <CommandsPanel v-if="sideTabNow === 'commands'" />
    <ComputerPanel v-if="sideTabNow === 'computer'" />
    <DockerPanel v-if="sideTabNow === 'docker'" />
  </aside>
</template>
