/**
 * SSH 会话输出缓冲
 *
 * 会话数据从主进程推送的时机可能早于终端组件挂载（例如连接横幅、首屏提示符），
 * 因此这里做一层「有订阅者就直发，没有就缓存」的分发：
 * - 终端组件挂载时先取走缓存，再注册订阅
 * - 保证不丢首屏输出，也避免父组件用 props 传递大字符串造成频繁重渲染
 */

/** 单个会话最多缓存的字符数，超出后只保留尾部 */
const MAX_BUFFER = 200_000

const buffers = new Map<string, string>()
const subscribers = new Map<string, Set<(data: string) => void>>()

/** 写入一段会话输出 */
export function pushSessionData(sessionId: string, data: string): void {
  const set = subscribers.get(sessionId)
  if (set && set.size > 0) {
    set.forEach((fn) => {
      try {
        fn(data)
      } catch { /* ignore */ }
    })
    return
  }
  const prev = buffers.get(sessionId) ?? ''
  const next = prev + data
  buffers.set(sessionId, next.length > MAX_BUFFER ? next.slice(next.length - MAX_BUFFER) : next)
}

/** 取走并清空缓存（终端挂载时调用） */
export function takeSessionBuffer(sessionId: string): string {
  const data = buffers.get(sessionId) ?? ''
  buffers.delete(sessionId)
  return data
}

/** 订阅后续输出，返回取消订阅函数 */
export function subscribeSessionData(sessionId: string, fn: (data: string) => void): () => void {
  let set = subscribers.get(sessionId)
  if (!set) {
    set = new Set()
    subscribers.set(sessionId, set)
  }
  set.add(fn)
  return () => {
    const current = subscribers.get(sessionId)
    if (!current) return
    current.delete(fn)
    if (current.size === 0) subscribers.delete(sessionId)
  }
}

/** 会话结束时清理 */
export function clearSessionStream(sessionId: string): void {
  buffers.delete(sessionId)
  subscribers.delete(sessionId)
}
