<script setup lang="ts">
import { BANNER, COLS } from '../banner'
import { DRIVER_LABEL } from '@shared/databases'
import { dbs, openQuery } from '../databases'

/** The home of the database module: add a connection, or go straight into one. Same look as the other homes. */
defineEmits<{ create: [] }>()
</script>

<template>
  <div class="welcome">
    <div class="welcome-inner">
      <div class="brand">
        <pre class="banner" aria-label="uTerm" :style="{ '--cols': COLS }">{{ BANNER }}</pre>
        <p class="tagline">Look inside your PostgreSQL and MySQL databases</p>
      </div>

      <div class="welcome-actions">
        <button class="start-btn primary" @click="$emit('create')">
          <svg aria-hidden="true" viewBox="0 0 16 16"><ellipse cx="8" cy="4" rx="5" ry="2" /><path d="M3 4v4c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8v4c0 1.1 2.2 2 5 2s5-.9 5-2V8" /></svg>
          <span><strong>New connection</strong><small>Host, user and password. That is all</small></span>
        </button>
      </div>

      <div v-if="dbs.connections.length" class="welcome-recent">
        <div class="eyebrow">Connections</div>
        <button v-for="c in dbs.connections" :key="c.id" class="recent-row db" @click="openQuery(c.id)">
          <i class="drv" :class="c.driver">{{ c.driver === 'postgres' ? 'Pg' : 'My' }}</i>
          <span class="recent-title">{{ c.name }}</span>
          <span class="agent-tag">{{ DRIVER_LABEL[c.driver] }}</span>
          <span class="recent-path">{{ c.user }}@{{ c.host }}{{ c.database ? ` / ${c.database}` : '' }}</span>
          <span class="recent-time">{{ c.readOnly ? 'read-only' : 'new SQL tab' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
