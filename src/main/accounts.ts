/**
 * 简单账号与权限模块
 *
 * - 登录账号：admin（管理员，全部权限）与管理员创建的子账号（只读用户，只能查看与连接）
 * - 账号文件位置跟随数据源：
 *     · 共享 HTTP 模式：与团队数据文件同目录的 accounts-<数据文件名>.json
 *       （由数据源服务 PUT 自动创建，团队各电脑登录时自动拉取同步）
 *     · 共享文件 / 本机模式：数据文件旁的 accounts-xxx.json / 用户数据目录 accounts.json
 * - 本机额外保存一份账号缓存（accounts-cache.json），服务器暂时不可达时仍可登录
 * - 密码使用 scrypt + 随机盐哈希保存，不落明文
 * - 首次使用（账号文件不存在）自动创建默认管理员 admin / admin123
 */

import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'crypto'
import http from 'http'
import https from 'https'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import { getSettings } from './store'

export type AccountRole = 'admin' | 'user'

export interface AuthUser {
  username: string
  role: AccountRole
}

export interface AccountPublic {
  id: string
  username: string
  role: AccountRole
  createdAt: string
  updatedAt: string
}

interface AccountRecord extends AccountPublic {
  salt: string
  passwordHash: string
}

type Target = { kind: 'http'; url: string } | { kind: 'file'; path: string }

export const DEFAULT_ADMIN_USERNAME = 'admin'
export const DEFAULT_ADMIN_PASSWORD = 'admin123'
const MIN_PASSWORD_LEN = 4
const STORAGE_DIR = join(homedir(), 'AppData', 'Roaming', 'remote-desktop-manager')
const CACHE_FILE = join(STORAGE_DIR, 'accounts-cache.json')

let currentUser: AuthUser | null = null

// ======================== 账号文件位置 ========================

/** 根据当前数据源推导账号文件地址（HTTP 地址或本地文件路径） */
export function getAccountsTarget(): Target {
  let dataMode: string = 'local'
  let sharedDir = ''
  try {
    const s = getSettings()
    dataMode = s.dataMode
    sharedDir = (s.sharedDir || '').trim()
  } catch { /* 设置未就绪时退回本机模式 */ }

  if (dataMode === 'shared' && sharedDir) {
    if (/^https?:\/\//i.test(sharedDir)) {
      try {
        const u = new URL(sharedDir)
        const parts = u.pathname.split('/').filter(Boolean)
        const lastName = parts.length ? decodeURIComponent(parts[parts.length - 1]) : 'DataSource.json'
        const base = lastName.replace(/\.json$/i, '') || 'DataSource'
        const accName = 'accounts-' + base + '.json'
        if (parts.length) parts[parts.length - 1] = accName
        else parts.push(accName)
        u.pathname = '/' + parts.map(encodeURIComponent).join('/')
        return { kind: 'http', url: u.toString() }
      } catch { /* 解析失败退回本机 */ }
    } else {
      // 共享文件路径：数据文件同目录下的 accounts-<文件名>
      let filePath = sharedDir.replace(/\//g, '\\')
      if (!/\.json$/i.test(filePath)) filePath = filePath.replace(/\\+$/, '') + '\\connections.json'
      return { kind: 'file', path: join(dirname(filePath), 'accounts-' + basename(filePath)) }
    }
  }
  return { kind: 'file', path: join(STORAGE_DIR, 'accounts.json') }
}

// ======================== HTTP 工具 ========================

function request(method: 'GET' | 'PUT', url: string, body?: string, timeoutMs = 8000): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      reject(new Error('账号文件地址无效'))
      return
    }
    const isHttps = parsed.protocol === 'https:'
    const mod = isHttps ? https : http
    const req = mod.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers: body
          ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }
          : {}
      },
      (res) => {
        let data = ''
        res.setEncoding('utf-8')
        res.on('data', (c) => { data += c })
        res.on('end', () => resolve({ status: res.statusCode || 0, text: data }))
      }
    )
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

// ======================== 本地缓存 ========================

function writeCache(source: string, list: AccountRecord[]): void {
  try {
    mkdirSync(dirname(CACHE_FILE), { recursive: true })
    writeFileSync(CACHE_FILE, JSON.stringify({ source, accounts: list }), 'utf-8')
  } catch { /* 缓存失败不影响主流程 */ }
}

function readCache(source: string): AccountRecord[] | null {
  try {
    const raw = JSON.parse(readFileSync(CACHE_FILE, 'utf-8')) as { source?: string; accounts?: unknown }
    if (raw && raw.source === source) return sanitizeAccounts(raw.accounts)
  } catch { /* ignore */ }
  return null
}

// ======================== 读写账号 ========================

function sanitizeAccounts(input: unknown): AccountRecord[] {
  if (!Array.isArray(input)) return []
  const out: AccountRecord[] = []
  for (const item of input as any[]) {
    if (!item || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || typeof item.username !== 'string') continue
    if (item.role !== 'admin' && item.role !== 'user') continue
    if (typeof item.salt !== 'string' || typeof item.passwordHash !== 'string') continue
    out.push({
      id: item.id,
      username: item.username,
      role: item.role,
      salt: item.salt,
      passwordHash: item.passwordHash,
      createdAt: String(item.createdAt || ''),
      updatedAt: String(item.updatedAt || '')
    })
  }
  return out
}

async function loadAccounts(target: Target): Promise<AccountRecord[]> {
  if (target.kind === 'http') {
    try {
      const res = await request('GET', target.url)
      if (res.status === 200) {
        const parsed = JSON.parse(res.text) as { accounts?: unknown }
        const list = sanitizeAccounts(parsed?.accounts)
        writeCache(target.url, list)
        return list
      }
      if (res.status !== 404) throw new Error('HTTP ' + res.status)
      // 文件尚未创建：有同源缓存时优先用缓存
      return readCache(target.url) || []
    } catch {
      // 服务器不可达：回退本地缓存
      return readCache(target.url) || []
    }
  }
  try {
    if (existsSync(target.path)) {
      const parsed = JSON.parse(readFileSync(target.path, 'utf-8')) as { accounts?: unknown }
      return sanitizeAccounts(parsed?.accounts)
    }
  } catch (e) {
    console.warn('[accounts] 读取账号文件失败:', (e as Error).message)
  }
  return []
}

async function persistAccounts(target: Target, list: AccountRecord[]): Promise<void> {
  const payload = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), accounts: list }, null, 2)
  if (target.kind === 'http') {
    const res = await request('PUT', target.url, payload)
    if (res.status < 200 || res.status >= 300) throw new Error('保存账号失败：HTTP ' + res.status)
    writeCache(target.url, list)
  } else {
    mkdirSync(dirname(target.path), { recursive: true })
    const tmp = target.path + '.tmp'
    writeFileSync(tmp, payload, 'utf-8')
    renameSync(tmp, target.path)
  }
}

// ======================== 密码哈希 ========================

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 32).toString('hex')
}

function verifyPassword(record: AccountRecord, password: string): boolean {
  try {
    const actual = Buffer.from(hashPassword(password, record.salt), 'hex')
    const expected = Buffer.from(record.passwordHash, 'hex')
    if (actual.length !== expected.length) return false
    return timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

function makeAccount(username: string, password: string, role: AccountRole): AccountRecord {
  const salt = randomBytes(16).toString('hex')
  const now = new Date().toISOString()
  return {
    id: randomUUID(),
    username,
    role,
    salt,
    passwordHash: hashPassword(password, salt),
    createdAt: now,
    updatedAt: now
  }
}

function toPublic(r: AccountRecord): AccountPublic {
  return { id: r.id, username: r.username, role: r.role, createdAt: r.createdAt, updatedAt: r.updatedAt }
}

// ======================== 会话与权限 ========================

export function getCurrentUser(): AuthUser | null {
  return currentUser
}

/** 权限校验：未登录 / 非管理员返回错误文案，管理员返回 null */
export function requireAdmin(): string | null {
  if (!currentUser) return '请先登录'
  if (currentUser.role !== 'admin') return '当前账号为只读账号，仅管理员可执行此操作'
  return null
}

export function logoutAccount(): void {
  currentUser = null
}

/** 查询登录状态；needsBootstrap 表示尚未创建任何账号（首次使用） */
export async function getAuthSession(): Promise<{ user: AuthUser | null; needsBootstrap: boolean }> {
  const target = getAccountsTarget()
  const list = await loadAccounts(target)
  return { user: currentUser, needsBootstrap: list.length === 0 }
}

/** 登录 */
export async function loginAccount(usernameInput: string, passwordInput: string): Promise<{ success: boolean; user?: AuthUser; error?: string }> {
  const target = getAccountsTarget()
  let list = await loadAccounts(target)

  // 首次使用：自动创建默认管理员账号（写入账号文件，团队其它电脑可直接登录）
  if (list.length === 0) {
    const admin = makeAccount(DEFAULT_ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD, 'admin')
    list = [admin]
    try {
      await persistAccounts(target, list)
      console.log(`[accounts] 已初始化默认管理员账号 ${DEFAULT_ADMIN_USERNAME}`)
    } catch (e) {
      console.warn('[accounts] 初始化管理员写入失败（本次仍可本地登录）:', (e as Error).message)
      if (target.kind === 'http') writeCache(target.url, list)
    }
  }

  const username = String(usernameInput || '').trim()
  const password = String(passwordInput || '')
  if (!username || !password) return { success: false, error: '请输入账号和密码' }

  const rec = list.find((a) => a.username.toLowerCase() === username.toLowerCase())
  if (!rec) return { success: false, error: '账号不存在' }
  if (!verifyPassword(rec, password)) return { success: false, error: '密码错误' }

  currentUser = { username: rec.username, role: rec.role }
  console.log(`[accounts] 登录成功: ${rec.username} (${rec.role === 'admin' ? '管理员' : '只读'})`)
  return { success: true, user: currentUser }
}

// ======================== 账号管理（仅管理员） ========================

export async function listAccountsPublic(): Promise<{ success: boolean; data?: AccountPublic[]; error?: string }> {
  const denied = requireAdmin()
  if (denied) return { success: false, error: denied }
  const target = getAccountsTarget()
  const list = await loadAccounts(target)
  return {
    success: true,
    data: list
      .map(toPublic)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.username.localeCompare(b.username))
  }
}

export async function createAccount(input: { username?: string; password?: string; role?: string }): Promise<{ success: boolean; data?: AccountPublic; error?: string }> {
  const denied = requireAdmin()
  if (denied) return { success: false, error: denied }

  const username = String(input?.username || '').trim()
  const password = String(input?.password || '')
  const role: AccountRole = input?.role === 'admin' ? 'admin' : 'user'
  if (!/^[A-Za-z0-9_\u4e00-\u9fa5.-]{2,20}$/.test(username)) {
    return { success: false, error: '用户名需为 2-20 位字母、数字、下划线、点或中文' }
  }
  if (password.length < MIN_PASSWORD_LEN) {
    return { success: false, error: `密码至少 ${MIN_PASSWORD_LEN} 位` }
  }

  const target = getAccountsTarget()
  const list = await loadAccounts(target)
  if (list.some((a) => a.username.toLowerCase() === username.toLowerCase())) {
    return { success: false, error: '该用户名已存在' }
  }
  const rec = makeAccount(username, password, role)
  list.push(rec)
  try {
    await persistAccounts(target, list)
  } catch (e) {
    return { success: false, error: (e as Error).message }
  }
  console.log(`[accounts] 创建账号: ${username} (${role === 'admin' ? '管理员' : '只读'})`)
  return { success: true, data: toPublic(rec) }
}

export async function deleteAccount(idInput: string): Promise<{ success: boolean; error?: string }> {
  const denied = requireAdmin()
  if (denied) return { success: false, error: denied }

  const id = String(idInput || '')
  const target = getAccountsTarget()
  const list = await loadAccounts(target)
  const idx = list.findIndex((a) => a.id === id)
  if (idx < 0) return { success: false, error: '账号不存在' }
  const targetAcc = list[idx]
  if (currentUser && targetAcc.username.toLowerCase() === currentUser.username.toLowerCase()) {
    return { success: false, error: '不能删除当前登录的账号' }
  }
  if (targetAcc.role === 'admin' && list.filter((a) => a.role === 'admin').length <= 1) {
    return { success: false, error: '至少需要保留一个管理员账号' }
  }
  list.splice(idx, 1)
  try {
    await persistAccounts(target, list)
  } catch (e) {
    return { success: false, error: (e as Error).message }
  }
  console.log(`[accounts] 删除账号: ${targetAcc.username}`)
  return { success: true }
}

export async function resetAccountPassword(idInput: string, newPasswordInput: string): Promise<{ success: boolean; error?: string }> {
  const denied = requireAdmin()
  if (denied) return { success: false, error: denied }

  const id = String(idInput || '')
  const newPassword = String(newPasswordInput || '')
  if (newPassword.length < MIN_PASSWORD_LEN) return { success: false, error: `密码至少 ${MIN_PASSWORD_LEN} 位` }

  const target = getAccountsTarget()
  const list = await loadAccounts(target)
  const rec = list.find((a) => a.id === id)
  if (!rec) return { success: false, error: '账号不存在' }
  rec.salt = randomBytes(16).toString('hex')
  rec.passwordHash = hashPassword(newPassword, rec.salt)
  rec.updatedAt = new Date().toISOString()
  try {
    await persistAccounts(target, list)
  } catch (e) {
    return { success: false, error: (e as Error).message }
  }
  console.log(`[accounts] 重置密码: ${rec.username}`)
  return { success: true }
}

export async function changeOwnPassword(oldPasswordInput: string, newPasswordInput: string): Promise<{ success: boolean; error?: string }> {
  if (!currentUser) return { success: false, error: '请先登录' }
  const oldPassword = String(oldPasswordInput || '')
  const newPassword = String(newPasswordInput || '')
  if (!oldPassword) return { success: false, error: '请输入原密码' }
  if (newPassword.length < MIN_PASSWORD_LEN) return { success: false, error: `新密码至少 ${MIN_PASSWORD_LEN} 位` }

  const target = getAccountsTarget()
  const list = await loadAccounts(target)
  const rec = list.find((a) => a.username.toLowerCase() === currentUser!.username.toLowerCase())
  if (!rec) return { success: false, error: '当前账号不存在' }
  if (!verifyPassword(rec, oldPassword)) return { success: false, error: '原密码错误' }
  rec.salt = randomBytes(16).toString('hex')
  rec.passwordHash = hashPassword(newPassword, rec.salt)
  rec.updatedAt = new Date().toISOString()
  try {
    await persistAccounts(target, list)
  } catch (e) {
    return { success: false, error: (e as Error).message }
  }
  console.log(`[accounts] 修改密码: ${rec.username}`)
  return { success: true }
}
