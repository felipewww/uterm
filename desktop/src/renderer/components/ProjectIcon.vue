<script lang="ts">
export type IconName = 'unlink' | 'orphan' | 'chart' | 'rocket' | 'cart' | 'coin' | 'globe' | 'lock' | 'phone' | 'flask' | 'heart' | 'building' | 'code' | 'folder' | 'book' | 'flow' | 'model' | 'database' | 'agent' | 'bot' | 'doc' | 'image' | 'graph' | 'plus' | 'gear' | 'back' | 'chevron' | 'close' | 'star'
/** The ones a project can wear as its mark. A mark is saved as `icon:<name>`. */
export const MARK_ICONS: IconName[] = ['rocket', 'code', 'globe', 'phone', 'cart', 'coin', 'building', 'database', 'bot', 'flask', 'lock', 'heart', 'book', 'star', 'flow', 'folder']
export const markIcon = (badge: string | undefined): IconName | null => MARK_ICONS.find((n) => badge === `icon:${n}`) ?? null
</script>

<script setup lang="ts">
/** The outline icons of the Projects module, all on the same 16px grid. */
const PATHS = {
  unlink: 'M6.800 9.200 5 11a2.100 2.100 0 0 1-3-3l1.800-1.800M9.200 6.800 11 5a2.100 2.100 0 0 1 3 3l-1.800 1.800M5 2v2M2 5h2M11 14v-2M14 11h-2',
  orphan: 'M8 5.200a2.800 2.800 0 1 0 .01 0M8 1.500v1M8 13.500v1M1.500 8h1M13.500 8h1',
  chart: 'M3 13.500v-4M8 13.500v-11M13 13.500v-7',
  rocket: 'M8 1.800c2.200 1.500 3 4 2.500 7.200h-5C5 5.800 5.800 3.300 8 1.800zM5.700 7.500 3.500 9.500v2.500l2.300-1M10.300 7.500l2.200 2v2.500l-2.300-1M7 11.500v2M9 11.500v2M8 5.500v.01',
  cart: 'M1.800 2.500h2l1.600 7.500h6.800l1.500-5.500H4.300M6 12.800v.01M11.500 12.800v.01',
  coin: 'M8 2a6 6 0 1 0 .01 0M10 5.800c-.4-.7-1.100-1-2-1-1.100 0-2 .6-2 1.500 0 2.200 4 1.200 4 3.400 0 .9-.9 1.500-2 1.500-.9 0-1.700-.4-2-1.100M8 3.700v1.100M8 11.200v1.100',
  globe: 'M8 2a6 6 0 1 0 .01 0M2 8h12M8 2c-4 3.500-4 8.500 0 12 4-3.500 4-8.500 0-12z',
  lock: 'M3.500 7h9v6.500h-9zM5.500 7V5a2.500 2.500 0 0 1 5 0v2M8 9.800v1.200',
  phone: 'M4.500 1.800h7v12.400h-7zM7 12h2',
  flask: 'M6 2h4M6.500 2v4.200L3 12.500c-.4.8.1 1.500 1 1.500h8c.9 0 1.400-.7 1-1.500L9.500 6.200V2M4.800 10h6.400',
  heart: 'M8 13.500S2 10 2 5.900C2 4.200 3.300 3 4.900 3c1.3 0 2.500.8 3.1 2 .6-1.200 1.800-2 3.100-2C12.700 3 14 4.200 14 5.900 14 10 8 13.500 8 13.500z',
  building: 'M3.500 14V2.500h7V14M10.500 6.500H13V14M2 14h12M6 5h2M6 7.500h2M6 10h2',
  code: 'M5.500 4.500 2 8l3.500 3.500M10.500 4.500 14 8l-3.500 3.500M9 3 7 13',
  folder: 'M2 4.5c0-.6.4-1 1-1h3.2l1.5 1.6H13c.6 0 1 .4 1 1v5.4c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z',
  book: 'M8 4.2C6.8 3.2 5 3 2.5 3.2v9c2.500-.2 4.300 0 5.500 1 1.2-1 3-1.200 5.500-1v-9C11 3 9.200 3.200 8 4.200zm0 0v9',
  flow: 'M2 2.500h5v4H2zM9 9.500h5v4H9zM4.500 6.500v5H9',
  model: 'M2 3.500h12v9H2zM2 6.500h12M6.500 6.500v6',
  database: 'M3 4c0-1.100 2.200-2 5-2s5 .9 5 2-2.200 2-5 2-5-.9-5-2zm0 0v8c0 1.100 2.200 2 5 2s5-.9 5-2V4M3 8c0 1.100 2.200 2 5 2s5-.9 5-2',
  agent: 'M2 3.500h12v9H2zM4.500 6.500 6.500 8l-2 1.500M8.500 10h3',
  bot: 'M3 6h10v7H3zM8 6V3.500M8 3.200v.01M6 9v1M10 9v1M1.500 8.500v2M14.500 8.500v2',
  doc: 'M4 2h5l3 3v9H4zM9 2v3h3M6 8.500h4M6 11h4',
  image: 'M2.500 3h11v10h-11zM2.500 11l3-3 3 3 2-2 3 3M10.500 6h.1',
  graph: 'M4 4.500a1.500 1.500 0 1 0 .01 0M12 3.500a1.500 1.500 0 1 0 .01 0M9 11a1.500 1.500 0 1 0 .01 0M5.400 5.800 8 11M5.500 5.700l5-.9M11.500 6.300 9.600 11',
  plus: 'M8 3.500v9M3.500 8h9',
  gear: 'M12.89 6.96L14.54 7.08 L14.54 8.92 L12.89 9.04 A5 5 0 0 1 12.19 10.72 L13.27 11.97 L11.97 13.27 L10.72 12.19 A5 5 0 0 1 9.04 12.89 L8.92 14.54 L7.08 14.54 L6.96 12.89 A5 5 0 0 1 5.28 12.19 L4.03 13.27 L2.73 11.97 L3.81 10.72 A5 5 0 0 1 3.11 9.04 L1.46 8.92 L1.46 7.08 L3.11 6.96 A5 5 0 0 1 3.81 5.28 L2.73 4.03 L4.03 2.73 L5.28 3.81 A5 5 0 0 1 6.96 3.11 L7.08 1.46 L8.92 1.46 L9.04 3.11 A5 5 0 0 1 10.72 3.81 L11.97 2.73 L13.27 4.03 L12.19 5.28 A5 5 0 0 1 12.89 6.96 Z M10.1 8a2.1 2.1 0 1 0-4.2 0 2.1 2.1 0 1 0 4.2 0',
  back: 'M10 3.500 5.500 8l4.500 4.500',
  chevron: 'm6 4 4 4-4 4',
  close: 'm4.500 4.500 7 7m0-7-7 7',
  star: 'm8 2 1.800 3.800 4.200.5-3.100 2.900.8 4.100L8 11.200l-3.700 2.100.8-4.100L2 6.300l4.200-.5z'
}
defineProps<{ name: IconName }>()
</script>

<template>
  <svg class="pi" :class="`pi-${name}`" aria-hidden="true" viewBox="0 0 16 16"><path :d="PATHS[name]" /></svg>
</template>
