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
  dropItem: [source: string, target: string, action: Drop]
  dragging: [active: boolean]
}>()
const grid = ref<HTMLElement>()
let pointer: { id: number; source: HTMLElement; x: number; y: number } | undefined
let ghost: HTMLElement | undefined
let intent: Intent | undefined
let readyAt = 0
let frame = 0
let x = 0
let y = 0
let suppressClick = false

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
 * @param bounds Visible scrolling viewport.
 * @returns Proposed action or no destination.
 */
function destination(bounds: DOMRect): Intent | undefined {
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
  for (const tile of grid.value.children as HTMLCollectionOf<HTMLElement>) {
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
  if (!nearest || nearest === pointer.source || distance > 144) return
  // Use the visible icon, independently of label wrapping and panel width.
  const icon = nearest.firstElementChild!.getBoundingClientRect()
  const mid = (icon.left + icon.right) / 2
  if (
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
  if (!grid.value || !ghost) return
  const bounds = grid.value.getBoundingClientRect()
  if (scroll && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
    if (y < bounds.top + 16) grid.value.scrollTop -= 6
    else if (y > bounds.bottom - 16) grid.value.scrollTop += 6
  }
  const next = destination(bounds)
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
 * @returns No value.
 */
function press(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary || pointer) return
  suppressClick = false
  const source = (event.target as HTMLElement).closest<HTMLElement>('[data-item-key]')
  if (!source || source.parentElement !== grid.value) return
  pointer = { id: event.pointerId, source, x: event.clientX, y: event.clientY }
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
  const from = pointer.source.dataset.itemKey
  const to = intent?.tile.dataset.itemKey
  const action = intent?.tile.dataset.drop
  cancel()
  if (from && to && (action === 'merge' || action === 'before' || action === 'after'))
    emit('dropItem', from, to, action)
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

defineExpose({ cancel })
onBeforeUnmount(cancel)
</script>

<style scoped>
:deep(.drag-origin) {
  opacity: 0.5;
}
:deep([data-item-key]) {
  position: relative;
  touch-action: none;
}
:deep([data-drop='merge']) {
  background: var(--active-bg);
  box-shadow: inset 0 0 0 2px var(--primary-color);
}
:deep([data-drop='before'])::before,
:deep([data-drop='after'])::after {
  content: '';
  position: absolute;
  top: 10%;
  bottom: 10%;
  width: 3px;
  border-radius: 3px;
  background: var(--primary-color);
  pointer-events: none;
}
:deep([data-drop='before'])::before {
  left: 0;
}
:deep([data-drop='after'])::after {
  right: 0;
}
:global(.panel-drag-ghost) {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 100;
  pointer-events: none;
  opacity: 0.88;
  transform-origin: top left;
}
</style>
