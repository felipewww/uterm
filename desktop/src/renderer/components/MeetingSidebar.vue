<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { meetings, newMeeting, refreshMeetings } from '../meetings'
import { guard, projects } from '../projects'
import ProjectAvatar from './ProjectAvatar.vue'
import MeetingSettings from './MeetingSettings.vue'
import ProjectIcon from './ProjectIcon.vue'

/** Folders and projects to look at, and the module's settings. */
const settings = ref(false)
const adding = ref(false)
const name = ref('')
const renaming = ref<string | null>(null)
const count = (kind: string, id = ''): number => meetings.list.filter((m) => (kind === 'all' ? true : kind === 'none' ? !m.projectId : kind === 'folder' ? m.folderId === id : m.projectId === id)).length
const look = (kind: 'all' | 'folder' | 'project' | 'none', id = ''): void => { meetings.filter = { kind, id }; meetings.current = null }
const on = (kind: string, id = ''): boolean => meetings.filter.kind === kind && meetings.filter.id === id && !meetings.current

async function saveFolder(id?: string, value = name.value): Promise<void> {
  if (value.trim()) await guard(() => window.echo.meetings.saveFolder({ id, name: value.trim() }) as Promise<unknown>)
  adding.value = false; renaming.value = null; name.value = ''
  await refreshMeetings()
}
async function removeFolder(id: string): Promise<void> {
  if (!confirm('Remove this folder? Its meetings stay.')) return
  await guard(() => window.echo.meetings.removeFolder(id) as Promise<void>)
  look('all')
}
onMounted(() => { void refreshMeetings() })
</script>

<template>
  <aside class="sidebar pj-side tk-side mt-side" aria-label="Meetings">
    <header class="pj-head">
      <h2>Meetings</h2><span class="pj-count">{{ meetings.list.length }}</span><span class="pj-grow"></span>
      <button type="button" class="pj-icon" title="New recording" aria-label="New recording" @click="newMeeting"><ProjectIcon name="plus" /></button>
      <button type="button" class="pj-icon" title="Meetings settings" aria-label="Meetings settings" @click="settings = true"><ProjectIcon name="gear" /></button>
    </header>
    <div class="pj-scroll">
      <div class="pj-block">
        <button type="button" class="pj-item" :class="{ on: on('all') }" @click="look('all')"><ProjectIcon name="doc" /><span class="pj-text">All meetings</span><small>{{ count('all') }}</small></button>
        <template v-for="f in meetings.folders" :key="f.id">
          <input v-if="renaming === f.id" class="mt-input" :value="f.name" autofocus @keydown.enter="saveFolder(f.id, ($event.target as HTMLInputElement).value)" @keydown.esc="renaming = null" @blur="saveFolder(f.id, ($event.target as HTMLInputElement).value)" />
          <button v-else type="button" class="pj-item" :class="{ on: on('folder', f.id) }" title="Double-click to rename, right-click to remove" @click="look('folder', f.id)" @dblclick="renaming = f.id" @contextmenu.prevent="removeFolder(f.id)">
            <ProjectIcon name="folder" /><span class="pj-text">{{ f.name }}</span><small>{{ count('folder', f.id) }}</small>
          </button>
        </template>
        <input v-if="adding" v-model="name" class="mt-input" placeholder="Folder name" autofocus @keydown.enter="saveFolder()" @keydown.esc="adding = false" @blur="saveFolder()" />
        <button v-else type="button" class="pj-item mt-add" @click="adding = true"><ProjectIcon name="plus" /><span class="pj-text">New folder</span></button>
      </div>

      <div v-if="projects.list.length" class="pj-block">
        <button v-for="p in projects.list" :key="p.id" type="button" class="pj-item" :class="{ on: on('project', p.id) }" @click="look('project', p.id)">
          <ProjectAvatar :name="p.name" :badge="p.badge" :color="p.color" /><span class="pj-text">{{ p.name }}</span><small>{{ count('project', p.id) }}</small>
        </button>
        <button type="button" class="pj-item" :class="{ on: on('none') }" @click="look('none')"><ProjectIcon name="orphan" /><span class="pj-text">No project</span><small>{{ count('none') }}</small></button>
      </div>
    </div>
    <MeetingSettings v-if="settings" @close="settings = false" />
  </aside>
</template>
