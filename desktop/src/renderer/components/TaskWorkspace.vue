<script setup lang="ts">
import { tasks } from '../tasks'
import TaskBoard from './TaskBoard.vue'
import TaskFilters from './TaskFilters.vue'
import TaskFocus from './TaskFocus.vue'
import TaskList from './TaskList.vue'
</script>

<template>
  <div class="tk">
      <TaskFilters />
      <TaskFocus v-if="tasks.view === 'focus'" />
      <TaskBoard v-else-if="tasks.view === 'board'" />
      <TaskList v-else />
  </div>
</template>
