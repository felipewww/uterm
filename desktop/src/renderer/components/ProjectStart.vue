<script setup lang="ts">
import type { ProjectView } from '@shared/projects'
import { AGENT_LABELS, CODING_AGENTS, type AgentType } from '@shared/types'
import { newProjectSession, projects } from '../projects'
import { store } from '../store'
import AgentIcon from './AgentIcon.vue'

/** What a project shows with every tab closed: just the ways to start working. */
defineProps<{ project: ProjectView }>()
const installed = (a: AgentType): boolean => !store.agents[a] || store.agents[a]!.installed
</script>

<template>
  <div class="ph">
    <p>Nothing open. Pick something on the left, or start here.</p>
    <div v-if="project.dir" class="ph-start">
      <button v-for="a in CODING_AGENTS.filter(installed)" :key="a" type="button" class="ph-agent" @click="newProjectSession(a)"><AgentIcon :agent="a" />{{ AGENT_LABELS[a].label }}</button>
      <button type="button" class="ph-agent" @click="newProjectSession('shell')"><AgentIcon agent="shell" />Terminal</button>
    </div>
    <button v-else type="button" class="btn primary" @click="projects.dialog = { mode: 'edit', id: project.id }">Choose the project folder</button>
  </div>
</template>
