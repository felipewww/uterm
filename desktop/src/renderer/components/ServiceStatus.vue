<script setup lang="ts">
import { computed } from 'vue'
import { parseVoiceId } from '@shared/voices'
import { selected, store, voiceOf } from '../store'

/** Speech-to-text and text-to-speech at a glance, in the bar at the edge: a dot (can that engine work now?), a cloud mark when a cloud engine is in use. A click opens Agents settings → Voice. */
const emit = defineEmits<{ settings: [pane: string] }>()
// For TTS the engine is that of the voice of the selected chat (else the default voice), for STT the chosen transcriber.
const ttsProvider = computed(() => parseVoiceId(voiceOf(selected())).provider)
const provider = (n: 'stt' | 'tts') => (n === 'stt' ? store.settings.sttProvider : ttsProvider.value)
const cloud = (n: 'stt' | 'tts') => provider(n) !== 'local'
const cloudReady = (n: 'stt' | 'tts') => { const p = provider(n); return p !== 'local' && store.keys[p] }
const chatterbox = computed(() => store.settings.ttsEngine === 'chatterbox')
// The dot says whether that engine can work right now; the cloud mark says a cloud provider is in use.
const svcClass = (n: 'stt' | 'tts') => {
  if (cloud(n)) return cloudReady(n) ? 'ok' : 'bad'
  if (n === 'tts') return chatterbox.value ? (store.status.ttsReady ? 'ok' : store.status.tts ? 'warm' : 'bad') : store.status.systemVoice ? 'ok' : 'bad'
  return store.status.stt ? 'ok' : 'bad'
}
const engineName = (n: 'stt' | 'tts') => {
  const p = provider(n)
  if (p !== 'local') return p === 'openai' ? 'OpenAI (cloud)' : 'Google Gemini (cloud)'
  return n === 'stt' ? 'Whisper built into the app' : chatterbox.value ? 'Chatterbox server' : 'the system voice'
}
const svcTitle = (n: 'stt' | 'tts') => {
  const name = n === 'stt' ? 'Speech-to-text' : 'Text-to-speech'
  const state = svcClass(n) === 'ok' ? 'ready' : svcClass(n) === 'warm' ? 'loading' : cloud(n) ? 'API key missing' : 'unavailable'
  return `${name}: ${engineName(n)}, ${state}. Click to choose the engine`
}
const ITEMS = [{ n: 'stt', label: 'STT', pane: 'voice.input' }, { n: 'tts', label: 'TTS', pane: 'voice.output' }] as const
</script>

<template>
  <span v-if="!store.status.db" class="tool stat" title="The local database could not be opened: history is kept in memory only"><i class="dot bad"></i><small>DB</small></span>
  <button v-for="i in ITEMS" :key="i.n" class="tool stat" :title="svcTitle(i.n)" :aria-label="svcTitle(i.n)" @click="emit('settings', i.pane)">
    <i class="dot" :class="svcClass(i.n)"></i>
    <small>{{ i.label }}</small>
    <svg v-if="cloud(i.n)" class="cloud-mark" :class="cloudReady(i.n) ? 'ok' : 'bad'" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 12.5h7a2.75 2.75 0 0 0 .4-5.47A3.75 3.75 0 0 0 4.7 6.2 3.15 3.15 0 0 0 4.5 12.5z" /></svg>
  </button>
</template>
