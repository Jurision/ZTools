<template>
  <section
    class="wheel-editor"
    role="dialog"
    aria-label="快捷轮盘"
    @keydown.stop
    @keydown.esc="escape"
    @pointerdown="press"
    @pointermove="move"
    @pointerup="release"
    @pointercancel="reset"
    @lostpointercapture="reset"
    @click.capture="guard"
  >
    <div
      v-if="ghost"
      class="wheel-ghost"
      aria-hidden="true"
      :style="{ left: ghost.x + 'px', top: ghost.y + 'px' }"
    >
      <img v-if="ghost.icon" :src="ghost.icon" draggable="false" alt="" @error="ghost.icon = ''" />
      <span v-else>{{ ghost.name.slice(0, 2) }}</span>
    </div>
    <header>
      <b>快捷轮盘</b>
      <select
        v-if="!creating"
        :value="profile"
        aria-label="按应用切换轮盘"
        :disabled="!ready"
        @change="chooseProfile"
      >
        <option value="">默认轮盘</option>
        <option v-for="item in available" :key="item" :value="item">
          {{ item }}{{ item === active ? ' · 当前' : '' }}
        </option>
        <option value="+">添加应用…</option>
      </select>
      <template v-else>
        <input
          v-model.trim="processName"
          aria-label="程序文件名"
          placeholder="例如 chrome.exe"
          @keydown.enter="openProfile(processName)"
        />
        <button @click="openProfile(processName)">载入</button>
      </template>
      <button
        v-if="profiles.includes(profile) && !creating"
        :disabled="!ready"
        @click="openProfile(profile, true)"
      >
        {{ confirmReset ? '确认移除' : '恢复默认' }}</button
      ><button @click="emit('close')">取消</button
      ><button class="save" :disabled="!ready || creating" @click="save">保存</button>
    </header>
    <div class="workspace">
      <div class="stage" @wheel.prevent="flip($event.deltaY > 0 ? 1 : -1)">
        <div v-if="sub" class="pager">
          <button @click="finishSub">← 返回</button
          ><input v-model="sub.name" maxlength="20" aria-label="组名" style="width: 95px" /><button
            @click="sub = null"
          >
            放弃
          </button>
        </div>
        <div v-else class="pager">
          <button v-if="pages.length > 1" aria-label="上一页" @click="flip(-1)">‹</button>
          <span>{{ page + 1 }} / {{ pages.length }}</span>
          <button v-if="pages.length > 1" aria-label="下一页" @click="flip(1)">›</button>
          <button v-if="pages.length < 8" @click="addPage">加页</button>
          <button v-if="pages.length > 1" @click="dropPage">删页</button>
        </div>
        <div class="preview-wrap" :style="{ maxWidth: prefs.diameter + 'px' }">
          <PanelWheel
            :preview="{ slots, selected: hover ?? selected, prefs }"
            @choose="choose"
            @menu="context"
          />
        </div>
        <div v-if="menu" class="actions" role="menu">
          <button v-if="!slots[selected]?.isFolder" role="menuitem" @click="edit(true)">
            编辑名称和图标
          </button>
          <button role="menuitem" @click="clear">移出轮盘</button>
        </div>
      </div>
      <aside>
        <nav>
          <button :aria-pressed="!settings" @click="settings = false">快捷方式</button
          ><button :aria-pressed="settings" @click="settings = true">手感与大小</button>
        </nav>
        <div v-if="settings" class="tuning">
          <label v-for="control in controls" :key="control.key">
            <span>{{ control.label }}</span
            ><output>{{ prefs[control.key] }} {{ control.unit }}</output>
            <input
              type="range"
              :aria-label="control.label"
              :min="control.min"
              :max="control.max"
              :step="control.step"
              :value="prefs[control.key]"
              @input="adjust(control.key, $event)"
            />
          </label>
          <label>浅色外观<input v-model="prefs.light" type="checkbox" /></label>
          <label>选中颜色<input v-model="prefs.accent" type="color" /></label>
          <label>显示名称<input v-model="prefs.showName" type="checkbox" /></label>
          <button @click="prefs = { ...defaults }">恢复默认参数</button>
        </div>
        <template v-else>
          <p v-if="pending !== null">点击一个方向放入「{{ title(options[pending]) }}」</p>
          <p v-else>{{ directions[selected] }} · {{ title(slots[selected]) || '空位' }}</p>
          <div class="tools">
            <button @click="edit(false)">＋ 添加应用或快捷方式</button>
            <button
              v-if="
                !sub && (!slots[selected]?.isFolder || slots[selected]?.path === 'wheel-local:')
              "
              @click="enterSub"
            >
              {{ slots[selected]?.isFolder ? '编辑组' : '建组' }}
            </button>
            <button v-if="slots[selected] && !slots[selected]?.isFolder" @click="edit(true)">
              编辑
            </button>
            <button v-if="slots[selected]" @click="clear">移出</button>
          </div>
          <input
            v-model="query"
            class="filter"
            placeholder="查找超级面板收藏"
            aria-label="查找超级面板收藏"
          />
          <div class="choices">
            <button
              v-for="entry in filtered"
              :key="entry.id"
              :data-source="entry.id"
              @click="assign(entry.id)"
            >
              <img
                v-if="(entry.item.panelIcon || entry.item.icon) && !failedIcons.has(entry.id)"
                draggable="false"
                alt=""
                :src="entry.item.panelIcon || entry.item.icon"
                @error="failedIcons.add(entry.id)"
              />
              <svg
                v-else
                class="fallback"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <path d="M8 16l8-8m-7 0h7v7" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span>{{ title(entry.item) }}</span>
            </button>
            <p v-if="!filtered.length">暂无匹配的面板收藏</p>
          </div>
        </template>
      </aside>
    </div>
    <FeatureGuide v-show="!error && !settings" topic="wheel" />
    <footer :role="error ? 'alert' : undefined">
      {{
        error ||
        (settings
          ? '虚线内松开保留轮盘，移出外圈关闭。缩小轮盘时会限制中心区域和图标大小。'
          : '拖动图标换位，或把面板收藏拖入轮盘。右键可编辑或移出。')
      }}
    </footer>
    <SuperPanelShortcutEditor ref="editor" :submit-wheel="stageShortcut" />
  </section>
</template>
<script setup lang="ts">
import FeatureGuide from './FeatureGuide.vue'
import { ref, computed, onBeforeUnmount } from 'vue'
import { defaults, limits, wheelSettings, type WheelSettings } from '../../../shared/wheelSettings'
import PanelWheel from './PanelWheel.vue'
import SuperPanelShortcutEditor from './SuperPanelShortcutEditor.vue'
type Pin = {
  isFolder?: boolean
  name: string
  path: string
  featureCode?: string
  type?: string
  panelName?: string
  panelIcon?: string
  icon?: string
}
const emit = defineEmits<{ close: [] }>()
const directions = ['上', '右上', '右', '右下', '下', '左下', '左', '左上']
const options = ref<(Pin | null)[]>([])
const page = ref(0),
  pages = ref([Array.from({ length: 8 }, (_, i) => i)])
const sub = ref<{ name: string; ids: number[]; sector: number } | null>(null)
const indexes = computed(() => sub.value?.ids ?? pages.value[page.value])
const enterSub = async () => {
  const index = indexes.value[selected.value],
    pin = options.value[index]
  const ids = Array(8).fill(-1)
  if (pin?.path === 'wheel-local:') {
    const data = await window.ztools.panelWheel({ openGroup: true, index })
    if (!data) return
    data.items.forEach((item: Pin | null, i: number) => {
      options.value[data.base + i] = item
      if (item) ids[i] = data.base + i
    })
  } else if (pin) ids[0] = index
  sub.value = { name: pin?.isFolder ? pin.name : '分组', ids, sector: selected.value }
  selected.value = 0
  menu.value = false
  pending.value = null
}
const finishSub = async () => {
  if (!sub.value) return true
  const { name, ids, sector } = sub.value
  const data = await window.ztools.panelWheel({
    groupName: name,
    group: [...ids].map((i) => (options.value[i] ? i : -1))
  })
  if (!data) {
    error.value = '请填写组名并至少保留一个快捷方式'
    return false
  }
  options.value[data.index] = data.item
  pages.value[page.value][sector] = data.index
  sub.value = null
  selected.value = sector
  error.value = ''
  return true
}
/** Navigate within the unsaved profile without persisting other changes.
 * @param step Requested navigation.
 * @returns Nothing.
 */
function flip(step: number) {
  if (sub.value) return
  menu.value = false
  pending.value = null
  page.value = (page.value + step + pages.value.length) % pages.value.length
}
/** Append an empty page to the current profile draft.
 * @returns Nothing.
 */
function addPage() {
  pages.value.push(Array(8).fill(-1))
  page.value = pages.value.length - 1
  flip(0)
}
/** Drop a staged page, keeping the last remaining page.
 * @returns Nothing.
 */
function dropPage() {
  if (pages.value.length > 1) {
    pages.value.splice(page.value, 1)
    flip(0)
  }
}
const slots = computed(() => indexes.value.map((i) => options.value[i] ?? null))
const selected = ref(0),
  hover = ref<number | null>(null),
  pending = ref<number | null>(null)
const menu = ref(false),
  settings = ref(false),
  ready = ref(false)
const error = ref(''),
  query = ref('')
const prefs = ref({ ...defaults })
const editor = ref<InstanceType<typeof SuperPanelShortcutEditor>>()
const choices = ref<{ id: number; item: Pin }[]>([])
const failedIcons = ref(new Set<number>())
const filtered = computed(() =>
  choices.value.filter(
    (c) =>
      (!sub.value || !c.item.isFolder) &&
      title(c.item).toLowerCase().includes(query.value.trim().toLowerCase())
  )
)
const controls = computed(() => {
  const cap = limits(prefs.value.diameter)
  return [
    { key: 'holdMs', label: '长按时间', unit: 'ms', min: 150, max: 800, step: 10 },
    { key: 'diameter', label: '轮盘直径', unit: 'px', min: 200, max: 450, step: 2 },
    { key: 'deadZone', label: '中心半径', unit: 'px', min: 15, max: cap.deadZone, step: 1 },
    { key: 'opacity', label: '不透明度', unit: '%', min: 55, max: 100, step: 1 },
    { key: 'iconSize', label: '图标大小', unit: 'px', min: 20, max: cap.iconSize, step: 1 }
  ] as const
})
/**
 * Display a custom name ahead of its fallback.
 * @param p Saved shortcut.
 * @returns Label, or empty for an unassigned slot.
 */
function title(p?: Pin | null) {
  if (p?.isFolder) return '分组 · ' + p.name
  return p?.panelName || p?.name || ''
}
/**
 * Apply dependent bounds before updating the preview.
 * @param key Slider target.
 * @param event Input change.
 * @returns Nothing.
 */
function adjust(key: keyof WheelSettings, event: Event) {
  prefs.value = wheelSettings({
    ...prefs.value,
    [key]: Number((event.target as HTMLInputElement).value)
  })
}
// Explicit cancel returns to the existing grid. Release this session without saving its draft.
onBeforeUnmount(() => {
  void window.ztools.panelWheel({ discard: true }).catch(() => {})
})
const profile = ref(''),
  profiles = ref<string[]>([]),
  active = ref(''),
  creating = ref(false),
  confirmReset = ref(false),
  processName = ref('')
const available = computed(() => [
  ...new Set([...profiles.value, active.value, profile.value].filter(Boolean))
])
let snapshot = ''
const fingerprint = () => JSON.stringify([pages.value, sub.value, prefs.value])
/**
 * Prevent silent loss of pending edits on switching applications.
 * @param event Application picker change.
 * @returns Nothing.
 */
function chooseProfile(event: Event) {
  const select = event.target as HTMLSelectElement
  const key = select.value
  select.value = profile.value
  confirmReset.value = false
  if (snapshot !== fingerprint()) {
    error.value = '请先保存当前轮盘，或取消后重新打开'
    return
  }
  if (key === '+') {
    creating.value = true
    return
  }
  void openProfile(key)
}
/**
 * Refresh all option indices in one operation. New profiles start as a copy of the default.
 * @param name Application executable.
 * @param remove Delete the override after confirmation.
 * @returns Resolves after the main process supplies display-only slots.
 */
async function openProfile(name: string, remove = false) {
  if (creating.value && !/^[^\\/:*?"<>|]{1,246}\.exe$/i.test(name)) {
    error.value = '请输入程序文件名，例如 chrome.exe'
    return
  }
  if (remove && !confirmReset.value) {
    confirmReset.value = true
    error.value = '再次点击确认移除该应用的专用轮盘'
    return
  }
  ready.value = false
  try {
    const data = await window.ztools.panelWheel(name ? { profile: name, reset: remove } : undefined)
    if (!data) throw new Error()
    profile.value = data.profile || ''
    profiles.value = data.profiles || []
    active.value = data.active || ''
    sub.value = null
    page.value = 0
    pages.value = Array.from({ length: data.slots.length / 8 }, (_, n) =>
      Array.from({ length: 8 }, (_, i) => n * 8 + i)
    )
    error.value =
      profile.value && !profiles.value.includes(profile.value)
        ? '保存后，在此应用中自动使用这套轮盘'
        : ''
    creating.value = confirmReset.value = menu.value = false
    failedIcons.value.clear()
    selected.value = 0
    query.value = ''
    options.value = [...data.slots, ...data.choices]
    choices.value = data.choices.map((item: Pin, i: number) => ({
      id: data.slots.length + i,
      item
    }))
    prefs.value = wheelSettings(data.prefs)
    snapshot = fingerprint()
    ready.value = true
  } catch {
    error.value = '读取失败，请重新打开轮盘设置'
  }
}
const loaded = openProfile('')
/**
 * Receive a tile dragged over the panel header, optionally straight to a slot.
 * @param key Stable panel key.
 * @param slot Final position, if any.
 * @returns Resolves after loading existing choices.
 */
async function fromPanel(key: string, slot?: number) {
  await loaded.catch(() => null)
  const choice = choices.value.find(
    ({ item: p }) => [p.path, p.featureCode || '', p.name].join('-') === key
  )
  if (!choice) {
    error.value = '收藏已变更，请重新打开'
    return
  }
  pending.value = choice.id
  if (slot !== undefined) choose(slot)
}
defineExpose({ fromPanel })
/**
 * Activate a slot or finish a panel import.
 * @param i Direction index.
 * @returns Nothing.
 */
function choose(i: number) {
  selected.value = i
  menu.value = false
  settings.value = false
  if (pending.value !== null) assign(pending.value)
}
/**
 * Open the actions for an occupied slot.
 * @param i Direction index.
 * @returns Nothing.
 */
function context(i: number) {
  pending.value = null
  choose(i)
  menu.value = !!slots.value[i]
}
/**
 * Change only the staged favorite.
 * @param id Main process option index.
 * @returns Nothing.
 */
function assign(id: number) {
  indexes.value[selected.value] = id
  pending.value = null
  menu.value = false
}
/**
 * Clear the selected position.
 * @returns Nothing.
 */
function clear() {
  assign(-1)
}
/**
 * Open the shared shortcut form without writing panel pins.
 * @param existing Whether to modify the selected item.
 * @returns Nothing.
 */
function edit(existing: boolean) {
  menu.value = false
  if (!ready.value) return
  editor.value?.open(
    '',
    undefined,
    existing ? (slots.value[selected.value] ?? undefined) : undefined,
    existing ? undefined : 'app'
  )
}
/**
 * Ask the main process to validate a staged item without persisting it.
 * @param draft Shared shortcut editor fields.
 * @returns Validation result for the form.
 */
async function stageShortcut(draft: object) {
  const i = selected.value
  const result = await window.ztools.panelWheel({ draft, index: indexes.value[i] })
  if (result?.success) {
    options.value[result.index] = result.item
    indexes.value[i] = result.index
    pending.value = null
  }
  return result ?? { success: false, error: '请重新打开编辑器' }
}
let drag:
  | { id: number; x: number; y: number; slot?: number; source?: number; active: boolean }
  | undefined
const ghost = ref<{ x: number; y: number; icon: string; name: string } | null>(null)
let block = false
/**
 * Record a pointer without consuming clicks or slider gestures.
 * @param e Pointer press.
 * @returns Nothing.
 */
function press(e: PointerEvent) {
  block = false
  if (e.button !== 0 || !e.isPrimary) return
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-source],[data-wheel-slot]')
  if (!el) {
    if (!(e.target as HTMLElement).closest('.actions')) menu.value = false
    return
  }
  const slot = el.dataset.wheelSlot,
    source = el.dataset.source
  if (slot !== undefined && !slots.value[+slot]) return
  // Capture on the original button to preserve regular clicks and fast drags past its bounds.
  el.setPointerCapture(e.pointerId)
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    active: false,
    slot: slot === undefined ? undefined : +slot,
    source: source === undefined ? undefined : +source
  }
}
/**
 * Identify a drop position even if pointer capture owns the event.
 * @param e Moving pointer.
 * @returns Nothing.
 */
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  if (!drag.active && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return
  if (!drag.active) {
    drag.active = true
    block = true
    menu.value = false
  }
  const item = drag.slot === undefined ? options.value[drag.source!] : slots.value[drag.slot]
  ghost.value = {
    x: e.clientX,
    y: e.clientY,
    icon: item?.panelIcon || item?.icon || '',
    name: title(item)
  }
  const dial = (e.currentTarget as HTMLElement).querySelector('.dial.preview')
  if (!dial) return
  const bounds = dial.getBoundingClientRect()
  const x = e.clientX - bounds.left - bounds.width / 2
  const y = e.clientY - bounds.top - bounds.height / 2
  const radius = Math.hypot(x, y) / (bounds.width / 2)
  // Match the full painted sector, including the space around a small icon.
  const hit = document
    .elementFromPoint(e.clientX, e.clientY)
    ?.closest<HTMLElement>('[data-wheel-slot]')
  hover.value =
    hit && dial.contains(hit)
      ? Number(hit.dataset.wheelSlot)
      : radius >= 0.415 && radius <= 1
        ? (Math.round((Math.atan2(x, -y) * 4) / Math.PI) + 8) % 8
        : null
}
/**
 * Reset a gesture with no database write.
 * @returns Nothing.
 */
function reset() {
  drag = undefined
  ghost.value = null
  hover.value = null
}
/**
 * Commit a swap or copy only over a valid destination.
 * @param e Released pointer.
 * @returns Nothing.
 */
function release(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  if (drag.active || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) >= 5) {
    move(e)
    const to = hover.value,
      from = drag.slot
    if (to !== null) {
      if (from !== undefined) {
        const old = indexes.value[to]
        indexes.value[to] = indexes.value[from]
        indexes.value[from] = old
      } else if (drag.source !== undefined) indexes.value[to] = drag.source
      selected.value = to
      menu.value = false
      pending.value = null
    }
  }
  reset()
}
/**
 * Do not activate the target of a completed drag.
 * @param e Browser click.
 * @returns Nothing.
 */
function guard(e: MouseEvent) {
  if (block && e.detail) {
    e.stopPropagation()
    e.preventDefault()
    block = false
  }
}
/**
 * Dismiss one layer at a time.
 * @returns Nothing.
 */
function escape() {
  if (drag) reset()
  else if (menu.value) menu.value = false
  else emit('close')
}
/**
 * Persist layout and timing on explicit save only.
 * @returns Completion of the database update.
 */
async function save() {
  if (!(await finishSub())) return
  ready.value = false
  try {
    if (
      await window.ztools.panelWheel({ selection: pages.value.flat(), prefs: { ...prefs.value } })
    ) {
      emit('close')
      return
    }
  } catch {
    /* Preserve the draft on failure. */
  }
  ready.value = true
  error.value = '保存失败，请重试'
}
</script>
<style scoped>
.wheel-editor {
  /* Windows Mica and Acrylic intentionally make the host background transparent.
     The editor, popup and sticky tabs need their own solid surface. */
  --wheel-surface: #f7f8fa;
  --wheel-control: #ffffff;
  --wheel-accent: #165ab7;
  --wheel-muted: #596371;
  --wheel-border: #dce1e8;
  color-scheme: light;
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  background: var(--wheel-surface);
  color: #202632;
  overflow: hidden;
  border-radius: 9px;
  font-size: 13px;
  user-select: none;
  -webkit-app-region: no-drag;
}
@media (prefers-color-scheme: dark) {
  .wheel-editor {
    --wheel-surface: #282b31;
    --wheel-control: #363a43;
    --wheel-accent: #9bc4ff;
    --wheel-muted: #bcc4d1;
    --wheel-border: #444953;
    color: #edf1f7;
    color-scheme: dark;
  }
}
header,
nav,
.tools,
.choices button {
  display: flex;
  align-items: center;
  gap: 6px;
}
header {
  -webkit-app-region: drag;
  cursor: move;
  padding: 8px 12px;
  border-bottom: 1px solid var(--wheel-border);
}
header select,
header input {
  -webkit-app-region: no-drag;
  max-width: 35%;
  min-width: 0;
  border: 1px solid var(--wheel-border);
  background: var(--wheel-surface);
  color: inherit;
  border-radius: 6px;
  padding: 4px;
}
header button,
.workspace,
.wheel-ghost {
  -webkit-app-region: no-drag;
}
.wheel-ghost {
  position: fixed;
  z-index: 20;
  pointer-events: none;
  width: 36px;
  height: 36px;
  transform: translate(-50%, -50%);
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: var(--wheel-control);
  box-shadow: 0 4px 15px #0004;
}
.wheel-ghost img {
  width: 30px;
  height: 30px;
  object-fit: contain;
}
.wheel-editor:has(.wheel-ghost) {
  cursor: grabbing;
}
.stage :deep(.spoke) {
  cursor: grab;
}
b {
  flex: 1;
  font-size: 15px;
}
button,
.filter {
  border-radius: 7px;
  padding: 6px 9px;
  background: var(--wheel-control);
  color: inherit;
  border: 1px solid transparent;
  cursor: pointer;
  font: inherit;
}
button:hover,
.filter:focus {
  border-color: #4884de80;
}
.save,
button.save:hover {
  background: #286bd4;
  color: white;
}
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 46% 54%;
  overflow: auto;
}
.pager {
  display: flex;
  gap: 4px;
  align-items: center;
  font-size: 12px;
}
.pager button {
  padding: 2px 6px;
}
.stage {
  display: grid;
  grid-template-rows: 32px 1fr;
  place-items: center;
  position: relative;
  min-height: 164px;
  container-type: size;
}
.preview-wrap {
  position: relative;
  width: min(98cqw, calc(98cqh - 32px));
  aspect-ratio: 1;
}
.actions {
  position: absolute;
  z-index: 3;
  display: grid;
  padding: 5px;
  gap: 3px;
  border: 1px solid var(--wheel-border);
  border-radius: 10px;
  background: var(--wheel-surface);
  box-shadow: 0 5px 25px #0003;
}
.actions button:last-child {
  color: #dc5454;
}
aside {
  min-width: 0;
  padding: 8px 10px;
  overflow: auto;
  border-left: 1px solid var(--wheel-border);
}
nav {
  position: sticky;
  top: -8px;
  padding: 4px 0;
  background: var(--wheel-surface);
  z-index: 1;
}
nav button {
  flex: auto;
  padding: 5px 2px;
  font-size: 12px;
}
button[aria-pressed='true'] {
  background: #397de420;
  color: var(--wheel-accent);
  font-weight: 600;
}
.tools {
  flex-wrap: wrap;
  gap: 3px;
}
.tools button {
  font-size: 12px;
  padding: 5px;
}
p,
footer {
  font-size: 12px;
  color: var(--wheel-muted);
  overflow-wrap: anywhere;
}
p {
  margin: 6px 0;
}
footer {
  border-top: 1px solid var(--wheel-border);
  padding: 6px 12px;
}
.feature-guide:not([style*='display: none']) + footer {
  display: none;
}
footer[role='alert'] {
  color: #da5343;
}
.filter {
  border-color: var(--wheel-border);
  cursor: text;
  box-sizing: border-box;
  width: 100%;
  margin: 8px 0 4px;
}
.choices button {
  width: 100%;
  padding: 5px;
  background: none;
  cursor: grab;
  text-align: left;
}
.choices .fallback {
  color: var(--wheel-muted);
}
.choices img,
.choices .fallback {
  flex: none;
  width: 22px;
  height: 22px;
  object-fit: contain;
  pointer-events: none;
}
.choices span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tuning {
  overflow: auto;
  min-height: 0;
  padding-right: 6px;
}
.tuning label {
  display: grid;
  grid-template-columns: 1fr auto;
  margin: 8px 0;
  gap: 4px;
}
output {
  color: var(--wheel-muted);
  font-variant-numeric: tabular-nums;
}
input[type='range'] {
  grid-column: span 2;
  width: 100%;
  accent-color: #397de4;
}
@media (max-width: 370px) {
  .workspace {
    grid-template-columns: 1fr;
    grid-template-rows: 180px auto;
  }
  aside {
    overflow: visible;
  }
  nav {
    position: static;
  }
}
@media (max-height: 250px) {
  footer {
    display: none;
  }
  header {
    padding: 4px 9px;
  }
}
</style>
