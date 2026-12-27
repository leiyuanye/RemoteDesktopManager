/**
 * 组内拖拽排序的纯函数实现
 * 独立出来便于单测，组件只负责事件与视觉状态
 */

/**
 * 把 sourceId 移动到 targetId 之前/之后，返回新的 id 顺序。
 * 以下几种情况返回 null（表示无需变更）：
 * - 源与目标相同、源不在列表内、目标不在列表内
 * - 移动后顺序与原顺序完全一致
 */
export function moveWithinGroup(
  ids: string[],
  sourceId: string,
  targetId: string,
  after: boolean
): string[] | null {
  if (!sourceId || sourceId === targetId) return null
  if (!ids.includes(sourceId) || !ids.includes(targetId)) return null

  const next = ids.filter((id) => id !== sourceId)
  const idx = next.indexOf(targetId)
  if (idx < 0) return null
  next.splice(after ? idx + 1 : idx, 0, sourceId)

  if (next.length === ids.length && next.every((id, i) => id === ids[i])) return null
  return next
}
