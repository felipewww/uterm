<script setup lang="ts">
import { closeMeetingTab, meetings } from '../meetings'
import MeetingHome from './MeetingHome.vue'
import MeetingReview from './MeetingReview.vue'

/** The tabs of open meetings, and the list to pick from. */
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
    <MeetingHome v-else />
  </div>
</template>
