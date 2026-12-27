/**
 * 密码加解密模块
 * 1. safeStorage (DPAPI) 加密：本机绑定，用于本地存储
 * 2. portable AES-256-GCM 加密：口令绑定，用于导入/导出（可跨机器）
 * 3. Windows 登录密码验证：使用 PowerShell Start-Process -Credential
 */

import { safeStorage } from 'electron'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  pbkdf2Sync
} from 'crypto'
import { spawn } from 'child_process'
import { userInfo } from 'os'
import { getBuiltinConfig } from '../shared/defaults'

/**
 * 检查 safeStorage 是否可用
 * safeStorage 在某些环境下不可用（如 Linux 无密钥环、无头环境等）
 */
export function isEncryptionAvailable(): boolean {
  return safeStorage.isEncryptionAvailable()
}

/**
 * 加密明文密码（取消加密，直接返回明文）
 * @param plaintext 明文密码字符串
 * @returns 明文密码（不加密）
 */
export function encryptPassword(plaintext: string): string {
  return plaintext || ''
}

/**
 * 解密密文为明文密码（兼容多种格式）
 * - 'team:' 前缀：团队共享加密（AES-256-GCM，需团队密码）
 * - 其余：本机明文 / 旧版 safeStorage(DPAPI) 密文
 * @param encryptedBase64 密文或明文
 * @returns 明文密码字符串
 */
export function decryptPassword(encryptedBase64: string): string {
  if (!encryptedBase64) return ''

  if (encryptedBase64.startsWith('team:')) {
    const payload = encryptedBase64.slice(5)
    const candidates = [teamPassword, ...legacyTeamPasswords].filter((p) => !!p)
    if (!candidates.length) {
      throw new Error('共享数据加密密钥缺失，无法解密该连接的密码')
    }
    for (const pwd of candidates) {
      try {
        return portableDecrypt(payload, pwd)
      } catch {
        // 换下一个候选口令
      }
    }
    throw new Error('该连接的密码无法解密（可能由其他电脑上的加密口令生成）')
  }

  try {
    const buffer = Buffer.from(encryptedBase64, 'base64')
    const decrypted = safeStorage.decryptString(buffer)
    return decrypted
  } catch {
    return encryptedBase64
  }
}

// ======================== 团队共享加密（多人同步） ========================

/** 共享数据加密口令（内存中持有，用于共享模式下加解密连接密码） */
let teamPassword = ''

/**
 * 内置共享密钥
 *
 * 以前需要用户自己设置「团队密码」，现在改为内置：所有设备用同一个口令，
 * 用户填个数据文件地址就能用，换电脑也能正常解密。
 * 注意：这是「防止文件被直接肉眼阅读」级别，不是强安全——拿到软件本身即可解密。
 * 密钥由构建配置 rdm.config.json 的 teamKey 注入；未配置时使用公开占位口令。
 */
const BUILTIN_TEAM_KEY = getBuiltinConfig().teamKey

/** 历史版本里用户自设的团队密码（仅用于解密旧数据） */
let legacyTeamPasswords: string[] = []

/** 启用内置共享密钥 */
export function useBuiltinTeamKey(): void {
  teamPassword = BUILTIN_TEAM_KEY
}

/** 登记旧团队密码，解密旧数据时依次尝试 */
export function setLegacyTeamPasswords(list: string[]): void {
  legacyTeamPasswords = list.filter((p) => !!p)
}

/** 设置团队密码 */
export function setTeamPassword(pwd: string): void {
  teamPassword = pwd || ''
}

/** 是否已设置团队密码 */
export function hasTeamPassword(): boolean {
  return teamPassword.length > 0
}

/** 读取当前团队密码（仅主进程内部使用） */
export function getTeamPassword(): string {
  return teamPassword
}

/** 用团队密码加密（共享数据中的密码字段，格式 'team:' + portable 密文） */
export function encryptTeam(plaintext: string): string {
  if (!plaintext) return ''
  if (!teamPassword) throw new Error('未设置团队密码，无法写入共享数据')
  return 'team:' + portableEncrypt(plaintext, teamPassword)
}

/**
 * 把任意格式的密码值转换为团队共享加密格式
 * （用于切换到共享模式时迁移本机数据）
 */
export function reencryptForShared(value: string): string {
  if (!value) return ''
  if (value.startsWith('team:')) return value // 已是团队格式
  const plaintext = decryptPassword(value) // 兼容明文 / DPAPI 密文
  return encryptTeam(plaintext)
}

/** 把团队共享加密的密码值转换回本机明文格式（用于切回本机模式） */
export function reencryptForLocal(value: string): string {
  if (!value) return ''
  if (!value.startsWith('team:')) return value
  return decryptPassword(value)
}

/**
 * 校验团队密码是否与共享数据匹配
 * 通过尝试解密数据文件中第一个 'team:' 格式的密码字段判断
 */
export function verifyTeamPassword(connections: Array<{ encryptedPassword?: string }>, pwd: string): boolean {
  const sample = connections.find((c) => c.encryptedPassword?.startsWith('team:'))
  if (!sample) return true // 数据里没有团队加密密码，任何密码都先放行
  try {
    portableDecrypt(sample.encryptedPassword!.slice(5), pwd)
    return true
  } catch {
    return false
  }
}

// ======================== 可移植加密（用于导入/导出） ========================

/**
 * 使用 AES-256-GCM + PBKDF2 对明文进行可移植加密
 * 加密结果与机器无关，只要有口令即可在任何机器上解密
 *
 * 数据格式: base64( salt(32) + iv(16) + ciphertext + tag(16) )
 */
export function portableEncrypt(plaintext: string, passphrase: string): string {
  if (!plaintext) return ''

  const salt = randomBytes(32)
  const iv = randomBytes(16)
  const key = pbkdf2Sync(passphrase, salt, 100000, 32, 'sha256')

  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()])
  const tag = cipher.getAuthTag()

  // salt(32) + iv(16) + ciphertext + tag(16)
  const combined = Buffer.concat([salt, iv, encrypted, tag])
  return combined.toString('base64')
}

/**
 * 解密可移植加密的数据
 */
export function portableDecrypt(encryptedBase64: string, passphrase: string): string {
  if (!encryptedBase64) return ''

  try {
    const data = Buffer.from(encryptedBase64, 'base64')

    const salt = data.subarray(0, 32)
    const iv = data.subarray(32, 48)
    const tag = data.subarray(data.length - 16)
    const ciphertext = data.subarray(48, data.length - 16)

    const key = pbkdf2Sync(passphrase, salt, 100000, 32, 'sha256')

    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return decrypted.toString('utf-8')
  } catch (error) {
    throw new Error(`解密失败（口令可能不正确）: ${(error as Error).message}`)
  }
}

// ======================== 导入数据（导出文件）密码归一化 ========================

/**
 * 归一化结果缓存：'口令|原密文' → 升级后的密码值（null = 解不开）
 *
 * 必须缓存「最终结果」而不只是明文：portableEncrypt 的 salt 是随机的，
 * 每次重新加密都会得到不同密文，会让 5 秒轮询误判成「数据变了」而反复刷新界面。
 */
const normalizeCache = new Map<string, string | null>()

function cacheNormalized(key: string, value: string | null): void {
  if (normalizeCache.size > 500) normalizeCache.clear()
  normalizeCache.set(key, value)
}

/** 判断一个值是否像 portable 密文（base64，长度足够容纳 salt32 + iv16 + tag16） */
export function looksLikePortable(value: string): boolean {
  if (!value || value.startsWith('team:')) return false
  if (value.length < 76 || value.length % 4 !== 0) return false
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false
  return Buffer.from(value, 'base64').length >= 64
}

/** 把单个外部密码值转成目标格式，返回 null 表示解不开 */
function normalizeOne(value: string, pwd: string): string | null {
  const key = pwd + '|' + value
  const cached = normalizeCache.get(key)
  if (cached !== undefined) return cached

  // 1) 旧版本机 DPAPI 密文
  let plain: string | null = null
  try {
    plain = safeStorage.decryptString(Buffer.from(value, 'base64'))
  } catch {
    plain = null
  }

  // 2) 导出文件里的 portable 密文
  if (plain === null && looksLikePortable(value)) {
    if (!pwd) {
      cacheNormalized(key, null)
      return null
    }
    try {
      plain = portableDecrypt(value, pwd)
    } catch {
      cacheNormalized(key, null)
      return null
    }
  }

  // 3) 认不出来的一律按明文处理
  if (plain === null) plain = value

  const result = pwd ? 'team:' + portableEncrypt(plain, pwd) : plain
  cacheNormalized(key, result)
  return result
}

export interface NormalizePasswordsResult<T> {
  connections: T[]
  /** 被识别并重新加密的条数 */
  upgraded: number
  /** 有密码但解不开的条数（通常是导出密码与当前团队密码不一致） */
  unresolved: number
}

/**
 * 把外部数据（导出文件 / 旧版本密文）里的密码归一到当前模式可用的格式
 * - 'team:xxx'            → 原样保留
 * - 旧版 safeStorage 密文  → 解出明文后重新加密
 * - portable 密文（导出）  → 用传入口令解出明文后重新加密
 * - 明文                  → 直接重新加密
 * 解不开的保留原值（不丢数据），只计入 unresolved。
 * 同一输入必然得到同一输出（幂等），避免轮询误判为变更。
 */
export function normalizeImportedPasswords<T extends { encryptedPassword?: string; encryptedCloudSecretKey?: string }>(
  connections: T[],
  pwd: string
): NormalizePasswordsResult<T> {
  let upgraded = 0
  let unresolved = 0
  const out: T[] = []

  for (const conn of connections) {
    let next = conn
    let changed = false
    let failed = false

    /** 归一化一个密文字段（密码 / 腾讯云 SecretKey 共用） */
    const normalizeField = (value: string): string | undefined => {
      if (!value || value.startsWith('team:')) return undefined
      const upgradedValue = normalizeOne(value, pwd)
      if (upgradedValue === null) {
        failed = true
        return undefined
      }
      changed = true
      return upgradedValue
    }

    const pwdValue = normalizeField(conn.encryptedPassword || '')
    if (pwdValue !== undefined) next = { ...next, encryptedPassword: pwdValue }
    const cloudKeyValue = normalizeField(conn.encryptedCloudSecretKey || '')
    if (cloudKeyValue !== undefined) next = { ...next, encryptedCloudSecretKey: cloudKeyValue }

    if (changed) upgraded++
    if (failed) unresolved++
    out.push(next)
  }

  return { connections: out, upgraded, unresolved }
}

// ======================== Windows 登录密码验证 ========================

/**
 * 验证 Windows 登录密码是否正确
 * 通过 PowerShell Start-Process -Credential 尝试以给定密码启动进程
 * @param password Windows 登录密码
 * @returns 验证结果
 */
export async function verifyWindowsPassword(password: string): Promise<{ valid: boolean; error?: string }> {
  // 使用 .\username 格式表示本地账户，否则 Start-Process -Credential 会失败
  const username = userInfo().username
  const domain = '.\\'  // .\ 表示本地计算机

  return new Promise((resolve) => {
    const encodedPassword = Buffer.from(password).toString('base64')
    
    const psProcess = spawn('powershell', [
      '-NoProfile',
      '-Command',
      `$password = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encodedPassword}')) | ConvertTo-SecureString -AsPlainText -Force; ` +
      `$cred = New-Object System.Management.Automation.PSCredential('${domain}${username}', $password); ` +
      `try { Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','exit' -Credential $cred -WindowStyle Hidden -Wait; Write-Output 'SUCCESS' } catch { Write-Error $_.Exception.Message }`
    ], {
      timeout: 15000,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let stderr = ''
    let stdout = ''

    psProcess.stdout.on('data', (data) => {
      stdout += data.toString()
    })

    psProcess.stderr.on('data', (data) => {
      stderr += data.toString()
    })

    psProcess.on('close', (code) => {
      if (stdout.includes('SUCCESS') && code === 0) {
        resolve({ valid: true })
      } else {
        const msg = stderr || stdout || '验证失败'
        if (msg.includes('1326') || msg.includes('not valid') || msg.includes('不正确') || msg.includes('denied')) {
          resolve({ valid: false, error: '密码不正确' })
        } else {
          resolve({ valid: false, error: `验证失败: ${msg}` })
        }
      }
    })

    psProcess.on('error', (error) => {
      resolve({ valid: false, error: `验证失败: ${error.message}` })
    })
  })
}