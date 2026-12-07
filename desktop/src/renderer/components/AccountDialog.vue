<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CloudDevice } from '@shared/cloud'
import logoUrl from '../assets/logo.png'
import { notify, store } from '../store'
import { cloudOn, enableSync, folderOn, reachable, refreshSync, signedIn, sync, where } from '../sync'

/**
 * How this computer syncs, in one place. Signed out: sign in with Google, or use a shared folder instead (no account, no internet). Signed in with Google: when signed in, who you are, whether the live link works,
 * how much is synced, which computers are signed in, and the "sync everything / stop" switches. It is the only place the cloud is managed.
 */
const emit = defineEmits<{ close: [] }>()

const st = computed(() => sync.status)
const user = computed(() => st.value?.account.user ?? null)
const avatar = computed(() => st.value?.account.avatar ?? null)
const conn = computed(() => st.value?.conn ?? 'signed-out')
const hasFolder = computed(() => folderOn())
/** Only the folder, no account: the window is then about the folder. */
const folderOnly = computed(() => folderOn() && !cloudOn())
const folderConn = computed(() => st.value?.folderConn ?? 'signed-out')
const folderPath = computed(() => st.value?.account.folder ?? '')
const every = computed(() => st.value?.account.folderEvery ?? 0)
const manual = computed(() => hasFolder.value && every.value === 0)
const EVERY: Array<[number, string]> = [[0, 'Only when I press Sync now'], [3, 'Every 3 seconds'], [15, 'Every 15 seconds'], [60, 'Every minute'], [300, 'Every 5 minutes'], [900, 'Every 15 minutes']]
async function setEvery(e: Event): Promise<void> {
  try { await window.echo.sync.setFolderEvery({ seconds: Number((e.target as HTMLSelectElement).value) }); await refreshSync() } catch (err) { error.value = clean(err) }
}
const apiUrl = computed(() => st.value?.account.apiUrl ?? '')
const conflicts = computed(() => st.value?.conflicts ?? 0)
const counts = computed(() => {
  const c = { synced: 0, saving: 0, attention: 0 }
  for (const l of Object.values(st.value?.links ?? {})) {
    if (l.state === 'synced') c.synced++
    else if (l.state === 'conflict' || l.state === 'error') c.attention++
    else c.saving++
  }
  return c
})
// The pill is only the link; what needs the person is shown in the numbers and the banner below it.
const tone = (c: string): 'ok' | 'warm' | 'bad' | 'off' => (c === 'online' ? 'ok' : c === 'connecting' ? 'warm' : c === 'signed-out' ? 'off' : 'bad')
const folderText = computed(() => (manual.value ? 'Manual' : ({ 'signed-out': 'Not set up', connecting: 'Checking…', online: 'Folder reachable', offline: 'Folder not reachable', expired: 'Not set up' })[folderConn.value]))
const cloudText = computed(() => ({ 'signed-out': 'Not signed in', connecting: 'Connecting…', online: 'Live', offline: 'Offline, reconnecting', expired: 'Session ended' })[conn.value])
const initial = computed(() => (user.value?.name || user.value?.email || '?').trim().charAt(0).toUpperCase())

const clean = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const error = ref('')
const waiting = ref(false)
const editingUrl = ref(false)
const urlDraft = ref('')
const devices = ref<CloudDevice[]>([])
const needUrl = computed(() => !apiUrl.value || editingUrl.value)

async function saveUrl(): Promise<boolean> {
  error.value = ''
  try { await window.echo.sync.setUrl({ apiUrl: urlDraft.value }); editingUrl.value = false; await refreshSync(); return true } catch (e) { error.value = clean(e); return false }
}
async function signIn(): Promise<void> {
  error.value = ''
  if (needUrl.value && !(await saveUrl())) return
  waiting.value = true
  try { await window.echo.sync.login(); await refreshSync() } catch (e) { error.value = clean(e) } finally { waiting.value = false }
}
async function cancel(): Promise<void> { await window.echo.sync.cancelLogin() }
const folderBusy = ref(false)
/** Picks a folder both computers can reach. An empty one becomes the sync folder; one made on the other computer is joined. */
async function chooseFolder(): Promise<void> {
  error.value = ''
  const path = await window.echo.sessions.pickDirectory() as string | null
  if (!path) return
  folderBusy.value = true
  try { await window.echo.sync.useFolder({ path }); await refreshSync() } catch (e) { error.value = clean(e) } finally { folderBusy.value = false }
}
async function stopFolder(): Promise<void> {
  try { await window.echo.sync.stopFolder(); await refreshSync() } catch (e) { notify('error', clean(e), 7000) }
}
/** Looks at the folder now (it may have been unreachable, or the other computer may have saved something) and sends what waits here. */
async function syncNow(): Promise<void> {
  folderBusy.value = true
  try { await window.echo.sync.syncNow(); await refreshSync() } catch (e) { notify('error', clean(e), 6000) } finally { folderBusy.value = false }
}
async function signOut(): Promise<void> {
  try { await window.echo.sync.logout(); devices.value = []; await refreshSync() } catch (e) { notify('error', clean(e), 7000) }
}
async function loadDevices(): Promise<void> { try { devices.value = await window.echo.sync.devices() as CloudDevice[] } catch { devices.value = [] } }
async function removeDevice(d: CloudDevice): Promise<void> {
  try { await window.echo.sync.removeDevice({ id: d.id }); if (d.current) { devices.value = []; await refreshSync() } else await loadDevices() } catch (e) { notify('error', clean(e), 6000) }
}
function showConflicts(): void { emit('close'); sync.conflictsOpen = true }
const busyAll = ref(false)
const topLevel = computed(() => store.diagrams.filter((d) => !d.parentId).map((d) => d.id))
const syncedCount = computed(() => Object.values(st.value?.links ?? {}).filter((l) => l.kind === 'diagram').length)
async function syncAll(): Promise<void> { busyAll.value = true; try { await enableSync(topLevel.value) } finally { busyAll.value = false } }
async function stopAll(): Promise<void> { busyAll.value = true; try { await window.echo.sync.disableAll() } catch (e) { notify('error', clean(e), 6000) } finally { busyAll.value = false } }

const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !waiting.value) emit('close') }
onMounted(async () => { window.addEventListener('keydown', onKey); await refreshSync(); urlDraft.value = apiUrl.value; if (cloudOn()) void loadDevices() })
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
watch(() => cloudOn(), (on) => { if (on) void loadDevices() })
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => { if (!waiting) emit('close') }">
      <div class="modal acct-modal" role="dialog" aria-labelledby="acct-title">
        <button class="acct-x" type="button" aria-label="Close" @click="emit('close')">
          <svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" /></svg>
        </button>

        <!-- signed out: what it is, and the one button -->
        <template v-if="!signedIn()">
          <header class="acct-head center">
            <img class="acct-logo" :src="logoUrl" alt="" draggable="false" />
            <h2 id="acct-title">Your diagrams, on every computer</h2>
            <p>Sign in with Google and the diagrams you choose follow you from one computer to the next, live.</p>
          </header>
          <ul class="acct-points">
            <li>
              <i><svg viewBox="0 0 16 16"><path d="M3 8.5 6.25 11.75 13 4.5" /></svg></i>
              <span><strong>You pick what syncs</strong><small>Nothing leaves this computer until you choose a diagram.</small></span>
            </li>
            <li>
              <i><svg viewBox="0 0 16 16"><path d="M13 5.5A5.5 5.5 0 0 0 3.2 7M3 3v4h4M3 10.5a5.5 5.5 0 0 0 9.8 1.5M13 13V9H9" /></svg></i>
              <span><strong>Live between your computers</strong><small>Edit on one, see it on the other.</small></span>
            </li>
            <li>
              <i><svg viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7" /></svg></i>
              <span><strong>Terminals, passwords and code stay here</strong><small>Agent history and database connections are never sent.</small></span>
            </li>
          </ul>

          <div v-if="needUrl" class="acct-field">
            <label for="acct-url">Server address</label>
            <input id="acct-url" v-model="urlDraft" type="url" spellcheck="false" placeholder="https://cloud.example.com" @keydown.enter.prevent="signIn" />
          </div>
          <button v-if="!waiting" type="button" class="acct-google" :disabled="needUrl && !urlDraft.trim()" @click="signIn">
            <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" /><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" /><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" /><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" /></svg>
            {{ conn === 'expired' ? 'Sign in with Google again' : 'Continue with Google' }}
          </button>
          <div v-else class="acct-wait" role="status">
            <span class="acct-spin" aria-hidden="true"></span>
            <span>Finish signing in in your browser…</span>
            <button type="button" class="btn" @click="cancel">Cancel</button>
          </div>
          <p v-if="error" class="acct-error" role="alert">{{ error }}</p>
          <p v-else-if="conn === 'expired' && st?.notice" class="acct-error" role="status">{{ st.notice }}</p>
          <p class="acct-server">
            <template v-if="apiUrl && !editingUrl">Server: {{ apiUrl }} · <button type="button" class="acct-link" @click="editingUrl = true; urlDraft = apiUrl">change</button></template>
            <template v-else-if="editingUrl"><button type="button" class="acct-link" @click="editingUrl = false">keep the current server</button></template>
          </p>
          <div class="acct-or" aria-hidden="true"><span>or</span></div>
          <button type="button" class="acct-alt" :disabled="waiting || folderBusy" @click="chooseFolder">
            <i aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M2.5 4.75A1.25 1.25 0 0 1 3.75 3.5h2.4l1.4 1.5h4.7a1.25 1.25 0 0 1 1.25 1.25v5A1.25 1.25 0 0 1 12.25 12.5h-8.5a1.25 1.25 0 0 1-1.25-1.25z" /></svg></i>
            <span><strong>Use a shared folder instead</strong><small>No account and no internet: two computers that can both reach one folder, such as a network drive or a Mac mounted with sshfs.</small></span>
          </button>
        </template>

        <!-- signed in: who, how it is going, which computers -->
        <template v-else>
          <header class="acct-head row">
            <span v-if="folderOnly" class="acct-avatar folder" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M2.5 4.75A1.25 1.25 0 0 1 3.75 3.5h2.4l1.4 1.5h4.7a1.25 1.25 0 0 1 1.25 1.25v5A1.25 1.25 0 0 1 12.25 12.5h-8.5a1.25 1.25 0 0 1-1.25-1.25z" /></svg></span>
            <img v-else-if="avatar" class="acct-avatar photo" :src="avatar" alt="" draggable="false" />
            <span v-else class="acct-avatar" aria-hidden="true">{{ initial }}</span>
            <div class="acct-who">
              <template v-if="folderOnly"><h2 id="acct-title">Shared folder</h2><p class="acct-path" :title="folderPath">{{ folderPath }}</p></template>
              <template v-else><h2 id="acct-title">{{ user?.name || user?.email }}</h2><p v-if="user?.name">{{ user.email }}</p></template>
            </div>
            <span class="acct-pill" :class="tone(folderOnly ? (manual ? 'signed-out' : folderConn) : conn)" role="status"><i :class="{ pulse: (folderOnly ? folderConn : conn) === 'connecting' }"></i>{{ folderOnly ? folderText : cloudText }}</span>
          </header>

          <div class="acct-stats">
            <div class="acct-stat"><b>{{ counts.synced }}</b><span>synced</span></div>
            <div class="acct-stat" :class="{ warm: counts.saving }"><b>{{ counts.saving }}</b><span>saving</span></div>
            <div class="acct-stat" :class="{ bad: counts.attention }"><b>{{ counts.attention }}</b><span>need you</span></div>
          </div>
          <p v-if="!counts.synced && !counts.saving && !counts.attention" class="acct-hint">No diagram is synced yet. Right-click a diagram and choose <em>Sync to {{ where() }}</em>, or use <em>Sync all</em> below.</p>
          <label v-if="hasFolder" class="acct-every">Look at the shared folder
            <select :value="every" @change="setEvery"><option v-for="[v, text] in EVERY" :key="v" :value="v">{{ text }}</option></select>
          </label>
          <p v-if="manual" class="acct-hint">Nothing is read from or written to the folder until you press <em>Sync now</em>. Your changes wait here.</p>
          <p v-else-if="hasFolder && folderConn === 'offline'" class="acct-hint">The folder cannot be reached right now: is the other computer on, and the share connected? Your changes stay here and go when it is back. <em>Sync now</em> tries again.</p>
          <button v-if="conflicts" type="button" class="acct-alert" @click="showConflicts">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2zM8 6.5v3M8 11.25v.01" /></svg>
            {{ conflicts }} {{ conflicts === 1 ? 'diagram has' : 'diagrams have' }} two versions. Choose which to keep
          </button>
          <p v-if="st?.notice" class="acct-error" role="status">{{ st.notice }}</p>

          <section class="acct-sync stack">
            <div>
              <strong>Synced diagrams</strong>
              <small>{{ syncedCount }} of {{ topLevel.length }} on this computer. They go to {{ where() }}. Stopping keeps them here and leaves the copies there.</small>
            </div>
            <button type="button" class="btn" :disabled="folderBusy" @click="syncNow">Sync now</button>
            <button type="button" class="btn" :disabled="busyAll || !topLevel.length || !reachable()" @click="syncAll">Sync all</button>
            <button type="button" class="btn" :disabled="busyAll || !syncedCount" @click="stopAll">Stop all</button>
          </section>

          <!-- the other destination: add it, or see how it is doing -->
          <section v-if="cloudOn()" class="acct-sync stack">
            <div v-if="hasFolder">
              <strong>Shared folder <span class="acct-pill" :class="tone(manual ? 'signed-out' : folderConn)" role="status"><i></i>{{ folderText }}</span></strong>
              <small class="acct-path">{{ folderPath }}</small>
            </div>
            <div v-else>
              <strong>Also send to a shared folder</strong>
              <small>For a computer that cannot reach the cloud. This one passes changes between the two.</small>
            </div>
            <button v-if="hasFolder" type="button" class="btn" @click="stopFolder">Stop using the folder</button>
            <button v-else type="button" class="btn" :disabled="folderBusy" @click="chooseFolder">Choose folder…</button>
          </section>
          <section v-else class="acct-sync stack">
            <div>
              <strong>Also sync with the cloud</strong>
              <small>Sign in with Google and this computer passes changes between the folder and the cloud.</small>
            </div>
            <input v-if="needUrl" v-model="urlDraft" class="acct-url-inline" type="url" spellcheck="false" aria-label="Server address" placeholder="https://cloud.example.com" />
            <button v-if="!waiting" type="button" class="btn" :disabled="needUrl && !urlDraft.trim()" @click="signIn">Sign in with Google</button>
            <button v-else type="button" class="btn" @click="cancel">Waiting for the browser… Cancel</button>
          </section>
          <p v-if="error" class="acct-error" role="alert">{{ error }}</p>

          <section v-if="cloudOn()" class="acct-devices">
            <h3>Your computers</h3>
            <ul>
              <li v-for="d in devices" :key="d.id">
                <span><strong>{{ d.name }}</strong><small>{{ d.platform }}{{ d.appVersion ? ' · uTerm ' + d.appVersion : '' }}{{ d.current ? ' · this computer' : '' }}</small></span>
                <button type="button" class="btn" @click="removeDevice(d)">{{ d.current ? 'Sign out here' : 'Remove' }}</button>
              </li>
              <li v-if="!devices.length" class="hint">Only this computer, for now.</li>
            </ul>
          </section>

          <p v-if="hasFolder" class="acct-server">Choose the same folder on your other computer. The copies there stay when you stop using it here.</p>
          <p v-if="cloudOn()" class="acct-server">Server: {{ apiUrl }}</p>

          <footer class="acct-foot">
            <button v-if="folderOnly" type="button" class="btn" @click="stopFolder">Stop using the folder</button>
            <button v-else type="button" class="btn" @click="signOut">Sign out</button>
            <button type="button" class="btn primary" @click="emit('close')">Done</button>
          </footer>
        </template>
      </div>
    </div>
  </Teleport>
</template>
