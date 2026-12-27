/**
 * 内置会话管理器（多会话 / 多标签）
 *
 * 每个会话独立存在，通过 id 区分：
 * - Windows RDP：为每个会话启动独立 mstsc，并把窗口「跟随停靠」到渲染进程给出的矩形区域
 * - Linux SSH：ssh2 建立真实终端，输出经 session:event 推送到渲染进程
 *
 * 同一时刻只有「当前激活标签」的会话窗口可见，其余隐藏（ShowWindow SW_HIDE），
 * 切换标签时显示并重新定位，因此多开也不会互相覆盖。
 */

import { randomUUID } from 'crypto'
import { validateIp, validatePort } from './rdp'
import {
  startRdpActiveXHost,
  type ActiveXHostHandle
} from './rdpActiveXHost'

// ======================== 类型 ========================

export type SessionType = 'rdp' | 'ssh'

export type SessionStatus = 'starting' | 'connected' | 'error'

/** 会话对外信息（渲染进程用于渲染标签） */
export interface SessionMeta {
  id: string
  type: SessionType
  title: string
  username: string
  target: string
  status: SessionStatus
  message: string
}

export interface SessionEvent {
  sessionId: string
  type: 'status' | 'data' | 'closed'
  status?: SessionStatus
  message?: string
  /** data 事件负载：SSH 终端输出 */
  data?: string
  reason?: string
}

/** 停靠矩形（物理像素，相对宿主客户区） */
export interface DockRect {
  x: number
  y: number
  width: number
  height: number
}

export interface RdpSessionOptions {
  ip: string
  port: number
  username: string
  password: string
  title: string
  ownerHwnd: number
  rect: DockRect
  scaleFactor: number
}

export interface SshSessionOptions {
  ip: string
  port: number
  username: string
  password: string
  title: string
}

interface RdpSession {
  type: 'rdp'
  /** ActiveX 宿主进程句柄（替代旧 mstsc 进程） */
  host: ActiveXHostHandle | null
  ownerHwnd: number
  closedByUser: boolean
  suppressClose: boolean
  cancelRequested: boolean
}

interface SshSession {
  type: 'ssh'
  client: unknown
  stream: unknown
}

type SessionRecord = {
  id: string
  meta: SessionMeta
  rect: DockRect
  visible: boolean
} & (RdpSession | SshSession)

type Emit = (event: SessionEvent) => void

// ======================== 内部状态 ========================

let emit: Emit | null = null

const sessions = new Map<string, SessionRecord>()

/** 注册事件推送通道 */
export function setSessionEmitter(fn: Emit): void {
  emit = fn
}

/** 仅供自动化测试注入模拟会话（真实流程请走 startRdpSession / startSshSession） */
export function registerSessionRecordForTest(rec: SessionRecord): void {
  sessions.set(rec.id, rec)
}

function push(event: SessionEvent): void {
  try {
    emit?.(event)
  } catch (e) {
    console.warn('[session] 事件推送失败:', (e as Error).message)
  }
}

function updateStatus(session: SessionRecord, status: SessionStatus, message: string): void {
  session.meta.status = status
  session.meta.message = message
  push({ sessionId: session.id, type: 'status', status, message })
}

/** 所有会话的对外信息（渲染进程重载后恢复标签用） */
export function listSessions(): SessionMeta[] {
  return Array.from(sessions.values()).map((s) => ({ ...s.meta }))
}

export function getSession(id: string): SessionMeta | null {
  const s = sessions.get(id)
  return s ? { ...s.meta } : null
}

// ======================== RDP ========================

export async function startRdpSession(opts: RdpSessionOptions): Promise<string> {
  if (!validateIp(opts.ip)) throw new Error('无效的 IP 地址: ' + opts.ip)
  if (!validatePort(opts.port)) throw new Error('无效的端口号: ' + opts.port)
  if (!opts.ownerHwnd) throw new Error('主窗口句柄不可用')

  const { ip, port, username, password, title, ownerHwnd, rect } = opts
  const id = randomUUID()

  const record: SessionRecord = {
    id,
    meta: {
      id,
      type: 'rdp',
      title,
      username,
      target: ip + ':' + port,
      status: 'starting',
      message: '正在建立远程桌面连接…'
    },
    rect,
    visible: true,
    type: 'rdp',
    host: null,
    ownerHwnd,
    closedByUser: false,
    suppressClose: false,
    cancelRequested: false
  }
  sessions.set(id, record)
  push({ sessionId: id, type: 'status', status: 'starting', message: record.meta.message })

  try {
    await doStartRdp(record, opts)
    return id
  } catch (e) {
    sessions.delete(id)
    throw e
  }
}

function doStartRdp(session: SessionRecord, opts: RdpSessionOptions): Promise<void> {
  if (session.type !== 'rdp') return Promise.resolve()
  const { ip, port, username, password, rect, ownerHwnd } = opts

  console.log(
    '[session] RDP 启动(ActiveX 宿主):',
    session.meta.title,
    username + '@' + ip + ':' + port,
    '区域:',
    rect.width + 'x' + rect.height
  )

  // 用户名形如 DOMAIN\user 时拆分出 domain
  let domain = ''
  let user = username
  const bs = username.indexOf('\\')
  if (bs > 0) {
    domain = username.slice(0, bs)
    user = username.slice(bs + 1)
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false

    const finishOk = () => {
      if (settled) return
      settled = true
      clearTimeout(startTimeout)
      resolve()
    }
    const finishErr = (message: string) => {
      if (settled) return
      settled = true
      clearTimeout(startTimeout)
      reject(new Error(message))
    }

    // 仅限制「宿主启动 → 发出 connecting」这一阶段；一旦宿主已启动就返回，
    // 不再等待真正连接成功（连接结果通过 session:event 异步推送）。
    const startTimeout = setTimeout(() => {
      if (!settled) {
        session.suppressClose = true
        try { session.host?.close() } catch { /* ignore */ }
        finishErr('远程桌面宿主启动超时')
      }
    }, 15000)

    let firstError = ''
    const host = startRdpActiveXHost(
      {
        server: ip,
        port,
        user,
        password,
        domain,
        ownerHwnd,
        rect
      },
      (e) => {
        if (session.type !== 'rdp') return
        switch (e.event) {
          case 'connecting':
            updateStatus(session, 'starting', '正在连接远程桌面…')
            // 宿主已启动并开始连接：立即返回会话 ID，用户可继续打开下一个连接
            finishOk()
            break
          case 'connected':
            updateStatus(session, 'connected', '远程桌面已打开')
            break
          case 'error':
            console.warn('[session] RDP 宿主错误:', e.message)
            if (!firstError) firstError = e.message
            if (!settled) {
              session.suppressClose = true
              try { session.host?.close() } catch { /* ignore */ }
              finishErr(e.message || '远程桌面启动失败')
            } else {
              updateStatus(session, 'error', 'RDP 错误: ' + e.message)
            }
            break
          case 'disconnected':
            handleHostExit(session, e.code)
            break
        }
      },
      (code) => {
        if (session.type !== 'rdp') return
        console.log('[session] RDP 宿主已退出, session:', session.meta.title, '退出码:', code)
        handleHostExit(session, code)
        if (!settled) finishErr(firstError || '远程桌面宿主意外退出')
      }
    )
    session.host = host
  })
}

/** 宿主退出 / 断开后的统一清理与事件推送 */
function handleHostExit(session: SessionRecord, code: number | null): void {
  if (session.type !== 'rdp') return
  // 已清理过（disconnected 事件与进程 exit 可能重复触发），避免重复推送 closed
  if (!sessions.has(session.id)) return
  const byUser = session.closedByUser
  const suppressed = session.suppressClose
  cleanupRdp(session)
  if (suppressed) return
  push({
    sessionId: session.id,
    type: 'closed',
    reason: byUser ? undefined : `远程会话已结束${code !== null && code !== 0 ? ' (代码 ' + code + ')' : ''}`
  })
}

function cleanupRdp(session: SessionRecord): void {
  if (session.type !== 'rdp') return
  session.host = null
  sessions.delete(session.id)
}

// ======================== SSH ========================

export async function startSshSession(opts: SshSessionOptions): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Client } = require('ssh2')
  const { ip, port, username, password, title } = opts
  const id = randomUUID()

  const record: SessionRecord = {
    id,
    meta: {
      id,
      type: 'ssh',
      title,
      username,
      target: ip + ':' + port,
      status: 'starting',
      message: '正在建立 SSH 连接…'
    },
    rect: { x: 0, y: 0, width: 0, height: 0 },
    visible: true,
    type: 'ssh',
    client: null,
    stream: null
  }
  sessions.set(id, record)
  push({ sessionId: id, type: 'status', status: 'starting', message: record.meta.message })

  console.log('[session] SSH 启动:', title, username + '@' + ip + ':' + port)

  await new Promise<void>((resolve, reject) => {
    const conn = new Client()

    const failTimer = setTimeout(() => {
      sessions.delete(id)
      reject(new Error('SSH 连接超时（15 秒）'))
      try { conn.end() } catch { /* ignore */ }
    }, 15000)

    conn.on('ready', () => {
      conn.shell({ term: 'xterm-256color', cols: 120, rows: 30 }, (err: Error | undefined, stream: any) => {
        if (err) {
          clearTimeout(failTimer)
          sessions.delete(id)
          reject(new Error('SSH Shell 创建失败: ' + err.message))
          return
        }
        clearTimeout(failTimer)
        if (record.type !== 'ssh') return
        record.client = conn
        record.stream = stream

        stream.on('data', (d: Buffer) => {
          push({ sessionId: id, type: 'data', data: d.toString('utf-8') })
        })
        stream.stderr?.on('data', (d: Buffer) => {
          push({ sessionId: id, type: 'data', data: d.toString('utf-8') })
        })
        stream.on('close', () => {
          console.log('[session] SSH 会话已结束:', title)
          sessions.delete(id)
          push({ sessionId: id, type: 'closed', reason: 'SSH 会话已结束' })
        })

        updateStatus(record, 'connected', 'SSH 终端已打开')
        resolve()
      })
    })

    conn.on('error', (err: Error) => {
      clearTimeout(failTimer)
      const existed = sessions.delete(id)
      if (existed) {
        push({ sessionId: id, type: 'closed', reason: 'SSH 错误: ' + err.message })
      }
      reject(new Error('SSH 连接失败: ' + err.message))
    })

    conn.connect({
      host: ip,
      port,
      username,
      password,
      readyTimeout: 15000,
      keepaliveInterval: 10000
    })
  })

  return id
}

function closeSshSession(session: SessionRecord): void {
  if (session.type !== 'ssh') return
  try { (session.stream as { end: () => void })?.end() } catch { /* ignore */ }
  try { (session.client as { end: () => void })?.end() } catch { /* ignore */ }
}

// ======================== 标签切换 / 布局 ========================

/** 显示并定位某个会话（切换标签） */
export function activateSession(id: string, rect: DockRect): void {
  const session = sessions.get(id)
  if (!session) return

  session.rect = rect
  session.visible = true

  // 其它会话先隐藏，避免互相覆盖
  for (const other of sessions.values()) {
    if (other.id === id) continue
    other.visible = false
    if (other.type === 'rdp' && other.host?.isAlive()) other.host.setActive(false)
  }

  if (session.type === 'rdp' && session.host?.isAlive()) {
    session.host.sendRect(rect)
    session.host.setActive(true)
  }
}

/** 隐藏某个会话窗口（切回连接列表时调用） */
export function deactivateSession(id: string): void {
  const session = sessions.get(id)
  if (!session) return
  session.visible = false
  if (session.type === 'rdp' && session.host?.isAlive()) session.host.setActive(false)
}

/** 更新会话区域（窗口尺寸变化 / 布局变化） */
export function updateSessionRect(id: string, rect: DockRect): void {
  const session = sessions.get(id)
  if (!session) return
  session.rect = rect
  if (session.type === 'rdp' && session.host?.isAlive() && session.visible) {
    session.host.sendRect(rect)
  }
}

/** 主窗口位置变化时按已存矩形重新定位（拖拽窗口时跟随） */
export function relayoutVisibleSessions(): void {
  for (const session of sessions.values()) {
    if (session.type !== 'rdp' || !session.host?.isAlive() || !session.visible) continue
    const r = session.rect
    session.host.sendRect(r)
  }
}

/** 主窗口最小化 / 恢复时同步所有会话窗口的可见性 */
export function setSessionsVisible(visible: boolean): void {
  for (const session of sessions.values()) {
    if (session.type !== 'rdp' || !session.host?.isAlive()) continue
    if (visible && session.visible) session.host.setActive(true)
    else session.host.setActive(false)
  }
}

// ======================== 关闭 / 输入 ========================

export function closeSessionById(id: string): void {
  const session = sessions.get(id)
  if (!session) return

  if (session.type === 'rdp') {
    if (session.meta.status === 'starting') {
      session.cancelRequested = true
      session.suppressClose = true
      try { session.host?.close() } catch { /* ignore */ }
      return
    }
    session.closedByUser = true
    session.suppressClose = true
    try { session.host?.close() } catch { /* ignore */ }
    // 主动移除标签，不等宿主退出事件（宿主退出事件会被 suppressClose 忽略）
    sessions.delete(id)
    return
  }

  closeSshSession(session)
}

/** 结束全部会话（应用退出时调用） */
export function closeAllSessions(): void {
  for (const session of Array.from(sessions.values())) {
    closeSessionById(session.id)
  }
}

/** 键盘输入（SSH） */
export function writeSessionInput(id: string, data: string): void {
  const session = sessions.get(id)
  if (!session || session.type !== 'ssh') return
  try { (session.stream as { write: (d: string) => void })?.write(data) } catch { /* ignore */ }
}

/** 终端尺寸变化（SSH） */
export function resizeSessionTerminal(
  id: string,
  rows: number,
  cols: number,
  widthPx: number,
  heightPx: number
): void {
  const session = sessions.get(id)
  if (!session || session.type !== 'ssh') return
  try {
    ;(session.stream as { setWindow: (r: number, c: number, h: number, w: number) => void })?.setWindow(
      rows,
      cols,
      heightPx,
      widthPx
    )
  } catch { /* ignore */ }
}
