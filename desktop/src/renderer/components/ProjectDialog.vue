<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ProjectView } from '@shared/projects'
import { clean, deleteProject, openProject, projects, refreshKb, refreshProjects } from '../projects'
import { sync } from '../sync'
import { COLOR_PRESETS } from '../design/theme'
import ProjectAvatar from './ProjectAvatar.vue'
import ProjectIcon, { MARK_ICONS, markIcon } from './ProjectIcon.vue'

/** A new project, or the settings of one. Folders belong to this computer; the rest travels with the project when it syncs. */
const editing = projects.dialog?.mode === 'edit' ? projects.list.find((p) => p.id === (projects.dialog as { id: string }).id) : undefined
const name = ref(editing?.name ?? '')
const dir = ref(editing?.dir ?? '')
const badge = ref(editing?.badge ?? '')
const color = ref(editing?.color ?? '')
const shareHistory = ref(editing?.shareHistory ?? true)
// a new project syncs by default, when there is somewhere to sync to
const syncOn = ref(editing?.sync ?? (!!sync.status && (!!sync.status.account.user || !!sync.status.account.folder)))
const attachments = ref(editing?.syncAttachments ?? false)
const error = ref('')
const busy = ref(false)
const confirming = ref(false)
const canSync = computed(() => !!sync.status && (!!sync.status.account.user || !!sync.status.account.folder))

const nameInput = ref<HTMLInputElement | null>(null)
onMounted(() => nameInput.value?.focus())
const close = (): void => { projects.dialog = null }
async function pick(): Promise<void> {
  const d = await window.echo.sessions.pickDirectory()
  if (!d) return
  dir.value = d
  if (!name.value) name.value = d.split(/[/\\]/).filter(Boolean).pop() ?? ''
}
async function save(): Promise<void> {
  if (!name.value.trim()) { error.value = 'Give the project a name.'; return }
  busy.value = true; error.value = ''
  try {
    let id = editing?.id
    if (!id) id = (await window.echo.projects.create({ name: name.value, dir: dir.value || null }) as ProjectView).id
    const was = editing
    await window.echo.projects.update({
      id, name: name.value, badge: badge.value.trim(), color: color.value, shareHistory: shareHistory.value,
      sync: syncOn.value, syncAttachments: attachments.value,
      ...(!was || (was.dir ?? '') !== dir.value ? { dir: dir.value || null } : {})
    })
    await refreshProjects()
    close()
    await openProject(id)
    await refreshKb(id)
  } catch (e) { error.value = clean(e) } finally { busy.value = false }
}
async function remove(): Promise<void> { close(); await deleteProject(editing!.id) }
</script>

<template>
  <div class="modal-backdrop" v-backdrop-close="close" @keydown.esc="close">
    <form class="modal pjm" role="dialog" aria-labelledby="pj-title" @submit.prevent="save">
      <header class="pjm-head">
        <ProjectAvatar :name="name" :badge="badge" :color="color" />
        <div>
          <h2 id="pj-title">{{ editing ? 'Project settings' : 'New project' }}</h2>
          <p>A folder, a knowledge base and the agents working on them.</p>
        </div>
      </header>

      <div class="pjm-body">
        <label>Name<input ref="nameInput" v-model="name" maxlength="120" placeholder="My project" /></label>
        <fieldset class="pjm-mark">
          <legend>Icon and colour</legend>
          <div class="pjm-row">
            <input class="pjm-badge" maxlength="3" placeholder="AB" aria-label="Initials" :value="markIcon(badge) ? '' : badge" @input="badge = ($event.target as HTMLInputElement).value" />
            <button v-for="n in MARK_ICONS" :key="n" type="button" class="pjm-emoji" :class="{ on: badge === `icon:${n}` }" :aria-label="`Icon ${n}`" :aria-pressed="badge === `icon:${n}`" @click="badge = badge === `icon:${n}` ? '' : `icon:${n}`"><ProjectIcon :name="n" /></button>
          </div>
          <div class="pjm-row">
            <button type="button" class="pjm-swatch none" :class="{ on: !color }" title="The colour of the Projects module" aria-label="Default colour" @click="color = ''"></button>
            <button v-for="c in COLOR_PRESETS" :key="c" type="button" class="pjm-swatch" :class="{ on: color === c }" :style="{ background: c }" :aria-label="`Colour ${c}`" @click="color = c"></button>
            <label class="pjm-custom" title="Pick any colour"><input type="color" :value="color || '#e0893a'" aria-label="Custom colour" @input="color = ($event.target as HTMLInputElement).value" />Custom</label>
          </div>
        </fieldset>
        <label>Folder on this computer
          <span class="pjm-pick"><input v-model="dir" placeholder="Where the repositories are" /><button type="button" class="btn" @click="pick">Choose…</button></span>
          <small>Agents start here. uTerm writes nothing into it.</small>
        </label>

        <div class="pjm-card">
          <label class="pjm-option">
            <span><strong>Shared history</strong><small>Agents can read the project's other conversations.</small></span>
            <input v-model="shareHistory" class="switch" type="checkbox" />
          </label>
          <label class="pjm-option" :class="{ off: !canSync && !syncOn }">
            <span><strong>Sync</strong><small>{{ canSync || syncOn ? 'Documents, context and associated diagrams.' : 'Sign in or set a sync folder first (account button).' }}</small></span>
            <input v-model="syncOn" class="switch" type="checkbox" :disabled="!canSync && !syncOn" />
          </label>
          <label v-if="syncOn" class="pjm-option sub">
            <span><strong>Attachments</strong><small>Images and PDF, up to 4 MB each.</small></span>
            <input v-model="attachments" class="switch" type="checkbox" />
          </label>
        </div>
        <p class="pjm-note">Source code, agent sessions and database connections are never synced.</p>
        <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
      </div>

      <div v-if="confirming" class="pjm-confirm" role="alert">
        <span>Remove the project from uTerm? Its documents go to the system trash; the project folder is not touched.</span>
        <button type="button" class="btn" @click="confirming = false">Keep</button>
        <button type="button" class="btn danger" @click="remove">Remove</button>
      </div>
      <footer class="modal-actions">
        <button v-if="editing" type="button" class="pjm-remove" @click="confirming = true">Remove project…</button>
        <button type="button" class="btn" @click="close">Cancel</button>
        <button type="submit" class="btn primary" :disabled="busy">{{ editing ? 'Save' : 'Create project' }}</button>
      </footer>
    </form>
  </div>
</template>
