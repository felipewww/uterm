<script setup lang="ts">
import { computed } from 'vue'
import { clock } from '@shared/meetings'
import { bookmark, clip, meetings, openMeeting, pauseResume, screenshot, stopMeeting, toggleMic } from '../meetings'
import MeetingMeters from './MeetingMeters.vue'

/** Always on screen while recording, whatever the module: there is no recording without a visible sign of it. */
const s = computed(() => meetings.status)
</script>

<template>
  <div v-if="s" class="mt-bar" :class="{ paused: s.state === 'paused', warn: !!s.warning }" role="status" aria-label="Recording">
    <button type="button" class="mt-bar-title" :title="s.warning || 'Open the meeting'" @click="openMeeting(s.meetingId)">
      <i class="mt-dot" aria-hidden="true"></i>
      <strong>{{ s.state === 'paused' ? 'Paused' : 'REC' }}</strong>
      <span class="mt-time">{{ clock(s.elapsedMs) }}</span>
      <span class="mt-name">{{ s.warning || s.title }}</span>
    </button>
    <MeetingMeters :tracks="s.tracks" compact />
    <button v-if="s.tracks.some((t) => t.track === 'mic')" type="button" class="mt-btn" :class="{ muted: s.micMuted }" :aria-pressed="s.micMuted" title="Only in this recording: the meeting app still hears you" @click="toggleMic">{{ s.micMuted ? 'Mic muted' : 'Mute mic' }}</button>
    <button type="button" class="mt-btn" title="Bookmark this moment" @click="bookmark">Bookmark</button>
    <button type="button" class="mt-btn" title="Screenshot" @click="screenshot">Screenshot</button>
    <button type="button" class="mt-btn" :class="{ on: !!s.clipId }" @click="clip">{{ s.clipId ? 'End clip' : 'Clip' }}</button>
    <button type="button" class="mt-btn" @click="pauseResume">{{ s.state === 'paused' ? 'Resume' : 'Pause' }}</button>
    <button type="button" class="mt-btn stop" @click="stopMeeting">Stop</button>
  </div>
</template>
