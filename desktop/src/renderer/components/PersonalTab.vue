<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { minuteOf, type MinuteRow } from '@shared/minutes'
import { addDays, weekStart } from '@shared/stats'
import PersonalView from './PersonalView.vue'

/** Reads the minute record while the Personal tab is on screen, again every minute. */
const rows = shallowRef<MinuteRow[] | null>(null)
const now = ref(new Date())
const failed = ref('')
let timer: number | undefined
async function load() {
  if (document.visibilityState === 'hidden') return
  const at = new Date()
  try {
    // as far back as the calendar shows: 26 weeks, the current one included
    rows.value = await window.echo.time.range({ from: minuteOf(addDays(weekStart(at), -7 * 25).getTime()), to: minuteOf(at.getTime()) + 1 }) as MinuteRow[]
    now.value = at
    failed.value = ''
  } catch (e) { failed.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
}
onMounted(() => { void load(); timer = window.setInterval(load, 60_000) })
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <PersonalView v-if="rows" :rows="rows" :now="now" />
  <p v-else class="pv-wait">{{ failed ? `Could not read your statistics: ${failed}` : 'Reading your time…' }}</p>
</template>
