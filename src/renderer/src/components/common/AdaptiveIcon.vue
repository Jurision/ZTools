<template>
  <img
    ref="imgRef"
    :src="displaySrc"
    :fetchpriority="priority ? 'high' : 'auto'"
    decoding="async"
    :class="['adaptive-icon', adaptiveClass]"
    :style="adaptiveStyle"
    v-bind="$attrs"
    @error="onError"
  />
</template>

<script setup lang="ts">
import { inspectIcon } from '../../composables/iconAnalysis'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useColorScheme } from '../../composables/useColorScheme'

const props = defineProps<{
  src: string
  alt?: string
  priority?: boolean
  tail?: boolean
  forceAdaptive?: boolean // 强制启用自适应（跳过检测）
}>()

const emit = defineEmits<{
  (e: 'error', event: Event): void
}>()

const { isDark } = useColorScheme()
const analysisResult = ref<{
  isSimpleIcon: boolean
  mainColor: string | null
  isDark: boolean
  needsAdaptation: boolean
} | null>(null)

let generation = 0
const isVisible = ref(false)
const imgRef = ref<HTMLImageElement>()
let observer: IntersectionObserver | null = null
const TRANSPARENT_PIXEL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'%3E%3C/svg%3E"

const displaySrc = computed(() =>
  props.priority || props.tail || isVisible.value ? props.src : TRANSPARENT_PIXEL
)

/**
 * Ignore stale analysis after rapid result changes or component disposal.
 * @returns Completion of the current image request.
 */
async function analyzeImage(): Promise<void> {
  const id = ++generation
  if (!props.src || props.forceAdaptive) return
  try {
    const result = await inspectIcon(props.src)
    if (id === generation) analysisResult.value = result
  } catch {
    if (id === generation) analysisResult.value = null
  }
}

// 计算自适应类名
const adaptiveClass = computed(() => {
  if (props.forceAdaptive) {
    return 'force-adaptive'
  }

  if (!analysisResult.value?.needsAdaptation) {
    return ''
  }

  // 自适应反色规则：图标颜色和背景颜色相同时反色
  // - 深色图标 + 深色模式 → 反色（黑色变白色）
  // - 浅色图标 + 浅色模式 → 反色（白色变黑色）
  const shouldInvert = analysisResult.value.isDark === isDark.value

  if (shouldInvert) {
    return 'adaptive-invert'
  }

  return ''
})

// 计算自适应样式
const adaptiveStyle = computed(() => {
  if (props.forceAdaptive || !analysisResult.value?.needsAdaptation) {
    return {}
  }

  // 可以在这里添加更复杂的颜色映射逻辑
  return {}
})

// 错误处理
function onError(event: Event): void {
  emit('error', event)
}

// 设置 IntersectionObserver 懒加载
function setupObserver(): void {
  cleanupObserver()

  if (!imgRef.value) return
  // 首行和展开后的末行不依赖窗口调整期间的可见性通知。
  if (props.priority || props.tail || typeof IntersectionObserver === 'undefined') {
    isVisible.value = true
    void analyzeImage()
    return
  }

  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          isVisible.value = true
          // 可见后触发图片分析
          if (props.src) {
            analyzeImage()
          }
          // 一旦可见就停止观察
          observer?.disconnect()
          observer = null
          break
        }
      }
    },
    {
      // 提前 200px 开始加载，提升滚动体验
      rootMargin: '200px'
    }
  )

  observer.observe(imgRef.value)
}

function cleanupObserver(): void {
  if (observer) {
    observer.disconnect()
    observer = null
  }
}

// 监听 src 变化，重新分析（仅在已可见时）
watch(
  () => props.src,
  () => {
    generation++
    analysisResult.value = null
    if (isVisible.value && props.src) {
      analyzeImage()
    }
  }
)

watch(
  () => [props.priority, props.tail],
  () => {
    if (!isVisible.value) setupObserver()
  }
)
onMounted(() => {
  setupObserver()
})

onBeforeUnmount(() => {
  generation++
  cleanupObserver()
})
</script>

<script lang="ts">
export default {
  name: 'AdaptiveIcon',
  inheritAttrs: false
}
</script>

<style scoped>
.adaptive-icon {
  background: transparent;
  display: block;
}

/* 深色模式下反色 */
.adaptive-icon.adaptive-invert {
  filter: invert(1) brightness(1.1);
}

/* 强制自适应模式 - 仅在深色模式下应用 */
@media (prefers-color-scheme: dark) {
  .adaptive-icon.force-adaptive {
    filter: invert(1) brightness(1.1);
  }
}
</style>
