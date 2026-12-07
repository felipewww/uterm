<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AudioDevice, CaptureMode, Language } from '@shared/meetings'
import { devices, meetings, setPrefs, startMeeting } from '../meetings'
import { startAudio, stopAudio } from '../meetingCapture'
import { projects } from '../projects'
import MeetingMeters from './MeetingMeters.vue'

/** A new recording: what to capture, and a live look at the sources before it matters. */
const title = ref('')
const projectId = ref(meetings.dialog?.projectId ?? '')
const folderId = ref(meetings.dialog?.folderId ?? '')
const mode = ref<CaptureMode>(meetings.prefs.mode)
const micId = ref(meetings.prefs.micId)
const outputId = ref(meetings.prefs.outputId)
const language = ref<Language>(meetings.prefs.language)
const list = ref<AudioDevice[]>([])
const muted = ref(meetings.prefs.startMuted)
const consent = ref(meetings.prefs.consentSeen)
const busy = ref(false)
const linux = computed(() => meetings.platform === 'linux')
const inputs = computed(() => list.value.filter((d) => d.kind === 'input'))
const outputs = computed(() => list.value.filter((d) => d.kind === 'output'))

// the sources are listened to as long as the dialog is open (on macOS only the levels of the real capture can be shown)
async function listen(): Promise<void> {
  meetings.levels = []
  if (linux.value) await window.echo.meetings.test({ mode: mode.value, micId: micId.value, outputId: outputId.value })
}
watch([mode, micId, outputId], () => { void listen() })
onMounted(async () => {
  list.value = await devices()
  if (!list.value.some((d) => d.id === micId.value)) micId.value = ''
  if (!list.value.some((d) => d.id === outputId.value)) outputId.value = ''
  void listen()
})
let started = false
onBeforeUnmount(() => { if (!started) { void window.echo.meetings.testStop(); stopAudio() } })
const close = (): void => { meetings.dialog = null }

async function start(): Promise<void> {
  if (!consent.value) return
  busy.value = true
  await setPrefs({ mode: mode.value, micId: micId.value, outputId: outputId.value, language: language.value, startMuted: muted.value, consentSeen: true })
  started = await startMeeting({ title: title.value, projectId: projectId.value || null, folderId: folderId.value || null, mode: mode.value, micId: micId.value, outputId: outputId.value, language: language.value, micMuted: muted.value })
  busy.value = false
  if (started) close()
}
async function testMac(): Promise<void> {
  await window.echo.meetings.test({ mode: mode.value, micId: micId.value, outputId: outputId.value })
  const error = await startAudio(mode.value, micId.value)
  if (error) alert(error)
}
</script>

<template>
  <div class="modal-backdrop" v-backdrop-close="close" @keydown.esc="close">
    <form class="modal mt-new" role="dialog" aria-label="New recording" @submit.prevent="start">
      <h2>New recording</h2>
      <label>Title <input v-model="title" maxlength="200" placeholder="Left empty, the date and time" /></label>
      <div class="mt-modes" role="radiogroup" aria-label="What to record">
        <button v-for="m in ([['both', 'Both'], ['system', 'System audio'], ['mic', 'Microphone']] as Array<[CaptureMode, string]>)" :key="m[0]" type="button" role="radio" :aria-checked="mode === m[0]" :class="{ on: mode === m[0] }" @click="mode = m[0]">{{ m[1] }}</button>
      </div>
      <label v-if="mode !== 'system'">Microphone
        <select v-model="micId"><option value="">System default</option><option v-for="d in inputs" :key="d.id" :value="d.id">{{ d.label }}</option></select>
      </label>
      <label v-if="mode !== 'system'" class="inline"><input v-model="muted" type="checkbox" /> Start with my mic muted (unmute whenever you want to speak)</label>
      <label v-if="mode !== 'mic' && linux">Output to record
        <select v-model="outputId"><option value="">System default</option><option v-for="d in outputs" :key="d.id" :value="d.id">{{ d.label }}</option></select>
      </label>
      <div class="mt-test">
        <MeetingMeters v-if="meetings.levels.length" :tracks="meetings.levels" />
        <button v-if="!linux" type="button" class="btn small" @click="testMac">Test the sources</button>
        <small>Speak, and play something in the meeting app: both bars should move. With speakers instead of headphones, the microphone hears the others too.</small>
      </div>
      <div class="mt-two">
        <label>Project <select v-model="projectId"><option value="">No project</option><option v-for="p in projects.list" :key="p.id" :value="p.id">{{ p.name }}</option></select></label>
        <label>Folder <select v-model="folderId"><option value="">None</option><option v-for="f in meetings.folders" :key="f.id" :value="f.id">{{ f.name }}</option></select></label>
        <label>Language <select v-model="language"><option value="auto">Detect</option><option value="pt">Portuguese</option><option value="en">English</option></select></label>
      </div>
      <label class="inline mt-consent"><input v-model="consent" type="checkbox" /> I am allowed to record this: the people in it agreed, and my company's rules permit it.</label>
      <div class="modal-actions">
        <button type="button" class="btn ghost" @click="close">Cancel</button>
        <button type="submit" class="btn primary" :disabled="!consent || busy">Start recording</button>
      </div>
    </form>
  </div>
</template>
