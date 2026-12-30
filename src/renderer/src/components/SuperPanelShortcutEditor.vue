<template>
  <dialog
    ref="dialog"
    class="shortcut-editor"
    :aria-labelledby="submitWheel ? 'wheel-shortcut-heading' : 'editor-heading'"
    @keydown.stop
  >
    <form novalidate @submit.prevent="save">
      <strong :id="submitWheel ? 'wheel-shortcut-heading' : 'editor-heading'">{{
        original ? '编辑快捷方式' : '添加快捷方式'
      }}</strong>
      <template v-if="!original">
        <label
          >类型<select v-model="kind" @change="changeKind">
            <option value="website">网页</option>
            <option value="app">应用</option>
            <option v-if="isWindows" value="hotkey">快捷键</option>
            <option value="folder">文件夹</option>
            <option value="file">文件</option>
          </select></label
        >
        <label v-if="kind === 'website'"
          >网址<input
            ref="addressInput"
            v-model="target"
            placeholder="example.com"
            spellcheck="false"
            @input="error = ''"
        /></label>
        <template v-else-if="kind !== 'hotkey'">
          <template v-if="kind === 'app'">
            <label
              >查找应用<input v-model="query" placeholder="应用名称" @input="clearSelection"
            /></label>
            <div v-if="!target" class="choices" aria-label="已收录应用">
              <button
                v-for="item in matches"
                :key="item.path"
                type="button"
                @click="chooseApp(item)"
              >
                {{ item.name
                }}<small v-if="item.applicationDetail">{{ item.applicationDetail }}</small>
              </button>
              <span v-if="!matches.length">{{
                loadingApps ? '正在加载…' : '没有匹配应用，可浏览选择'
              }}</span>
            </div>
          </template>
          <label
            >{{ kind === 'app' ? '启动位置' : '路径'
            }}<input
              v-model="target"
              :placeholder="kind === 'app' ? '选择应用或程序' : '选择或粘贴完整路径'"
              @input="onTargetInput"
          /></label>
          <button type="button" @click="browse(kind)">浏览…</button>
        </template>
      </template>
      <template v-if="kind === 'hotkey'">
        <div v-if="steps.length > 1" class="steps">
          <div
            v-for="(step, i) in steps"
            :key="step.id"
            class="step"
            @dragover.prevent
            @drop.prevent.stop="moveStep(i)"
          >
            <span
              draggable="true"
              title="拖动排序"
              @dragstart.stop="dragIndex = i"
              @dragend="dragIndex = -1"
              >⠿</span
            >
            <button type="button" :aria-pressed="selected === step.id" @click="selected = step.id">
              {{ i + 1 }}. {{ step.chord }}
            </button>
            <template v-if="i < steps.length - 1">
              <input
                v-model.number="step.delay"
                type="number"
                required
                min="0"
                :max="maxPanelDelay"
                :aria-label="'第' + (i + 1) + '步后延迟'"
              />
              毫秒
            </template>
            <span v-else class="last-step"></span>
            <button type="button" :aria-label="'删除第' + (i + 1) + '步'" @click="removeStep(i)">
              ×
            </button>
          </div>
        </div>
        <div class="modifiers" role="group" aria-label="修饰键">
          <button type="button" :aria-pressed="!mods.length" @click="selectSingleKey">单键</button>
          <button
            v-for="mod in panelModifiers"
            :key="mod"
            type="button"
            :aria-pressed="mods.includes(mod)"
            @click="toggleMod(mod)"
          >
            {{ mod }}
          </button>
        </div>
        <!-- Native popups can extend beyond the panel's outside-click boundary. -->
        <div class="primary-picker" @keydown="navigateKeys" @focusout="leaveKeys">
          主键
          <button
            ref="keyTrigger"
            type="button"
            aria-label="主键"
            aria-haspopup="listbox"
            :aria-expanded="keysOpen"
            @click="toggleKeys"
          >
            {{ primary }}<span aria-hidden="true">⌄</span>
          </button>
          <div
            v-if="keysOpen"
            ref="keyList"
            class="primary-list"
            role="listbox"
            aria-label="主键列表"
            @wheel.stop
          >
            <button
              v-for="key in panelKeys"
              :key="key"
              type="button"
              role="option"
              :aria-selected="primary === key"
              tabindex="-1"
              @click="pickKey(key)"
            >
              {{ key }}
            </button>
          </div>
        </div>
        <button v-if="steps.length < maxPanelSteps" type="button" class="add-step" @click="addStep">
          ＋ 添加下一步
        </button>
        <label v-if="steps.length === 1"
          >执行方式<select v-if="windowOnlyKeys.has(combination)" disabled>
            <option>当前窗口快捷键</option></select
          ><select v-else v-model="hotkeyMode">
            <option value="auto">自动（推荐）</option>
            <option value="global">全局快捷键</option>
            <option value="window">当前窗口快捷键</option>
          </select></label
        >
        <small v-if="steps.length === 1">点击图标发送 {{ combination }}</small>
        <small v-if="collision" role="status" style="color: #ce7300">{{ collision }}</small>
        <small v-if="steps.length > 1">连续按键仅发到原窗口，切换窗口后停止。</small>
        <small v-else-if="windowOnlyKeys.has(combination)">焦点回到原窗口后发送。</small>
        <small v-else-if="hotkeyMode === 'global'">直接触发系统或常驻应用，不等待原窗口。</small>
        <small v-else-if="hotkeyMode === 'window'"
          >仅在焦点回到原窗口后发送，适合复制、粘贴。</small
        >
      </template>
      <label>名称（可选）<input v-model="name" maxlength="100" :placeholder="defaultName" /></label>
      <div class="icon-row">
        <img v-if="previewIcon" :src="previewIcon" alt="" />
        <button type="button" :disabled="pickingIcon" @click="browse('icon')">选择图标</button>
        <button v-if="icon" type="button" @click="icon = ''">恢复默认</button>
      </div>
      <span v-if="error" role="alert">{{ error }}</span>
      <div class="actions">
        <button type="button" @click="close">取消</button
        ><button type="submit" :disabled="busy || pickingIcon">保存</button>
      </div>
    </form>
  </dialog>
</template>
<script setup lang="ts">
import { shortcutWarnings, mouseKey } from '../../../shared/mouseControls'
import { computed, nextTick, ref } from 'vue'
import {
  deduplicateApplications,
  type ApplicationIdentity
} from '../../../shared/applicationIdentity'
import { annotateApplicationChoices } from '../../../shared/applicationPresentation'
import { parsePanelWebsite, makePanelWebsite } from '../../../shared/superPanelWebsite'

import {
  type HotkeyMode,
  panelModifiers,
  windowOnlyKeys,
  panelKeys,
  keyboardIcon,
  parsePanelKeys,
  panelKeyPath,
  maxPanelSteps,
  maxPanelDelay,
  parsePanelHotkey
} from '../../../shared/panelHotkey'

const props = defineProps<{
  panelPage?: number
  submitWheel?: (draft: object) => Promise<{ success: boolean; error?: string }>
}>()
const bindings = ref<Record<string, unknown>>({})
const collision = computed(() =>
  shortcutWarnings({
    ...bindings.value,
    'super-panel-pinned': [{ name: '当前快捷键', type: 'panel-hotkey', path: combination.value }]
  }).find((line) => line.includes('当前快捷键'))
)
/** Read only local shortcut assignments when opening this editor.
 * @returns Completion of the advisory check.
 */
async function checkBindings(): Promise<void> {
  const keys = ['settings-general', 'global-shortcuts', 'app-shortcuts', mouseKey]
  bindings.value = Object.fromEntries(
    await Promise.all(keys.map(async (key) => [key, await window.ztools.dbGet(key)]))
  )
}
const isWindows = window.ztools.getPlatform() === 'win32'
let nextId = 0
const steps = ref([{ id: 0, chord: 'Win+Ctrl+O', delay: 150 }])
const selected = ref(0)
const dragIndex = ref(-1)
const current = computed(
  () => steps.value.find((step) => step.id === selected.value) ?? steps.value[0]
)
const combination = computed(() => current.value.chord)
const pathForKeys = computed(() => panelKeyPath(steps.value))
const primary = computed({
  get: () => combination.value.split('+').pop()!,
  set: (key: string) => {
    current.value.chord = [...mods.value, key].join('+')
  }
})
const mods = computed({
  get: () => combination.value.split('+').slice(0, -1),
  set: (values: string[]) => {
    current.value.chord = [...panelModifiers.filter((m) => values.includes(m)), primary.value].join(
      '+'
    )
  }
})
/**
 * Edit the appended key immediately, with Enter as the default follow-up.
 * @returns No value.
 */
function addStep(): void {
  if (steps.value.length >= maxPanelSteps) return
  steps.value.push({ id: ++nextId, chord: 'Enter', delay: 150 })
  selected.value = nextId
  keysOpen.value = false
  error.value = ''
}
/**
 * Keep at least one editable step.
 * @param i Position to delete.
 * @returns No value.
 */
function removeStep(i: number): void {
  if (steps.value.length <= 1) return
  const [removed] = steps.value.splice(i, 1)
  if (selected.value === removed.id)
    selected.value = steps.value[Math.min(i, steps.value.length - 1)].id
  error.value = ''
}
/**
 * Move the chord and its trailing delay together, keeping the active editor.
 * @param i Drop position.
 * @returns No value.
 */
function moveStep(i: number): void {
  const from = dragIndex.value
  dragIndex.value = -1
  if (from < 0 || from >= steps.value.length || from === i) return
  const [moving] = steps.value.splice(from, 1)
  steps.value.splice(i, 0, moving)
}
const keysOpen = ref(false)
const keyTrigger = ref<HTMLButtonElement>()
const keyList = ref<HTMLDivElement>()

/**
 * Keep the scrollable choices inside the dialog even on short panels.
 * @returns Completion after Vue renders the choices.
 */
async function toggleKeys(): Promise<void> {
  keysOpen.value = !keysOpen.value
  await nextTick()
  const list = keyList.value
  if (!list) return
  list.scrollIntoView({ block: 'nearest' })
  list.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
}

/**
 * Commit only the clicked key, leaving the editor open for saving.
 * @param key Key from the validated list.
 * @returns No value.
 */
function pickKey(key: string): void {
  primary.value = key
  error.value = ''
  keysOpen.value = false
  keyTrigger.value?.focus()
}

/**
 * Ignore temporary focus loss while interacting with the scrollbar.
 * @param event Focus transition within the form.
 * @returns No value.
 */
function leaveKeys(event: FocusEvent): void {
  if (
    event.relatedTarget instanceof Node &&
    !(event.currentTarget as HTMLElement).contains(event.relatedTarget)
  )
    keysOpen.value = false
}

/**
 * Support keyboard browsing without submitting the shortcut or closing the panel.
 * @param event Picker key press.
 * @returns No value.
 */
function navigateKeys(event: KeyboardEvent): void {
  if (!keysOpen.value) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      void toggleKeys()
    }
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    keysOpen.value = false
    keyTrigger.value?.focus()
    return
  }
  const options = Array.from(keyList.value?.querySelectorAll('button') ?? [])
  const index = options.indexOf(event.target as HTMLButtonElement)
  const next: Record<string, number> = {
    ArrowUp: index - 1,
    ArrowDown: index + 1,
    Home: 0,
    End: options.length - 1
  }
  if (typeof next[event.key] !== 'number') return
  event.preventDefault()
  options[next[event.key]]?.focus()
}
const hotkeyMode = ref<HotkeyMode>('auto')

/**
 * Clear the chord and start with Tab when the current key requires modifiers.
 * @returns No value.
 */
function selectSingleKey(): void {
  mods.value = []
  if (!parsePanelHotkey(primary.value)) primary.value = 'Tab'
  error.value = ''
}
/**
 * Select modifiers without registering or firing a real shortcut.
 * @param mod Modifier button label.
 * @returns No value.
 */
function toggleMod(mod: string): void {
  mods.value = mods.value.includes(mod) ? mods.value.filter((v) => v !== mod) : [...mods.value, mod]
  error.value = ''
}
type Kind = 'hotkey' | 'website' | 'file' | 'folder' | 'app'
type AppChoice = ApplicationIdentity & { icon?: string }
interface Editable {
  type?: string
  name: string
  path: string
  featureCode?: string
  icon?: string
  panelIcon?: string
  hotkeyMode?: HotkeyMode
  panelName?: string
}
const dialog = ref<HTMLDialogElement | null>(null)
const addressInput = ref<HTMLInputElement | null>(null)
const kind = ref<Kind>('website')
const original = ref<Editable | null>(null)
const folderId = ref<string>()
const target = ref(''),
  name = ref(''),
  icon = ref(''),
  query = ref(''),
  error = ref('')
const pickingIcon = ref(false)
const busy = ref(false),
  loadingApps = ref(false)
const apps = ref<AppChoice[]>([]),
  appChoice = ref<AppChoice | null>(null)
const matches = computed(() =>
  apps.value
    .filter((a) =>
      [a.name, ...(a.aliases ?? [])].some((n) =>
        n.toLowerCase().includes(query.value.trim().toLowerCase())
      )
    )
    .slice(0, 40)
)
const url = computed(() => (kind.value === 'website' ? parsePanelWebsite(target.value) : null))
const defaultName = computed(
  () =>
    (kind.value === 'hotkey' ? parsePanelKeys(pathForKeys.value)?.name || combination.value : '') ||
    original.value?.name ||
    appChoice.value?.name ||
    url.value?.hostname ||
    target.value.split(/[\\/]/).filter(Boolean).pop() ||
    '使用默认名称'
)
const previewIcon = computed(
  () =>
    icon.value ||
    (kind.value === 'hotkey' ? keyboardIcon : '') ||
    original.value?.icon ||
    appChoice.value?.icon ||
    (url.value ? makePanelWebsite(url.value).icon : '')
)
let generation = 0
/**
 * Present the editor for the current destination or selected existing command.
 * @param selection Preselected web address, when applicable.
 * @param destination Persisted folder identity.
 * @param entry Original command for display-only changes.
 * @param initialKind Optional starting tab for a new wheel shortcut.
 * @returns No value.
 */
function open(selection: string, destination?: string, entry?: Editable, initialKind?: Kind): void {
  generation++
  keysOpen.value = false
  original.value = entry ?? null
  folderId.value = destination
  if (isWindows) void checkBindings().catch(() => {})
  kind.value = entry?.type === 'panel-hotkey' ? 'hotkey' : (initialKind ?? 'website')
  const plan = parsePanelKeys(kind.value === 'hotkey' ? entry?.path : undefined)
  steps.value = (plan?.steps ?? [{ chord: 'Win+Ctrl+O', delay: 150 }]).map((step, i, all) => ({
    id: ++nextId,
    chord: step.chord,
    delay: i === all.length - 1 ? 150 : step.delay
  }))
  selected.value = steps.value[0].id
  dragIndex.value = -1
  hotkeyMode.value = entry?.hotkeyMode ?? 'auto'
  target.value = selection && parsePanelWebsite(selection) ? selection.trim() : ''
  name.value = entry?.panelName ?? (kind.value === 'hotkey' ? '' : (entry?.name ?? ''))
  icon.value = entry?.panelIcon ?? ''
  appChoice.value = null
  query.value = ''
  error.value = ''
  busy.value = false
  pickingIcon.value = false
  dialog.value?.showModal()
  if (kind.value === 'app') void changeKind()
  void nextTick(() => addressInput.value?.focus())
}
/**
 * Close the editor and invalidate pending picker or save callbacks.
 * @returns No value.
 */
function close(): void {
  generation++
  keysOpen.value = false
  dialog.value?.close()
}
/**
 * Drop the catalog reference when the user types a different launch target.
 * @returns No value.
 */
function onTargetInput(): void {
  appChoice.value = null
  error.value = ''
}
/**
 * Reset the target when replacing an application search.
 * @returns No value.
 */
function clearSelection(): void {
  target.value = ''
  appChoice.value = null
  error.value = ''
}
/**
 * Reset target-specific fields and populate the app list using the main search identity rules.
 * @returns Completion of any required catalog read.
 */
async function changeKind(): Promise<void> {
  keysOpen.value = false
  clearSelection()
  query.value = ''
  if (kind.value !== 'app') return
  const session = generation
  loadingApps.value = true
  try {
    const entries = await window.ztools.getApps()
    if (session === generation)
      apps.value = annotateApplicationChoices(deduplicateApplications(entries))
  } catch {
    if (session === generation) error.value = '无法加载应用列表，可浏览选择程序'
  } finally {
    loadingApps.value = false
  }
}
/**
 * Preserve the indexed launch path, including Store app identifiers.
 * @param item Selected catalog application.
 * @returns No value.
 */
function chooseApp(item: AppChoice): void {
  appChoice.value = item
  target.value = item.path
  query.value = item.name
  error.value = ''
}
/**
 * Decode the actual image file (including PNG- and bitmap-backed ICOs) before replacing a shortcut.
 * @param source Selected local image encoded by the picker.
 * @returns A self-contained PNG limited to 96 logical pixels per side.
 * @throws If the source is invalid or has no visible pixels.
 */
async function decodeShortcutIcon(source: string): Promise<string> {
  const image = new Image()
  image.src = source
  try {
    await image.decode()
  } catch {
    throw new Error('无法读取这张图片，请选择有效的 PNG、JPG 或 ICO')
  }
  const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法生成图标预览')
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  // Keep the previous choice when a damaged or entirely transparent image would erase it.
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  if (!rgba.some((v, i) => i % 4 === 3 && v > 0)) throw new Error('这张图片完全透明，请换一张')
  return canvas.toDataURL('image/png')
}
/**
 * Apply a native picker result only to the editor that requested it.
 * @param choice Asset being selected.
 * @returns Completion of the selection.
 */
async function browse(choice: 'file' | 'folder' | 'app' | 'icon'): Promise<void> {
  if (pickingIcon.value) return
  const session = generation
  if (choice === 'icon') pickingIcon.value = true
  try {
    const result = await window.ztools.pickSuperPanelAsset(choice)
    if (session !== generation || !dialog.value?.open) return
    if (result.error) error.value = result.error
    if (!result.value) return
    error.value = ''
    if (choice === 'icon') {
      const png = await decodeShortcutIcon(result.value)
      if (session === generation && dialog.value?.open) icon.value = png
    } else {
      target.value = result.value
      appChoice.value = null
      query.value = ''
    }
  } catch (cause) {
    if (session === generation)
      error.value = cause instanceof Error ? cause.message : '无法打开选择窗口'
  } finally {
    if (session === generation && choice === 'icon') pickingIcon.value = false
  }
}
/**
 * Send identity and presentation separately so editing cannot change what a plugin launches.
 * @returns Completion of the database update.
 */
async function save(): Promise<void> {
  if (busy.value || pickingIcon.value) return
  if (kind.value === 'hotkey') {
    for (const [i, step] of steps.value.entries()) {
      if (!parsePanelHotkey(step.chord)) {
        selected.value = step.id
        error.value = '第' + (i + 1) + '步请选择有效单键或组合键'
        return
      }
      if (
        i < steps.value.length - 1 &&
        (!Number.isInteger(step.delay) || step.delay < 0 || step.delay > maxPanelDelay)
      ) {
        error.value = '延迟请输入 0 到 5000 的整数毫秒'
        return
      }
    }
  }
  if (!original.value && kind.value === 'website' && !url.value) {
    error.value = '请输入有效的网页地址'
    addressInput.value?.focus()
    return
  }
  const session = generation
  busy.value = true
  try {
    const prev = original.value
    const submit = props.submitWheel ?? window.ztools.pinToSuperPanel
    const result = await submit({
      panelEditor: true,
      panelPage: props.panelPage,
      kind: kind.value,
      hotkeyMode:
        kind.value === 'hotkey'
          ? steps.value.length > 1 || windowOnlyKeys.has(combination.value)
            ? 'window'
            : hotkeyMode.value
          : undefined,
      path: kind.value === 'hotkey' ? pathForKeys.value : target.value,
      name: name.value,
      icon: icon.value,
      folderId: folderId.value,
      appName: appChoice.value?.name,
      appIcon: appChoice.value?.icon,
      original: prev
        ? { type: prev.type, name: prev.name, path: prev.path, featureCode: prev.featureCode }
        : undefined
    })
    if (session !== generation) return
    if (result.success) close()
    else error.value = result.error || '保存失败，请重试'
  } catch {
    if (session === generation) error.value = '保存失败，请重试'
  } finally {
    if (session === generation) busy.value = false
  }
}
/**
 * Tell the parent panel when normal text and button focus must be preserved.
 * @returns Whether the editor is modal.
 */
function isOpen(): boolean {
  return Boolean(dialog.value?.open)
}
defineExpose({ open, close, isOpen })
</script>
<style scoped>
.shortcut-editor {
  box-sizing: border-box;
  width: min(340px, calc(100% - 16px));
  max-height: calc(100% - 12px);
  overflow: auto;
  color: var(--text-color);
  background: #fafafa;
  border: 1px solid var(--divider-color);
  border-radius: 12px;
  padding: 12px;
}
@media (prefers-color-scheme: dark) {
  .shortcut-editor {
    background: #303133;
    color-scheme: dark;
  }
}
dialog::backdrop {
  background: rgb(0 0 0 / 20%);
}
form,
label {
  display: grid;
  gap: 4px;
  font-size: 12px;
}
form {
  gap: 9px;
}
strong {
  font-size: 14px;
}
input,
button,
select {
  box-sizing: border-box;
  background: transparent;
  color: inherit;
  border-radius: 5px;
  border: 1px solid var(--divider-color);
  font: inherit;
  padding: 4px 7px;
  min-width: 0;
}
input,
select {
  width: 100%;
  user-select: text;
}
button {
  cursor: pointer;
}
button:hover {
  background: var(--hover-bg);
}
.steps {
  display: grid;
  gap: 4px;
}
.step {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) 64px auto 26px;
  align-items: center;
  gap: 4px;
}
.step [draggable] {
  cursor: grab;
  user-select: none;
  font-size: 16px;
}
.step button[aria-pressed] {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}
.step button[aria-pressed='true'] {
  color: white;
  background: var(--primary-color);
}
.last-step {
  grid-column: 3/5;
}
.add-step {
  justify-self: start;
  border: none;
  color: var(--primary-color);
}
.primary-picker {
  display: grid;
  gap: 4px;
}
.primary-picker button {
  text-align: left;
  width: 100%;
}
.primary-picker span {
  float: right;
}
.primary-list {
  max-height: min(132px, 36vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--divider-color);
  border-radius: 5px;
}
.primary-list button {
  display: block;
  border: none;
  outline-offset: -2px;
}
.primary-list button[aria-selected='true'] {
  color: white;
  background: var(--primary-color);
}
.modifiers {
  display: flex;
  gap: 6px;
}
.modifiers button {
  flex: 1;
}
.modifiers button[aria-pressed='true'] {
  background: var(--primary-color);
  color: white;
}
.actions,
.icon-row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.actions {
  justify-content: flex-end;
}
.icon-row img {
  width: 26px;
  height: 26px;
  object-fit: contain;
}
.actions [type='submit'] {
  background: var(--primary-color);
  color: white;
}
.choices {
  display: grid;
  max-height: 86px;
  overflow: auto;
}
.choices button {
  text-align: left;
  border: 0;
}
.choices small {
  display: block;
  color: var(--text-secondary);
}
</style>
