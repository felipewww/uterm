<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DockerContainer, DockerList } from '@shared/docker'
import { closeLogs, store } from '../store'
import LogPanel from './LogPanel.vue'

/** The Logs tab: one panel per chosen container. It stays alive behind the other tabs, so nothing scrolled past is lost. */
const containers = ref<DockerContainer[] | null>(null)
let timer: number | undefined
let reading = false
async function poll() {
  if (reading || document.visibilityState === 'hidden') return
  reading = true
  try {
    const data = await window.echo.docker.list() as DockerList
    if (!data.error) containers.value = data.containers
  } catch { /* the next reading tries again */ } finally { reading = false }
}
onMounted(() => { void poll(); timer = window.setInterval(poll, 3000) })
onBeforeUnmount(() => clearInterval(timer))

const maximized = ref<string | null>(null)
watch(() => store.logs.length, () => { maximized.value = null }) // a panel added or closed: show them all again
const columns = computed(() => (maximized.value || store.logs.length === 1 ? 1 : store.logs.length <= 4 ? 2 : 3))
const stateOf = (name: string) => (containers.value ? containers.value.find((c) => c.name === name)?.state ?? 'removed' : '')
</script>

<template>
  <div class="logs-view" :class="{ three: !maximized && store.logs.length === 3 }" :style="{ '--cols': columns }">
    <LogPanel
      v-for="name in store.logs" v-show="!maximized || maximized === name" :key="name" :name="name" :state="stateOf(name)"
      :maximized="maximized === name" :can-maximize="store.logs.length > 1"
      @maximize="maximized = maximized === name ? null : name" @close="closeLogs(name)"
    />
  </div>
</template>
