<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { clock } from '@shared/meetings'
import { closeMeetingTab, meetings, newMeeting, openMeeting } from '../meetings'
import { projectName } from '../tasks'
import { guard } from '../projects'
import MeetingReview from './MeetingReview.vue'

/** The tabs of open meetings, and the list to pick from. */
const query = ref('')
const hits = ref<Map<string, { atMs: number | null; snippet: string }> | null>(null)
watch([query, () => meetings.rev], async () => {
  const q = query.value.trim()
  if (!q) { hits.value = null; return }
  const r = await window.echo.meetings.search(q) as Array<{ id: string; atMs: number | null; snippet: string }>
  if (q === query.value.trim()) hits.value = new Map(r.map((h) => [h.id, h]))
})
const shown = computed(() => {
  const f = meetings.filter
  return meetings.list.filter((m) => (f.kind === 'all' ? true : f.kind === 'folder' ? m.folderId === f.id : f.kind === 'project' ? m.projectId === f.id : !m.projectId) && (!hits.value || hits.value.has(m.id)))
})
async function importOnly(): Promise<void> {
  const id = await guard(() => window.echo.meetings.importTranscript({ id: null }) as Promise<string | null>)
  if (id) openMeeting(id)
}
const title = (id: string): string => meetings.list.find((m) => m.id === id)?.title ?? ''
</script>

<template>
  <div class="mt">
    <nav class="mt-tabs" aria-label="Open meetings">
      <button type="button" :class="{ on: !meetings.current }" @click="meetings.current = null">All meetings</button>
      <span v-for="id in meetings.tabs" :key="id" class="mt-tab" :class="{ on: meetings.current === id }">
        <button type="button" @click="meetings.current = id">{{ title(id) }}</button>
        <button type="button" class="mt-x" aria-label="Close tab" @click="closeMeetingTab(id)">×</button>
      </span>
    </nav>
    <MeetingReview v-if="meetings.current" :key="meetings.current" :meeting-id="meetings.current" />
    <div v-else class="mt-home">
      <div class="mt-home-top">
        <input v-model="query" type="search" class="mt-search" placeholder="Search titles, transcripts and notes…" aria-label="Search meetings" />
        <button type="button" class="mt-btn big" title="A Teams transcript (.vtt or .docx), without a recording" @click="importOnly">Import transcript</button>
        <button type="button" class="mt-record" @click="newMeeting"><i class="mt-dot" aria-hidden="true"></i>{{ meetings.status ? 'Open the recording' : 'New recording' }}</button>
      </div>
      <ul v-if="shown.length" class="mt-list">
        <li v-for="m in shown" :key="m.id">
          <button type="button" class="mt-row" @click="openMeeting(m.id, hits?.get(m.id)?.atMs ?? undefined)">
            <span class="mt-row-title">{{ m.title }}</span>
            <span class="mt-row-meta">{{ new Date(m.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) }} · {{ clock(m.durationMs) }}<template v-if="m.projectId"> · {{ projectName(m.projectId) }}</template></span>
            <span class="mt-chips">
              <small v-if="m.state === 'recording' || m.state === 'paused'" class="mt-chip rec">{{ m.state }}</small>
              <small v-if="m.state === 'recovered'" class="mt-chip warn">recovered</small>
              <small v-if="m.transcript === 'done'" class="mt-chip">transcript</small>
              <small v-else-if="m.transcript === 'running'" class="mt-chip">transcribing…</small>
            </span>
            <span v-if="hits?.get(m.id)?.snippet" class="mt-snippet">{{ clock(hits.get(m.id)!.atMs ?? 0) }} · {{ hits.get(m.id)!.snippet }}</span>
          </button>
        </li>
      </ul>
      <div v-else class="mt-empty">
        <strong>{{ query ? 'Nothing found' : 'No meetings yet' }}</strong>
        <span v-if="!query">Record the computer's audio and your microphone, mark moments, take screenshots and transcribe afterwards, or import a Teams transcript. Everything stays on this computer.</span>
      </div>
    </div>
  </div>
</template>
