<script setup lang="ts">
import { computed } from 'vue'
import { BANNER, COLS } from '../banner'
import { projectsOf } from '../projects'
import { openDiagram, store } from '../store'

/** The home of the diagrams module: start something, or go back to what you touched last. Same look as the home of sessions. */
defineEmits<{ create: [kind: 'diagram' | 'model'] }>()
const recent = computed(() => store.diagrams.filter((d) => !d.parentId).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5))
const groupOf = (id: string | null) => store.folders.find((f) => f.id === id)?.name ?? ''
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`
}
</script>

<template>
  <div class="welcome">
    <div class="welcome-inner">
      <div class="brand">
        <pre class="banner" aria-label="uTerm" :style="{ '--cols': COLS }">{{ BANNER }}</pre>
        <p class="tagline">Flows and data models for your projects</p>
      </div>

      <div class="welcome-actions">
        <button class="start-btn primary" @click="$emit('create', 'diagram')">
          <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="2.5" width="5" height="4" rx="1" /><rect x="9" y="9.5" width="5" height="4" rx="1" /><path d="M4.5 6.5v3h4.5" /></svg>
          <span><strong>New diagram</strong><small>A flow with diagrams inside its steps</small></span>
        </button>
        <button class="start-btn" @click="$emit('create', 'model')">
          <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.5h12M6.5 6.5V13" /></svg>
          <span><strong>New data model</strong><small>Tables, columns and relationships</small></span>
        </button>
      </div>

      <div v-if="recent.length" class="welcome-recent">
        <div class="eyebrow">Recent</div>
        <button v-for="d in recent" :key="d.id" class="recent-row dg" @click="openDiagram(d.id)">
          <span class="recent-ico" :class="{ model: d.kind === 'er' }">
            <svg v-if="d.kind === 'er'" aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.5h12M6.5 6.5V13" /></svg>
            <svg v-else aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="2.5" width="5" height="4" rx="1" /><rect x="9" y="9.5" width="5" height="4" rx="1" /><path d="M4.5 6.5v3h4.5" /></svg>
          </span>
          <span class="recent-title">{{ d.name }}<span v-for="name in projectsOf(d.id)" :key="name" class="pj-tag" :title="`In the project ${name}`">{{ name }}</span></span>
          <span class="agent-tag">{{ d.kind === 'er' ? 'Data model' : 'Diagram' }}</span>
          <span class="recent-path">{{ groupOf(d.folderId) }}</span>
          <span class="recent-time">{{ ago(d.updatedAt) }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
