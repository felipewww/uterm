<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { notify } from '../store'
import { currentTerminalBackground, currentTheme, terminalTheme } from '../design/theme'

/** One container's log: a terminal that only shows. Nothing typed here goes anywhere. */
const props = defineProps<{ name: string; state: string; maximized: boolean; canMaximize: boolean }>()
const emit = defineEmits<{ maximize: []; close: [] }>()

const host = ref<HTMLElement | null>(null)
const term = new Terminal({
  fontFamily: "'JetBrains Mono', 'DejaVu Sans Mono', Menlo, monospace", fontSize: 12.5, scrollback: 5000,
  disableStdin: true, convertEol: true, cursorBlink: false, cursorInactiveStyle: 'none', theme: terminalTheme(),
  linkHandler: { activate: (_e, uri) => openLink(uri), allowNonHttpProtocols: false }
})
function openLink(uri: string) { void window.echo.openUrl({ url: uri }).catch(() => undefined) }
const fit = new FitAddon()
term.loadAddon(fit)
term.loadAddon(new WebLinksAddon((e, uri) => { if (e.ctrlKey || e.metaKey) openLink(uri) }))
const copy = () => { const text = term.getSelection(); if (text) void window.echo.clipboard.write({ text }) }
term.attachCustomKeyEventHandler((e) => {
  if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') { e.preventDefault(); copy(); return false }
  return true
})

async function openOutside() {
  try { notify('info', `Opened in ${await window.echo.docker.logsExternal({ name: props.name })}.`, 4000) } catch (e) { notify('error', `Could not open a terminal: ${(e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 8000) }
}

// the stream: a new id each time, so late lines of an older one are ignored
let stream = ''
const live = ref(false)
const failed = ref(false)
let endedAt = 0
async function connect(since?: number) {
  stream = crypto.randomUUID()
  live.value = true; failed.value = false
  try { await window.echo.docker.logs({ stream, name: props.name, since }) } catch (e) {
    live.value = false; failed.value = true
    term.writeln((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
  }
}
const offs = [
  window.echo.events.onDockerLogData((p) => { if (p.stream === stream) term.write(p.data) }),
  window.echo.events.onDockerLogEnd((p) => { if (p.stream === stream) { live.value = false; failed.value = p.failed; endedAt = Date.now() } })
]
// the container came back (restart, compose up): carry on from where the log stopped. After a failure it is up to the button.
watch(() => props.state, (s) => { if (s === 'running' && !live.value && !failed.value && endedAt) void connect(endedAt) })
// a quick restart can happen between two readings, with the state never seen changing
const retry = window.setInterval(() => { if (props.state === 'running' && !live.value && !failed.value && endedAt && Date.now() - endedAt > 4000) void connect(endedAt) }, 3000)
const note = computed(() => {
  if (failed.value) return 'disconnected'
  if (props.state === 'removed') return 'removed'
  if (props.state && props.state !== 'running') return props.state === 'exited' ? 'stopped' : props.state
  return ''
})

watch([currentTheme, currentTerminalBackground], () => { term.options.theme = terminalTheme() }, { flush: 'post' })

let sizes: ResizeObserver | undefined
onMounted(() => {
  term.open(host.value!)
  sizes = new ResizeObserver(() => { if (host.value?.offsetWidth) { try { fit.fit() } catch { /* not laid out yet */ } } })
  sizes.observe(host.value!)
  void connect()
})
onBeforeUnmount(() => {
  void window.echo.docker.logsStop({ stream })
  offs.forEach((off) => off())
  clearInterval(retry)
  sizes?.disconnect()
  term.dispose()
})
</script>

<template>
  <section class="log-panel" :aria-label="`Logs of ${name}`">
    <header class="log-head" @dblclick="canMaximize && emit('maximize')">
      <i class="log-dot" :class="{ live: live && state === 'running' }"></i>
      <span class="log-name" :title="name">{{ name }}</span>
      <span v-if="note" class="log-note">{{ note }}</span>
      <span class="log-tools">
        <button v-if="failed" class="log-btn" title="Reconnect" aria-label="Reconnect" @click="term.reset(); connect()"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M12.5 8a4.5 4.5 0 1 1-1.4-3.25M11.5 2.5v2.5H9" /></svg></button>
        <button class="log-btn" title="Copy the selection" aria-label="Copy the selection" @click="copy"><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M3 10.5V4a1.5 1.5 0 0 1 1.5-1.5H11" /></svg></button>
        <button class="log-btn" title="Clear the screen" aria-label="Clear the screen" @click="term.clear()"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m9 3.5 3.5 3.5-5.5 5.5H5L2.75 10.25zM6 6.5 9.5 10M8.5 12.5h5" /></svg></button>
        <button class="log-btn" title="Open these logs in your system terminal" aria-label="Open in system terminal" @click="openOutside"><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.75" /><path d="m4.75 6.5 1.9 1.6-1.9 1.6M8.25 9.9h3" /></svg></button>
        <button v-if="canMaximize" class="log-btn" :title="maximized ? 'Show all' : 'Maximize'" :aria-label="maximized ? 'Show all' : 'Maximize'" @click="emit('maximize')">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path v-if="maximized" d="M3 9.5h3.5V13M13 6.5H9.5V3" /><path v-else d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" /></svg>
        </button>
        <button class="log-btn" title="Close" aria-label="Close" @click="emit('close')"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
      </span>
    </header>
    <div class="log-body"><div ref="host" class="log-term"></div></div>
  </section>
</template>
