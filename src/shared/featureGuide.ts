// Give new lessons their own key. Updating ZTools must not reset unrelated choices.
export const tips = {
  home: '点击列表标题切换最近使用、最常使用和最新安装。输入问题后点击头像可问 AI。',
  files: '选中文件按空格预览。右键可以复制文件，也可以把程序添加为应用。',
  panel: '拖到图标中心归组，拖到两个图标之间排序。点 ＋ 可以添加快捷键。',
  wheel: '拖动图标交换位置。长按中键后在中心松手，轮盘会保留，可悬停或点击执行。',
  selection: '选中文字后可翻译或交给 AI。选中文件或文件夹时可使用文件共享。'
}
type Topic = keyof typeof tips
const key = (topic: Topic): string => 'ztools.guide.' + topic + '.v1'
export function guideVisible(topic: Topic): boolean {
  try {
    return localStorage.getItem(key(topic)) !== '1'
  } catch {
    return true
  }
}
export function dismissGuide(topic: Topic): void {
  try {
    localStorage.setItem(key(topic), '1')
  } catch {
    /* Still close for this opening. */
  }
}
