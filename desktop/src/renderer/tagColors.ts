import { reactive } from 'vue'
import { COLOR_PRESETS } from './design/theme'

/** The colour of each tag. Chosen ones are remembered on this computer; the others come from the name, so they are stable. */
const KEY = 'uterm.tasks.tagColors'
const load = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string> } catch { return {} } }
const chosen = reactive<Record<string, string>>(load())

export function tagColor(name: string): string {
  if (chosen[name]) return chosen[name]
  let h = 0
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0
  return COLOR_PRESETS[h % COLOR_PRESETS.length]!
}
export function setTagColor(name: string, color: string): void {
  chosen[name] = color
  localStorage.setItem(KEY, JSON.stringify(chosen))
}
