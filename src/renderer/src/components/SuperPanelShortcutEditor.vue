<template>
  <dialog ref="dialog" class="shortcut-editor" aria-labelledby="editor-heading" @keydown.stop>
    <form @submit.prevent="save" novalidate>
      <strong id="editor-heading">{{ original ? '编辑快捷方式' : '添加快捷方式' }}</strong>
      <template v-if="!original">
        <label
          >类型<select v-model="kind" @change="changeKind">
            <option value="website">网页</option>
            <option value="app">应用</option>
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
        <template v-else>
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
      <label>名称（可选）<input v-model="name" maxlength="100" :placeholder="defaultName" /></label>
      <div class="icon-row">
        <img v-if="previewIcon" :src="previewIcon" alt="" />
        <button type="button" @click="browse('icon')">选择图标</button>
        <button v-if="icon" type="button" @click="icon = ''">恢复默认</button>
      </div>
      <span v-if="error" role="alert">{{ error }}</span>
      <div class="actions">
        <button type="button" @click="close">取消</button
        ><button type="submit" :disabled="busy">保存</button>
      </div>
    </form>
  </dialog>
</template>
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import {
  deduplicateApplications,
  type ApplicationIdentity
} from '../../../shared/applicationIdentity'
import { annotateApplicationChoices } from '../../../shared/applicationPresentation'
import { parsePanelWebsite, makePanelWebsite } from '../../../shared/superPanelWebsite'

type Kind = 'website' | 'file' | 'folder' | 'app'
type AppChoice = ApplicationIdentity & { icon?: string }
interface Editable {
  type?: string
  name: string
  path: string
  featureCode?: string
  icon?: string
  panelIcon?: string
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
    original.value?.name ||
    appChoice.value?.name ||
    url.value?.hostname ||
    target.value.split(/[\\/]/).filter(Boolean).pop() ||
    '使用默认名称'
)
const previewIcon = computed(
  () =>
    icon.value ||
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
 * @returns No value.
 */
function open(selection: string, destination?: string, entry?: Editable): void {
  generation++
  original.value = entry ?? null
  folderId.value = destination
  kind.value = 'website'
  target.value = selection && parsePanelWebsite(selection) ? selection.trim() : ''
  name.value = entry?.panelName ?? entry?.name ?? ''
  icon.value = entry?.panelIcon ?? ''
  appChoice.value = null
  query.value = ''
  error.value = ''
  busy.value = false
  dialog.value?.showModal()
  void nextTick(() => addressInput.value?.focus())
}
/**
 * Close the editor and invalidate pending picker or save callbacks.
 * @returns No value.
 */
function close(): void {
  generation++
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
 * Apply a native picker result only to the editor that requested it.
 * @param choice Asset being selected.
 * @returns Completion of the selection.
 */
async function browse(choice: 'file' | 'folder' | 'app' | 'icon'): Promise<void> {
  const session = generation
  try {
    const result = await window.ztools.pickSuperPanelAsset(choice)
    if (session !== generation || !dialog.value?.open) return
    if (result.error) error.value = result.error
    if (!result.value) return
    error.value = ''
    if (choice === 'icon') icon.value = result.value
    else {
      target.value = result.value
      appChoice.value = null
      query.value = ''
    }
  } catch {
    if (session === generation) error.value = '无法打开选择窗口'
  }
}
/**
 * Send identity and presentation separately so editing cannot change what a plugin launches.
 * @returns Completion of the database update.
 */
async function save(): Promise<void> {
  if (busy.value) return
  if (!original.value && kind.value === 'website' && !url.value) {
    error.value = '请输入有效的网页地址'
    addressInput.value?.focus()
    return
  }
  const session = generation
  busy.value = true
  try {
    const prev = original.value
    const result = await window.ztools.pinToSuperPanel({
      panelEditor: true,
      kind: kind.value,
      path: target.value,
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
