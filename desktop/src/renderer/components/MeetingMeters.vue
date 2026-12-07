<script setup lang="ts">
import { TRACK_LABEL, type TrackStatus } from '@shared/meetings'

/** How loud each source is, and when one of them has gone quiet or dead. */
defineProps<{ tracks: TrackStatus[]; compact?: boolean }>()
const name = (t: TrackStatus): string => (t.track === 'mic' ? 'Microphone' : 'System audio')
const width = (t: TrackStatus): string => `${Math.round(Math.min(1, Math.sqrt(t.level)) * 100)}%`
</script>

<template>
  <div class="mt-meters" :class="{ compact }">
    <div v-for="t in tracks" :key="t.track" class="mt-meter" :class="{ bad: t.stalled, quiet: t.silent }" :title="`${name(t)} (${TRACK_LABEL[t.track]})${t.stalled ? ': nothing arriving' : t.silent ? ': only silence' : ''}`">
      <span v-if="!compact">{{ name(t) }}</span><span v-else>{{ t.track === 'mic' ? 'Mic' : 'Sys' }}</span>
      <i><b :style="{ width: width(t) }"></b></i>
      <small v-if="!compact">{{ t.stalled ? 'no data' : t.silent ? 'silent' : '' }}</small>
    </div>
  </div>
</template>
