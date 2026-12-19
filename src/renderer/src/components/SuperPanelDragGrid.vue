<template>
  <div
    ref="grid"
    @pointerdown="press"
    @click.capture="guardClick"
    @lostpointercapture="lostCapture"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'

type Drop = 'merge' | 'before' | 'after'
type Intent = { tile: HTMLElement; action: Drop }
const emit = defineEmits<{
  dropItem: [source: string, target: string, action: Drop, originId?: string, inside?: boolean]
  dragging: [active: boolean]
  movePage: [key: string, page: number, originId?: string]
  leaveFolder: []
  wheelOpen: []
  wheelDrop: [key: string, slot?: number]
}>()
const grid = ref<HTMLElement>()
let pointer:
  | {
      id: number
      source: HTMLElement
      sourceGrid: HTMLElement
      originId?: string
      x: number
      y: number
    }
  | undefined
let ghost: HTMLElement | undefined
let intent: Intent | undefined
let insideFolder = false
let outsideSince: number | undefined
let readyAt = 0
let frame = 0
let x = 0
let y = 0
let suppressClick = false
let overWheel = false

/**
 * Clear the previous highlight before changing target or cancelling the gesture.
 * @returns No value.
 */
function clearIntent(): void {
  if (intent) delete intent.tile.dataset.drop
  intent = undefined
}

/**
 * Find the nearest top-level tile, allowing a pointer to land in the grid gap.
 * @param surface Grid currently receiving the drag.
 * @param bounds Visible scrolling viewport.
 * @returns Proposed action or no destination.
 */
function destination(surface: HTMLElement, bounds: DOMRect): Intent | undefined {
  if (
    !grid.value ||
    !pointer ||
    x < bounds.left ||
    x >= bounds.right ||
    y < bounds.top ||
    y >= bounds.bottom
  )
    return
  let nearest: HTMLElement | undefined
  let distance = Infinity
  for (const tile of surface.children as HTMLCollectionOf<HTMLElement>) {
    const r = tile.getBoundingClientRect()
    const dx = Math.max(r.left - x, x - r.right, 0)
    const dy = Math.max(r.top - y, y - r.bottom, 0)
    const d = dx * dx + dy * dy
    if (d < distance) {
      nearest = tile
      distance = d
    }
    if (d === 0) break
  }
  // A shortcut leaving a folder can land in the unused space after the last tile.
  const last = surface.lastElementChild as HTMLElement | null
  if (pointer.originId && !insideFolder && last && distance > 144) {
    const end = last.getBoundingClientRect()
    if (y >= end.bottom || (y >= end.top && x > end.right)) return { tile: last, action: 'after' }
  }
  if (!nearest || nearest === pointer.source || distance > 144) return
  // Use the visible icon, independently of label wrapping and panel width.
  const icon = nearest.firstElementChild!.getBoundingClientRect()
  const mid = (icon.left + icon.right) / 2
  if (
    !insideFolder &&
    !pointer.source.hasAttribute('data-folder') &&
    Math.abs(x - mid) <= icon.width * 0.55 &&
    y >= icon.top - 3 &&
    y <= icon.bottom + 3
  )
    return { tile: nearest, action: 'merge' }
  return { tile: nearest, action: x < mid ? 'before' : 'after' }
}

/**
 * Update preview without reordering live tiles underneath the pointer.
 * @param now Frame time used to arm the merge.
 * @param scroll Whether to auto-scroll near a viewport edge.
 * @returns No value.
 */
function preview(now: number, scroll: boolean): void {
  if (!grid.value || !ghost || !pointer) return
  if (
    !pointer.source.hasAttribute('data-folder') &&
    document.elementFromPoint(x, y)?.closest('.wheel-config')
  ) {
    if (!overWheel) {
      overWheel = true
      clearIntent()
      emit('wheelOpen')
    }
  }
  if (overWheel) {
    ghost.style.transform = `translate(${x + 6}px,${y + 6}px) scale(0.8)`
    return
  }
  if (insideFolder) {
    const popup = pointer.sourceGrid.closest('.folder-popup-panel')?.getBoundingClientRect()
    const outside =
      popup && (y < popup.top || y > popup.bottom || x < popup.left || x > popup.right)
    if (!outside) outsideSince = undefined
    else if (outsideSince === undefined) outsideSince = now
    else if (now - outsideSince >= 220) {
      // Capture belongs to the root grid, so closing the popup keeps this gesture alive.
      insideFolder = false
      clearIntent()
      emit('leaveFolder')
    }
  }
  const surface = insideFolder ? pointer.sourceGrid : grid.value
  const bounds = surface.getBoundingClientRect()
  if (scroll && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
    if (y < bounds.top + 16) surface.scrollTop -= 6
    else if (y > bounds.bottom - 16) surface.scrollTop += 6
  }
  const next = destination(surface, bounds)
  if (next?.tile !== intent?.tile || next?.action !== intent?.action) {
    clearIntent()
    intent = next
    readyAt = now + 260
  }
  const merge = intent?.action === 'merge' && now >= readyAt
  if (intent)
    intent.tile.dataset.drop = intent.action === 'merge' && !merge ? 'waiting' : intent.action
  // Keep the pointer and destination visible, tucking the dragged icon beside a ready group.
  ghost.style.transform = `translate(${x + 6}px, ${y + 6}px) scale(${merge ? 0.65 : 0.9})`
}

/**
 * Continue hover timing and edge scrolling while the mouse is stationary.
 * @param now Current animation-frame timestamp.
 * @returns No value.
 */
function tick(now: number): void {
  preview(now, true)
  frame = requestAnimationFrame(tick)
}

/**
 * Release capture, feedback and listeners for every exit path.
 * @returns No value.
 */
function cancel(): void {
  const old = pointer
  pointer = undefined
  insideFolder = false
  overWheel = false
  outsideSince = undefined
  cancelAnimationFrame(frame)
  clearIntent()
  if (ghost) {
    ghost.remove()
    ghost = undefined
    old?.source.classList.remove('drag-origin')
    emit('dragging', false)
  }
  if (old && grid.value?.hasPointerCapture(old.id)) grid.value.releasePointerCapture(old.id)
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', release)
  window.removeEventListener('pointercancel', lostCapture)
  window.removeEventListener('keydown', key, true)
  window.removeEventListener('blur', cancel)
}

/**
 * Start tracking only the primary button on a top-level tile.
 * @param event Initial pointer event.
 * @param originId Source folder when the popup forwards a press.
 * @returns No value.
 */
function press(event: PointerEvent, originId?: string): void {
  if (event.button !== 0 || !event.isPrimary || pointer) return
  suppressClick = false
  const source = (event.target as HTMLElement).closest<HTMLElement>('[data-item-key]')
  const sourceGrid = originId ? (event.currentTarget as HTMLElement) : grid.value
  if (!source || !sourceGrid || source.parentElement !== sourceGrid) return
  insideFolder = !!originId
  pointer = {
    id: event.pointerId,
    source,
    sourceGrid,
    originId,
    x: event.clientX,
    y: event.clientY
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', lostCapture)
  window.addEventListener('keydown', key, true)
  window.addEventListener('blur', cancel)
}

/**
 * Start dragging after distinguishing a click from a deliberate movement.
 * @param event Current pointer position.
 * @returns No value.
 */
function move(event: PointerEvent): void {
  if (!pointer || event.pointerId !== pointer.id || !grid.value) return
  x = event.clientX
  y = event.clientY
  if (ghost || Math.hypot(x - pointer.x, y - pointer.y) < 5) return
  ghost = pointer.source.firstElementChild!.cloneNode(true) as HTMLElement
  ghost.classList.add('panel-drag-ghost')
  ghost.setAttribute('aria-hidden', 'true')
  document.body.append(ghost)
  pointer.source.classList.add('drag-origin')
  grid.value.setPointerCapture(pointer.id)
  emit('dragging', true)
  suppressClick = true
  preview(performance.now(), false)
  frame = requestAnimationFrame(tick)
}

/**
 * Commit only the preview at the final pointer location.
 * @param event Pointer release.
 * @returns No value.
 */
function release(event: PointerEvent): void {
  if (!pointer || event.pointerId !== pointer.id) return
  x = event.clientX
  y = event.clientY
  preview(performance.now(), false)
  const { originId } = pointer
  const inside = insideFolder
  const from = pointer.source.dataset.itemKey
  const destination = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-panel-page]')
    ?.dataset.panelPage
  if (from && destination !== undefined) {
    cancel()
    emit('movePage', from, Number(destination), originId)
    return
  }
  if (overWheel && from) {
    const id = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-wheel-slot]')
      ?.dataset.wheelSlot
    cancel()
    emit('wheelDrop', from, id === undefined ? undefined : Number(id))
    return
  }
  const to = intent?.tile.dataset.itemKey
  const action = intent?.tile.dataset.drop
  cancel()
  if (from && to && (action === 'merge' || action === 'before' || action === 'after'))
    emit('dropItem', from, to, action, originId, inside)
}

/**
 * Cancel the current pointer on capture loss or a system gesture.
 * @param event Pointer whose capture ended.
 * @returns No value.
 */
function lostCapture(event: PointerEvent): void {
  if (event.pointerId === pointer?.id) cancel()
}

/**
 * Let Escape cancel a drag without closing the super panel.
 * @param event Keyboard event during the gesture.
 * @returns No value.
 */
function key(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation()
    event.preventDefault()
    cancel()
  }
}

/**
 * Consume the synthetic click following a drag without swallowing keyboard activation.
 * @param event Candidate click.
 * @returns No value.
 */
function guardClick(event: MouseEvent): void {
  if (suppressClick && event.detail > 0) {
    event.stopPropagation()
    event.preventDefault()
    suppressClick = false
  }
}

defineExpose({ cancel, press, guardClick })
onBeforeUnmount(cancel)
</script>

<style>
:is(.pinned-grid, .folder-popup-grid) > .drag-origin {
  opacity: 0.5;
}
:is(.pinned-grid, .folder-popup-grid) > [data-item-key] {
  position: relative;
  touch-action: none;
}
:is(.pinned-grid, .folder-popup-grid) > [data-drop='merge'] {
  background: var(--active-bg);
  box-shadow: inset 0 0 0 2px var(--primary-color);
}
:is(.pinned-grid, .folder-popup-grid) > [data-drop='before']::before,
:is(.pinned-grid, .folder-popup-grid) > [data-drop='after']::after {
  content: '';
  position: absolute;
  top: 10%;
  bottom: 10%;
  width: 3px;
  border-radius: 3px;
  background: var(--primary-color);
  pointer-events: none;
}
:is(.pinned-grid, .folder-popup-grid) > [data-drop='before']::before {
  left: 0;
}
:is(.pinned-grid, .folder-popup-grid) > [data-drop='after']::after {
  right: 0;
}
.panel-drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 100;
  pointer-events: none;
  opacity: 0.88;
  transform-origin: top left;
}
</style>
