/**
 * 连接分组工具
 * group 为空字符串时归入「未分组」，始终排在最后
 */

import type { ConnectionDisplay } from '../types'

export const UNGROUPED_LABEL = '未分组'

export interface ConnectionSection {
  /** 分组名，空字符串表示未分组 */
  name: string
  items: ConnectionDisplay[]
}

/** 按分组归集连接（中文按拼音排序） */
export function groupConnections(list: ConnectionDisplay[]): ConnectionSection[] {
  const buckets = new Map<string, ConnectionDisplay[]>()
  for (const conn of list) {
    const key = (conn.group || '').trim()
    const bucket = buckets.get(key)
    if (bucket) bucket.push(conn)
    else buckets.set(key, [conn])
  }

  const named = [...buckets.keys()]
    .filter((name) => name !== '')
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))

  const sections: ConnectionSection[] = named.map((name) => ({ name, items: buckets.get(name)! }))

  const ungrouped = buckets.get('')
  if (ungrouped && ungrouped.length > 0) {
    sections.push({ name: '', items: ungrouped })
  }
  return sections
}

/** 收集当前已使用的分组名（用于表单下拉与筛选器） */
export function collectGroups(list: ConnectionDisplay[]): string[] {
  const set = new Set<string>()
  for (const conn of list) {
    const name = (conn.group || '').trim()
    if (name) set.add(name)
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}
