<script setup lang="ts">
import { computed, ref } from 'vue'
import AccountDialog from './AccountDialog.vue'
import { cloudOn, folderOn, signedIn, sync } from '../sync'

/**
 * The cloud account in the bar at the edge, on its own, apart from the voice and spend marks: a gradient tile (the colours of the logo) with the
 * person's initial, or a person when signed out. The dot is the live link to the cloud (the WebSocket): green = connected and saved,
 * amber = connecting or saving, red = needs you (offline, ended session, a conflict), hollow = no account. A click opens the account window.
 */
const st = computed(() => sync.status)
const conn = computed(() => st.value?.conn ?? 'signed-out')
const user = computed(() => st.value?.account.user ?? null)
const avatar = computed(() => st.value?.account.avatar ?? null)
const problems = computed(() => (st.value?.conflicts ?? 0) + Object.values(st.value?.links ?? {}).filter((l) => l.state === 'error').length)
const pending = computed(() => Object.values(st.value?.links ?? {}).filter((l) => l.state === 'saving' || l.state === 'offline' || l.state === 'deleting').length)
const folderConn = computed(() => st.value?.folderConn ?? 'signed-out')
/** The links that are set up here: the cloud, the folder, or both. */
const links = computed(() => [...(user.value ? [conn.value] : []), ...(folderOn() ? [folderConn.value] : [])])
const connecting = computed(() => links.value.includes('connecting'))
const tone = computed<'ok' | 'warm' | 'bad' | 'off'>(() => {
  if (!links.value.length) return 'off'
  if (links.value.some((c) => c === 'expired' || c === 'offline') || problems.value) return 'bad'
  if (connecting.value || pending.value) return 'warm'
  return 'ok'
})
const text = computed(() => {
  const cloud = { 'signed-out': 'Not signed in', connecting: 'Connecting to the cloud…', online: 'Cloud connected', offline: 'Cloud offline: trying to reconnect', expired: 'Session ended: sign in again' }[conn.value]
  const folder = { 'signed-out': 'Folder not set up', connecting: 'Checking the folder…', online: 'Folder reachable', offline: 'Folder not reachable: changes wait here', expired: 'Folder not set up' }[folderConn.value]
  return folderOn() ? (user.value ? `${cloud}. ${folder}` : folder) : cloud
})
const initial = computed(() => (user.value?.name || user.value?.email || '').trim().charAt(0).toUpperCase())
const label = computed(() => `Sync: ${text.value}`)
const open = ref(false)
</script>

<template>
  <button class="acct-btn" :class="[tone, { open, signed: signedIn() && (!!initial || folderOn()) }]" :aria-expanded="open" aria-haspopup="dialog" :title="`${label}. Click to open`" :aria-label="label" @click.stop="open = true">
    <img v-if="cloudOn() && avatar" class="acct-btn-photo" :src="avatar" alt="" draggable="false" />
    <span v-else-if="cloudOn() && initial" class="acct-btn-initial" aria-hidden="true">{{ initial }}</span>
    <svg v-else-if="folderOn()" aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 4.75A1.25 1.25 0 0 1 3.75 3.5h2.4l1.4 1.5h4.7a1.25 1.25 0 0 1 1.25 1.25v5A1.25 1.25 0 0 1 12.25 12.5h-8.5a1.25 1.25 0 0 1-1.25-1.25z" /></svg>
    <svg v-else aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="5.75" r="2.5" /><path d="M3 13.25c.5-2.4 2.5-3.75 5-3.75s4.5 1.35 5 3.75" /></svg>
    <i class="acct-btn-dot" :class="[tone, { pulse: connecting }]" aria-hidden="true"></i>
  </button>
  <AccountDialog v-if="open" @close="open = false" />
</template>
