/** 轻量应用服务器到期时间的格式化与临期判断（腾讯云返回 UTC 的 ISO 8601 时间） */

const pad = (n: number): string => String(n).padStart(2, '0')

/** 按北京时间显示到期日期：2026-12-31 */
export function formatExpiryDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const bj = new Date(d.getTime() + 8 * 3600 * 1000)
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`
}

/** 按北京时间显示到期时刻：2026-12-31 23:59 */
export function formatExpiryDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const bj = new Date(d.getTime() + 8 * 3600 * 1000)
  return `${formatExpiryDate(iso)} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`
}

/** 剩余天数（向上取整），过期为负数；无法解析返回 null */
export function expiryDaysLeft(iso: string): number | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return Math.ceil((d.getTime() - Date.now()) / 86400000)
}

export type ExpiryLevel = 'normal' | 'soon' | 'expired'

/** 30 天内为临期，已过期为 expired */
export function expiryLevel(iso: string): ExpiryLevel {
  const days = expiryDaysLeft(iso)
  if (days === null) return 'normal'
  if (days < 0) return 'expired'
  if (days <= 30) return 'soon'
  return 'normal'
}

/** 悬浮提示文案 */
export function expiryTooltip(iso: string): string {
  const dt = formatExpiryDateTime(iso)
  const days = expiryDaysLeft(iso)
  if (!dt) return '未获取到到期时间'
  if (days === null) return `到期时间：${dt}`
  if (days < 0) return `到期时间：${dt}（已过期 ${-days} 天）`
  if (days === 0) return `到期时间：${dt}（今天到期）`
  return `到期时间：${dt}（剩余 ${days} 天）`
}
