import { allowPluginSearch, isSearchCommandVisible, parseSearchScope } from '@shared/searchSources'
import { rankApplications } from './homeApplications'
import { computed, ref, shallowRef, watch } from 'vue'
import { useCommandDataStore } from '../stores/commandDataStore'
import { useWindowStore } from '../stores/windowStore'
import { applicationResultKey, type ApplicationIdentity } from '@shared/applicationIdentity'

/**
 * Share application launch identity with the scanner while keeping plugin features independent.
 * @param results Ranked matches carrying optional verified shortcut metadata.
 * @returns First canonical result per installed application identity or plugin feature.
 */
export function deduplicateResults<
  T extends ApplicationIdentity & { type?: string; featureCode?: string }
>(results: T[]): T[] {
  const seenFeatures = new Set<string>()
  return results
    .filter((item) => {
      const featureKey =
        item.type === 'plugin'
          ? `plugin:${item.path}:${item.featureCode}`
          : applicationResultKey(item)
      if (seenFeatures.has(featureKey)) {
        return false
      }
      seenFeatures.add(featureKey)
      return true
    })
    .map((item) => {
      // Alias offsets belong to the alias, never paint them over a different title.
      if (!item.applicationName || item.applicationName === item.name) return item
      return {
        ...item,
        name: item.applicationName,
        matches: undefined,
        matchType: undefined,
        highlightRanges: undefined
      }
    })
}

/**
 * 根据使用统计对匹配指令结果排序（useCount 降序）
 */
function sortByUsage<T extends { path: string; featureCode?: string }>(
  results: T[],
  statsMap: Map<string, number>
): T[] {
  if (statsMap.size === 0) return results
  return [...results].sort((a, b) => {
    const keyA = `${a.path}:${a.featureCode || ''}`
    const keyB = `${b.path}:${b.featureCode || ''}`
    const countA = statsMap.get(keyA) || 0
    const countB = statsMap.get(keyB) || 0
    return countB - countA
  })
}

/**
 * 搜索结果计算 Composable
 * 统一管理所有搜索结果的计算逻辑
 * @param props 输入内容与粘贴上下文。
 * @returns 遵守默认搜索范围的响应式结果分组。
 */
export function useSearchResults(props: {
  searchQuery: string
  pastedImage?: string | null
  pastedFiles?: any[] | null
  pastedText?: string | null
}): {
  bestSearchResults: any
  bestMatches: any
  recommendations: any
  allListModeResults: any
  resolvePending: () => boolean
} {
  const commandDataStore = useCommandDataStore()
  const windowStore = useWindowStore()
  const {
    search,
    searchInCommands,
    searchImageCommands,
    searchTextCommands,
    searchFileCommands,
    matchesWindowCommand,
    sortRecommendations
  } = commandDataStore

  // 使用统计缓存（key: "path:featureCode", value: useCount）
  const usageStatsMap = ref<Map<string, number>>(new Map())
  let usageRequest = 0

  // 每次搜索条件变化时，异步加载最新的使用统计数据
  watch(
    [
      () => props.searchQuery,
      () => props.pastedImage,
      () => props.pastedText,
      () => props.pastedFiles,
      () => commandDataStore.history
    ],
    async () => {
      const request = ++usageRequest
      try {
        const stats: any[] = await window.ztools.getUsageStats()
        if (request !== usageRequest) return
        const map = new Map<string, number>()
        for (const item of stats) {
          const key = `${item.path}:${item.featureCode || ''}`
          map.set(key, item.useCount || 0)
        }
        usageStatsMap.value = map
      } catch (error) {
        console.error('加载使用统计失败:', error)
      }
    },
    { immediate: true }
  )

  function filterUnavailableWindowCommands<
    T extends { cmdType?: string; matchCmd?: { type?: string } }
  >(results: T[]): T[] {
    return results.filter((cmd) => {
      const cmdType = cmd.cmdType || cmd.matchCmd?.type
      return cmdType !== 'window' || matchesWindowCommand(cmd as any, windowStore.currentWindow)
    })
  }

  // One worker owns normal application matching. Keep the local index for errors and early Enter.
  type Snapshot = {
    route: 'local' | 'pending' | 'worker'
    extra: import('../stores/commandDataStore').Command[]
  }
  const display = shallowRef<Snapshot>({ route: 'local', extra: [] })
  /**
   * Allow immediate Enter while the worker is still indexing.
   * @returns Whether navigation must wait one render tick.
   */
  function resolvePending(): boolean {
    if (display.value.route !== 'pending') return false
    display.value = { route: 'local', extra: [] }
    return true
  }
  const appIndex = computed(
    () =>
      new Map(
        commandDataStore.commands
          .filter((item) => item.subType === 'app' || item.subType === 'local-shortcut')
          .map((item) => [JSON.stringify([item.path, item.name]), item] as const)
      )
  )
  const client = typeof window !== 'undefined' ? window.ztools?.commands : undefined
  if (client) {
    const sessionId = crypto.randomUUID()
    let version = 0
    watch(
      () =>
        [
          props.searchQuery,
          props.pastedText,
          props.pastedImage,
          props.pastedFiles,
          commandDataStore.commands,
          windowStore.searchSources
        ] as const,
      async (_, __, cleanup) => {
        const scope = parseSearchScope(props.searchQuery)
        if (
          !scope.query ||
          scope.explicit ||
          props.pastedText ||
          props.pastedImage ||
          props.pastedFiles
        ) {
          display.value = { route: 'local', extra: [] }
          return
        }
        const requestId = ++version
        const sources = windowStore.searchSources
        const primary = !sources.plugins && !sources.files && !sources.systemSettings
        display.value = { route: primary ? 'pending' : 'local', extra: [] }
        const deadline = setTimeout(resolvePending, 180)
        cleanup(() => {
          clearTimeout(deadline)
          client.cancel(sessionId, ++version)
        })
        try {
          const result = await client.query({
            sessionId,
            requestId,
            intent: 'applications',
            context: {
              searchQuery: scope.query,
              pastedText: null,
              pastedFiles: null,
              pastedImage: null
            }
          })
          if (requestId !== version || result.error) return
          let missing = false
          // 只使用当前本机索引中的启动目标，保留别名、版本、隐藏和右键菜单信息。
          if (primary && display.value.route !== 'pending') return
          const extra = result.bestSearchResults.flatMap((item) => {
            const local = appIndex.value.get(JSON.stringify([item.path, item.name]))
            if (!local) missing = true
            if (!local || commandDataStore.isCommandDisabled(local)) return []
            if (!item.highlightRanges?.length) return [local]
            return [
              {
                ...local,
                matches: [{ key: 'name', value: local.name, indices: item.highlightRanges || [] }]
              }
            ]
          })
          // Incomplete catalogs may lag a just-installed app or a renamed shortcut.
          // Commit targets and their matching highlights together or stay on the local index.
          display.value = { route: primary && !missing && extra.length ? 'worker' : 'local', extra }
        } catch {
          // 后台线程重启或不可用时，同步索引仍能独立工作。
        } finally {
          clearTimeout(deadline)
          if (requestId === version) resolvePending()
          client.releaseSearch(sessionId, requestId)
        }
      },
      { immediate: true, flush: 'sync' }
    )
  }

  // 统一的搜索结果（只执行一次搜索）
  const unifiedSearchResult = computed(() => {
    if (!props.searchQuery.trim()) {
      return { bestMatches: [], regexMatches: [] }
    }
    const scope = parseSearchScope(props.searchQuery)
    const results =
      display.value.route !== 'local'
        ? { bestMatches: [], regexMatches: [] }
        : search(
            scope.query,
            undefined,
            !allowPluginSearch(props.searchQuery, windowStore.searchSources)
          )
    return {
      bestMatches: [...results.bestMatches, ...display.value.extra].filter((command) =>
        isSearchCommandVisible(command, windowStore.searchSources, scope.explicit)
      ),
      regexMatches: allowPluginSearch(props.searchQuery, windowStore.searchSources)
        ? results.regexMatches
        : []
    }
  })

  // 最佳搜索结果（模糊搜索：应用、插件、系统设置）
  const bestSearchResults = computed(() => {
    // 粘贴图片或文件时不显示最佳搜索结果
    if (props.pastedImage || props.pastedFiles) {
      return []
    }

    // 粘贴文本时，检查是否有 regex 类型的匹配
    if (props.pastedText) {
      if (!allowPluginSearch(props.searchQuery, windowStore.searchSources)) return []
      const allMatched = searchTextCommands(props.pastedText)
      const regexMatched = allMatched.filter((cmd) => {
        const cmdType = cmd.cmdType || cmd.matchCmd?.type
        return cmdType === 'regex'
      })

      // 如果有 regex 匹配，则不显示 over 类型
      if (regexMatched.length > 0) {
        return []
      }

      // 返回 over 类型的指令
      const matchedCommands = allMatched.filter((cmd) => {
        const cmdType = cmd.cmdType || cmd.matchCmd?.type
        return cmdType === 'over'
      })

      // 如果有搜索关键词，在匹配的指令中搜索
      if (props.searchQuery.trim()) {
        return sortByUsage(
          searchInCommands(matchedCommands, parseSearchScope(props.searchQuery).query),
          usageStatsMap.value
        )
      }
      return sortByUsage(matchedCommands, usageStatsMap.value)
    }

    // 正常搜索
    if (!props.searchQuery.trim()) {
      return []
    }

    // Grid and list layouts must share the same launch identity rules, including local shortcuts.
    const results = deduplicateResults(
      filterUnavailableWindowCommands(unifiedSearchResult.value.bestMatches)
    )
    const scope = parseSearchScope(props.searchQuery)
    return scope.explicit
      ? results
      : rankApplications(
          results,
          scope.query,
          commandDataStore.applicationUsage,
          commandDataStore.searchPreference?.[scope.query.trim().toLowerCase()]
        )
  })

  // 最佳匹配（匹配指令：regex/img/files 类型）
  const bestMatches = computed(() => {
    if (!allowPluginSearch(props.searchQuery, windowStore.searchSources)) return []
    // 粘贴图片时，返回 img 类型的匹配指令
    if (props.pastedImage) {
      const matchedCommands = searchImageCommands()
      if (props.searchQuery.trim()) {
        return sortByUsage(
          searchInCommands(matchedCommands, parseSearchScope(props.searchQuery).query),
          usageStatsMap.value
        )
      }
      return sortByUsage(matchedCommands, usageStatsMap.value)
    }

    // 粘贴文件时，返回 files 类型的匹配指令
    if (props.pastedFiles) {
      const matchedCommands = searchFileCommands(props.pastedFiles)
      if (props.searchQuery.trim()) {
        return sortByUsage(
          searchInCommands(matchedCommands, parseSearchScope(props.searchQuery).query),
          usageStatsMap.value
        )
      }
      return sortByUsage(matchedCommands, usageStatsMap.value)
    }

    // 粘贴文本时，返回 regex 类型的匹配指令
    if (props.pastedText) {
      if (!allowPluginSearch(props.searchQuery, windowStore.searchSources)) return []
      const allMatched = searchTextCommands(props.pastedText)
      const regexMatched = allMatched.filter((cmd) => {
        const cmdType = cmd.cmdType || cmd.matchCmd?.type
        return cmdType === 'regex'
      })

      if (props.searchQuery.trim()) {
        return sortByUsage(
          searchInCommands(regexMatched, parseSearchScope(props.searchQuery).query),
          usageStatsMap.value
        )
      }
      return sortByUsage(regexMatched, usageStatsMap.value)
    }

    // 普通搜索：过滤出 regex、img、files 类型（排除 over）
    if (!props.searchQuery.trim()) {
      return []
    }

    const filtered = unifiedSearchResult.value.regexMatches.filter((cmd) => {
      const cmdType = cmd.cmdType || cmd.matchCmd?.type
      return cmdType === 'regex' || cmdType === 'img' || cmdType === 'files'
    })
    return sortByUsage(filtered, usageStatsMap.value)
  })

  // 推荐列表（over 类型）
  const recommendations = computed(() => {
    if (
      !allowPluginSearch(props.searchQuery, windowStore.searchSources) ||
      !windowStore.showMatchRecommendation
    ) {
      return []
    }

    // 粘贴图片或文件时不显示推荐
    if (props.pastedImage || props.pastedFiles) return []

    let overTypeResults: any[] = []

    // 粘贴文本时，获取 over 类型的匹配指令
    if (props.pastedText) {
      if (!allowPluginSearch(props.searchQuery, windowStore.searchSources)) return []
      const allMatched = searchTextCommands(props.pastedText)
      overTypeResults = allMatched.filter((cmd) => {
        const cmdType = cmd.cmdType || cmd.matchCmd?.type
        return cmdType === 'over'
      })

      if (props.searchQuery.trim()) {
        overTypeResults = searchInCommands(
          overTypeResults,
          parseSearchScope(props.searchQuery).query
        )
      }
    } else {
      // 普通搜索
      if (props.searchQuery.trim() === '') {
        return []
      }

      overTypeResults = unifiedSearchResult.value.regexMatches.filter((cmd) => {
        const cmdType = cmd.cmdType || cmd.matchCmd?.type
        return cmdType === 'over'
      })
    }

    // 去重：同一个 feature 只保留第一个匹配的 cmd
    const deduplicated = deduplicateResults(overTypeResults)
    // 先保留原有使用频率排序，再应用用户独立设置的推荐置顶顺序。
    return sortRecommendations(sortByUsage(deduplicated, usageStatsMap.value))
  })

  // 列表模式：合并所有搜索结果，按匹配分数排序
  const allListModeResults = computed(() => {
    const query = parseSearchScope(props.searchQuery).query.toLowerCase()

    // 合并所有结果
    const allResults = [...bestSearchResults.value, ...bestMatches.value, ...recommendations.value]
    const deduped = deduplicateResults(allResults)

    // 无搜索词（如仅粘贴文本）时，返回去重后的原始顺序结果
    if (
      !query ||
      (!props.pastedFiles &&
        !props.pastedImage &&
        !props.pastedText &&
        !allowPluginSearch(props.searchQuery, windowStore.searchSources))
    )
      return deduped

    // 排序：完全匹配 > 前缀匹配 > 系统应用 > 其他
    return deduped.sort((a, b) => {
      const nameA = a.name.toLowerCase()
      const nameB = b.name.toLowerCase()

      // 1. 完全匹配优先
      const isExactA = nameA === query
      const isExactB = nameB === query
      if (isExactA && !isExactB) return -1
      if (!isExactA && isExactB) return 1

      // 2. 前缀匹配优先
      const isPrefixA = nameA.startsWith(query)
      const isPrefixB = nameB.startsWith(query)
      if (isPrefixA && !isPrefixB) return -1
      if (!isPrefixA && isPrefixB) return 1

      // 3. 系统应用权重略高
      const isAppA = a.type === 'direct' && a.subType === 'app'
      const isAppB = b.type === 'direct' && b.subType === 'app'
      if (isAppA && !isAppB) return -1
      if (!isAppA && isAppB) return 1

      // 4. 使用频率排序
      const keyA = `${a.path}:${a.featureCode || ''}`
      const keyB = `${b.path}:${b.featureCode || ''}`
      const countA = usageStatsMap.value.get(keyA) || 0
      const countB = usageStatsMap.value.get(keyB) || 0
      return countB - countA
    })
  })

  return {
    bestSearchResults,
    bestMatches,
    recommendations,
    allListModeResults,
    resolvePending
  }
}
