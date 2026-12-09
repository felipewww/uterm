<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ShortcutAction } from '@shared/meetings'
import { meetings, setPrefs } from '../meetings'
import { playRecordingCue } from '../chime'
import { guard } from '../projects'
import { store } from '../store'
import ProjectIcon from './ProjectIcon.vue'

/** Where recordings go, the global shortcuts and the clip quality. */
const emit = defineEmits<{ close: [] }>()
const storage = ref<{ dir: string; bytes: number } | null>(null)
const SHORTCUTS: Array<[ShortcutAction, string, string]> = [
  ['record', 'Start or stop recording', 'Works while another app is in front'],
  ['bookmark', 'Bookmark', 'Marks this moment in the recording'],
  ['screenshot', 'Screenshot', 'Saved in the meeting'],
  ['clip', 'Start or end a clip', 'A short video of the screen']
]
const STOP_MIN = 2
const STOP_MAX = 20
/** what stopping by itself goes back to when switched on again */
const lastStop = ref(meetings.prefs.idleStopAfter || 5)
function setStop(e: Event): void {
  const input = e.target as HTMLInputElement
  const n = Math.min(STOP_MAX, Math.max(STOP_MIN, Math.round(Number(input.value)) || lastStop.value))
  input.value = String(n)
  lastStop.value = n
  void setPrefs({ idleStopAfter: n })
}
const stopAfterText = computed(() => {
  const s = meetings.prefs.idleSeconds * (meetings.prefs.idleStopAfter + 1) // the last alarm gets a whole stretch to be answered
  return s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`
})
/** a setting of the whole app that belongs here: saved at once, like the others of this dialog */
async function saveCue(on: boolean): Promise<void> {
  await window.echo.settings.save({ ...store.settings, recordCues: on })
  store.settings.recordCues = on
}
const IDLE_MIN = 20
const IDLE_MAX = 900
/** what the alarm goes back to when switched on again */
const lastIdle = ref(meetings.prefs.idleSeconds || 120)
function setIdle(e: Event): void {
  const input = e.target as HTMLInputElement
  const n = Math.min(IDLE_MAX, Math.max(IDLE_MIN, Math.round(Number(input.value)) || lastIdle.value))
  input.value = String(n) // what was typed, brought into range
  lastIdle.value = n
  void setPrefs({ idleSeconds: n })
}
const size = (b: number): string => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`)
async function chooseDir(): Promise<void> { storage.value = (await guard(() => window.echo.meetings.chooseDir() as Promise<{ dir: string; bytes: number }>)) ?? storage.value }
onMounted(async () => { storage.value = (await guard(() => window.echo.meetings.storage() as Promise<{ dir: string; bytes: number }>)) ?? null })
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')" @keydown.esc="emit('close')">
      <div class="modal pjm mts" role="dialog" aria-label="Meetings settings">
        <header class="pjm-head mts-head">
          <span class="pjm-icon mts-icon"><ProjectIcon name="gear" /></span>
          <div><h2>Meetings settings</h2><p>Storage, shortcuts and clip quality</p></div>
        </header>
        <div class="pjm-body">
          <section class="mts-sec">
            <h3>Storage</h3>
            <div class="pjm-card mts-storage">
              <div class="mts-path"><code>{{ storage?.dir ?? '…' }}</code><small v-if="storage">{{ size(storage.bytes) }} in recordings. New ones go here.</small></div>
              <button type="button" class="btn" @click="chooseDir">Change…</button>
            </div>
          </section>
          <section class="mts-sec">
            <h3>Global shortcuts</h3>
            <div class="pjm-card">
              <label v-for="[action, label, hint] in SHORTCUTS" :key="action" class="pjm-option mts-key">
                <span><strong>{{ label }}</strong><small v-if="meetings.failedShortcuts.includes(action)" class="mts-fail">Not available on this system</small><small v-else>{{ hint }}</small></span>
                <input :value="meetings.prefs.shortcuts[action]" placeholder="Off" spellcheck="false" @change="setPrefs({ shortcuts: { ...meetings.prefs.shortcuts, [action]: ($event.target as HTMLInputElement).value.trim() } })" />
              </label>
            </div>
          </section>
          <section class="mts-sec">
            <h3>Recording</h3>
            <div class="pjm-card">
              <label class="pjm-option">
                <span><strong>Forgotten recording alarm</strong><small>A sound and a notice when nothing is heard on any source. It never stops the recording.</small></span>
                <input class="switch" type="checkbox" aria-label="Alarm on" :checked="meetings.prefs.idleSeconds > 0" @change="setPrefs({ idleSeconds: ($event.target as HTMLInputElement).checked ? lastIdle : 0 })" />
              </label>
              <label class="pjm-option" :class="{ off: !meetings.prefs.idleSeconds }">
                <span><strong>Time without sound</strong><small>{{ IDLE_MIN }} to {{ IDLE_MAX }} seconds</small></span>
                <span class="mts-idle">
                  <input type="number" inputmode="numeric" :min="IDLE_MIN" :max="IDLE_MAX" step="5" :disabled="!meetings.prefs.idleSeconds" :value="meetings.prefs.idleSeconds || lastIdle" aria-label="Seconds without sound" @change="setIdle($event)" />
                  <small>seconds</small>
                </span>
              </label>
              <label class="pjm-option">
                <span><strong>Start and stop sound</strong><small>A short sound when a recording starts and when it stops</small></span>
                <span class="mts-idle"><button type="button" class="btn small" :disabled="!store.settings.recordCues" @click.prevent="playRecordingCue(store.settings.notifyVolume)">Play</button><input class="switch" type="checkbox" aria-label="Recording cue" :checked="store.settings.recordCues" @change="saveCue(($event.target as HTMLInputElement).checked)" /></span>
              </label>
              <label class="pjm-option" :class="{ off: !meetings.prefs.idleSeconds }">
                <span><strong>What counts as sound</strong><small>A hissing microphone or a quiet room should not count as someone being there</small></span>
                <select :value="meetings.prefs.idleSensitivity" :disabled="!meetings.prefs.idleSeconds" @change="setPrefs({ idleSensitivity: ($event.target as HTMLSelectElement).value as 'high' | 'normal' | 'low' })">
                  <option value="high">Quiet speech too</option><option value="normal">Normal</option><option value="low">Only clear sound</option>
                </select>
              </label>
              <label class="pjm-option" :class="{ off: !meetings.prefs.idleSeconds }">
                <span><strong>Stop it by itself</strong><small>{{ meetings.prefs.idleStopAfter ? `When ${meetings.prefs.idleStopAfter} alarms in a row get no answer and nothing is heard: ${stopAfterText} after the last sound.` : 'Off: the alarm only warns you.' }}</small></span>
                <input class="switch" type="checkbox" aria-label="Stop by itself" :disabled="!meetings.prefs.idleSeconds" :checked="meetings.prefs.idleStopAfter > 0" @change="setPrefs({ idleStopAfter: ($event.target as HTMLInputElement).checked ? lastStop : 0 })" />
              </label>
              <label v-if="meetings.prefs.idleStopAfter && meetings.prefs.idleSeconds" class="pjm-option sub">
                <span><strong>Alarms in a row</strong><small>{{ STOP_MIN }} to {{ STOP_MAX }}</small></span>
                <span class="mts-idle">
                  <input type="number" inputmode="numeric" :min="STOP_MIN" :max="STOP_MAX" step="1" :value="meetings.prefs.idleStopAfter" aria-label="Alarms in a row" @change="setStop($event)" />
                  <small>alarms</small>
                </span>
              </label>
            </div>
          </section>
          <section class="mts-sec">
            <h3>Clips</h3>
            <div class="pjm-card">
              <label class="pjm-option">
                <span><strong>Quality</strong><small>Higher looks sharper and uses more disk</small></span>
                <select :value="meetings.prefs.videoHeight" @change="setPrefs({ videoHeight: Number(($event.target as HTMLSelectElement).value) as 720 | 1080 })"><option :value="720">720p</option><option :value="1080">1080p</option></select>
              </label>
            </div>
          </section>
          <p class="pjm-note mts-note">Meetings stay on this computer: they are never synced to the cloud.</p>
        </div>
        <footer class="modal-actions"><button type="button" class="btn primary" @click="emit('close')">Done</button></footer>
      </div>
    </div>
  </Teleport>
</template>
