<script setup lang="ts">
import { AGENT_LABELS } from '@shared/types'
import { computed, onMounted, reactive, ref } from 'vue'
import { INTERNAL_TOOLS, MCP_NAME, type McpInternal, type McpServer, type McpServerInput, type McpState } from '@shared/mcp'
import { notify } from '../store'
import ChatGptCard from './ChatGptCard.vue'

/**
 * The MCP servers the agents start with: uTerm's own (what an agent can read or create in uTerm) and the ones you add. Changes are saved at once and
 * reach an agent when it starts; a running one picks them up with the restart button in its toolbar.
 */
const st = ref<McpState | null>(null)
const failed = ref('')
const clean = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
async function load(): Promise<void> { try { st.value = await window.echo.mcp.state() as McpState } catch (e) { failed.value = clean(e) } }
onMounted(load)

async function run<T>(f: () => Promise<T>): Promise<void> {
  try { await f() } catch (e) { notify('error', clean(e), 6000) }
}
const internal = computed(() => st.value?.internal)
function saveInternal(patch: Partial<McpInternal>): Promise<void> {
  const cur = internal.value; if (!cur) return Promise.resolve()
  return run(async () => { st.value = await window.echo.mcp.saveInternal({ ...cur, ...patch }) as McpState })
}
const toolOn = (name: string) => !internal.value?.disabledTools.includes(name)
function toggleTool(name: string): Promise<void> {
  const off = new Set(internal.value?.disabledTools ?? [])
  if (off.has(name)) off.delete(name); else off.add(name)
  return saveInternal({ disabledTools: [...off] })
}

// ---- add / edit a server
type Draft = { id?: string; name: string; enabled: boolean; url: string; claude: boolean; codex: boolean; kiro: boolean; copilot: boolean; secrets: string; keepSecrets: boolean; saved: number }
const draft = ref<Draft | null>(null)
const error = ref('')
const blank = (): Draft => ({ name: '', enabled: true, url: '', claude: true, codex: true, kiro: true, copilot: true, secrets: '', keepSecrets: false, saved: 0 })
function edit(s?: McpServer): void {
  error.value = ''
  draft.value = s ? { id: s.id, name: s.name, enabled: s.enabled, url: s.url, claude: s.agents.includes('claude'), codex: s.agents.includes('codex'), kiro: s.agents.includes('kiro'), copilot: s.agents.includes('copilot'), secrets: '', keepSecrets: s.secretCount > 0, saved: s.secretCount } : blank()
}
/** KEY=value per line. */
function parseSecrets(text: string): Record<string, string> | string {
  const out: Record<string, string> = {}
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const i = line.indexOf(line.includes('=') ? '=' : ':')
    if (i < 1) return `"${line}" is not KEY=value.`
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}
async function submit(): Promise<void> {
  const d = draft.value; if (!d) return
  if (!MCP_NAME.test(d.name)) { error.value = 'The name: letters, digits, _ and - (up to 40).'; return }
  const input: McpServerInput = { id: d.id, name: d.name, enabled: d.enabled, transport: 'http', url: d.url.trim(), agents: [...(d.claude ? ['claude' as const] : []), ...(d.codex ? ['codex' as const] : []), ...(d.kiro ? ['kiro' as const] : []), ...(d.copilot ? ['copilot' as const] : [])] }
  if (!(d.keepSecrets && !d.secrets.trim())) {
    const parsed = parseSecrets(d.secrets)
    if (typeof parsed === 'string') { error.value = parsed; return }
    input.secrets = parsed
  }
  try { st.value = await window.echo.mcp.save(input) as McpState; draft.value = null } catch (e) { error.value = clean(e) }
}
const toggle = (s: McpServer) => run(async () => { st.value = await window.echo.mcp.setEnabled({ id: s.id, enabled: !s.enabled }) as McpState })
const armed = ref<string | null>(null)
let armTimer: number | undefined
function remove(s: McpServer): void {
  if (armed.value !== s.id) { armed.value = s.id; clearTimeout(armTimer); armTimer = window.setTimeout(() => { armed.value = null }, 3000); return }
  armed.value = null
  void run(async () => { st.value = await window.echo.mcp.remove({ id: s.id }) as McpState })
}
const kiroText = computed(() => st.value?.kiro === 'registered' ? 'Registered in Kiro\'s own list (~/.kiro/settings/mcp.json), under the name uterm.' : st.value?.kiro === 'absent' ? 'Not in Kiro\'s list.' : 'Kiro\'s list could not be updated (Kiro not set up on this computer).')
const reactiveHelp = reactive({ secrets: 'One per line: KEY=value. Stored encrypted and never shown again.' })
</script>

<template>
  <div class="mcp">
    <h3 class="pane-title">MCP servers</h3>
    <p class="hint">MCP lets an agent use tools. Each agent starts with the servers below; a change reaches an agent when it starts. For one that is already running, use <strong>Restart</strong> in its toolbar (same conversation, current servers). Permission prompts stay with you: uTerm never answers them.</p>
    <p v-if="failed" class="hint warn-note" role="alert">{{ failed }}</p>

    <ChatGptCard />

    <template v-if="st && internal">
      <div class="mcp-card">
        <div class="mcp-head">
          <input :checked="internal.enabled" class="switch" type="checkbox" aria-label="uTerm's own MCP server" @change="saveInternal({ enabled: ($event.target as HTMLInputElement).checked })" />
          <div class="mcp-title"><strong>uTerm</strong><small>Lets an agent know where it is, and read or create things in uTerm. Local only: it listens on 127.0.0.1 and every session has its own token.</small></div>
        </div>
        <template v-if="internal.enabled">
          <div class="mcp-row">
            <input :checked="internal.allowWrite" class="switch" type="checkbox" aria-label="Allow tools that create" @change="saveInternal({ allowWrite: ($event.target as HTMLInputElement).checked })" />
            <div class="mcp-title"><strong>Allow tools that create</strong><small>Off: agents can only read. On: they can also create diagrams and data models (they still ask you first, through their own permission prompt).</small></div>
          </div>
          <ul class="mcp-tools">
            <li v-for="t in INTERNAL_TOOLS" :key="t.name" :class="{ dim: t.write && !internal.allowWrite }">
              <input :checked="toolOn(t.name)" type="checkbox" class="switch small" :aria-label="t.title" :disabled="t.write && !internal.allowWrite" @change="toggleTool(t.name)" />
              <span><strong>{{ t.title }}</strong><code>{{ t.name }}</code><em v-if="t.write">creates</em><small>{{ t.description }}</small></span>
            </li>
          </ul>
          <p class="hint">Claude, Codex and Copilot get it as an HTTP server, with the token of their session. Kiro runs a small bridge script. {{ kiroText }}</p>
        </template>
      </div>

      <h3 class="pane-title">Your servers</h3>
      <p v-if="!st.servers.length" class="hint">None yet. Add the address of an MCP server that runs elsewhere (a service, a container, another machine) and uTerm gives it to your agents. uTerm itself runs no program for them.</p>
      <div v-for="s in st.servers" :key="s.id" class="mcp-card">
        <div class="mcp-head">
          <input :checked="s.enabled" class="switch" type="checkbox" :aria-label="`Use ${s.name}`" @change="toggle(s)" />
          <div class="mcp-title">
            <strong>{{ s.name }}</strong>
            <small>{{ s.url }}</small>
            <small>{{ s.agents.length ? s.agents.map((a) => AGENT_LABELS[a].short).join(', ') : 'No agent' }}{{ s.secretCount ? ` · ${s.secretCount} secret${s.secretCount === 1 ? '' : 's'} stored` : '' }}</small>
          </div>
          <button class="btn small" @click="edit(s)">Edit</button>
          <button class="btn small" :class="{ danger: armed === s.id }" @click="remove(s)">{{ armed === s.id ? 'Click again to remove' : 'Remove' }}</button>
        </div>
      </div>
      <p v-if="st.kiroSkipped.length" class="hint warn-note" role="status">Kiro already has its own entry called {{ st.kiroSkipped.join(', ') }}, so uTerm left it alone and Kiro did not get yours. Rename the server here to give it to Kiro.</p>
      <button class="btn small mcp-add" @click="edit()"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.25v9.5M3.25 8h9.5" /></svg>Add a server</button>

      <Teleport to="body">
        <div v-if="draft" class="modal-backdrop" v-backdrop-close="() => { draft = null }" @keydown.esc="draft = null">
          <form class="modal mcpd" role="dialog" aria-label="MCP server" @submit.prevent="submit">
            <header class="mcpd-head">
              <span class="mcpd-ico"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M5.5 2.5v3M10.5 2.5v3M4 5.5h8v3a4 4 0 0 1-8 0zM8 12.5v1" /></svg></span>
              <div><h3>{{ draft.id ? `Edit ${draft.name || 'server'}` : 'Add an MCP server' }}</h3><p>Gives your agents the tools of a server that runs elsewhere.</p></div>
            </header>

            <label class="mcpd-field"><span>Name</span><input v-model="draft.name" spellcheck="false" maxlength="40" placeholder="my-service" autofocus /><small>Letters, digits, _ and -. The agent sees it in the name of each tool.</small></label>

            <label class="mcpd-field"><span>Address</span><input v-model="draft.url" spellcheck="false" placeholder="https://example.com/mcp" /><small>An MCP server that is already running somewhere (HTTP). uTerm only gives its address to the agents; it starts nothing.</small></label>

            <label class="mcpd-field"><span>Headers<em>optional</em></span>
              <textarea v-model="draft.secrets" rows="3" spellcheck="false" :placeholder="draft.keepSecrets ? `${draft.saved} saved. Leave empty to keep them, or type new ones to replace them.` : 'Authorization=Bearer …'"></textarea>
              <small class="mcpd-lock"><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>{{ reactiveHelp.secrets }}</small>
            </label>

            <div class="mcpd-field">
<span>Give it to</span>
              <div class="mcpd-chips">
                <label class="mcpd-chip" :class="{ on: draft.claude }"><input v-model="draft.claude" type="checkbox" />Claude Code</label>
                <label class="mcpd-chip" :class="{ on: draft.codex }"><input v-model="draft.codex" type="checkbox" />Codex</label>
                <label class="mcpd-chip" :class="{ on: draft.kiro }"><input v-model="draft.kiro" type="checkbox" />Kiro</label>
                <label class="mcpd-chip" :class="{ on: draft.copilot }"><input v-model="draft.copilot" type="checkbox" />Copilot</label>
              </div>
              <small>Claude, Codex and Copilot get it when they start. Kiro reads it from its own list (~/.kiro/settings/mcp.json): uTerm adds only the entries it owns, and header values are never written there, only passed to Kiro when uTerm starts it.</small>
            </div>

            <p v-if="error" class="mcpd-error" role="alert">{{ error }}</p>
            <footer class="mcpd-foot"><button type="button" class="btn" @click="draft = null">Cancel</button><button class="btn primary" type="submit">{{ draft.id ? 'Save' : 'Add server' }}</button></footer>
          </form>
        </div>
      </Teleport>
    </template>
  </div>
</template>
