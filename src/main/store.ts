/**
 * 数据存储模块
 *
 * 支持两种数据模式：
 * - local（本机）：数据存 %APPDATA%/remote-desktop-manager/connections.json
 * - shared（远程数据文件）：数据文件地址可以是
 *   1) http(s):// 或 host:port/path 形式的远程地址（如 http://127.0.0.1:80/12/DataSource.json）
 *   2) 共享路径文件（如 \\server\share\DataSource.json 或目录，目录自动追加 connections.json）
 *
 * 共享模式下的多人同步机制：
 * 1. 文件监听（fs.watch）+ 5 秒轮询兜底：文件一变，本机自动重载并通知界面刷新
 * 2. 写入前加文件锁（connections.json.lock），串行化多机并发写
 * 3. 写入前重读文件、按记录合并（不同记录互不覆盖，同一记录后写者赢）
 * 4. 原子写（先写 .tmp 再重命名），避免读取到半截文件
 * 5. 自己写入的内容记录指纹，监听回调命中时跳过（避免自己触发的刷新风暴）
 */

import { randomUUID, randomBytes } from 'crypto'
import { mkdir, access, readFile, writeFile, open, unlink, rename, stat } from 'fs/promises'
import { homedir } from 'os'
import { watch, type FSWatcher } from 'fs'
import { getBuiltinConfig } from '../shared/defaults'
import { appendFileSync } from 'fs'
import http from 'http'
import https from 'https'

/** 共享数据源诊断日志（落盘，便于排查多机同步问题） */
const SYNC_LOG = homedir() + '/AppData/Roaming/remote-desktop-manager/sync.log'
function syncLog(msg: string): void {
  try {
    appendFileSync(SYNC_LOG, '[' + new Date().toISOString() + '] ' + msg + '\n')
  } catch { /* 日志失败不影响主流程 */ }
}
import {
  setTeamPassword,
  hasTeamPassword,
  getTeamPassword,
  encryptTeam,
  reencryptForShared,
  reencryptForLocal,
  verifyTeamPassword,
  normalizeImportedPasswords,
  useBuiltinTeamKey,
  setLegacyTeamPasswords
} from './crypto'
import { safeStorage } from 'electron'

// ======================== 类型定义 ========================

/** 服务器系统类型：windows 走 RDP/mstsc，linux 走 SSH/Xshell */
export type ServerType = 'windows' | 'linux'

export interface Connection {
  id: string
  clientName: string
  /** 所属分组名称，空字符串表示未分组 */
  group: string
  serverType: ServerType
  ipAddress: string
  port: number
  username: string
  encryptedPassword: string
  bastionHosts: string[]
  /** 腾讯云轻量应用服务器实例 ID（选填）：填了后可重启、显示到期时间 */
  cloudInstanceId?: string
  /** 实例所在地域（选填），未填时取实例 ID 前缀或默认广州 */
  cloudRegion?: string
  /** 该连接的腾讯云 SecretId（选填，随连接数据同步） */
  cloudSecretId?: string
  /** 该连接的腾讯云 SecretKey（加密保存，随连接数据同步；不直接下发渲染层） */
  encryptedCloudSecretKey?: string
  createdAt: string
  updatedAt: string
}

export interface CreateConnectionInput {
  clientName: string
  group?: string
  serverType?: ServerType
  ipAddress: string
  port: number
  username: string
  password: string
  bastionHosts: string[]
  /** 腾讯云实例 ID（选填），可带地域前缀：ap-shanghai/lhins-xxxxxxxx */
  cloudInstanceId?: string
  cloudRegion?: string
  cloudSecretId?: string
  /** 腾讯云 SecretKey 明文（仅在保存时传入，加密后落盘/同步） */
  cloudSecretKey?: string
}

export interface UpdateConnectionInput {
  id: string
  clientName?: string
  group?: string
  serverType?: ServerType
  ipAddress?: string
  port?: number
  username?: string
  password?: string
  bastionHosts?: string[]
  cloudInstanceId?: string
  cloudRegion?: string
  cloudSecretId?: string
  /** 留空 / 不传表示不修改已保存的 SecretKey；清空 SecretId 时自动清除 */
  cloudSecretKey?: string
}

export interface ConnectionDisplay {
  id: string
  clientName: string
  group: string
  serverType: ServerType
  ipAddress: string
  port: number
  username: string
  hasPassword: boolean
  bastionHosts: string[]
  /** 腾讯云轻量应用服务器实例 ID（选填） */
  cloudInstanceId?: string
  /** 实例所在地域 */
  cloudRegion?: string
  /** 腾讯云 SecretId（明文，用于编辑时回显） */
  cloudSecretId?: string
  /** 是否已保存腾讯云 SecretKey（不返回明文） */
  hasCloudSecretKey?: boolean
  createdAt: string
  updatedAt: string
}

// ======================== 设置类型 ========================

export type SshClientType = 'xshell' | 'openssh' | 'custom'

/** 连接打开方式：external = 外置程序打开（默认），embedded = 软件内置打开 */
export type OpenMode = 'external' | 'embedded'

/** 数据存储方式：local = 本机，shared = 共享文件夹（多人同步） */
export type DataMode = 'local' | 'shared'

export interface TraySettings {
  enableTray: boolean           // 是否启用托盘图标
  minimizeToTray: boolean       // 最小化时是否最小化到托盘
  closeToTray: boolean          // 关闭时是否最小化到托盘
  shortcutKey: string           // 快捷键（如 'Ctrl+Shift+R'）
  shortcutEnabled: boolean      // 是否启用快捷键
  xshellPath: string            // Xshell 可执行文件路径（用于 Linux SSH 连接）
  sshClientType: SshClientType  // Linux SSH 连接工具：xshell / openssh / custom
  sshCustomPath: string         // 自定义终端工具可执行文件路径
  sshCustomArgs: string         // 自定义终端工具启动参数模板（支持 {host} {port} {username} {password}）
  openMode: OpenMode            // 连接打开方式：外置 / 内置
  dataMode: DataMode            // 数据存储方式：本机 / 共享文件夹
  sharedDir: string             // 共享目录（UNC 路径或映射盘）
  localDir: string              // 本机模式数据文件目录（空 = 默认数据目录）
  teamKeyEncrypted: string      // 团队密码（本机加密保存）
  defaultPasswordEncrypted: string // 全局默认连接密码（本机加密保存）
  customGroups: string[]        // 自定义空分组（分组管理中手动创建，无连接也保留）
  defaultsVersion?: number      // 内置默认值版本（用于老配置一次性迁移新默认密码）
}

/** 内置默认值：新安装 / 重置后的初始配置 */
export const BUILTIN_CONFIG = getBuiltinConfig()
const DEFAULT_SHARED_DATA_URL = BUILTIN_CONFIG.sharedDataUrl
export const DEFAULT_CONNECTION_PASSWORD = BUILTIN_CONFIG.defaultConnectionPassword
const DEFAULTS_VERSION = 2

function defaultPasswordCipher(): string {
  return DEFAULT_CONNECTION_PASSWORD ? 'b64:' + Buffer.from(DEFAULT_CONNECTION_PASSWORD, 'utf-8').toString('base64') : ''
}

function defaultSettings(): TraySettings {
  return {
    enableTray: true,
    minimizeToTray: true,
    closeToTray: false,
    shortcutKey: 'Ctrl+Shift+R',
    shortcutEnabled: true,
    xshellPath: '',
    sshClientType: 'xshell',
    sshCustomPath: '',
    sshCustomArgs: '',
    openMode: 'embedded',
    dataMode: DEFAULT_SHARED_DATA_URL ? 'shared' : 'local',
    sharedDir: DEFAULT_SHARED_DATA_URL,
    localDir: '',
    teamKeyEncrypted: '',
    defaultPasswordEncrypted: defaultPasswordCipher(),
    customGroups: [],
    defaultsVersion: DEFAULTS_VERSION
  }
}

/** 数据源对外信息 */
export interface DataSourceInfo {
  dataMode: DataMode
  sharedDir: string
  /** 本机模式数据文件所在目录（空 = 默认数据目录） */
  localDir: string
  hasTeamKey: boolean
  connectionsPath: string
  /** 默认数据文件位置（用于提示 / 恢复默认） */
  defaultConnectionsPath: string
  connectionCount: number
  /** 读取数据源后的提示（例如部分连接的密码无法解密） */
  warning?: string
}

// ======================== 存储路径 ========================

const STORAGE_DIR = homedir() + '/AppData/Roaming/remote-desktop-manager'
const SETTINGS_FILE = STORAGE_DIR + '/settings.json'
const LOCAL_CONNECTIONS_FILE = STORAGE_DIR + '/connections.json'

/**
 * 统一密码加密方式：共享模式下用团队密码加密（可跨机器解密），
 * 本机模式使用调用方传入的加密函数（当前为明文，见 crypto.encryptPassword）。
 */
function makeEncoder(fallback: (pwd: string) => string): (pwd: string) => string {
  return (pwd: string) => {
    if (!pwd) return ''
    return isSharedMode() ? encryptTeam(pwd) : fallback(pwd)
  }
}

/** 规范化目录：统一反斜杠并去掉尾部多余分隔符 */
function normalizeDir(dir: string): string {
  let d = (dir || '').trim().replace(/\//g, '\\')
  while (d.length > 2 && d.endsWith('\\')) d = d.slice(0, -1)
  return d
}

export type ParsedSource = { type: 'http'; url: string } | { type: 'file'; path: string }

/** 解析数据文件地址：http(s) 远程地址 或 本机/共享文件路径 */
function parseDataSource(src: string): ParsedSource {
  const raw = (src || '').trim()
  if (!raw) return { type: 'file', path: '' }
  if (/^https?:\/\//i.test(raw)) return { type: 'http', url: raw }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) throw new Error('不支持的数据文件地址协议: ' + raw)
  // 形如 host:port/path 或 host/path 且不含反斜杠、非盘符 → 视为 http 地址（自动补 http://）
  if (!raw.includes('\\') && raw.includes('/') && !/^[a-zA-Z]:[\\/]/.test(raw)) {
    return { type: 'http', url: 'http://' + raw }
  }
  return { type: 'file', path: normalizeDir(raw) }
}

/** 由解析结果得到具体数据文件路径：目录自动追加 connections.json，.json 结尾视为文件本身 */
function toDataFilePath(parsed: ParsedSource): string {
  if (parsed.type === 'http') return parsed.url
  const p = parsed.path
  if (!p) return ''
  if (/\.json$/i.test(p)) return p
  return p.replace(/\\+$/, '') + '\\connections.json'
}

/** 当前数据源对应的数据文件位置 */
function getDataFileTarget(): string {
  return toDataFilePath(parseDataSource(settingsCache.sharedDir))
}

/** 由目录输入得到本机数据文件路径：空 → 默认数据目录；目录 → 追加 connections.json */
function localFileFor(dirInput: string): string {
  const dir = normalizeDir(dirInput || '')
  if (!dir) return LOCAL_CONNECTIONS_FILE
  return toDataFilePath(parseDataSource(dir))
}

/** 当前本机模式使用的数据文件路径 */
function getLocalConnectionsPath(): string {
  return localFileFor(settingsCache.localDir || '')
}

function getConnectionsPath(): string {
  if (settingsCache.dataMode === 'shared' && settingsCache.sharedDir.trim()) {
    return getDataFileTarget()
  }
  return getLocalConnectionsPath()
}

/** 当前数据源是否为 http 远程地址 */
function isHttpSource(): boolean {
  if (!isSharedMode()) return false
  try {
    return parseDataSource(settingsCache.sharedDir).type === 'http'
  } catch {
    return false
  }
}

/** 当前是否共享模式 */
export function isSharedMode(): boolean {
  return settingsCache.dataMode === 'shared' && normalizeDir(settingsCache.sharedDir).length > 0
}

// ======================== 内部状态 ========================

let connectionsCache: Connection[] = []
let settingsCache: TraySettings = defaultSettings()
let isInitialized = false

/** 共享同步：文件监听与轮询 */
let fileWatcher: FSWatcher | null = null
let pollTimer: NodeJS.Timeout | null = null
/** 本机最近一次写入的内容指纹，用于跳过自己触发的变更通知 */
let lastWrittenContent = ''

/** 数据源外层容器：读到导出格式 { version, count, connections } 时记录，写回时保留 */
let outerShape: Record<string, unknown> | null = null
/** 最近一次读取数据源得到的提示信息 */
let sourceWarning = ''
/** 变更通知回调（ipcHandlers 注册后广播到渲染进程） */
let changeListener: (() => void) | null = null

/** 注册连接数据变更回调 */
export function onConnectionsChanged(fn: () => void): void {
  changeListener = fn
}

function emitConnectionsChanged(): void {
  syncLog('广播 connection:changed 给渲染层' + (changeListener ? '' : '（无监听者!）'))
  try {
    changeListener?.()
  } catch (e) {
    syncLog('变更通知失败: ' + (e as Error).message)
    console.warn('[store] 变更通知失败:', (e as Error).message)
  }
}

// ======================== 辅助函数 ========================

async function ensureStoreDir(): Promise<void> {
  try {
    await access(STORAGE_DIR)
  } catch {
    await mkdir(STORAGE_DIR, { recursive: true })
    console.log('📁 创建存储目录:', STORAGE_DIR)
  }
}

function toDisplay(conn: Connection): ConnectionDisplay {
  return {
    id: conn.id,
    clientName: conn.clientName,
    group: (conn.group || '').trim(),
    serverType: conn.serverType || 'windows',
    ipAddress: conn.ipAddress,
    port: conn.port,
    username: conn.username,
    hasPassword: conn.encryptedPassword.length > 0,
    bastionHosts: conn.bastionHosts || [],
    cloudInstanceId: conn.cloudInstanceId || '',
    cloudRegion: conn.cloudRegion || '',
    cloudSecretId: conn.cloudSecretId || '',
    hasCloudSecretKey: (conn.encryptedCloudSecretKey || '').length > 0,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt
  }
}

/** 丢弃历史版本残留的跨账号角色字段（本版本已不再使用，下次写回时自动清掉） */
function stripLegacyCloudFields(list: Connection[]): Connection[] {
  let changed = false
  const out = list.map((c) => {
    if (c && Object.prototype.hasOwnProperty.call(c, 'cloudRoleArn')) {
      changed = true
      const { cloudRoleArn: _legacy, ...rest } = c as Connection & { cloudRoleArn?: string }
      return rest as Connection
    }
    return c
  })
  return changed ? out : list
}

/**
 * 解析连接数据，兼容两种容器：
 * - 数组：数据源标准格式 [ {...}, {...} ]
 * - 对象：软件「导出」文件格式 { version, exportedAt, count, connections: [...] }
 * 读到对象格式时记下外层字段，写回时原样保留。
 */
function parseConnections(raw: string): Connection[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      outerShape = null
      return stripLegacyCloudFields(parsed as Connection[])
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (Array.isArray(obj.connections)) {
        const rest: Record<string, unknown> = { ...obj }
        delete rest.connections
        delete rest.count
        delete rest.exportedAt
        outerShape = Object.keys(rest).length > 0 ? rest : { version: '2.1' }
        return stripLegacyCloudFields(obj.connections as Connection[])
      }
    }
    return []
  } catch {
    return []
  }
}

/**
 * 解析远端数据，并把外部密码格式归一化：
 * 导出文件里的 portable 密文、旧版本机密文 → 团队加密格式
 */
function parseRemote(raw: string): Connection[] {
  const list = parseConnections(raw)
  if (!isSharedMode()) return list // 本机模式保持原样，不做密码转换
  const pwd = getTeamPassword()
  if (!pwd) return list

  const needsWork = list.some((c) => c.encryptedPassword && !c.encryptedPassword.startsWith('team:'))
  if (!needsWork) {
    sourceWarning = ''
    return list
  }

  const norm = normalizeImportedPasswords(list, pwd)
  if (norm.unresolved > 0) {
    sourceWarning = `有 ${norm.unresolved} 条连接的密码无法自动解密（文件由「导出」功能生成）——请编辑这些连接重新填写密码`
    console.warn('[store]', sourceWarning)
  } else {
    sourceWarning = ''
  }
  return norm.connections
}

/** 序列化连接数据；数据源原本是导出格式时，写回仍保持该格式 */
function serializeConnections(): string {
  const list = connectionsCache
  if (!outerShape) return JSON.stringify(list, null, 2)
  return JSON.stringify(
    {
      ...outerShape,
      exportedAt: new Date().toISOString(),
      count: list.length,
      connections: list
    },
    null,
    2
  )
}

// ======================== 远程数据文件读写（http/https） ========================

interface HttpResult {
  status: number
  text: string
}

/** 极简 http 客户端：支持跟随重定向，用于读取/写回远程数据文件 */
function doHttp(url: string, method: 'GET' | 'PUT', body: string | null, redirects = 0): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      reject(new Error('数据文件地址格式不正确: ' + url))
      return
    }
    const mod = (u.protocol === 'https:' ? https : http) as typeof http
    const req = mod.request(
      u,
      {
        method,
        headers: body
          ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }
          : {},
        timeout: 10000
      },
      (res) => {
        const st = res.statusCode || 0
        const loc = res.headers.location
        if ([301, 302, 303, 307, 308].includes(st) && loc && redirects < 4) {
          res.resume()
          doHttp(new URL(loc, u).toString(), method, body, redirects + 1).then(resolve, reject)
          return
        }
        let data = ''
        res.setEncoding('utf-8')
        res.on('data', (c) => (data += c))
        res.on('end', () => resolve({ status: st, text: data }))
      }
    )
    req.on('timeout', () => req.destroy(new Error('连接服务器超时')))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/** 读取连接数据原始文本：http → GET，文件 → readFile；失败返回 null */
async function readRemoteRaw(): Promise<string | null> {
  const target = getConnectionsPath()
  if (isHttpSource()) {
    try {
      const r = await doHttp(target, 'GET', null)
      if (r.status === 404) return null
      if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
      return r.text
    } catch (e) {
      console.warn('[store] 读取远程数据文件失败:', (e as Error).message)
      return null
    }
  }
  return readFile(target, 'utf-8').catch(() => null)
}

// ======================== 共享文件读写 ========================

/** 重新读取连接数据（共享模式读取最新数据文件） */
async function reloadConnectionsFromDisk(): Promise<void> {
  const data = await readRemoteRaw()
  connectionsCache = data ? parseRemote(data) : []
}

/**
 * 原子写入连接文件：先写进程专属 .tmp 再重命名，并记录指纹
 * - tmp 名带 pid + 随机串：多台设备同时写不会互相覆盖同一个临时文件
 * - rename 在 Windows 上遇到目标被短暂占用会抛 EPERM/EBUSY，做有限重试
 */
async function saveConnectionsToFile(): Promise<void> {
  const content = serializeConnections()
  if (isHttpSource()) {
    const r = await doHttp(getConnectionsPath(), 'PUT', content)
    if (r.status < 200 || r.status >= 300) {
      throw new Error(`写入远程数据文件失败（HTTP ${r.status}）：服务器可能不支持 PUT 上传`)
    }
    lastWrittenContent = content
    return
  }
  const file = getConnectionsPath()
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, content, 'utf-8')

  let lastErr: unknown = null
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await rename(tmp, file)
      lastWrittenContent = content
      return
    } catch (e) {
      lastErr = e
      const code = (e as NodeJS.ErrnoException).code || ''
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code)) break
      await new Promise((r) => setTimeout(r, 60 * (attempt + 1)))
    }
  }
  try { await unlink(tmp) } catch { /* ignore */ }
  throw lastErr instanceof Error ? lastErr : new Error('写入共享数据文件失败')
}

/** 共享写文件锁：最多等待 5 秒 */
async function withFileLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockFile = getConnectionsPath() + '.lock'
  const deadline = Date.now() + 5000
  let lockFd: Awaited<ReturnType<typeof open>> | null = null

  while (Date.now() < deadline) {
    try {
      lockFd = await open(lockFile, 'wx')
      break
    } catch {
      // 陈旧锁（写入方崩溃后残留）：超过 15 秒自动清理
      try {
        const st = await stat(lockFile)
        if (Date.now() - st.mtimeMs > 15000) {
          await unlink(lockFile).catch(() => {})
          continue
        }
      } catch { /* 锁已被释放，继续重试 */ }
      await new Promise((r) => setTimeout(r, 120))
    }
  }
  if (!lockFd) throw new Error('共享数据文件正被其他设备写入，请稍后再试')

  try {
    return await fn()
  } finally {
    try { await lockFd.close() } catch { /* ignore */ }
    try { await unlink(lockFile) } catch { /* ignore */ }
  }
}

/**
 * 共享模式下的「读-改-写」：
 * 加锁 → 重新读最新文件 → 应用变更 → 原子写回
 */
async function mutateShared(mutator: (data: Connection[]) => Connection[]): Promise<void> {
  await withFileLock(async () => {
    await reloadConnectionsFromDisk()
    connectionsCache = mutator(connectionsCache)
    await saveConnectionsToFile()
  })
}

/** 共享写入入口：共享模式走合并写（文件加锁 / 远程读改写），本机模式直接写 */
async function persistMutations(mutator: (data: Connection[]) => Connection[]): Promise<void> {
  if (isSharedMode()) {
    if (isHttpSource()) {
      // 远程地址没有文件锁能力：读最新 → 合并 → PUT 写回（后写者赢）
      await reloadConnectionsFromDisk()
      connectionsCache = mutator(connectionsCache)
      await saveConnectionsToFile()
    } else {
      await mutateShared(mutator)
    }
  } else {
    connectionsCache = mutator(connectionsCache)
    await saveConnectionsToFile()
  }
}

// ======================== 共享模式监听 ========================

function stopSyncWatchers(): void {
  try { fileWatcher?.close() } catch { /* ignore */ }
  fileWatcher = null
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

/** 监听共享文件变化，有变化时重载并通知界面 */
function startSyncWatchers(): void {
  stopSyncWatchers()
  if (!isSharedMode()) return

  const file = getConnectionsPath()
  let debounce: NodeJS.Timeout | null = null

  // 只比较「业务字段」的指纹，忽略 encryptedPassword 的密文差异。
  // 原因：共享模式下 normalizeImportedPasswords 会用随机 salt 重新加密非 team: 密码，
  // 导致同一份数据每次 parse 都可能得到不同的密文字符串；若直接比较整段 JSON，
  // 要么误判为「变了」反复刷新，要么因序列化格式差异漏判。用业务字段指纹最稳。
  const fingerprint = (list: Connection[]): string => JSON.stringify(
    list.map((c) => [
      c.id, c.clientName, (c.group || '').trim(), c.serverType,
      c.ipAddress, c.port, c.username, (c.bastionHosts || []).join('|'),
      c.cloudInstanceId || '', c.cloudRegion || '', c.cloudSecretId || '',
      (c.encryptedCloudSecretKey || '') ? 'k' : '',
      c.createdAt, c.updatedAt
    ])
  )

  const applyRaw = (raw: string | null): void => {
    if (raw === null) return
    // HTTP 源：服务端返回的内容会被其他客户端重新序列化，lastWrittenContent 指纹不可靠，
    // 仅文件源用它跳过自己写入；这里统一用业务字段指纹判断，避免漏刷新。
    const parsed = parseRemote(raw)
    const nextFp = fingerprint(parsed)
    if (nextFp === fingerprint(connectionsCache)) return // 业务内容没变
    syncLog('检测到共享数据变化: ' + connectionsCache.length + ' -> ' + parsed.length + ' 条')
    connectionsCache = parsed
    console.log('[store] 共享数据已更新，当前', parsed.length, '条连接')
    emitConnectionsChanged()
  }

  if (isHttpSource()) {
    // 远程地址：无文件监听能力，轮询（2 秒，加快其它设备修改后的感知速度）
    pollTimer = setInterval(() => {
      void readRemoteRaw().then(applyRaw)
    }, 2000)
    syncLog('已开启远程数据轮询(2s): ' + file)
    console.log('[store] 已开启远程数据轮询:', file)
    return
  }

  const checkNow = async (): Promise<void> => {
    try {
      applyRaw(await readFile(file, 'utf-8'))
    } catch { /* 文件暂时不可读，忽略 */ }
  }
  syncLog('已开启共享文件监听+轮询: ' + file)

  try {
    fileWatcher = watch(file, () => {
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => void checkNow(), 400)
    })
    console.log('[store] 已开启共享数据监听:', file)
  } catch (e) {
    console.warn('[store] 共享文件监听失败（轮询兜底）:', (e as Error).message)
  }

  // 轮询兜底：部分网络盘 watch 事件不可靠
  pollTimer = setInterval(() => void checkNow(), 5000)
}

// ======================== 初始化 ========================

export async function initStore(): Promise<void> {
  await ensureStoreDir()

  // 先读设置（决定数据模式），再读连接
  const settingsData = await readFile(SETTINGS_FILE, 'utf-8').catch(() => null)
  let loadedFromFile = false
  if (settingsData) {
    try {
      const parsed = JSON.parse(settingsData)
      settingsCache = { ...defaultSettings(), ...parsed }
      loadedFromFile = true
      const brief = { ...settingsCache, teamKeyEncrypted: settingsCache.teamKeyEncrypted ? '***' : '' }
      console.log('📁 从文件加载设置:', brief)
      // 老版本配置一次性迁移到新的内置默认密码（其余个性化配置保持不变）
      if (!parsed || Number(parsed.defaultsVersion || 0) < DEFAULTS_VERSION) {
        const builtinDefaultCipher = defaultPasswordCipher()
        if (builtinDefaultCipher) settingsCache.defaultPasswordEncrypted = builtinDefaultCipher
        settingsCache.defaultsVersion = DEFAULTS_VERSION
        await writeFile(SETTINGS_FILE, JSON.stringify(settingsCache, null, 2), 'utf-8').catch(() => {})
        console.log('📁 已将默认连接密码更新为新版内置默认值')
      }
    } catch {
      settingsCache = defaultSettings()
    }
  } else {
    settingsCache = defaultSettings()
    await writeFile(SETTINGS_FILE, JSON.stringify(settingsCache, null, 2), 'utf-8').catch(() => {})
  }
  if (!loadedFromFile && !settingsCache.defaultsVersion) {
    settingsCache.defaultsVersion = DEFAULTS_VERSION
  }

  // 共享数据加密：统一使用内置密钥，用户无需再输入团队密码
  // 历史版本若保存过用户自设的团队密码，登记为候选口令，保证旧数据仍能解密
  if (settingsCache.teamKeyEncrypted) {
    try {
      const v = settingsCache.teamKeyEncrypted
      const legacy = v.startsWith('b64:')
        ? Buffer.from(v.slice(4), 'base64').toString('utf-8')
        : safeStorage.decryptString(Buffer.from(v, 'base64'))
      if (legacy) {
        setLegacyTeamPasswords([legacy])
        console.log('[store] 已登记旧团队密码（用于兼容解密历史共享数据）')
      }
    } catch (e) {
      console.warn('[store] 旧团队密码读取失败:', (e as Error).message)
    }
  }
  useBuiltinTeamKey()

  await reloadConnectionsFromDisk()
  console.log('📁 加载连接数据:', connectionsCache.length, '条，模式:', isSharedMode() ? '共享文件夹' : '本机')

  startSyncWatchers()

  isInitialized = true
  console.log('📁 数据存储已初始化')
}

function checkInitialized(): void {
  if (!isInitialized) {
    throw new Error('Store 尚未初始化，请先调用 initStore()')
  }
}

// ======================== 连接操作 ========================

export function getAllConnections(): ConnectionDisplay[] {
  checkInitialized()
  return connectionsCache.map(toDisplay)
}

/**
 * 强制从磁盘重读后返回列表。
 * 用于 connection:list：无论本机缓存是否过期（多实例 / 其它设备刚写入），
 * 都以磁盘上的最新数据为准。
 */
export async function getAllConnectionsFresh(): Promise<ConnectionDisplay[]> {
  checkInitialized()
  await reloadConnectionsFromDisk()
  return connectionsCache.map(toDisplay)
}

export function getRawConnections(): Connection[] {
  checkInitialized()
  return [...connectionsCache]
}

export function getConnectionById(id: string): Connection | undefined {
  checkInitialized()
  return connectionsCache.find((c) => c.id === id)
}

export async function saveConnection(
  input: CreateConnectionInput,
  encryptPassword: (plaintext: string) => string
): Promise<ConnectionDisplay> {
  checkInitialized()

  const now = new Date().toISOString()
  const cloudInstanceId = (input.cloudInstanceId || '').trim()
  const cloudSecretId = (input.cloudSecretId || '').trim()
  const newConnection: Connection = {
    id: randomUUID(),
    clientName: input.clientName.trim(),
    group: (input.group || '').trim(),
    serverType: input.serverType === 'linux' ? 'linux' : 'windows',
    ipAddress: input.ipAddress.trim(),
    port: input.port,
    username: input.username.trim(),
    encryptedPassword: input.password ? makeEncoder(encryptPassword)(input.password) : '',
    bastionHosts: input.bastionHosts || [],
    cloudInstanceId,
    cloudRegion: (input.cloudRegion || '').trim(),
    cloudSecretId,
    encryptedCloudSecretKey:
      cloudInstanceId && cloudSecretId && input.cloudSecretKey
        ? makeEncoder(encryptPassword)(input.cloudSecretKey)
        : '',
    createdAt: now,
    updatedAt: now
  }

  await persistMutations((data) => {
    const idx = data.findIndex((c) => c.id === newConnection.id)
    if (idx >= 0) {
      const next = [...data]
      next[idx] = newConnection
      return next
    }
    return [...data, newConnection]
  })

  console.log(`✅ 新增连接: ${newConnection.clientName} (${newConnection.ipAddress})`)
  return toDisplay(newConnection)
}

export async function updateConnection(
  input: UpdateConnectionInput,
  encryptPassword: (plaintext: string) => string
): Promise<ConnectionDisplay | null> {
  checkInitialized()

  const holder: { value: Connection | null } = { value: null }

  await persistMutations((data) => {
    const index = data.findIndex((c) => c.id === input.id)
    if (index === -1) return data

    const existing = data[index]
    const nextCloudInstanceId = input.cloudInstanceId !== undefined
      ? String(input.cloudInstanceId).trim()
      : (existing.cloudInstanceId || '')
    const nextCloudRegion = input.cloudRegion !== undefined
      ? String(input.cloudRegion).trim()
      : (existing.cloudRegion || '')
    const nextCloudSecretId = input.cloudSecretId !== undefined
      ? String(input.cloudSecretId).trim()
      : (existing.cloudSecretId || '')
    // 未填实例 ID 或 SecretId 时视为未启用云功能，一并清掉旧密钥，避免残留
    const cloudDisabled = !nextCloudInstanceId || !nextCloudSecretId
    let nextCloudSecretKey = existing.encryptedCloudSecretKey || ''
    if (cloudDisabled) {
      nextCloudSecretKey = ''
    } else if (input.cloudSecretKey) {
      // 留空表示不修改已保存的 SecretKey
      nextCloudSecretKey = makeEncoder(encryptPassword)(input.cloudSecretKey)
    }
    const updated: Connection = {
      ...existing,
      clientName: input.clientName !== undefined ? input.clientName.trim() : existing.clientName,
      group: input.group !== undefined ? (input.group || '').trim() : (existing.group || ''),
      serverType: input.serverType !== undefined ? (input.serverType === 'linux' ? 'linux' : 'windows') : existing.serverType,
      ipAddress: input.ipAddress !== undefined ? input.ipAddress.trim() : existing.ipAddress,
      port: input.port !== undefined ? input.port : existing.port,
      username: input.username !== undefined ? input.username.trim() : existing.username,
      encryptedPassword:
        input.password !== undefined
          ? input.password
            ? makeEncoder(encryptPassword)(input.password)
            : ''
          : existing.encryptedPassword,
      bastionHosts: input.bastionHosts !== undefined ? input.bastionHosts : (existing.bastionHosts || []),
      cloudInstanceId: nextCloudInstanceId,
      cloudRegion: cloudDisabled ? '' : nextCloudRegion,
      cloudSecretId: cloudDisabled ? '' : nextCloudSecretId,
      encryptedCloudSecretKey: cloudDisabled ? '' : nextCloudSecretKey,
      updatedAt: new Date().toISOString()
    }

    const next = [...data]
    next[index] = updated
    holder.value = updated
    return next
  })

  const result = holder.value
  if (!result) return null

  console.log(`✅ 更新连接: ${result.clientName} (${result.ipAddress})`)
  return toDisplay(result)
}

export async function deleteConnection(id: string): Promise<boolean> {
  checkInitialized()

  const holder: { value: Connection | null } = { value: null }

  await persistMutations((data) => {
    const found = data.find((c) => c.id === id)
    if (!found) return data
    holder.value = found
    return data.filter((c) => c.id !== id)
  })

  const deleted = holder.value
  if (!deleted) return false

  console.log(`🗑️ 删除连接: ${deleted.clientName} (${deleted.ipAddress})`)
  return true
}

/**
 * 调整连接顺序（分组内拖拽排序）
 *
 * ids 为该分组连接的目标顺序。实现采用「占位替换」：
 * 把这些记录依次填回它们原本在数组中的位置，其它记录位置不动。
 * 因此：
 * - 分组内的相对顺序被改写成 ids 的顺序（列表按数组顺序分组渲染）
 * - 其它分组的位置不受影响，多端并发新增/删除也不会被整体打乱
 * 未知 id 会被忽略；顺序本就一致时不写盘，避免无意义 IO 与轮询误报。
 */
export async function reorderConnections(ids: string[]): Promise<number> {
  checkInitialized()

  const ordered: string[] = []
  for (const id of ids) {
    if (typeof id === 'string' && id && !ordered.includes(id)) ordered.push(id)
  }
  if (ordered.length < 2) return 0

  let changed = 0
  await persistMutations((data) => {
    const idSet = new Set(ordered)
    const byId = new Map(data.map((c) => [c.id, c] as const))
    const sequence = ordered.filter((id) => byId.has(id)).map((id) => byId.get(id)!)
    if (sequence.length < 2) return data

    const slots: number[] = []
    data.forEach((c, i) => { if (idSet.has(c.id)) slots.push(i) })
    if (slots.length !== sequence.length) return data

    const sameOrder = slots.every((slot, i) => data[slot].id === sequence[i].id)
    if (sameOrder) return data

    const next = [...data]
    slots.forEach((slot, i) => { next[slot] = sequence[i] })
    changed = sequence.length
    return next
  })

  if (changed > 0) console.log(`↕️ 调整连接顺序: ${changed} 条`)
  return changed
}

export async function batchImportConnections(
  items: Array<{
    clientName: string
    group?: string
    serverType?: ServerType
    ipAddress: string
    port: number
    username: string
    bastionHosts?: string[]
    encryptedPassword?: string
    cloudInstanceId?: string
    cloudRegion?: string
    cloudSecretId?: string
    encryptedCloudSecretKey?: string
  }>,
  reencryptPassword?: (portableEncrypted: string) => string
): Promise<ConnectionDisplay[]> {
  checkInitialized()

  const results: ConnectionDisplay[] = []
  const now = new Date().toISOString()

  const newConns: Connection[] = []
  for (const item of items) {
    let encryptedPassword = ''
    if (item.encryptedPassword && reencryptPassword) {
      try {
        encryptedPassword = makeEncoder(reencryptPassword)(item.encryptedPassword)
      } catch (e) {
        console.warn(`⚠️ 密码解密失败: ${item.clientName}, 跳过密码`)
        encryptedPassword = ''
      }
    }

    const cloudInstanceId = (item.cloudInstanceId || '').trim()
    const cloudSecretId = (item.cloudSecretId || '').trim()
    let encryptedCloudSecretKey = ''
    if (item.encryptedCloudSecretKey && reencryptPassword && cloudInstanceId && cloudSecretId) {
      try {
        encryptedCloudSecretKey = makeEncoder(reencryptPassword)(item.encryptedCloudSecretKey)
      } catch (e) {
        console.warn(`⚠️ 云密钥解密失败: ${item.clientName}, 跳过云密钥`)
        encryptedCloudSecretKey = ''
      }
    }

    const conn: Connection = {
      id: randomUUID(),
      clientName: (item.clientName || '').trim(),
      group: (item.group || '').trim(),
      serverType: item.serverType === 'linux' ? 'linux' : 'windows',
      ipAddress: (item.ipAddress || '').trim(),
      port: item.port || 3389,
      username: (item.username || '').trim(),
      encryptedPassword,
      bastionHosts: item.bastionHosts || [],
      cloudInstanceId,
      cloudRegion: (item.cloudRegion || '').trim(),
      cloudSecretId,
      encryptedCloudSecretKey,
      createdAt: now,
      updatedAt: now
    }
    newConns.push(conn)
    results.push(toDisplay(conn))
  }

  await persistMutations((data) => [...data, ...newConns])
  console.log(`✅ 批量导入连接: ${results.length} 条`)
  return results
}

// ======================== 数据源切换（本机 ⇄ 共享文件夹） ========================

export interface SetDataSourceInput {
  mode: DataMode
  sharedDir: string
  /** 本机模式的数据文件目录（空 = 默认数据目录） */
  localDir?: string
  teamPassword: string
}

/** 团队密码加密保存到本机设置 */
function encryptTeamKeyForLocal(pwd: string): string {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(pwd).toString('base64')
    }
  } catch { /* ignore */ }
  return 'b64:' + Buffer.from(pwd, 'utf-8').toString('base64')
}

/**
 * 切换数据源
 * - 切到共享：目录不存在则创建；共享文件已存在则采用共享数据（校验团队密码），不存在则把本机数据迁移过去（团队密码加密）
 * - 切回本机：把共享数据解密回本机格式写入本机文件
 */
export async function setDataSource(input: SetDataSourceInput): Promise<DataSourceInfo> {
  checkInitialized()

  const mode: DataMode = input.mode === 'shared' ? 'shared' : 'local'
  const sharedInput = (input.sharedDir || '').trim()
  const localInput = (input.localDir || '').trim()
  const ds: ParsedSource = parseDataSource(sharedInput)

  if (mode === 'shared' && !sharedInput) {
    throw new Error('请填写数据文件地址')
  }

  // 共享数据里的连接密码用内置密钥加密，无需用户输入团队密码
  const prevTeamPassword = getTeamPassword()
  useBuiltinTeamKey()
  const teamPassword = getTeamPassword()

  try {
    if (mode === 'shared' && ds.type === 'http') {
      // 远程数据文件：GET 校验/迁移，写入用 PUT
      let r: HttpResult
      try {
        r = await doHttp(ds.url, 'GET', null)
      } catch (e) {
        throw new Error('无法访问数据文件地址：' + (e as Error).message)
      }

      if (r.status === 404 || (r.status >= 200 && r.status < 300 && !r.text.trim())) {
        if (settingsCache.dataMode === 'shared') {
          // 从一个团队数据文件切到另一个尚不存在的团队文件：新建空文件，不能把当前团队的连接带过去
          const content = '[]'
          const pr = await doHttp(ds.url, 'PUT', content)
          if (pr.status < 200 || pr.status >= 300) {
            throw new Error(`目标团队数据文件不存在，且服务器不支持写入（HTTP ${pr.status}）`)
          }
          connectionsCache = []
          lastWrittenContent = content
          console.log('[store] 目标团队数据文件不存在，已新建空数据文件:', ds.url)
        } else {
          // 本机模式首次切到共享：迁移本机数据并上传
          const migrated = connectionsCache.map((c) => ({
            ...c,
            encryptedPassword: c.encryptedPassword ? reencryptForShared(c.encryptedPassword) : '',
            encryptedCloudSecretKey: c.encryptedCloudSecretKey ? reencryptForShared(c.encryptedCloudSecretKey) : ''
          }))
          const content = JSON.stringify(migrated, null, 2)
          const pr = await doHttp(ds.url, 'PUT', content)
          if (pr.status < 200 || pr.status >= 300) {
            throw new Error(`远端为空但服务器不支持写入（HTTP ${pr.status}），无法创建数据文件`)
          }
          connectionsCache = migrated
          lastWrittenContent = content
          console.log('[store] 本机数据已上传到远程数据文件:', migrated.length, '条')
        }
      } else if (r.status >= 200 && r.status < 300) {
        const rawList = parseConnections(r.text)
        if (!verifyTeamPassword(rawList, teamPassword)) {
          throw new Error('数据文件里的连接密码由其他加密口令生成，无法解密。请让原电脑重新保存一次数据文件，或把这些连接的密码重填')
        }
        // 兼容「导出」文件：portable / 旧版密文统一升级为团队加密
        const norm = normalizeImportedPasswords(rawList, teamPassword)
        connectionsCache = norm.connections
        if (norm.upgraded > 0) {
          const content = serializeConnections()
          try {
            const pr = await doHttp(ds.url, 'PUT', content)
            if (pr.status >= 200 && pr.status < 300) {
              lastWrittenContent = content
              console.log(`[store] 已将 ${norm.upgraded} 条连接的密码升级为团队加密并回写数据文件`)
            } else {
              console.warn(`[store] 升级回写失败（HTTP ${pr.status}），本次以只读方式使用`)
            }
          } catch (e) {
            console.warn('[store] 升级回写失败:', (e as Error).message)
          }
        }
        sourceWarning = norm.unresolved > 0
          ? `有 ${norm.unresolved} 条连接的密码无法自动解密（文件由「导出」功能生成）——请编辑这些连接重新填写密码`
          : ''
        console.log('[store] 采用远程数据文件已有数据:', norm.connections.length, '条')
      } else {
        throw new Error(`读取数据文件失败（HTTP ${r.status}）`)
      }
    } else if (mode === 'shared') {
      // 共享路径：目录可写性验证
      // 注意：这里必须用本次输入解析出的路径，getDataFileTarget() 读的是尚未更新的 settingsCache
      const dataFile = toDataFilePath(ds)
      if (!dataFile) throw new Error('请填写数据文件地址')
      let dirPath = dataFile.slice(0, Math.max(dataFile.lastIndexOf('\\'), 0))
      if (!dirPath) dirPath = '.'
      else if (/^[a-zA-Z]:$/.test(dirPath)) dirPath += '\\'
      try {
        await access(dirPath)
      } catch {
        await mkdir(dirPath, { recursive: true })
      }
      const probe = dirPath + '\\.rdm_probe_' + randomUUID().slice(0, 6)
      try {
        await writeFile(probe, 'ok', 'utf-8')
        await unlink(probe)
      } catch {
        throw new Error('共享目录不可写：' + dirPath)
      }

      const existingRaw = await readFile(dataFile, 'utf-8').catch(() => null)

      if (existingRaw !== null) {
        // 共享数据已存在：校验团队密码后采用它
        const parsedExisting = parseRemote(existingRaw)
        if (!verifyTeamPassword(parsedExisting, teamPassword)) {
          throw new Error('数据文件里的连接密码由其他加密口令生成，无法解密。请让原电脑重新保存一次数据文件，或把这些连接的密码重填')
        }
        // 从本机模式切到已有共享文件时 isSharedMode() 尚未生效，parseRemote 不会归一化；
        // 这里补一次，把明文 / 旧版密文统一转成 team: 加密（密码与腾讯云 SecretKey 都处理）并回写
        const norm = normalizeImportedPasswords(parsedExisting, teamPassword)
        connectionsCache = norm.connections
        if (norm.unresolved > 0) {
          sourceWarning = `有 ${norm.unresolved} 条连接的密码或云密钥无法自动解密——请编辑这些连接重新填写`
        }
        if (norm.upgraded > 0) {
          try {
            await writeFile(dataFile, serializeConnections(), 'utf-8')
          } catch (e) {
            console.warn('[store] 共享数据归一化回写失败:', (e as Error).message)
          }
        }
        console.log('[store] 采用共享数据文件已有数据:', norm.connections.length, '条')
      } else if (settingsCache.dataMode === 'shared') {
        // 已处于共享模式时切换到另一个不存在的共享文件：新建空文件，不迁移当前团队数据
        const content = '[]'
        await writeFile(dataFile, content, 'utf-8')
        connectionsCache = []
        lastWrittenContent = content
        console.log('[store] 目标团队数据文件不存在，已新建空数据文件:', dataFile)
      } else {
        // 共享位置为空（首次从本机切换）：迁移本机数据（密码转团队加密）
        const migrated = connectionsCache.map((c) => ({
          ...c,
          encryptedPassword: c.encryptedPassword ? reencryptForShared(c.encryptedPassword) : '',
          encryptedCloudSecretKey: c.encryptedCloudSecretKey ? reencryptForShared(c.encryptedCloudSecretKey) : ''
        }))
        const content = JSON.stringify(migrated, null, 2)
        await writeFile(dataFile, content, 'utf-8')
        connectionsCache = migrated
        lastWrittenContent = content
        console.log('[store] 本机数据已迁移到共享数据文件:', migrated.length, '条')
      }
    } else {
      // 本机存储：数据文件目录可自定义（空 = 默认数据目录），也可从共享模式切回
      const localTarget = localFileFor(localInput)
      const prevLocalTarget = getLocalConnectionsPath()
      const converting = settingsCache.dataMode === 'shared'
      const movingDir = localTarget !== prevLocalTarget

      if (movingDir) {
        // 目标目录：不存在则创建，并做可写性探测
        let localDirPath = localTarget.slice(0, Math.max(localTarget.lastIndexOf('\\'), 0))
        if (!localDirPath) localDirPath = '.'
        else if (/^[a-zA-Z]:$/.test(localDirPath)) localDirPath += '\\'
        try {
          await access(localDirPath)
        } catch {
          try {
            await mkdir(localDirPath, { recursive: true })
          } catch {
            throw new Error('数据文件目录不存在且无法创建：' + localDirPath)
          }
        }
        const probe = localDirPath.replace(/\\+$/, '') + '\\.rdm_probe_' + randomUUID().slice(0, 6)
        try {
          await writeFile(probe, 'ok', 'utf-8')
          await unlink(probe)
        } catch {
          throw new Error('数据文件目录不可写：' + localDirPath)
        }
      }

      // 目标位置已有数据文件：先备份，避免覆盖造成不可逆丢失
      let existingRaw: string | null = null
      let existingList: Connection[] = []
      if (movingDir) {
        existingRaw = await readFile(localTarget, 'utf-8').catch(() => null)
        existingList = existingRaw ? parseConnections(existingRaw) : []
        if (existingRaw !== null) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const bak = localTarget.replace(/\.json$/i, '') + '.backup-' + stamp + '.json'
          await writeFile(bak, existingRaw, 'utf-8').catch(() => { /* ignore */ })
          console.log('[store] 目标位置已有数据文件，已备份:', bak)
        }
      }

      if (movingDir && connectionsCache.length === 0 && existingList.length > 0) {
        // 本机当前没有任何连接：直接采用目标目录里已有的数据
        connectionsCache = existingList
        console.log('[store] 采用本机数据文件已有数据:', existingList.length, '条')
      } else if (converting || movingDir) {
        // 以「当前连接」为准写入目标位置（团队密文转回本机格式）
        let localData: Connection[]
        try {
          localData = connectionsCache.map((c) => ({
            ...c,
            encryptedPassword: c.encryptedPassword ? reencryptForLocal(c.encryptedPassword) : '',
            encryptedCloudSecretKey: c.encryptedCloudSecretKey ? reencryptForLocal(c.encryptedCloudSecretKey) : ''
          }))
        } catch (e) {
          throw new Error(`写入本机数据文件失败：${(e as Error).message}`)
        }
        const content = JSON.stringify(localData, null, 2)
        await writeFile(localTarget, content, 'utf-8')
        connectionsCache = localData
        lastWrittenContent = content
        console.log('[store] 连接数据已写入本机文件:', localTarget, localData.length, '条')
      }
    }
  } catch (e) {
    // 失败时回滚内存中的团队密码，避免后续写入用错密钥
    setTeamPassword(prevTeamPassword)
    throw e
  }

  // 切回本机时忘掉远端的外层格式，避免本机文件被写成导出格式
  if (mode === 'local') outerShape = null

  // 更新设置并持久化
  settingsCache = {
    ...settingsCache,
    dataMode: mode,
    sharedDir: mode === 'shared' ? (ds.type === 'http' ? ds.url : normalizeDir(sharedInput)) : settingsCache.sharedDir,
    localDir: mode === 'local' ? normalizeDir(localInput) : settingsCache.localDir,
    teamKeyEncrypted: ''
  }
  await saveSettingsToFile()

  useBuiltinTeamKey()

  stopSyncWatchers()
  startSyncWatchers()
  emitConnectionsChanged()

  return getDataSource()
}

// ======================== 全局默认连接密码 ========================

/** 是否已设置全局默认密码 */
export function hasDefaultPassword(): boolean {
  return (settingsCache.defaultPasswordEncrypted || '').length > 0
}

/** 读取全局默认密码（解密失败返回空串） */
export function getDefaultPassword(): string {
  const v = settingsCache.defaultPasswordEncrypted || ''
  if (!v) return ''
  try {
    if (v.startsWith('b64:')) {
      return Buffer.from(v.slice(4), 'base64').toString('utf-8')
    }
    return safeStorage.decryptString(Buffer.from(v, 'base64'))
  } catch (e) {
    console.warn('[store] 默认密码解密失败:', (e as Error).message)
    return ''
  }
}

/** 保存全局默认密码（本机加密；传空串表示清除） */
export async function setDefaultPassword(password: string): Promise<void> {
  checkInitialized()
  const pwd = (password || '').trim()
  if (!pwd) {
    settingsCache = { ...settingsCache, defaultPasswordEncrypted: '' }
  } else {
    let encrypted: string
    try {
      encrypted = safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(pwd).toString('base64')
        : 'b64:' + Buffer.from(pwd, 'utf-8').toString('base64')
    } catch {
      encrypted = 'b64:' + Buffer.from(pwd, 'utf-8').toString('base64')
    }
    settingsCache = { ...settingsCache, defaultPasswordEncrypted: encrypted }
  }
  await saveSettingsToFile()
}

// ======================== 分组管理 ========================

/** 重命名分组：该分组下所有连接的 group 一起更新 */
export async function renameGroup(oldName: string, newName: string): Promise<number> {
  checkInitialized()
  const from = (oldName || '').trim()
  const to = (newName || '').trim()
  if (!from) throw new Error('原分组名不能为空')
  if (!to) throw new Error('新分组名不能为空')
  if (from === to) return 0

  let changed = 0
  await persistMutations((data) => {
    changed = 0
    return data.map((c) => {
      if ((c.group || '').trim() !== from) return c
      changed++
      return { ...c, group: to, updatedAt: new Date().toISOString() }
    })
  })
  // 同步重命名自定义空分组
  const cg = settingsCache.customGroups || []
  if (cg.includes(from)) {
    settingsCache = { ...settingsCache, customGroups: cg.map((n) => (n === from ? to : n)) }
    await saveSettingsToFile()
  }

  console.log(`✅ 分组重命名: ${from} → ${to}，共 ${changed} 条连接`)
  return changed
}

/** 删除分组：该分组下所有连接移动到「未分组」 */
export async function deleteGroup(name: string): Promise<number> {
  checkInitialized()
  const from = (name || '').trim()
  if (!from) throw new Error('分组名不能为空')

  let changed = 0
  await persistMutations((data) => {
    changed = 0
    return data.map((c) => {
      if ((c.group || '').trim() !== from) return c
      changed++
      return { ...c, group: '', updatedAt: new Date().toISOString() }
    })
  })
  // 同步移除自定义空分组
  const cg = settingsCache.customGroups || []
  if (cg.includes(from)) {
    settingsCache = { ...settingsCache, customGroups: cg.filter((n) => n !== from) }
    await saveSettingsToFile()
  }

  console.log(`✅ 删除分组: ${from}，${changed} 条连接移至未分组`)
  return changed
}

/** 新建空分组（不关联任何连接也保留，持久化在设置中） */
export async function createGroup(name: string): Promise<void> {
  checkInitialized()
  const n = (name || '').trim()
  if (!n) throw new Error('分组名不能为空')
  const cg = settingsCache.customGroups || []
  if (cg.includes(n)) throw new Error(`分组「${n}」已存在`)
  settingsCache = { ...settingsCache, customGroups: [...cg, n] }
  await saveSettingsToFile()
  console.log(`✅ 新建分组: ${n}`)
}

// ======================== 连接查找（带磁盘重试） ========================

/**
 * 按 id 查找连接；内存缓存未命中时从磁盘重读一次再查。
 * 用于自愈「渲染端有、主进程缓存过期」的场景（如另一实例/设备刚写入）。
 */
export async function findConnectionByIdReloading(id: string): Promise<Connection | undefined> {
  checkInitialized()
  const found = connectionsCache.find((c) => c.id === id)
  if (found) return found
  await reloadConnectionsFromDisk()
  return connectionsCache.find((c) => c.id === id)
}

/** 当前数据源信息 */
export function getDataSource(): DataSourceInfo {
  return {
    dataMode: settingsCache.dataMode,
    sharedDir: settingsCache.sharedDir,
    localDir: settingsCache.localDir || '',
    hasTeamKey: hasTeamPassword(),
    connectionsPath: getConnectionsPath(),
    defaultConnectionsPath: LOCAL_CONNECTIONS_FILE,
    connectionCount: connectionsCache.length,
    warning: sourceWarning || undefined
  }
}

// ======================== 设置操作 ========================

async function saveSettingsToFile(): Promise<void> {
  try {
    await writeFile(SETTINGS_FILE, JSON.stringify(settingsCache, null, 2), 'utf-8')
  } catch (error) {
    console.warn('⚠️ 无法保存设置文件:', (error as Error).message)
  }
}

export function getSettings(): TraySettings {
  checkInitialized()
  return { ...settingsCache }
}

export async function updateSettings(settings: Partial<TraySettings>): Promise<TraySettings> {
  checkInitialized()

  Object.assign(settingsCache, settings)
  await saveSettingsToFile()

  const brief = { ...settingsCache, teamKeyEncrypted: settingsCache.teamKeyEncrypted ? '***' : '' }
  console.log(`✅ 更新设置:`, brief)
  return { ...settingsCache }
}
