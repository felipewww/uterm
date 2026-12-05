<script setup lang="ts">
/** One row of a FloatMenu: an optional icon (slot `icon`, a 16px outline svg), the label, a one-line `hint` under it, a key (`kbd`) or a mark at the end (slot `end`). `disabled` and `@click` go straight to the button. */
defineProps<{ danger?: boolean; hint?: string; kbd?: string }>()
</script>

<template>
  <button class="menu-item" :class="{ danger, hinted: !!hint }" role="menuitem" type="button">
    <span v-if="$slots.icon" class="menu-icon"><slot name="icon" /></span>
    <span class="menu-text"><slot /><small v-if="hint" class="menu-hint">{{ hint }}</small></span>
    <kbd v-if="kbd" class="kbd">{{ kbd }}</kbd>
    <slot name="end" />
  </button>
</template>
