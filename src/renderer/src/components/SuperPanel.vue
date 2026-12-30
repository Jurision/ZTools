<template>
  <div
    class="super-panel"
    :class="{ 'wheel-open': editingWheel && !isDragging }"
    @click="windowFocusForNavigation"
    @wheel="pageWheel"
    @pointerdown="beginSwipe"
    @pointerup="finishSwipe"
    @keydown="handleKeydown"
  >
    <FeatureGuide
      v-show="!editingWheel && !showFolderPopup"
      :key="guideOpening + mode"
      :topic="mode === 'pinned' ? 'panel' : 'selection'"
    />
    <PanelWheelEditor ref="wheelEditor" v-if="editingWheel" @close="editingWheel = false" />
    <!-- 宫格模式：无剪贴板数据，显示固定指令 -->
    <template v-if="mode === 'pinned'">
      <!-- 头部：头像 + 超级面板标题 -->
      <div class="search-header pinned-header">
        <img
          :src="avatar"
          class="header-avatar clickable"
          draggable="false"
          title="显示主搜索窗口"
          @click="showMainWindow"
        />
        <button
          v-if="layoutApp"
          class="layout-toggle"
          :aria-pressed="specialized"
          :title="
            specialized
              ? '切回默认面板，保留专属布局'
              : '为 ' + layoutApp + ' 启用专属面板，首次复制默认布局'
          "
          @click="toggleProfile"
        >
          {{ specialized ? layoutApp.replace(/\.exe$/i, '') + ' · 专属' : '超级面板 ▾' }}
        </button>
        <span v-else class="header-text">超级面板</span>
        <div class="header-spacer" />
        <div class="header-actions">
          <button
            v-if="wheelAvailable"
            type="button"
            class="copy-selection"
            title="在原窗口按 Ctrl+C 取词并尝试还原剪贴板，剪贴板历史可能保留记录"
            :disabled="takingSelection"
            @keydown.enter.stop
            @click="takeSelection"
          >
            {{ takingSelection ? '取词中…' : '复制取词' }}
          </button>
          <button
            v-if="wheelAvailable"
            type="button"
            class="header-menu-btn wheel-config"
            title="快捷轮盘"
            aria-label="快捷轮盘"
            @keydown.enter.stop
            @click="editingWheel = true"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="3.5" />
              <path
                d="M12 3v5.5M12 15.5V21M3 12h5.5M15.5 12H21M5.6 5.6l3.9 3.9M14.5 14.5l3.9 3.9M5.6 18.4l3.9-3.9M14.5 9.5l3.9-3.9"
              />
            </svg>
          </button>
          <button
            type="button"
            class="header-menu-btn add-website-btn"
            title="添加快捷方式"
            aria-label="添加快捷方式"
            @keydown.enter.stop
            @click="openShortcutForm()"
          >
            ＋
          </button>
          <div
            class="header-menu-btn compact-btn"
            :class="{ 'btn-disabled': !currentWindowInfo }"
            :title="currentWindowInfo ? `屏蔽 ${currentWindowInfo.app} 弹出面板` : '屏蔽面板弹出'"
            @click="addBlockedApp"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.3" fill="none" />
              <line
                x1="3.4 "
                y1="12.6"
                x2="12.6"
                y2="3.4"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
              />
            </svg>
          </div>
          <div
            class="header-menu-btn compact-btn"
            :class="{ 'window-match-blink': windowMatchBlink }"
            title="窗口匹配"
            @click="openWindowMatch"
            @animationend="windowMatchBlink = false"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect
                x="1"
                y="2"
                width="14"
                height="11"
                rx="1.5"
                stroke="currentColor"
                stroke-width="1.3"
                fill="none"
              />
              <rect x="1" y="2" width="14" height="3" rx="1.5" fill="currentColor" opacity="0.3" />
              <circle cx="3" cy="3.5" r="0.7" fill="currentColor" />
              <circle cx="5" cy="3.5" r="0.7" fill="currentColor" />
            </svg>
          </div>
        </div>
      </div>

      <SuperPanelDragGrid
        v-if="visiblePinned.length > 0"
        ref="dragGrid"
        class="pinned-grid"
        @dragging="isDragging = $event"
        @drop-item="dropPinnedItem"
        @move-page="movePage"
        @wheel-open="editingWheel = true"
        @wheel-drop="importWheel"
        @leave-folder="closeFolderPopup"
      >
        <div
          v-for="(cmd, index) in visiblePinned"
          :key="getItemKey(cmd)"
          class="grid-item"
          :data-folder="isFolder(cmd) ? '' : undefined"
          :data-item-key="getItemKey(cmd)"
          :class="{
            selected: index === selectedIndex
          }"
          style="cursor: move"
          @click="isFolder(cmd) ? openFolderPopup(cmd) : launch(cmd)"
          @mouseenter="!isDragging && (selectedIndex = index)"
          @contextmenu.prevent="handleContextMenu(cmd)"
        >
          <!-- 文件夹图标：2x2 宫格 -->
          <template v-if="isFolder(cmd)">
            <div class="folder-icon">
              <template v-for="(child, i) in folderPreview(cmd)" :key="i">
                <img
                  v-if="
                    child && (child.panelIcon || child.icon) && !iconErrors.has(getItemKey(child))
                  "
                  :src="child.panelIcon || child.icon"
                  class="folder-thumb"
                  draggable="false"
                  @error="iconErrors.add(getItemKey(child))"
                />
                <div v-else-if="child" class="folder-thumb-placeholder">
                  {{ (child.panelName || child.name).charAt(0).toUpperCase() }}
                </div>
                <div v-else class="folder-thumb-empty" />
              </template>
            </div>
            <span class="grid-name">{{ cmd.name }}</span>
          </template>
          <!-- 普通指令图标 -->
          <template v-else>
            <img
              v-if="(cmd.panelIcon || cmd.icon) && !iconErrors.has(getItemKey(cmd))"
              :src="cmd.panelIcon || cmd.icon"
              class="grid-icon"
              draggable="false"
              @error="iconErrors.add(getItemKey(cmd))"
            />
            <div v-else class="grid-icon-placeholder">
              {{ (cmd.panelName || cmd.name).charAt(0).toUpperCase() }}
            </div>
            <span class="grid-name">{{ cmd.panelName || cmd.name }}</span>
          </template>
        </div>
      </SuperPanelDragGrid>
      <nav class="page-tabs" aria-label="面板分页">
        <button
          v-for="n in pageCount"
          :key="n"
          :data-panel-page="n - 1"
          :aria-label="'第 ' + n + ' 页'"
          :title="'第 ' + n + ' 页 · 可拖入快捷方式'"
          :aria-current="page === n - 1"
          @click="goPage(n - 1)"
        >
          <i />
        </button>
        <button
          v-if="pageCount < 8"
          :data-panel-page="pageCount"
          aria-label="新增面板页"
          title="添加一页，拖入图标或添加快捷方式即可保留"
          @click="goPage(pageCount)"
        >
          ＋
        </button>
      </nav>
      <!-- 空状态 -->
      <div v-if="visiblePinned.length === 0" class="empty-state">
        <span class="empty-text">暂无固定项目</span>
      </div>
    </template>

    <!-- 列表模式：有搜索结果 -->
    <template v-else-if="mode === 'search'">
      <!-- 头部：剪贴板内容描述 -->
      <div class="search-header">
        <div class="header-menu-btn" title="返回固定列表" @click="showPinned">
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
            <circle cx="3.5" cy="3.5" r="1.5" fill="currentColor" />
            <circle cx="9" cy="3.5" r="1.5" fill="currentColor" />
            <circle cx="14.5" cy="3.5" r="1.5" fill="currentColor" />
            <circle cx="3.5" cy="9" r="1.5" fill="currentColor" />
            <circle cx="9" cy="9" r="1.5" fill="currentColor" />
            <circle cx="14.5" cy="9" r="1.5" fill="currentColor" />
            <circle cx="3.5" cy="14.5" r="1.5" fill="currentColor" />
            <circle cx="9" cy="14.5" r="1.5" fill="currentColor" />
            <circle cx="14.5" cy="14.5" r="1.5" fill="currentColor" />
          </svg>
        </div>
        <span class="header-text">{{ clipboardDescription }}</span>
        <div class="header-spacer" />
        <button
          v-if="scope"
          class="edit-selection"
          type="button"
          :aria-pressed="editingSelection"
          :aria-label="editingSelection ? '完成编辑' : '编辑选区操作'"
          :title="editingSelection ? '完成编辑' : '编辑选区操作'"
          @keydown.enter.stop
          @click="editingSelection = !editingSelection"
        >
          <span v-if="editingSelection">完成</span>
          <svg
            v-else
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
          >
            <path d="M3 17l1-4L14 3a2.1 2.1 0 013 3L7 16zM12 5l3 3" />
          </svg>
        </button>
        <div class="header-actions">
          <button
            type="button"
            class="header-menu-btn add-website-btn"
            title="添加快捷方式"
            aria-label="添加快捷方式"
            @keydown.enter.stop
            @click="openShortcutForm()"
          >
            ＋
          </button>
          <div
            class="header-menu-btn compact-btn"
            :class="{ 'btn-disabled': !currentWindowInfo }"
            :title="currentWindowInfo ? `屏蔽 ${currentWindowInfo.app} 弹出面板` : '屏蔽面板弹出'"
            @click="addBlockedApp"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.3" fill="none" />
              <line
                x1="3.4"
                y1="12.6"
                x2="12.6"
                y2="3.4"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
              />
            </svg>
          </div>
          <div
            class="header-menu-btn compact-btn"
            :class="{ 'window-match-blink': windowMatchBlink }"
            title="窗口匹配"
            @click="openWindowMatch"
            @animationend="windowMatchBlink = false"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect
                x="1"
                y="2"
                width="14"
                height="11"
                rx="1.5"
                stroke="currentColor"
                stroke-width="1.3"
                fill="none"
              />
              <rect x="1" y="2" width="14" height="3" rx="1.5" fill="currentColor" opacity="0.3" />
              <circle cx="3" cy="3.5" r="0.7" fill="currentColor" />
              <circle cx="5" cy="3.5" r="0.7" fill="currentColor" />
            </svg>
          </div>
        </div>
      </div>

      <div v-if="editingSelection" class="search-list selection-editor">
        <div class="edit-caption">
          <button type="button" @click="selectionEditor?.open('')">＋ 添加操作</button>
          <button type="button" @click="saveLayout(parseLayout(null))">恢复默认</button>
        </div>
        <form v-if="scope === 'text'" class="custom-ai" @submit.prevent="changeAction()">
          <input
            v-model.trim="actionName"
            maxlength="12"
            placeholder="指令名"
            list="ai-names"
            @input="
              actionPrompt =
                userAi.find((x) => x.label === ($event.target as HTMLInputElement).value)?.prompt ||
                ''
            "
          />
          <datalist id="ai-names">
            <option v-for="a in userAi" :key="a.label" :value="a.label" />
          </datalist>
          <input v-model="actionPrompt" maxlength="1200" placeholder="提示词，自动附上选中文字" />
          <button
            :disabled="
              !actionName ||
              !actionPrompt.trim() ||
              builtIns.includes(actionName) ||
              (userAi.length >= 12 && !userAi.some((a) => a.label === actionName))
            "
          >
            保存指令
          </button>
          <button
            v-if="userAi.some((a) => a.label === actionName)"
            type="button"
            @click="changeAction(true)"
          >
            删除
          </button>
        </form>
        <span v-if="prefsError" role="status">设置仅本次生效</span>
        <template v-for="(rows, section) in [aiRows, actions]" :key="section">
          <div
            v-for="row in rows"
            :key="row.id"
            class="list-item"
            draggable="true"
            @dragstart="movingId = row.id"
            @dragend="movingId = ''"
            @dragover.prevent
            @drop.prevent.stop="
              dropAction(
                rows.map((r) => r.id),
                row.id
              )
            "
          >
            <span class="handle" aria-hidden="true">⠿</span>
            <button
              v-if="customActions.some((a) => actionId(a) === row.id)"
              type="button"
              class="edit-selection"
              aria-label="移除"
              @click.prevent.stop="removeSelectionAction(row.id)"
            >
              移除
            </button>
            <label class="action-label"
              ><span class="list-name">{{ section === 0 ? 'AI · ' : '' }}{{ row.label }}</span>
              <input
                type="checkbox"
                :checked="!layout.hidden.includes(row.id)"
                @change="toggleAction(row.id)"
              />
            </label>
          </div>
        </template>
        <div v-if="!actions.length && !aiRows.length" class="empty-state">暂无适用操作</div>
      </div>
      <template v-else>
        <div v-if="aiActions.length" class="selection-ai">
          <span>AI</span>
          <button
            v-for="action in aiActions"
            :key="action"
            :title="'将选中文字发送至 AI 助手' + action"
            @click="sendSelection(action)"
          >
            {{ action }}
          </button>
        </div>
        <!-- 翻译结果 -->
        <div v-if="translationText" class="translation-bar">
          <span class="translation-label">译</span>
          <span class="translation-text">{{ translationText }}</span>
        </div>

        <!-- 搜索结果列表 -->
        <div class="search-list">
          <div
            v-for="(result, index) in searchResults"
            :key="`${result.name}|${result.path}-${result.featureCode || ''}`"
            class="list-item"
            :class="{ selected: index === selectedIndex }"
            @click="launch(result)"
            @mouseenter="selectedIndex = index"
          >
            <img
              v-if="result.icon && !iconErrors.has(getItemKey(result))"
              :src="result.icon"
              class="list-icon"
              draggable="false"
              @error="iconErrors.add(getItemKey(result))"
            />
            <div v-else class="list-icon-placeholder">
              {{ result.name.charAt(0).toUpperCase() }}
            </div>
            <div class="list-info">
              <span class="list-name">{{ result.name }}</span>
              <span v-if="result.pluginExplain" class="list-desc">{{ result.pluginExplain }}</span>
            </div>
          </div>
          <!-- 空状态 -->
          <div
            v-if="!searchResults.length && currentClipboardContent?.type === 'text'"
            class="selection-preview"
          >
            {{ currentClipboardContent.text?.slice(0, 240)
            }}{{ (currentClipboardContent.text?.length ?? 0) > 240 ? '…' : '' }}
          </div>
          <div v-else-if="searchResults.length === 0" class="empty-state">
            <span class="empty-text">{{
              actions.length ? '可在编辑中恢复操作' : '无匹配结果'
            }}</span>
          </div>
        </div>
      </template>
    </template>

    <!-- 加载中 -->
    <div v-else class="loading-state">
      <span class="loading-text">加载中...</span>
    </div>

    <!-- 文件夹弹窗 - 覆盖式 -->
    <Transition name="slide-up">
      <div v-if="showFolderPopup && currentFolder" class="folder-popup-overlay">
        <div class="folder-popup-backdrop" @click="closeFolderPopup" />
        <div class="folder-popup-panel">
          <div class="folder-popup-header">
            <span
              v-if="!isRenamingFolder"
              class="folder-popup-title clickable"
              @click="startRenameFolder"
            >
              {{ currentFolder.name }}
            </span>
            <input
              v-else
              ref="folderNameInputRef"
              v-model="folderNameInput"
              class="folder-rename-input"
              maxlength="20"
              @blur="confirmRenameFolder"
              @keydown.enter="confirmRenameFolder"
              @keydown.escape.stop="cancelRenameFolder"
            />
            <button
              type="button"
              class="header-menu-btn add-website-btn"
              title="添加快捷方式"
              aria-label="添加快捷方式"
              @keydown.enter.stop
              @click="openShortcutForm()"
            >
              ＋
            </button>
            <div class="header-menu-btn" title="关闭" @click="closeFolderPopup">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path
                  d="M3 3l8 8M11 3l-8 8"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
              </svg>
            </div>
          </div>
          <div
            class="folder-popup-grid"
            @pointerdown="dragGrid?.press($event, currentFolder.id)"
            @click.capture="dragGrid?.guardClick($event)"
          >
            <div
              v-for="(cmd, index) in currentFolder.items.filter(isVisible)"
              :class="{ selected: index === folderSelection }"
              @mouseenter="!isDragging && (folderSelection = index)"
              :key="getItemKey(cmd)"
              :data-item-key="getItemKey(cmd)"
              class="grid-item"
              style="cursor: move"
              @click="launchFromFolder(cmd)"
              @contextmenu.prevent="
                handleFolderItemContextMenu(cmd, currentFolder.items.indexOf(cmd))
              "
            >
              <img
                v-if="(cmd.panelIcon || cmd.icon) && !iconErrors.has(getItemKey(cmd))"
                :src="cmd.panelIcon || cmd.icon"
                class="grid-icon"
                draggable="false"
                @error="iconErrors.add(getItemKey(cmd))"
              />
              <div v-else class="grid-icon-placeholder">
                {{ (cmd.panelName || cmd.name).charAt(0).toUpperCase() }}
              </div>
              <span class="grid-name">{{ cmd.panelName || cmd.name }}</span>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <SuperPanelShortcutEditor
      v-if="editingSelection"
      ref="selectionEditor"
      :submit-wheel="addSelectionAction"
    />
    <SuperPanelShortcutEditor :panel-page="page" ref="shortcutEditor" />
    <div v-if="websiteLaunchError" class="website-launch-error" role="alert">
      {{ websiteLaunchError }}
    </div>

    <!-- 窗口匹配底部滑出面板 -->
    <Transition name="slide-up">
      <div v-if="showWindowMatch" class="window-match-overlay">
        <div class="window-match-backdrop" @click="closeWindowMatch" />
        <div class="window-match-panel">
          <div class="window-match-header">
            <span class="window-match-title">窗口匹配</span>
            <div class="header-menu-btn" title="关闭" @click="closeWindowMatch">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path
                  d="M3 3l8 8M11 3l-8 8"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
              </svg>
            </div>
          </div>
          <div class="window-match-list">
            <div v-if="fileLocationJumpTargets.length > 0" class="window-match-section">
              <div class="window-match-section-title">快捷跳转</div>
              <div
                v-for="(item, index) in fileLocationJumpTargets"
                :key="getFileLocationJumpKey(item, index)"
                class="list-item file-location-jump-item"
                :class="{ selected: index === windowMatchSelectedIndex }"
                @click="jumpToFileLocationTarget(item)"
                @mouseenter="windowMatchSelectedIndex = index"
              >
                <div class="file-location-jump-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                    <path
                      d="M2.75 5.25A1.75 1.75 0 0 1 4.5 3.5h2.2c.4 0 .78.16 1.06.44l.8.8c.28.28.66.44 1.06.44h3.88a1.75 1.75 0 0 1 1.75 1.75v.82"
                      stroke="currentColor"
                      stroke-width="1.3"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                    <path
                      d="M2.75 7.75h12.5l-.9 5.15a1.75 1.75 0 0 1-1.72 1.45H4.37a1.75 1.75 0 0 1-1.72-1.45l-.9-5.15Z"
                      stroke="currentColor"
                      stroke-width="1.3"
                      stroke-linejoin="round"
                    />
                    <path
                      d="M9.15 10.15h4.1m0 0-1.5-1.5m1.5 1.5-1.5 1.5"
                      stroke="currentColor"
                      stroke-width="1.3"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </div>
                <div class="list-info">
                  <span class="list-name">{{ formatFileLocationJumpPath(item) }}</span>
                  <span v-if="item.title" class="list-desc">{{ item.title }}</span>
                </div>
              </div>
            </div>
            <div v-if="windowMatchResults.length > 0" class="window-match-section">
              <div v-if="fileLocationJumpTargets.length > 0" class="window-match-section-title">
                窗口命令
              </div>
              <div
                v-for="(item, index) in windowMatchResults"
                :key="`wm-${item.path}-${item.featureCode || ''}`"
                class="list-item"
                :class="{
                  selected: fileLocationJumpTargets.length + index === windowMatchSelectedIndex
                }"
                @click="launchWindowMatch(item)"
                @mouseenter="windowMatchSelectedIndex = fileLocationJumpTargets.length + index"
              >
                <img
                  v-if="item.icon && !iconErrors.has(getItemKey(item))"
                  :src="item.icon"
                  class="list-icon"
                  draggable="false"
                  @error="iconErrors.add(getItemKey(item))"
                />
                <div v-else class="list-icon-placeholder">
                  {{ item.name.charAt(0).toUpperCase() }}
                </div>
                <div class="list-info">
                  <span class="list-name">{{ item.name }}</span>
                  <span v-if="item.pluginExplain" class="list-desc">{{ item.pluginExplain }}</span>
                </div>
              </div>
            </div>
            <div
              v-if="
                windowMatchResults.length === 0 &&
                fileLocationJumpTargets.length === 0 &&
                !fileLocationJumpLoading
              "
              class="empty-state window-match-empty"
            >
              <span class="empty-text">无匹配结果</span>
            </div>
          </div>
        </div>
      </div>
    </Transition>
    <div v-if="removedGroups.length && !editingWheel" class="panel-undo" role="status">
      已移除 {{ removedGroups.length }} 个文件夹 <button @click.stop="undoGroups">撤回</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import FeatureGuide from './FeatureGuide.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  actionId,
  matchingActions,
  moveAction,
  parseLayout,
  ranked,
  selectionScope,
  type Layout
} from '../../../shared/selectionLayout'
import PanelWheelEditor from './PanelWheelEditor.vue'
import SuperPanelShortcutEditor from './SuperPanelShortcutEditor.vue'
import {
  assignPanelPage,
  panelPage,
  normalizePanelFolders,
  undoPanelGroups
} from '../../../shared/superPanelFolders'
import SuperPanelDragGrid from './SuperPanelDragGrid.vue'
import defaultAvatar from '../assets/image/default.png'

interface CommandItem {
  panelName?: string
  panelIcon?: string
  name: string
  path: string
  icon?: string
  type?: string
  subType?: string
  featureCode?: string
  pluginName?: string
  pluginExplain?: string
  cmdType?: string
  param?: any
}

interface FolderItem {
  isFolder: true
  id: string
  name: string
  items: CommandItem[]
}

type GridItem = CommandItem | FolderItem

function isFolder(item: GridItem): item is FolderItem {
  return 'isFolder' in item && (item as FolderItem).isFolder === true
}

function generateFolderId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

/** 兼容旧数据：给没有 id 的文件夹补上 */
function ensureFolderIds(items: GridItem[]): void {
  for (const item of items) {
    if (isFolder(item) && !item.id) {
      item.id = generateFolderId()
    }
  }
}

interface ClipboardContent {
  type: 'text' | 'image' | 'file'
  text?: string
  image?: string
  files?: Array<{ path: string; name: string; isDirectory: boolean }>
}

interface CurrentWindowInfo {
  platform?: 'win32' | 'darwin'
  kind?: 'windows-explorer' | 'windows-file-dialog' | 'mac-finder' | 'mac-file-dialog'
  preciseTarget?: boolean
  app?: string
  title?: string
  className?: string
  hwnd?: number
  windowId?: number
  finderId?: number
  bundleId?: string
  pid?: number
  path?: string
  url?: string
  axRole?: string
  axSubrole?: string
}

interface FileLocationJumpTarget extends CurrentWindowInfo {}

type FileLocationAddressBarTarget = Pick<
  CurrentWindowInfo,
  | 'platform'
  | 'kind'
  | 'preciseTarget'
  | 'hwnd'
  | 'windowId'
  | 'finderId'
  | 'bundleId'
  | 'pid'
  | 'axRole'
  | 'axSubrole'
>

const mode = ref<'pinned' | 'search' | 'loading'>('loading')
const guideOpening = ref(0)
/**
 * Opt in to keyboard navigation on a click in the unused grid area.
 * @param event Panel click, excluding shortcut tiles and controls.
 * @returns No value.
 */
function windowFocusForNavigation(event: MouseEvent): void {
  if (
    !(event.target instanceof Element) ||
    !event.target.matches('.super-panel,.pinned-grid,.search-list,.folder-popup-grid')
  )
    return
  window.ztools.superPanelFocusEditor()
  document.querySelector<HTMLElement>('.super-panel')?.focus({ preventScroll: true })
}
const editingWheel = ref(false)
const wheelEditor = ref<InstanceType<typeof PanelWheelEditor>>()
/**
 * Copy a panel shortcut into the wheel without moving the original pin.
 * @param key Stable shortcut key.
 * @param slot Optional direct drop position.
 * @returns Resolves once the preview has loaded.
 */
async function importWheel(key: string, slot?: number) {
  await nextTick()
  await wheelEditor.value?.fromPanel(key, slot)
}
const wheelAvailable = window.ztools.getPlatform() === 'win32'
const pinnedCommands = ref<GridItem[]>([])
const disabledPaths = ref(new Set<string>())
const page = ref(0)
const layoutApp = ref('')
const specialized = ref(false)
const pageCount = computed(() =>
  pinnedCommands.value.reduce((count, item) => Math.max(count, panelPage(item) + 1), page.value + 1)
)
const visiblePinned = computed(() =>
  pinnedCommands.value.filter((item) => panelPage(item) === page.value && isVisible(item))
)
/**
 * Toggle the current app without losing its independent layout.
 * @returns Completion of the profile request.
 */
async function toggleProfile() {
  if (!(await window.ztools.panelProfile(layoutApp.value, !specialized.value).catch(() => false)))
    websiteLaunchError.value = '切换失败，请重新打开面板'
}
/**
 * Transfer selected text only on a deliberate AI action.
 * @param action User-selected instruction.
 * @returns No value.
 */
function sendSelection(action: string) {
  const text = currentClipboardContent.value?.text
  const custom = userAi.value.find((a) => a.label === action)
  if (text) window.ztools.panelSelectionAi(custom ? 'custom:' + custom.prompt : action, text)
}
/**
 * Select a page, keeping empty trailing pages temporary until a pin is added.
 * @param index Target page.
 * @returns No value.
 */
function goPage(index: number) {
  if (index < 0 || index > 7 || isDragging.value) return
  closeFolderPopup()
  page.value = index
  selectedIndex.value = 0
  nextTick(scrollToTop)
}
/**
 * Drop one command, a member or a whole group onto a page indicator.
 * @param key Source identity.
 * @param index Destination.
 * @param originId Optional source group.
 * @returns No value.
 */
function movePage(key: string, index: number, originId?: string) {
  if (index < 0 || index > 7 || index === page.value) return
  const root = pinnedCommands.value
  const folder = root.find((i) => isFolder(i) && i.id === originId)
  const source = originId ? (folder && isFolder(folder) ? folder.items : []) : root
  const pos = source.findIndex((i) => getItemKey(i) === key)
  if (pos < 0) return
  const [item] = source.splice(pos, 1)
  root.push(assignPanelPage(item, index))
  goPage(index)
  void savePinnedCommands()
}
let swipeX: number | undefined
/**
 * Start sideways paging in empty grid space, leaving tile drags alone.
 * @param e Pointer down.
 * @returns No value.
 */
function beginSwipe(e: PointerEvent) {
  swipeX =
    mode.value === 'pinned' &&
    !editingWheel.value &&
    !showFolderPopup.value &&
    !showWindowMatch.value &&
    e.button === 0 &&
    (e.target as Element).matches('.pinned-grid,.page-tabs,.empty-state,.empty-text')
      ? e.clientX
      : undefined
}
/**
 * Ignore small movements and buttons.
 * @param e Pointer up.
 * @returns No value.
 */
function finishSwipe(e: PointerEvent) {
  const dx = (swipeX ?? e.clientX) - e.clientX
  swipeX = undefined
  if (Math.abs(dx) > 40) goPage(Math.min(pageCount.value - 1, page.value + Math.sign(dx)))
}
/**
 * Preserve ordinary vertical scrolling.
 * @param e Horizontal wheel or Shift plus vertical wheel.
 * @returns No value.
 */
function pageWheel(e: WheelEvent) {
  if (
    mode.value !== 'pinned' ||
    editingWheel.value ||
    showFolderPopup.value ||
    showWindowMatch.value ||
    pageCount.value === 1
  )
    return
  const delta = e.shiftKey ? e.deltaY : e.deltaX
  if (Math.abs(delta) < 15) return
  e.preventDefault()
  goPage(Math.min(pageCount.value - 1, page.value + Math.sign(delta)))
}

/**
 * Exclude disabled shortcuts only from rendering and keyboard navigation.
 * @param item Stored shortcut or folder.
 * @returns Whether the entry should be shown.
 */
function isVisible(item: GridItem): boolean {
  return isFolder(item) || item.type !== 'plugin' || !disabledPaths.value.has(item.path)
}

/**
 * Supply four visible thumbnail slots without changing the stored membership.
 * @param folder Group whose icon is being rendered.
 * @returns Four slots in display order.
 */
function folderPreview(folder: FolderItem): (CommandItem | undefined)[] {
  const items = folder.items.filter(isVisible)
  return Array.from({ length: 4 }, (_, index) => items[index])
}

const rawResults = ref<CommandItem[]>([])
const editingSelection = ref(false)
const selectionEditor = ref<InstanceType<typeof SuperPanelShortcutEditor> | null>(null)
const customActions = ref<CommandItem[]>([])
let selectionRequest = 0
/**
 * Persist only shortcuts explicitly authored for this selection kind.
 * @param operation Mutation or reload.
 * @param draft Shortcut fields without clipboard content.
 * @returns Editor acknowledgement.
 */
async function selectionRequestFor(operation: string, draft: object = {}) {
  const generation = ++selectionRequest
  const selectionScope = scope.value
  if (!selectionScope) return { success: false, error: '没有选区' }
  const result = (await window.ztools.pinToSuperPanel({ ...draft, selectionScope, operation })) as {
    success: boolean
    error?: string
    items?: CommandItem[]
  }
  if (generation === selectionRequest && selectionScope === scope.value && result.success) {
    customActions.value = (result.items || []).map((a) => ({
      ...a,
      name: a.panelName || a.name,
      icon: a.panelIcon || a.icon
    }))
  }
  return result
}
/**
 * Submit a new shortcut through the existing native validator.
 * @param draft User input.
 * @returns Save result.
 */
function addSelectionAction(draft: object) {
  return selectionRequestFor('add', draft)
}
/**
 * Remove only the selected custom item.
 * @param id Stable item identifier.
 * @returns Resolves after the list reloads.
 */
async function removeSelectionAction(id: string) {
  const item = customActions.value.find((a) => actionId(a) === id)
  if (item) await selectionRequestFor('remove', { path: item.path, type: item.type })
}

const movingId = ref('')
const scope = computed(() => selectionScope(currentClipboardContent.value))
const layoutKey = computed(() => 'selection-layout-v1:' + scope.value)
const layout = ref(parseLayout(null))
const prefsError = ref(false)
const actions = computed(() =>
  ranked(
    matchingActions(
      [
        ...customActions.value,
        ...rawResults.value.filter(
          (x) => !customActions.value.some((a) => actionId(a) === actionId(x))
        )
      ],
      scope.value
    ).map((item) => ({
      id: actionId(item),
      label: item.name,
      item
    })),
    layout.value.order
  )
)
const userAi = ref<{ label: string; prompt: string }[]>([])
try {
  const items = JSON.parse(localStorage.getItem('panel-ai-actions') || '[]')
  if (Array.isArray(items)) userAi.value = items.filter((x) => x?.label && x.prompt).slice(0, 12)
} catch {}
const actionName = ref(''),
  actionPrompt = ref('')
const builtIns = ['翻译', '润色', '总结', '拟回复']
const changeAction = (remove = false) => {
  const label = actionName.value.trim(),
    prompt = actionPrompt.value.trim()
  if (!label || builtIns.includes(label) || (!remove && !prompt)) return
  const next = userAi.value.filter((a) => a.label !== label)
  if (!remove) next.push({ label, prompt })
  if (next.length > 12) return
  try {
    localStorage.setItem('panel-ai-actions', JSON.stringify(next))
    userAi.value = next
    actionName.value = ''
    actionPrompt.value = ''
  } catch {
    prefsError.value = true
  }
}
const aiRows = computed(() =>
  scope.value === 'text'
    ? ranked(
        [...builtIns, ...userAi.value.map((a) => a.label)].map((label) => ({
          id: 'ai:' + label,
          label
        })),
        layout.value.order
      )
    : []
)
const aiActions = computed(() =>
  aiRows.value.filter((row) => !layout.value.hidden.includes(row.id)).map((row) => row.label)
)
const searchResults = computed(() =>
  actions.value.filter((row) => !layout.value.hidden.includes(row.id)).map((row) => row.item)
)

/**
 * Reload preferences only when a fresh result set arrives.
 * @returns No value.
 */
function loadLayout(): void {
  customActions.value = []
  if (scope.value)
    void selectionRequestFor('list').catch(() => {
      prefsError.value = true
    })
  // Discard stale preferences if the browser blocks storage.
  prefsError.value = false
  try {
    layout.value = parseLayout(localStorage.getItem(layoutKey.value))
  } catch {
    layout.value = parseLayout(null)
    prefsError.value = true
  }
}

/**
 * Save action IDs only, never selection data or plugin payloads.
 * @param next Preferences for this selection kind.
 * @returns No value.
 */
function saveLayout(next: Layout): void {
  if (!scope.value) return
  // Keep the active list and key navigation aligned after hiding an item.
  layout.value = next
  selectedIndex.value = 0
  try {
    localStorage.setItem(layoutKey.value, JSON.stringify(next))
    prefsError.value = false
  } catch {
    prefsError.value = true
  }
}

/**
 * Change the visibility of a matched action.
 * @param id Stable command identifier.
 * @returns No value.
 */
function toggleAction(id: string): void {
  const hidden = new Set(layout.value.hidden)
  // Hidden actions remain available in this editor.
  if (hidden.has(id)) hidden.delete(id)
  else hidden.add(id)
  saveLayout({ ...layout.value, hidden: [...hidden] })
}

/**
 * Drag within a section without letting the browser navigate on drop.
 * @param ids Ordered section IDs.
 * @param target Drop target ID.
 * @returns No value.
 */
function dropAction(ids: string[], target: string): void {
  // Ignore external drops and cross-section drags.
  if (ids.includes(movingId.value))
    saveLayout({
      ...layout.value,
      order: moveAction(ids, movingId.value, target, layout.value.order)
    })
  movingId.value = ''
}
const selectedIndex = ref(0)
const iconErrors = ref<Set<string>>(new Set())
const shortcutEditor = ref<InstanceType<typeof SuperPanelShortcutEditor> | null>(null)
const websiteLaunchError = ref('')
const takingSelection = ref(false)

/**
 * Ask the main process to copy once, only in response to this button.
 * @returns Resolution after local actions or a retry message become available.
 */
async function takeSelection(): Promise<void> {
  if (takingSelection.value) return
  takingSelection.value = true
  websiteLaunchError.value = ''
  try {
    // The panel may briefly lose focus while its original owner receives Ctrl+C.
    websiteLaunchError.value = await window.ztools.copyPanelSelection()
  } catch {
    websiteLaunchError.value = '取词失败，请重新选中文字'
  } finally {
    takingSelection.value = false
  }
}
let menuShortcut: CommandItem | null = null
/**
 * Open an editor for the selected command or the current drop destination.
 * @param item Optional command to customize.
 * @returns No value.
 */
function openShortcutForm(item?: CommandItem): void {
  window.ztools.superPanelFocusEditor()
  shortcutEditor.value?.open(
    currentClipboardContent.value?.text ?? '',
    currentFolder.value?.id,
    item
  )
}
// 保存当前的剪贴板内容（由搜索结果携带）
const currentClipboardContent = ref<ClipboardContent | null>(null)
// 翻译结果
const translationText = ref('')
const pendingTranslation = ref<{ text: string; sourceText?: string } | null>(null)
// 头像（默认使用内置头像）
const avatar = ref(defaultAvatar)
const acrylicLightOpacity = ref(78)
const acrylicDarkOpacity = ref(50)
const primaryColor = ref('green')
const customColor = ref('#db2777')
// 窗口匹配相关状态
const showWindowMatch = ref(false)
const windowMatchResults = ref<CommandItem[]>([])
const windowMatchSelectedIndex = ref(0)
const currentWindowInfo = ref<CurrentWindowInfo | null>(null)
const fileLocationJumpTargets = ref<FileLocationJumpTarget[]>([])
const fileLocationJumpLoading = ref(false)
let fileLocationJumpRequestId = 0
// 窗口匹配图标闪动
const windowMatchBlink = ref(false)

// 文件夹弹窗相关状态
const showFolderPopup = ref(false)
const currentFolder = ref<FolderItem | null>(null)
const currentFolderIndex = ref(-1)
const folderSelection = ref(0)
const isRenamingFolder = ref(false)
// Request keyboard focus only for editing, never for a tap on a saved command.
watch(
  [editingWheel, editingSelection, isRenamingFolder],
  (flags) => {
    if (flags.some(Boolean)) window.ztools.superPanelFocusEditor()
  },
  { flush: 'sync' }
)
const folderNameInput = ref('')
const folderNameInputRef = ref<HTMLInputElement | null>(null)

// 拖拽排序相关状态
const isDragging = ref(false)
const dragGrid = ref<InstanceType<typeof SuperPanelDragGrid>>()

// 同步翻译
function syncTranslationForClipboardContent(content: ClipboardContent | null): void {
  if (content?.type !== 'text' || !content.text) {
    translationText.value = ''
    return
  }

  if (pendingTranslation.value?.sourceText === content.text) {
    translationText.value = pendingTranslation.value.text
    return
  }

  translationText.value = ''
}

/**
 * 获取指定主题色在当前明暗模式下对应的颜色值。
 * @param colorName 主题色名称
 * @param isDark 当前是否为暗色模式
 * @returns 可用于 CSS 的十六进制颜色值
 */
function getThemeColor(colorName: string, isDark: boolean): string {
  const colors: Record<string, { light: string; dark: string }> = {
    blue: { light: '#0284c7', dark: '#38bdf8' },
    purple: { light: '#7c3aed', dark: '#a78bfa' },
    green: { light: '#059669', dark: '#34d399' },
    orange: { light: '#ea580c', dark: '#fb923c' },
    red: { light: '#dc2626', dark: '#f87171' },
    pink: { light: '#db2777', dark: '#f472b6' }
  }
  const color = colors[colorName]
  if (color) {
    return isDark ? color.dark : color.light
  }
  // 非法或未知名称统一回退到产品默认的绿色。
  return isDark ? '#34d399' : '#059669'
}

function applyPrimaryColor(): void {
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  let colorValue = ''

  if (primaryColor.value === 'custom') {
    colorValue = customColor.value
  } else {
    colorValue = getThemeColor(primaryColor.value, isDark)
  }

  document.documentElement.style.setProperty('--primary-color', colorValue)
}

function applyAcrylicOverlay(): void {
  const existingStyle = document.getElementById('acrylic-overlay-style')
  if (existingStyle) {
    existingStyle.remove()
  }

  const material = document.documentElement.getAttribute('data-material')

  if (material === 'acrylic') {
    const style = document.createElement('style')
    style.id = 'acrylic-overlay-style'
    style.textContent = `
      body::after {
        content: "";
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: -1;
      }

      /* 明亮模式 */
      @media (prefers-color-scheme: light) {
        body::after {
          background: rgb(255 255 255 / ${acrylicLightOpacity.value}%);
        }
      }

      /* 暗黑模式 */
      @media (prefers-color-scheme: dark) {
        body::after {
          background: rgb(0 0 0 / ${acrylicDarkOpacity.value}%);
        }
      }
    `
    document.head.appendChild(style)
  }
}

// 剪贴板内容描述
const clipboardDescription = computed(() => {
  const content = currentClipboardContent.value
  if (!content) return ''

  if (content.type === 'text' && content.text) {
    return `选中的文本 ${content.text.length} 个`
  } else if (content.type === 'image') {
    return '选中的图片'
  } else if (content.type === 'file' && content.files) {
    return `选中的${scope.value === 'folder' ? '文件夹' : '文件'} ${content.files.length} 个`
  }
  return ''
})

/**
 * Release single members locally before saving and repair popup/selection references.
 * @returns Promise resolved once the main process has received the layout.
 */
async function savePinnedCommands(): Promise<void> {
  try {
    const original = pinnedCommands.value
    const normalized = normalizePanelFolders(original)
    if (normalized !== original) {
      const previous = visiblePinned.value[selectedIndex.value]
      const selected =
        previous && isFolder(previous) && previous.items.length === 1 ? previous.items[0] : previous
      pinnedCommands.value = normalized
      selectedIndex.value = Math.max(0, visiblePinned.value.indexOf(selected))
      if (currentFolder.value) {
        currentFolderIndex.value = normalized.indexOf(currentFolder.value)
        if (currentFolderIndex.value < 0) closeFolderPopup()
      }
    }
    const plainCommands = JSON.parse(JSON.stringify(pinnedCommands.value))
    const saved = await window.ztools.updateSuperPanelPinnedOrder(plainCommands)
    if (saved?.success === false) websiteLaunchError.value = '布局保存失败，请重新打开面板'
  } catch (error) {
    console.error('保存固定列表顺序失败:', error)
  }
}

/**
 * Apply one completed gesture to the current pinned items and persist it once.
 * @param sourceKey Stable identity of the dragged shortcut or group.
 * @param targetKey Stable identity of the tile under the drop.
 * @param action Previewed placement relative to the target.
 * @param originId Folder containing the source, when dragging from a folder.
 * @param inside True when reordering within that source folder.
 * @returns No value.
 */
function dropPinnedItem(
  sourceKey: string,
  targetKey: string,
  action: 'merge' | 'before' | 'after',
  originId?: string,
  inside = false
): void {
  const root = pinnedCommands.value
  const folder = originId
    ? root.find((item): item is FolderItem => isFolder(item) && item.id === originId)
    : undefined
  if (originId && !folder) return
  const sources: GridItem[] = folder?.items ?? root
  const targets: GridItem[] = inside ? sources : root
  const source = sources.find((item) => getItemKey(item) === sourceKey)
  const target = targets.find((item) => getItemKey(item) === targetKey)
  if (!source || !target || source === target || !isVisible(source) || !isVisible(target)) return
  // Validate the complete drop before detaching anything from its original group.
  if (action === 'merge' && (inside || isFolder(source) || target === folder)) return
  if (sources === targets && action !== 'merge') {
    // Preserve the disabled members' slots when a user reorders visible shortcuts.
    const onPage = (entry: GridItem) =>
      isVisible(entry) && (inside || panelPage(entry) === panelPage(target))
    const visible = sources.filter(onPage)
    if (!onPage(source)) return
    visible.splice(visible.indexOf(source), 1)
    visible.splice(visible.indexOf(target) + (action === 'after' ? 1 : 0), 0, source)
    let next = 0
    sources.splice(
      0,
      sources.length,
      ...sources.map((item) => (onPage(item) ? visible[next++] : item))
    )
    if (!inside) selectedIndex.value = visible.indexOf(source)
    void savePinnedCommands()
    return
  }
  sources.splice(sources.indexOf(source), 1)
  const at = targets.indexOf(target)
  let selected: GridItem = source
  if (action === 'merge' && !isFolder(source)) {
    if (isFolder(target)) {
      target.items.push(source)
      selected = target
    } else {
      selected = {
        id: generateFolderId(),
        isFolder: true,
        name: '新文件夹',
        items: [target, source]
      }
      assignPanelPage(selected, panelPage(target))
      targets.splice(at, 1, selected)
    }
  } else {
    if (!inside) assignPanelPage(source, panelPage(target))
    targets.splice(at + (action === 'after' ? 1 : 0), 0, source)
  }
  if (!inside)
    selectedIndex.value = visiblePinned.value.findIndex(
      (item) => getItemKey(item) === getItemKey(selected)
    )
  void savePinnedCommands()
}

// 添加到已有文件夹
function addToFolder(folderIndex: number, draggedIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (!isFolder(folder)) return

  const dragged = pinnedCommands.value[draggedIndex]
  if (isFolder(dragged)) return

  folder.items.push(dragged as CommandItem)
  pinnedCommands.value.splice(draggedIndex, 1)
  savePinnedCommands()
}

/**
 * Move a member next to its folder while retaining the folder itself.
 * @param folderIndex Stored top-level position.
 * @param itemIndex Stored member position, including hidden members.
 * @returns No value.
 */
function moveOutOfFolder(folderIndex: number, itemIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (!isFolder(folder)) return

  const item = folder.items.splice(itemIndex, 1)[0]
  assignPanelPage(item, panelPage(folder))
  pinnedCommands.value.splice(folderIndex + 1, 0, item)

  savePinnedCommands()
}

/**
 * Unpin the selected member without dissolving the remaining group.
 * @param folderIndex Stored top-level position.
 * @param itemIndex Stored member position, including hidden members.
 * @returns No value.
 */
function unpinFromFolder(folderIndex: number, itemIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (!isFolder(folder)) return

  folder.items.splice(itemIndex, 1)

  savePinnedCommands()
}

// 解散文件夹（将内容展开到原位置）
function ungroupFolder(folderIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (!isFolder(folder)) return

  for (const child of folder.items) assignPanelPage(child, panelPage(folder))
  pinnedCommands.value.splice(folderIndex, 1, ...folder.items)
  savePinnedCommands()
}

const removedGroups = ref<{ index: number; folder: FolderItem }[]>([])
let undoTimer: ReturnType<typeof setTimeout> | undefined
/** Release snapshots when the grace period expires.
 * @returns Nothing.
 */
function clearUndo() {
  clearTimeout(undoTimer)
  removedGroups.value = []
}
/** Restore the complete group including disabled plugin entries.
 * @returns Nothing.
 */
function undoGroups() {
  pinnedCommands.value = undoPanelGroups<GridItem>(pinnedCommands.value, removedGroups.value)
  clearUndo()
  void savePinnedCommands()
}
onUnmounted(clearUndo)
// 删除文件夹（连同内容一起删除）
function deleteFolder(folderIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (!isFolder(folder)) return

  removedGroups.value.push({ index: folderIndex, folder })
  clearTimeout(undoTimer)
  undoTimer = setTimeout(clearUndo, 5000)
  pinnedCommands.value.splice(folderIndex, 1)
  savePinnedCommands()
}

/**
 * Offer layout and display actions for the clicked item.
 * @param cmd Pinned item under the pointer.
 * @returns Completion of the native menu request.
 */
async function handleContextMenu(cmd: GridItem): Promise<void> {
  if (isFolder(cmd)) {
    const folderIndex = pinnedCommands.value.indexOf(cmd)
    const menuItems = [
      { id: `rename-folder:${folderIndex}`, label: '重命名文件夹' },
      { id: `ungroup-folder:${folderIndex}`, label: '解散文件夹' },
      { id: `delete-folder:${folderIndex}`, label: '从面板移除整组' }
    ]
    await window.ztools.showContextMenu(menuItems)
  } else {
    menuShortcut = cmd
    const itemIndex = pinnedCommands.value.indexOf(cmd)

    // 查找当前可用的文件夹列表
    const folderOptions = pinnedCommands.value
      .map((item, idx) => (isFolder(item) ? { idx, name: item.name } : null))
      .filter(Boolean) as { idx: number; name: string }[]

    // 构建子菜单添加至文件夹
    const addToFolderMenu = folderOptions.map((f) => ({
      id: `add-to-folder:${itemIndex}:${f.idx}`,
      label: f.name
    }))

    const partners = pinnedCommands.value.flatMap((item, idx) =>
      item !== cmd && !isFolder(item) && isVisible(item)
        ? [{ id: 'new-folder-with:' + itemIndex + ':' + idx, label: item.panelName || item.name }]
        : []
    )

    const menuItems = [
      { id: 'edit-panel-shortcut', label: '编辑快捷方式' },
      {
        id: 'add-folder-group',
        label: '添加到文件夹',
        enabled: addToFolderMenu.length > 0 || partners.length > 0,
        submenu: [
          ...addToFolderMenu,
          { label: '新建文件夹', enabled: partners.length > 0, submenu: partners }
        ]
      },
      {
        id: `unpin:${JSON.stringify({ path: cmd.path, featureCode: cmd.featureCode })}`,
        label: '取消固定'
      }
    ]
    await window.ztools.showContextMenu(menuItems)
  }
}

// ========== 文件夹弹窗 ==========
/**
 * Open a folder and resolve its stored position even when sibling plugins are hidden.
 * @param folder Folder to display.
 * @returns No value.
 */
function openFolderPopup(folder: FolderItem): void {
  currentFolder.value = folder
  folderSelection.value = 0
  currentFolderIndex.value = pinnedCommands.value.indexOf(folder)
  showFolderPopup.value = true
  isRenamingFolder.value = false
}

function closeFolderPopup(): void {
  showFolderPopup.value = false
  currentFolder.value = null
  currentFolderIndex.value = -1
  isRenamingFolder.value = false
}

function launchFromFolder(cmd: CommandItem): void {
  closeFolderPopup()
  launch(cmd)
}

// ========== 文件夹重命名 ==========
function startRenameFolder(): void {
  if (!currentFolder.value) return
  isRenamingFolder.value = true
  folderNameInput.value = currentFolder.value.name
  setTimeout(() => {
    folderNameInputRef.value?.focus()
    folderNameInputRef.value?.select()
  }, 200)
}

function confirmRenameFolder(): void {
  if (!currentFolder.value || !isRenamingFolder.value) return
  const newName = folderNameInput.value.trim()
  if (newName && newName !== currentFolder.value.name) {
    currentFolder.value.name = newName
    savePinnedCommands()
  }
  isRenamingFolder.value = false
}

function cancelRenameFolder(): void {
  isRenamingFolder.value = false
}

/**
 * Provide edit, move and unpin actions within the open group.
 * @param cmd Selected shortcut.
 * @param indexInFolder Position including hidden members.
 * @returns Completion of the native menu request.
 */
async function handleFolderItemContextMenu(cmd: CommandItem, indexInFolder: number): Promise<void> {
  menuShortcut = cmd
  const menuItems = [
    { id: 'edit-panel-shortcut', label: '编辑快捷方式' },
    {
      id: `move-out:${currentFolderIndex.value}:${indexInFolder}`,
      label: '移出文件夹'
    },
    {
      id: `unpin-from-folder:${currentFolderIndex.value}:${indexInFolder}`,
      label: '取消固定'
    }
  ]
  await window.ztools.showContextMenu(menuItems)
}

// 返回固定列表
function showPinned(): void {
  editingSelection.value = false
  window.ztools.superPanelShowPinned()
}

// 点击头像：隐藏超级面板，显示主搜索窗口
function showMainWindow(): void {
  window.ztools.superPanelShowMainWindow()
}

// 添加当前窗口到屏蔽列表
async function addBlockedApp(): Promise<void> {
  if (!currentWindowInfo.value) return
  await window.ztools.superPanelAddBlockedApp()
}

// 打开窗口匹配面板
function openWindowMatch(): void {
  showWindowMatch.value = true
  windowMatchBlink.value = false
  windowMatchSelectedIndex.value = 0
  fileLocationJumpTargets.value = []
  loadFileLocationJumpTargets()
  // 如果已有结果（自动搜索过），直接使用；否则发起搜索
  if (windowMatchResults.value.length === 0 && currentWindowInfo.value) {
    window.ztools.superPanelSearchWindowCommands(
      JSON.parse(JSON.stringify(currentWindowInfo.value))
    )
  }
}

// 关闭窗口匹配面板
function closeWindowMatch(): void {
  showWindowMatch.value = false
  fileLocationJumpRequestId++
}

// 判断当前触发窗口是否为可精确定位的文件位置窗口
async function getCurrentFileLocationWindowKind(): Promise<CurrentWindowInfo['kind'] | null> {
  const info = currentWindowInfo.value
  console.log('object', info)
  if (!info) return null

  const platform = window.ztools.getPlatform()
  if (info.preciseTarget && info.kind) {
    if (
      info.kind === 'windows-explorer' &&
      platform === 'win32' &&
      hasWindowsAddressBarTarget(info)
    ) {
      return info.kind
    }
    if (
      info.kind === 'windows-file-dialog' &&
      platform === 'win32' &&
      hasWindowsAddressBarTarget(info)
    ) {
      return info.kind
    }
    if (info.kind === 'mac-finder' && platform === 'darwin' && hasMacAddressBarTarget(info)) {
      return info.kind
    }
    if (info.kind === 'mac-file-dialog' && platform === 'darwin' && hasMacAddressBarTarget(info)) {
      return info.kind
    }
  }

  if (platform === 'win32' && hasWindowsAddressBarTarget(info)) {
    if (info.className === 'CabinetWClass' || info.className === 'ExploreWClass') {
      return 'windows-explorer'
    }
    if (await isWindowsFileDialogWindow(info)) {
      return 'windows-file-dialog'
    }
  }

  return null
}

// 判断 Windows 当前窗口是否为可跳转的文件对话框
async function isWindowsFileDialogWindow(info: CurrentWindowInfo): Promise<boolean> {
  if (info.className !== '#32770' || !info.hwnd) return false

  try {
    const result = await window.ztools.superPanelIsFileLocationWindow(info.hwnd)
    return result.supported
  } catch (error) {
    console.error('[SuperPanel] 判断 Windows 文件对话框失败:', error)
  }

  return isCommonWindowsFileDialogTitle(info.title)
}

// 判断 Windows 文件对话框的常见标题
function isCommonWindowsFileDialogTitle(title?: string): boolean {
  return /^(打开|开启|选择|另存为|保存|Open|Choose|Select|Save|Save As)$/i.test(title?.trim() || '')
}

// 判断 Windows 当前窗口是否有可传给地址栏设置的窗口句柄
function hasWindowsAddressBarTarget(info: CurrentWindowInfo): boolean {
  return typeof info.hwnd === 'number' && Number.isFinite(info.hwnd) && info.hwnd > 0
}

function hasMacAddressBarTarget(info: CurrentWindowInfo): boolean {
  if (!info.preciseTarget) return false
  if (info.kind === 'mac-finder') {
    return typeof info.finderId === 'number' && Number.isFinite(info.finderId) && info.finderId > 0
  }
  if (info.kind === 'mac-file-dialog') {
    return typeof info.pid === 'number' && Number.isFinite(info.pid) && info.pid > 0
  }
  return false
}

// 标准化文件位置字符串用于比较
function normalizeFileLocation(value?: string): string | null {
  if (!value) return null
  let normalized = value.trim()
  if (!normalized) return null

  normalized = normalized.replace(/^file:\/\/\//i, '')
  normalized = normalized.replace(/^file:\/\//i, '')
  normalized = normalized.replace(/^\/([A-Za-z]:\/)/, '$1')

  try {
    normalized = decodeURIComponent(normalized)
  } catch {
    // 保留原值用于后续比较
  }

  normalized = normalized.replace(/\\/g, '/')
  if (window.ztools.getPlatform() === 'win32') {
    normalized = normalized.toLowerCase()
  }
  return normalized.replace(/\/+$/, '')
}

// 比较两个文件位置字段是否指向同一地址
function isSameFileLocation(a?: string, b?: string): boolean {
  const left = normalizeFileLocation(a)
  const right = normalizeFileLocation(b)
  return Boolean(left && right && left === right)
}

// 生成快捷跳转列表项的稳定 key
function getFileLocationJumpKey(target: FileLocationJumpTarget, index: number): string {
  return [target.path, target.url, target.hwnd, target.title, target.bundleId, target.pid, index]
    .filter((part) => part !== undefined && part !== null && part !== '')
    .join('|')
}

// 判断快捷跳转目标是否为当前窗口
function isCurrentFileLocationTarget(
  target: FileLocationJumpTarget,
  currentWindow: CurrentWindowInfo
): boolean {
  if (currentWindow.hwnd && target.hwnd) {
    return target.hwnd === currentWindow.hwnd
  }
  if (currentWindow.finderId && target.finderId) {
    return target.finderId === currentWindow.finderId
  }
  if (currentWindow.windowId && target.windowId) {
    return target.windowId === currentWindow.windowId
  }
  return (
    isSameFileLocation(target.path, currentWindow.path) ||
    isSameFileLocation(target.url, currentWindow.url) ||
    isSameFileLocation(target.path, currentWindow.url) ||
    isSameFileLocation(target.url, currentWindow.path)
  )
}

// 加载其它文件位置窗口作为快捷跳转目标
async function loadFileLocationJumpTargets(): Promise<void> {
  fileLocationJumpTargets.value = []
  const requestId = ++fileLocationJumpRequestId
  const currentKind = await getCurrentFileLocationWindowKind()
  if (requestId !== fileLocationJumpRequestId) {
    return
  }
  if (!currentKind) {
    console.log(
      '[SuperPanel] 当前窗口不是文件位置窗口，跳过快捷跳转目标加载:',
      currentWindowInfo.value
    )
    return
  }

  const currentWindow = currentWindowInfo.value
  fileLocationJumpLoading.value = true

  try {
    const rawWindows = (await window.ztools.superPanelGetFileLocationWindows()) as Array<
      FileLocationJumpTarget | string
    >
    const windows = (rawWindows || []).map((item) =>
      typeof item === 'string' ? { path: item, url: item } : item
    )
    if (requestId !== fileLocationJumpRequestId) {
      return
    }

    fileLocationJumpTargets.value = (windows || [])
      .filter((item) => item?.path || item?.url)
      .filter((item) => currentWindow && !isCurrentFileLocationTarget(item, currentWindow))
    windowMatchSelectedIndex.value = 0
    console.log('[SuperPanel] 文件位置快捷跳转目标已加载:', {
      currentKind,
      currentWindow,
      total: windows?.length || 0,
      targets: fileLocationJumpTargets.value.length
    })
  } catch (error) {
    console.error('[SuperPanel] 加载文件位置快捷跳转失败:', error)
    fileLocationJumpTargets.value = []
  } finally {
    if (requestId === fileLocationJumpRequestId) {
      fileLocationJumpLoading.value = false
    }
  }
}

// 格式化快捷跳转路径展示文本
function formatFileLocationJumpPath(target: FileLocationJumpTarget): string {
  const rawPath = target.path || target.url || target.title || ''
  if (/^file:\/\/\//i.test(rawPath)) {
    const withoutScheme = rawPath.replace(/^file:\/\/\//i, '')
    return withoutScheme.replace(/^\/([A-Za-z]:\/)/, '$1')
  }
  return rawPath.replace(/^file:\/\//i, '')
}

// 生成可安全传递给 IPC 的文件位置窗口标识
function toFileLocationAddressBarTarget(
  windowInfo: CurrentWindowInfo
): FileLocationAddressBarTarget | null {
  const platform = window.ztools.getPlatform()
  if (platform === 'win32') {
    return hasWindowsAddressBarTarget(windowInfo) ? { hwnd: windowInfo.hwnd } : null
  }
  if (platform === 'darwin' && hasMacAddressBarTarget(windowInfo)) {
    return {
      platform: 'darwin',
      kind: windowInfo.kind,
      preciseTarget: windowInfo.preciseTarget,
      windowId: windowInfo.windowId,
      finderId: windowInfo.finderId,
      bundleId: windowInfo.bundleId,
      pid: windowInfo.pid,
      axRole: windowInfo.axRole,
      axSubrole: windowInfo.axSubrole
    }
  }
  return null
}

// 将当前文件位置窗口跳转到目标路径
async function jumpToFileLocationTarget(target: FileLocationJumpTarget): Promise<void> {
  const currentWindow = currentWindowInfo.value
  const address = target.path || target.url
  if (!currentWindow || !address) return

  try {
    const addressBarTarget = toFileLocationAddressBarTarget(currentWindow)
    if (!addressBarTarget) return

    console.log('[SuperPanel] 准备执行文件位置快捷跳转:', {
      currentWindow: addressBarTarget,
      target,
      address
    })
    const success = await window.ztools.superPanelSetFileLocationAddressBar(
      addressBarTarget,
      address
    )
    console.log('[SuperPanel] 文件位置快捷跳转结果:', success)
    if (success) {
      closeWindowMatch()
      window.close()
    }
  } catch (error) {
    console.error('[SuperPanel] 文件位置快捷跳转失败:', error)
  }
}

// 从窗口匹配面板启动指令
async function launchWindowMatch(cmd: CommandItem): Promise<void> {
  closeWindowMatch()
  await launch(cmd)
}

// 获取窗口匹配面板可操作项总数
function getWindowMatchItemCount(): number {
  return fileLocationJumpTargets.value.length + windowMatchResults.value.length
}

// 启动当前选中的窗口匹配面板项
function launchSelectedWindowMatchItem(): void {
  const jumpTarget = fileLocationJumpTargets.value[windowMatchSelectedIndex.value]
  if (jumpTarget) {
    jumpToFileLocationTarget(jumpTarget)
    return
  }

  const commandIndex = windowMatchSelectedIndex.value - fileLocationJumpTargets.value.length
  const command = windowMatchResults.value[commandIndex]
  if (command) {
    launchWindowMatch(command)
  }
}

function getItemKey(item: GridItem): string {
  if (isFolder(item)) {
    return `folder-${item.id}`
  }
  return `${item.path}-${item.featureCode || ''}-${item.name}`
}

// 获取当前显示的列表
function getCurrentList(): (GridItem | CommandItem)[] {
  return mode.value === 'pinned' ? visiblePinned.value : searchResults.value
}

/**
 * Launch a pinned item. Website shortcuts only need their address.
 * @param cmd Selected panel command.
 * @returns Completion of the launch request.
 */
async function launch(cmd: CommandItem): Promise<void> {
  try {
    // Custom apps and websites launch independently; never pass selection text implicitly.
    if (mode.value === 'search' && customActions.value.some((a) => actionId(a) === actionId(cmd))) {
      const result = await window.ztools.superPanelLaunch({
        type: cmd.type,
        path: cmd.path,
        selectionScope: scope.value
      })
      if (!result.success) websiteLaunchError.value = result.error || '无法打开快捷方式'
      return
    }
    if (['panel-website', 'panel-file', 'panel-folder', 'panel-hotkey'].includes(cmd.type || '')) {
      websiteLaunchError.value = ''
      const result = await window.ztools.superPanelLaunch({ type: cmd.type, path: cmd.path })
      if (!result.success) websiteLaunchError.value = result.error || '无法打开快捷方式'
      return
    }
    if (cmd.pluginName === 'fileshare' && !matchingActions([cmd], scope.value).length) return
    // 将命令和剪贴板内容一起发送给主进程，由主进程转发给主渲染进程处理
    const launchData = JSON.parse(
      JSON.stringify({
        ...cmd,
        clipboardContent: currentClipboardContent.value,
        windowInfo: currentWindowInfo.value
      })
    )
    await window.ztools.superPanelLaunch(launchData)
  } catch (error) {
    console.error('超级面板启动失败:', error)
  }
}

/**
 * Navigate the active search list or rendered grid with its current number of columns.
 * @param event Keyboard input from the super panel.
 * @returns No value.
 */
function handleKeydown(event: KeyboardEvent): void {
  if (selectionEditor.value?.isOpen()) return
  if (editingSelection.value) {
    if (event.key === 'Escape') editingSelection.value = false
    return
  }
  if (editingWheel.value) {
    if (event.key === 'Escape') editingWheel.value = false
    return
  }
  if (showWindowMatch.value) {
    const itemCount = getWindowMatchItemCount()
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        if (itemCount > 0 && windowMatchSelectedIndex.value > 0) {
          windowMatchSelectedIndex.value--
        }
        break
      case 'ArrowDown':
        event.preventDefault()
        if (itemCount > 0 && windowMatchSelectedIndex.value < itemCount - 1) {
          windowMatchSelectedIndex.value++
        }
        break
      case 'Enter':
        event.preventDefault()
        launchSelectedWindowMatchItem()
        break
      case 'Escape':
        event.preventDefault()
        closeWindowMatch()
        break
    }
    scrollToSelected()
    return
  }

  if (isRenamingFolder.value || event.target instanceof HTMLInputElement) return
  const opened = currentFolder.value
  const list = opened ? opened.items.filter(isVisible) : getCurrentList()
  if (!list.length && event.key !== 'Escape') return

  if (mode.value === 'pinned') {
    // Read the rendered tracks so keyboard movement follows native window resizing.
    const grid = document.querySelector(opened ? '.folder-popup-grid' : '.pinned-grid')
    const cols = grid ? getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length : 1
    const selection = opened ? folderSelection : selectedIndex
    selection.value = Math.max(0, Math.min(selection.value, list.length - 1))
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        if (selection.value >= cols) {
          selection.value -= cols
        }
        break
      case 'ArrowDown':
        event.preventDefault()
        if (selection.value + cols < list.length) {
          selection.value += cols
        }
        break
      case 'ArrowLeft':
        event.preventDefault()
        if (selection.value > 0) {
          selection.value--
        }
        break
      case 'ArrowRight':
        event.preventDefault()
        if (selection.value < list.length - 1) {
          selection.value++
        }
        break
      case 'Enter':
        event.preventDefault()
        {
          const item = list[selection.value]
          if (item && isFolder(item)) {
            openFolderPopup(item)
          } else if (item) {
            if (opened) launchFromFolder(item as CommandItem)
            else launch(item as CommandItem)
          }
        }
        break
      case 'Escape':
        event.preventDefault()
        if (showFolderPopup.value) {
          closeFolderPopup()
        } else {
          window.close()
        }
        break
    }
  } else {
    // 列表模式：上下导航
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        if (selectedIndex.value > 0) {
          selectedIndex.value--
        }
        break
      case 'ArrowDown':
        event.preventDefault()
        if (selectedIndex.value < list.length - 1) {
          selectedIndex.value++
        }
        break
      case 'Enter':
        event.preventDefault()
        if (list[selectedIndex.value]) {
          launch(list[selectedIndex.value] as CommandItem)
        }
        break
      case 'Escape':
        event.preventDefault()
        if (showFolderPopup.value) {
          closeFolderPopup()
        } else {
          window.close()
        }
        break
    }
  }

  // 确保选中项可见
  scrollToSelected()
}

/**
 * Keep the selected shortcut visible in its active scroll container.
 * @returns No value.
 */
function scrollToSelected(): void {
  const container =
    document.querySelector('.folder-popup-grid') ||
    document.querySelector('.search-list') ||
    document.querySelector('.pinned-grid')
  if (!container) return

  const selectedEl = container.querySelector('.selected') as HTMLElement
  if (selectedEl) {
    selectedEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
}

// 滚动到顶部
function scrollToTop(): void {
  nextTick(() => {
    const container =
      document.querySelector('.search-list') || document.querySelector('.pinned-grid')
    if (container) {
      container.scrollTop = 0
    }
  })
}

let cleanupContextMenuListener: (() => void) | null = null

onMounted(() => {
  // 监听超级面板数据（从主进程发送）
  window.ztools.onSuperPanelData((data) => {
    guideOpening.value++
    editingSelection.value = false
    movingId.value = ''
    selectionRequest++
    customActions.value = []
    rawResults.value = []
    dragGrid.value?.cancel()
    shortcutEditor.value?.close()
    iconErrors.value.clear()
    websiteLaunchError.value = ''
    closeFolderPopup()
    console.log(
      '[SuperPanel] 收到数据, type:',
      data.type,
      'count:',
      data.commands?.length || data.results?.length || 0
    )
    // 保存窗口信息
    currentWindowInfo.value = data.windowInfo ?? null
    const changed =
      layoutApp.value !== (data.layoutApp ?? '') || specialized.value !== !!data.layoutEnabled
    if (changed) {
      clearUndo()
      page.value = 0
    }
    layoutApp.value = data.layoutApp ?? ''
    specialized.value = !!data.layoutEnabled
    // 收到新数据时关闭窗口匹配面板、重置闪动状态
    showWindowMatch.value = false
    fileLocationJumpRequestId++
    windowMatchBlink.value = false
    windowMatchResults.value = []
    fileLocationJumpTargets.value = []
    fileLocationJumpLoading.value = false

    // 自动发起窗口匹配搜索（用于判断是否需要闪动图标）
    if (data.windowInfo) {
      window.ztools.superPanelSearchWindowCommands(JSON.parse(JSON.stringify(data.windowInfo)))
    }

    editingWheel.value = false
    if (data.type === 'pinned') {
      mode.value = 'pinned'
      disabledPaths.value = new Set(data.disabledPluginPaths ?? [])
      pinnedCommands.value = data.commands || []
      page.value = Math.min(
        page.value,
        pinnedCommands.value.reduce((n, it) => Math.max(n, panelPage(it)), 0)
      )
      ensureFolderIds(pinnedCommands.value)
      const folder =
        data.openFolderId &&
        pinnedCommands.value.find((item) => isFolder(item) && item.id === data.openFolderId)
      if (folder && isFolder(folder)) openFolderPopup(folder)
      selectedIndex.value = 0
      currentClipboardContent.value = null
      syncTranslationForClipboardContent(null)
      scrollToTop()
    } else if (data.type === 'search') {
      mode.value = 'search'
      rawResults.value = data.results || []
      selectedIndex.value = 0
      // 保存搜索结果携带的剪贴板内容
      currentClipboardContent.value = data.clipboardContent || null
      loadLayout()
      syncTranslationForClipboardContent(currentClipboardContent.value)
      scrollToTop()
    }
  })

  // 监听窗口匹配搜索结果
  window.ztools.onSuperPanelWindowCommandsData((data: { results: any[] }) => {
    windowMatchResults.value = data.results || []
    windowMatchSelectedIndex.value = 0
    // 有匹配结果且面板未打开时，触发图标闪动
    if (data.results?.length > 0 && !showWindowMatch.value) {
      windowMatchBlink.value = true
    }
  })

  // 加载设置（头像、亚克力透明度、主题色）
  window.ztools
    .dbGet('settings-general')
    .then((settings) => {
      if (settings?.avatar) {
        avatar.value = settings.avatar
      }
      if (settings) {
        acrylicLightOpacity.value = settings.acrylicLightOpacity ?? 78
        acrylicDarkOpacity.value = settings.acrylicDarkOpacity ?? 50
        if (settings.primaryColor) {
          primaryColor.value = settings.primaryColor
        }
        if (settings.customColor) {
          customColor.value = settings.customColor
        }
        applyPrimaryColor()
      }
    })
    .catch(() => {
      // ignore
    })

  // 初始化时获取当前窗口材质
  if (window.ztools?.getWindowMaterial) {
    window.ztools
      .getWindowMaterial()
      .then((material: string) => {
        document.documentElement.setAttribute('data-material', material)
        applyAcrylicOverlay()
      })
      .catch((err: Error) => {
        console.error('获取窗口材质失败:', err)
      })
  }

  // 监听窗口材质更新
  if (window.ztools?.onUpdateWindowMaterial) {
    window.ztools.onUpdateWindowMaterial((material: 'mica' | 'acrylic' | 'none') => {
      document.documentElement.setAttribute('data-material', material)
      applyAcrylicOverlay()
    })
  }

  // 监听亚克力透明度更新事件
  if (window.ztools?.onUpdateAcrylicOpacity) {
    window.ztools.onUpdateAcrylicOpacity((data: { lightOpacity: number; darkOpacity: number }) => {
      acrylicLightOpacity.value = data.lightOpacity
      acrylicDarkOpacity.value = data.darkOpacity
      applyAcrylicOverlay()
    })
  }

  // 监听主题色更新
  if (window.ztools?.onUpdatePrimaryColor) {
    window.ztools.onUpdatePrimaryColor((data: { primaryColor: string; customColor?: string }) => {
      primaryColor.value = data.primaryColor
      if (data.customColor) {
        customColor.value = data.customColor
      }
      applyPrimaryColor()
    })
  }

  // 监听系统主题变化
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    applyPrimaryColor()
    applyAcrylicOverlay()
  })

  // 监听头像更新事件
  window.ztools.onUpdateAvatar((newAvatar: string) => {
    console.log('[SuperPanel] 收到头像更新:', newAvatar)
    avatar.value = newAvatar || defaultAvatar
  })

  // 监听翻译结果
  window.ztools.onSuperPanelTranslation((data: { text: string; sourceText?: string }) => {
    if (data.text) {
      pendingTranslation.value = data

      if (
        currentClipboardContent.value?.type === 'text' &&
        currentClipboardContent.value.text &&
        data.sourceText === currentClipboardContent.value.text
      ) {
        translationText.value = data.text
      }
    }
  })

  // 监听右键菜单命令
  cleanupContextMenuListener?.()
  cleanupContextMenuListener = window.ztools.onContextMenuCommand(async (command: string) => {
    console.log('[SuperPanel] 收到右键菜单命令:', command)
    if (command === 'edit-panel-shortcut' && menuShortcut) {
      openShortcutForm(menuShortcut)
      return
    }
    if (command.startsWith('unpin:')) {
      const jsonStr = command.replace('unpin:', '')
      try {
        const { path, featureCode } = JSON.parse(jsonStr)
        console.log('[SuperPanel] 准备取消固定:', { path, featureCode })
        await window.ztools.unpinSuperPanelCommand(path, featureCode)
        console.log('[SuperPanel] 取消固定成功')
      } catch (error) {
        console.error('[SuperPanel] 取消固定失败:', error)
      }
    } else if (command.startsWith('rename-folder:')) {
      const folderIndex = parseInt(command.replace('rename-folder:', ''))
      const folder = pinnedCommands.value[folderIndex]
      if (folder && isFolder(folder)) {
        openFolderPopup(folder)
        nextTick(() => startRenameFolder())
      }
    } else if (command.startsWith('ungroup-folder:')) {
      const folderIndex = parseInt(command.replace('ungroup-folder:', ''))
      ungroupFolder(folderIndex)
    } else if (command.startsWith('delete-folder:')) {
      const folderIndex = parseInt(command.replace('delete-folder:', ''))
      deleteFolder(folderIndex)
    } else if (command.startsWith('move-out:')) {
      const parts = command.replace('move-out:', '').split(':')
      const folderIdx = parseInt(parts[0])
      const itemIdx = parseInt(parts[1])
      moveOutOfFolder(folderIdx, itemIdx)
    } else if (command.startsWith('unpin-from-folder:')) {
      const parts = command.replace('unpin-from-folder:', '').split(':')
      const folderIdx = parseInt(parts[0])
      const itemIdx = parseInt(parts[1])
      unpinFromFolder(folderIdx, itemIdx)
    } else if (command.startsWith('add-to-folder:')) {
      const parts = command.replace('add-to-folder:', '').split(':')
      const itemIdx = parseInt(parts[0])
      let folderIdx = parseInt(parts[1])
      // 注意：如果原下标在被拖入目标前面，拖出原元素后目标的下标会减一。但这里我们使用独立的逻辑直接处理：
      if (itemIdx >= 0 && folderIdx >= 0 && itemIdx !== folderIdx) {
        // 由于 addToFolder 会使用 splice 操作数组，先保留引用
        const draggedItem = pinnedCommands.value[itemIdx]
        const targetFolder = pinnedCommands.value[folderIdx]
        if (targetFolder && isFolder(targetFolder) && draggedItem && !isFolder(draggedItem)) {
          // 安全处理 addToFolder 逻辑
          addToFolder(folderIdx, itemIdx)
        }
      }
    } else if (command.startsWith('new-folder-with:')) {
      const [, first, second] = command.split(':')
      const a = pinnedCommands.value[Number(first)]
      const b = pinnedCommands.value[Number(second)]
      if (a && b && a !== b && !isFolder(a) && !isFolder(b) && isVisible(a) && isVisible(b)) {
        dropPinnedItem(getItemKey(b), getItemKey(a), 'merge')
        const group = visiblePinned.value[selectedIndex.value]
        if (group && isFolder(group)) {
          openFolderPopup(group)
          nextTick(() => startRenameFolder())
        }
      }
    }
  })

  // 聚焦以接收键盘事件
  const panel = document.querySelector('.super-panel') as HTMLElement
  if (panel) {
    panel.setAttribute('tabindex', '0')
    panel.focus()
  }

  // 通知主进程窗口已准备好
  window.ztools.superPanelReady()
})

/**
 * Restore keyboard navigation only when focus stays inside the active document.
 * @param event Focus transfer originating from a panel element.
 * @returns No value.
 */
function handleFocusOut(event: FocusEvent): void {
  if (event.relatedTarget) return
  // Wait until Chromium has finished transferring focus to another control or application.
  queueMicrotask(() => {
    if (
      !document.hasFocus() ||
      document.activeElement !== document.body ||
      editingWheel.value ||
      isRenamingFolder.value ||
      shortcutEditor.value?.isOpen()
    )
      return
    document.querySelector<HTMLElement>('.super-panel')?.focus({ preventScroll: true })
  })
}

onMounted(() => {
  document.addEventListener('focusout', handleFocusOut)
})

onUnmounted(() => {
  document.removeEventListener('focusout', handleFocusOut)
  cleanupContextMenuListener?.()
  cleanupContextMenuListener = null
})
</script>

<style scoped>
.panel-undo {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: 12px;
  z-index: 3000;
  padding: 8px 14px;
  border-radius: 10px;
  background: #25272c;
  color: white;
  font-size: 13px;
  white-space: nowrap;
  box-shadow: 0 3px 16px #0002;
}
.panel-undo button {
  border: 0;
  background: transparent;
  color: #a9d2ff;
  cursor: pointer;
  margin-left: 10px;
}
.super-panel {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-color);
  border-radius: 10px;
  overflow: hidden;
  outline: none;
  user-select: none;
}

/* Preserve panel scroll and drag capture, but do not leave underlying buttons or drag regions active. */
.copy-selection,
.layout-toggle,
.selection-ai button,
.page-tabs button {
  -webkit-app-region: no-drag;
  color: var(--text-secondary);
  border: 0;
  background: none;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
  border-radius: 6px;
  padding: 4px 6px;
}
.layout-toggle {
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 38%;
  font-weight: 500;
}
.layout-toggle[aria-pressed='true'],
.copy-selection:hover,
.layout-toggle:hover,
.selection-ai button:hover,
.page-tabs button:hover {
  background: #659ae523;
  color: var(--text-color);
}
.selection-preview {
  margin: 4px 12px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #8298b414;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.selection-ai,
.page-tabs {
  display: flex;
  justify-content: center;
  align-items: center;
  flex: none;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
  padding: 3px;
}
.page-tabs {
  order: 3;
  position: relative;
  z-index: 1;
  height: 23px;
  gap: 0;
  margin-top: auto;
  flex-wrap: nowrap;
}
.page-tabs button {
  height: 22px;
  min-width: 22px;
  display: grid;
  place-items: center;
  padding: 0;
}
.page-tabs i {
  height: 6px;
  width: 6px;
  background: currentColor;
  opacity: 0.35;
  border-radius: 8px;
}
.page-tabs [aria-current='true'] i {
  width: 15px;
  opacity: 0.9;
}
.super-panel.wheel-open > :not(.wheel-editor) {
  visibility: hidden;
  pointer-events: none;
  -webkit-app-region: no-drag;
}

/* ========== 头部 ========== */
.search-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}

.header-menu-btn {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  cursor: pointer;
  color: var(--text-secondary);
  transition: all 0.15s;
  flex-shrink: 0;
}

.wheel-config {
  background: none;
  border: none;
  padding: 0;
}
.header-menu-btn:hover {
  background: var(--hover-bg);
  color: var(--text-color);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.add-website-btn {
  border: 0;
  background: transparent;
  font: inherit;
  font-size: 18px;
  padding: 0;
}
.folder-popup-header .add-website-btn {
  margin-left: auto;
}
.website-launch-error {
  color: var(--text-color);
  font-size: 12px;
}
.compact-btn {
  width: 22px;
  height: 22px;
  border-radius: 4px;
}

.header-avatar {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
}

.clickable {
  cursor: pointer;
  transition: opacity 0.15s;
}

.clickable:hover {
  opacity: 0.7;
}

.header-avatar-placeholder {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--primary-gradient);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-on-primary);
  font-size: 13px;
  font-weight: bold;
  flex-shrink: 0;
}

.header-text {
  -webkit-app-region: drag;
  cursor: move;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ========== 宫格模式 ========== */
.pinned-grid,
.folder-popup-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, 70px);
  grid-auto-rows: 88px;
  justify-content: space-evenly;
  align-content: start;
  gap: 2px;
  padding: 8px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}

.grid-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 4px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 0.15s;
  overflow: hidden;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.grid-item:hover,
.grid-item.selected {
  background: var(--hover-bg);
}

.grid-item.selected {
  background: var(--active-bg);
}

.grid-icon {
  width: 36px;
  height: 36px;
  margin-bottom: 6px;
  border-radius: 8px;
  flex-shrink: 0;
  object-fit: contain;
}

.grid-icon-placeholder {
  width: 36px;
  height: 36px;
  margin-bottom: 6px;
  border-radius: 8px;
  background: var(--primary-gradient);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-on-primary);
  font-size: 16px;
  font-weight: bold;
  flex-shrink: 0;
}

.grid-name {
  font-size: 11px;
  font-weight: 500;
  pointer-events: none; /* 防止拖动时文字阻碍拖动 */
  line-height: 14px;
  color: var(--text-color);
  text-align: center;
  width: 100%;
  padding: 0 2px;
  min-height: 28px;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  word-break: break-all;
  flex-shrink: 0;
}

/* 拖动时的样式 */
.ghost {
  opacity: 0.5;
  background: var(--border-color);
}

.chosen {
  opacity: 0.8;
}

/* 防止拖动时图标和文字阻碍拖动 */
:deep(.ghost .grid-icon),
:deep(.ghost .grid-icon-placeholder),
:deep(.ghost .grid-name),
:deep(.chosen .grid-icon),
:deep(.chosen .grid-icon-placeholder),
:deep(.chosen .grid-name) {
  pointer-events: none;
}

/* ========== 翻译结果 ========== */
.translation-bar {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
  min-height: 0;
}

.translation-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-on-primary);
  background: var(--primary-color);
  border-radius: 3px;
  padding: 1px 4px;
  flex-shrink: 0;
  line-height: 14px;
}

.translation-text {
  font-size: 12px;
  color: var(--text-color);
  line-height: 16px;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  word-break: break-all;
}

/* ========== 列表模式 ========== */
.edit-selection,
.edit-caption button {
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  color: inherit;
  font: inherit;
  font-size: 12px;
  min-height: 24px;
  padding: 0 5px;
}
.edit-selection:hover,
.edit-caption button:hover {
  background: var(--divider-color);
}
.edit-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  padding: 0 10px;
  opacity: 0.8;
}
.custom-ai {
  display: flex;
  gap: 6px;
  padding: 6px;
}
.selection-editor .custom-ai input {
  width: 22%;
  min-width: 0;
  color: inherit;
  background: transparent;
  border: 1px solid #8885;
  border-radius: 6px;
  padding: 6px;
}
.selection-editor .custom-ai input + datalist + input {
  flex: 1;
}
.selection-ai {
  overflow-x: auto;
  white-space: nowrap;
}
.selection-ai button {
  flex-shrink: 0;
}
.selection-editor .handle {
  cursor: grab;
  opacity: 0.55;
}
.selection-editor input {
  margin-left: auto;
}
.selection-editor .action-label {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  cursor: pointer;
}
.search-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px;
  overflow-y: auto;
  flex: 1;
}

.list-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.15s;
  flex-shrink: 0;
}

.list-item:hover,
.list-item.selected {
  background: var(--hover-bg);
}

.list-item.selected {
  background: var(--active-bg);
}

.list-icon {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  flex-shrink: 0;
  object-fit: contain;
}

.list-icon-placeholder {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  background: var(--primary-gradient);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-on-primary);
  font-size: 13px;
  font-weight: bold;
  flex-shrink: 0;
}

.list-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.list-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.list-desc {
  font-size: 11px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ========== 空状态和加载状态 ========== */
.empty-state,
.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 100px;
  grid-column: 1 / -1;
}

.empty-text,
.loading-text {
  font-size: 13px;
  color: var(--text-secondary);
}

/* ========== 标题栏间距 ========== */
.header-spacer {
  flex: 1;
  align-self: stretch;
  -webkit-app-region: drag;
  cursor: move;
}

/* Header buttons and sortable icons keep normal pointer and drag behavior. */
.header-actions,
.header-avatar,
.header-menu-btn,
.pinned-grid,
.folder-popup-grid {
  -webkit-app-region: no-drag;
}

.btn-disabled {
  opacity: 0.3;
  pointer-events: none;
}

/* ========== 窗口匹配底部滑出面板 ========== */
.window-match-overlay {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  overflow: hidden;
  border-radius: 10px;
}

.window-match-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.2);
}

.window-match-panel {
  position: relative;
  z-index: 1;
  background: #f4f4f4;
  border-top: 1px solid var(--divider-color);
  border-radius: 12px 12px 0 0;
  max-height: 75%;
  display: flex;
  flex-direction: column;
  box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.1);
}

@media (prefers-color-scheme: dark) {
  .window-match-panel {
    background: #303133;
  }
}

.window-match-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}

.window-match-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
}

.window-match-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}

.window-match-section {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.window-match-section + .window-match-section {
  margin-top: 6px;
}

.window-match-section-title {
  padding: 6px 8px 4px;
  font-size: 11px;
  color: var(--text-secondary);
}

.file-location-jump-item {
  align-items: flex-start;
}

.file-location-jump-icon {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--primary-color) 42%, transparent);
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
  color: var(--primary-color);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.file-location-jump-icon svg {
  display: block;
}

.file-location-jump-item .list-name {
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace;
  font-size: 11px;
  font-weight: 400;
  line-height: 1.35;
  overflow: visible;
  text-overflow: clip;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.window-match-empty {
  min-height: 60px;
}

/* ========== 滑出动画 ========== */
.slide-up-enter-active,
.slide-up-leave-active {
  transition: opacity 0.2s ease;
}

.slide-up-enter-active .window-match-panel,
.slide-up-leave-active .window-match-panel {
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.slide-up-enter-from,
.slide-up-leave-to {
  opacity: 0;
}

.slide-up-enter-from .window-match-panel,
.slide-up-leave-to .window-match-panel {
  transform: translateY(100%);
}
/* ========== 文件夹图标 ========== */
.folder-icon {
  width: 36px;
  height: 36px;
  margin-bottom: 6px;
  border-radius: 8px;
  background: var(--control-bg, rgba(0, 0, 0, 0.05));
  border: 1.5px solid var(--control-border, rgba(0, 0, 0, 0.08));
  padding: 3px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
  gap: 1px;
  flex-shrink: 0;
  overflow: hidden;
}

.folder-thumb {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  object-fit: contain;
}

.folder-thumb-placeholder {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  background: var(--primary-color, #059669);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 7px;
  font-weight: bold;
}

.folder-thumb-empty {
  width: 100%;
  height: 100%;
}

/* ========== 拖拽合并预览 ========== */
/* ========== 文件夹弹窗 ========== */
.folder-popup-overlay {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  overflow: hidden;
  border-radius: 10px;
}

.folder-popup-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.2);
}

.folder-popup-panel {
  position: relative;
  z-index: 1;
  background: #f4f4f4;
  border-top: 1px solid var(--divider-color);
  border-radius: 12px 12px 0 0;
  max-height: 75%;
  display: flex;
  flex-direction: column;
  box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.1);
}

@media (prefers-color-scheme: dark) {
  .folder-popup-panel {
    background: #303133;
  }
}

.folder-popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}

.folder-popup-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  transition: background 0.15s;
}

.folder-popup-title:hover {
  background: var(--hover-bg);
}

.folder-rename-input {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
  background: var(--control-bg, rgba(0, 0, 0, 0.05));
  border: 1px solid var(--primary-color, #059669);
  border-radius: 4px;
  padding: 2px 6px;
  outline: none;
  flex: 1;
  max-width: 160px;
}

/* 文件夹弹窗共用 slide-up 过渡动画 */
.slide-up-enter-active .folder-popup-panel,
.slide-up-leave-active .folder-popup-panel {
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.slide-up-enter-from .folder-popup-panel,
.slide-up-leave-to .folder-popup-panel {
  transform: translateY(100%);
}

/* ========== 窗口匹配图标闪动 ========== */
.window-match-blink {
  animation: blink-highlight 0.5s ease-in-out 3;
  color: var(--primary-color);
}

@keyframes blink-highlight {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.15;
  }
}
</style>
