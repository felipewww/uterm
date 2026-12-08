<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { ChatGptConfig, ChatGptState } from '@shared/chatgpt'
import type { ProjectView } from '@shared/projects'
import { notify } from '../store'

/** ChatGPT working in uTerm, through OpenAI's tunnel. */
const st = ref<ChatGptState | null>(null)
const projects = ref<ProjectView[]>([])
const tunnelId = ref('')
const key = ref('')
const clean = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

async function load(first = false): Promise<void> {
  try {
    st.value = await window.echo.chatgpt.state() as ChatGptState
    projects.value = await window.echo.projects.list() as ProjectView[]
    if (first) { tunnelId.value = st.value.tunnelId; }
  } catch (e) { notify('error', clean(e), 6000) }
}
let timer: number | undefined
onMounted(() => { void load(true); timer = window.setInterval(() => void load(), 2000) })
onBeforeUnmount(() => clearInterval(timer))

async function save(patch: Partial<ChatGptConfig>): Promise<void> {
  const c = st.value; if (!c) return
  const config = { enabled: c.enabled, tunnelId: tunnelId.value.trim(), projects: [...c.projects], ...patch }
  try {
    st.value = await window.echo.chatgpt.save({ config, ...(key.value.trim() ? { key: key.value.trim() } : {}) }) as ChatGptState
    key.value = ''
  } catch (e) { notify('error', clean(e), 6000) }
}
function toggleProject(id: string): Promise<void> {
  const on = new Set(st.value?.projects ?? [])
  if (on.has(id)) on.delete(id); else on.add(id)
  return save({ projects: [...on] })
}
const isOn = (id: string): boolean => !!st.value?.projects.includes(id)
const chosen = (): number => projects.value.filter((p) => isOn(p.id)).length
const label = { off: 'Off', starting: 'Connecting…', connected: 'Connected', error: 'Not connected' }
</script>

<template>
  <div v-if="st" class="mcp-card cg">
    <div class="mcp-head">
      <div class="mcp-title"><strong>ChatGPT</strong><small>Reads and writes documents, diagrams and tasks of the projects you choose, while uTerm is open. What it reads goes to OpenAI. It cannot delete anything.</small></div>
      <div class="cg-power">
        <span class="cg-status" :class="st.status" role="status"><i></i>{{ label[st.status] }}</span>
        <input :checked="st.enabled" class="switch" type="checkbox" aria-label="ChatGPT access" @change="save({ enabled: !st.enabled })" />
      </div>
    </div>
    <p v-if="st.detail" class="hint warn-note">{{ st.detail }}</p>

    <div class="cg-head"><span>Projects</span><small v-if="projects.length">{{ chosen() }} of {{ projects.length }} shared</small></div>
    <p v-if="!projects.length" class="hint">No projects yet. ChatGPT can create one.</p>
    <div v-else class="cg-tags">
      <label v-for="p in projects" :key="p.id" class="cg-tag" :class="{ on: isOn(p.id) }" :style="p.color ? { '--dot': p.color } : undefined" :title="p.name">
        <input type="checkbox" :checked="isOn(p.id)" @change="toggleProject(p.id)" />
        <i></i><span>{{ p.name }}</span>
      </label>
    </div>

    <details class="cg-connection" :open="!st.hasKey || !st.tunnelId || st.status === 'error'">
      <summary>Connection</summary>
      <label class="mcpd-field"><span>Tunnel ID</span><input v-model="tunnelId" placeholder="tunnel_…" spellcheck="false" @change="save({})" /></label>
      <label class="mcpd-field"><span>OpenAI key</span><input v-model="key" type="password" autocomplete="off" :placeholder="st.hasKey ? 'Saved. Type to replace it' : 'A key with Tunnels Read and Use'" @change="save({})" /></label>
    </details>
  </div>
</template>

<style scoped>
.cg-power { flex: none; align-self: center; display: flex; align-items: center; gap: 10px; }
.cg-status { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: var(--text-xs); color: var(--text-tertiary); background: color-mix(in srgb, currentColor 14%, transparent); }
.cg-status i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.cg-status.connected { color: var(--accent); }
.cg-status.starting, .cg-status.error { color: var(--warning); }
.cg-head { display: flex; justify-content: space-between; align-items: baseline; font-size: var(--text-xs); font-weight: var(--weight-medium); color: var(--text-secondary); }
.cg-head small { color: var(--text-tertiary); font-weight: 400; }
.cg-tags { display: flex; flex-wrap: wrap; gap: 6px; max-height: 132px; overflow-y: auto; padding: 2px; }
.cg-tag { position: relative; display: inline-flex; flex-direction: row; align-items: center; gap: 6px; max-width: 220px; margin: 0; padding: 3px 10px; border: 1px solid var(--border-subtle); border-radius: 999px; color: var(--text-tertiary); font-size: var(--text-xs); cursor: pointer; }
.cg-tag i { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dot, var(--pick-projects, #e0893a)); opacity: .45; }
.cg-tag span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cg-tag:hover { color: var(--text-primary); }
.cg-tag.on { color: var(--text-primary); border-color: color-mix(in srgb, var(--accent) 60%, transparent); background: color-mix(in srgb, var(--accent) 14%, transparent); }
.cg-tag.on i { opacity: 1; }
.cg-tag:has(input:focus-visible) { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 30%, transparent); }
.cg-tag input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.cg-connection summary { cursor: pointer; font-size: var(--text-xs); font-weight: var(--weight-medium); color: var(--text-secondary); }
.cg-connection .mcpd-field { margin-top: 10px; }
</style>
