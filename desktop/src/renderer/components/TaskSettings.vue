<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { TaskPrefs } from '@shared/tasks'
import { guard } from '../projects'
import ProjectIcon from './ProjectIcon.vue'

/** Reminders and sync of the Tasks module. */
const emit = defineEmits<{ close: [] }>()
const prefs = ref<TaskPrefs | null>(null)
onMounted(async () => { prefs.value = (await guard(() => window.echo.tasks.prefs() as Promise<TaskPrefs>)) ?? null })
async function set(patch: Partial<TaskPrefs>): Promise<void> { prefs.value = (await guard(() => window.echo.tasks.setPrefs(patch) as Promise<TaskPrefs>)) ?? prefs.value }
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')" @keydown.esc="emit('close')">
      <div class="modal pjm tks" role="dialog" aria-label="Tasks settings">
        <header class="pjm-head tks-head">
          <span class="pjm-icon tks-icon"><ProjectIcon name="gear" /></span>
          <div><h2>Tasks settings</h2><p>Reminders and sync</p></div>
        </header>
        <div v-if="prefs" class="pjm-body">
          <section class="mts-sec">
            <h3>Reminders</h3>
            <div class="pjm-card">
              <label class="pjm-option">
                <span><strong>Remind me of follow-ups</strong><small>A notification of the system on the day a follow-up is due, while uTerm is open</small></span>
                <input class="switch" type="checkbox" aria-label="Remind me of follow-ups" :checked="prefs.reminders" @change="set({ reminders: !prefs.reminders })" />
              </label>
              <label class="pjm-option" :class="{ off: !prefs.reminders }">
                <span><strong>From what time</strong><small>Not before this hour of the day</small></span>
                <select :disabled="!prefs.reminders" :value="prefs.reminderHour" @change="set({ reminderHour: Number(($event.target as HTMLSelectElement).value) })"><option v-for="h in 24" :key="h" :value="h - 1">{{ String(h - 1).padStart(2, '0') }}:00</option></select>
              </label>
            </div>
          </section>
          <section class="mts-sec">
            <h3>Sync</h3>
            <div class="pjm-card">
              <label class="pjm-option">
                <span><strong>Sync tasks with no project</strong><small>Tasks of a project follow that project's sync</small></span>
                <input class="switch" type="checkbox" aria-label="Sync tasks with no project" :checked="prefs.syncLoose" @change="set({ syncLoose: !prefs.syncLoose })" />
              </label>
            </div>
          </section>
        </div>
        <div v-else class="pjm-body"><p class="pjm-note">Loading…</p></div>
        <footer class="modal-actions"><button type="button" class="btn primary" @click="emit('close')">Done</button></footer>
      </div>
    </div>
  </Teleport>
</template>
