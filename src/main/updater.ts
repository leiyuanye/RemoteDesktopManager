/**
 * 检查更新模块（轻量自建方案，不依赖 electron-updater）
 *
 * 服务端提供一个 version.json：
 * {
 *   "version": "1.3.x",
 *   "url": "http://IP:8890/download/Windows运维远程桌面管理工具-1.1.2-安装包.exe",
 *   "notes": "修复窗口最大化跟随、共享自动刷新",
 *   "date": "2026-12-19"
 * }
 * 客户端拉取它，与本地 app.getVersion() 比较；有新版本时可下载安装包并运行。
 */
import { app, shell } from 'electron'
import http from 'http'
import https from 'https'
import { getBuiltinConfig } from '../shared/defaults'
import { join, basename } from 'path'
import { homedir } from 'os'
import { createWriteStream, mkdirSync, existsSync, renameSync, unlinkSync } from 'fs'

const BUILTIN_CONFIG = getBuiltinConfig()
const UPDATE_BASE = BUILTIN_CONFIG.updateBaseUrl.replace(/\/+$/, '')
// 更新服务（version.json 与安装包下载）需要访问令牌，缺失会返回 HTTP 401
const UPDATE_TOKEN = BUILTIN_CONFIG.updateToken

/** 给地址补上访问令牌（已有则不重复添加） */
function withToken(url: string): string {
  if (!UPDATE_TOKEN || !UPDATE_BASE || /[?&]token=/.test(url)) return url
  try {
    if (new URL(url).origin !== new URL(UPDATE_BASE).origin) return url
  } catch {
    return url
  }
  return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(UPDATE_TOKEN)
}

export interface UpdateInfo {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  notes: string
  date: string
  downloadUrl: string
}

function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http
    const req = mod.get(url, (res) => {
      // 跟随一次重定向
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        return fetchText(res.headers.location, timeoutMs).then(resolve, reject)
      }
      if (res.statusCode !== 200) {
        res.resume()
        return reject(new Error('HTTP ' + res.statusCode))
      }
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (c) => { data += c })
      res.on('end', () => resolve(data))
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/** 比较版本号：1.1.10 > 1.1.9 */
function compareVersion(a: string, b: string): number {
  const pa = String(a).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0)
  const pb = String(b).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d
  }
  return 0
}

/** 检查是否有新版本 */
export async function checkUpdate(): Promise<UpdateInfo> {
  const currentVersion = app.getVersion()
  if (!UPDATE_BASE) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      notes: '未配置更新服务地址（可在构建前通过 rdm.config.json 的 updateBaseUrl 设置）。',
      date: '',
      downloadUrl: ''
    }
  }
  const raw = await fetchText(withToken(UPDATE_BASE + '/version.json?t=' + Date.now()))
  const info = JSON.parse(raw) as { version?: string; url?: string; notes?: string; date?: string }
  const latestVersion = (info.version || '').trim()
  if (!latestVersion) throw new Error('版本信息无效')
  return {
    currentVersion,
    latestVersion,
    hasUpdate: compareVersion(latestVersion, currentVersion) > 0,
    notes: info.notes || '',
    date: info.date || '',
    downloadUrl: info.url ? withToken(info.url) : ''
  }
}

export interface DownloadProgress {
  /** 已下载字节数 */
  received: number
  /** 文件总字节数（服务器未返回时为 0） */
  total: number
  /** 百分比 0-100（total 为 0 时为 0） */
  percent: number
}

/** 把响应流写入文件并回调进度（支持重定向） */
function downloadToFile(url: string, tmp: string, onProgress?: (p: DownloadProgress) => void, redirectsLeft = 3): Promise<void> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http
    const req = mod.get(url, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        if (redirectsLeft <= 0) return reject(new Error('重定向次数过多'))
        let nextUrl = res.headers.location
        try { nextUrl = new URL(res.headers.location, url).toString() } catch { /* 保持原值 */ }
        return downloadToFile(nextUrl, tmp, onProgress, redirectsLeft - 1).then(resolve, reject)
      }
      if (res.statusCode !== 200) {
        res.resume()
        return reject(new Error('HTTP ' + res.statusCode))
      }
      const total = Number(res.headers['content-length'] || 0) || 0
      let received = 0
      let lastEmit = 0
      const ws = createWriteStream(tmp)
      let settled = false
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        try { ws.destroy() } catch { /* ignore */ }
        reject(err)
      }
      res.on('data', (chunk: Buffer) => {
        received += chunk.length
        const now = Date.now()
        if (onProgress && (now - lastEmit > 120 || (total > 0 && received >= total))) {
          lastEmit = now
          onProgress({ received, total, percent: total > 0 ? Math.min(100, Math.round((received / total) * 1000) / 10) : 0 })
        }
        if (!ws.write(chunk)) {
          res.pause()
          ws.once('drain', () => res.resume())
        }
      })
      res.on('end', () => {
        if (settled) return
        if (onProgress) {
          onProgress({ received, total: total || received, percent: 100 })
        }
        ws.end()
      })
      ws.on('finish', () => {
        if (settled) return
        settled = true
        resolve()
      })
      res.on('error', (e) => fail(e as Error))
      ws.on('error', (e) => fail(e as Error))
    })
    req.setTimeout(300000, () => req.destroy(new Error('下载超时')))
    req.on('error', (e) => reject(e))
  })
}

/** 下载安装包到「下载」目录，返回文件路径；同时打开所在文件夹便于用户安装 */
export async function downloadUpdate(url: string, onProgress?: (p: DownloadProgress) => void): Promise<{ path: string; opened: boolean }> {
  if (!/^https?:\/\//i.test(url)) throw new Error('下载地址无效')
  url = withToken(url)
  const downloads = join(homedir(), 'Downloads')
  try { mkdirSync(downloads, { recursive: true }) } catch { /* ignore */ }
  let name = basename(new URL(url).pathname) || 'update.exe'
  try { name = decodeURIComponent(name) } catch { /* ignore */ }
  if (!/\.exe$/i.test(name)) name = name + '.exe'
  const dest = join(downloads, name)
  const tmp = dest + '.download'

  try {
    await downloadToFile(url, tmp, onProgress)
  } catch (e) {
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw e
  }

  // 下载成功后重命名覆盖
  renameSync(tmp, dest)
  try { shell.showItemInFolder(dest) } catch { /* ignore */ }
  return { path: dest, opened: existsSync(dest) }
}
