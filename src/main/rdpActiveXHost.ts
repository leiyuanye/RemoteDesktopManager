/**
 * RDP ActiveX 宿主进程对接模块
 *
 * 取代旧的「启动 mstsc.exe + 外部 SetWindowPos 伪装嵌入」方案：
 * 启动 RdpHost.exe（内嵌 MsTscAx ActiveX 控件，Dock=Fill + SmartSizing），
 * 通过 stdin 逐行 JSON 命令控制，stdout 逐行 JSON 事件上报。
 *
 * 缩放/跟随由 ActiveX 控件自身负责，主进程不再反复补帧，从根本上消除竞态。
 */

import { spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { app } from 'electron'
import { join } from 'path'
import { appendFileSync } from 'fs'

/** 轻量日志：写到 userData/rdp-host.log，方便后续排查（出错时静默忽略） */
function logLine(msg: string): void {
  try {
    appendFileSync(join(app.getPath('userData'), 'rdp-host.log'), `[${new Date().toISOString()}] ${msg}\n`, 'utf-8')
  } catch {
    /* ignore */
  }
}

/** 宿主上报的事件 */
export type ActiveXEvent =
  | { event: 'ready' }
  | { event: 'connecting' }
  | { event: 'connected' }
  | { event: 'error'; message: string }
  | { event: 'disconnected'; code: number }

export interface ActiveXConnectOptions {
  server: string
  port: number
  user: string
  password: string
  domain?: string
  ownerHwnd: number
  rect: { x: number; y: number; width: number; height: number }
}

export interface ActiveXHostHandle {
  proc: ChildProcess
  /** 更新停靠矩形（物理像素，相对 owner 客户区） */
  sendRect(rect: { x: number; y: number; width: number; height: number }): void
  /** 显示 / 隐藏宿主窗口 */
  setActive(active: boolean): void
  /** 断开并请求宿主退出 */
  close(): void
  /** 宿主进程是否已退出 */
  isAlive(): boolean
}

/** 定位 RdpHost.exe：开发态在源码目录，打包态在 resources/rdp-host */
export function getRdpHostExePath(): string {
  if (!app.isPackaged) {
    return join(app.getAppPath(), 'rdp-host', 'bin', 'Release', 'net48', 'RdpHost.exe')
  }
  return join(process.resourcesPath, 'rdp-host', 'RdpHost.exe')
}

/**
 * 启动 RdpHost.exe 并建立连接。
 * @param opts 连接参数（密码明文经 stdin 传递，不落命令行、不落磁盘）
 * @param onEvent 事件回调
 * @param onExit 进程退出回调 (code, signal)
 */
export function startRdpActiveXHost(
  opts: ActiveXConnectOptions,
  onEvent: (e: ActiveXEvent) => void,
  onExit: (code: number | null, signal: string | null) => void
): ActiveXHostHandle {
  const exePath = getRdpHostExePath()
  logLine('spawn: ' + exePath + ' server=' + opts.server + ':' + opts.port + ' rect=' +
    opts.rect.x + ',' + opts.rect.y + ' ' + opts.rect.width + 'x' + opts.rect.height + ' hwnd=' + opts.ownerHwnd)
  const proc = spawn(exePath, [], {
    detached: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })

  let exited = false
  let readySent = false
  let buffer = ''

  // 解析 stdout 的 RDPHOST:{...} 行
  proc.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf-8')
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      const marker = 'RDPHOST:'
      const p = line.indexOf(marker)
      if (p < 0) continue
      try {
        const e = JSON.parse(line.slice(p + marker.length)) as ActiveXEvent
        logLine('event: ' + line.slice(p + marker.length))
        onEvent(e)
        // 收到 ready 后只发一次 connect
        if (e.event === 'ready' && !readySent) {
          readySent = true
          send({
            cmd: 'connect',
            server: opts.server,
            port: opts.port,
            user: opts.user,
            password: opts.password,
            domain: opts.domain || '',
            hwnd: opts.ownerHwnd,
            x: opts.rect.x,
            y: opts.rect.y,
            w: opts.rect.width,
            h: opts.rect.height
          })
        }
      } catch {
        /* 忽略非 JSON 噪声 */
      }
    }
  })

  proc.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8').trim()
    if (text) {
      console.warn('[rdp-host stderr]', text)
      logLine('stderr: ' + text)
    }
  })

  proc.on('exit', (code, signal) => {
    exited = true
    logLine('exit: code=' + code + ' signal=' + signal)
    try { onExit(code, signal) } catch { /* ignore */ }
  })
  proc.on('error', (err) => {
    console.error('[rdp-host] 启动失败:', err.message)
    logLine('spawn error: ' + err.message)
    exited = true
    try { onEvent({ event: 'error', message: err.message }) } catch { /* ignore */ }
  })

  function send(cmd: object): void {
    if (exited || !proc.stdin || proc.stdin.destroyed) return
    try {
      proc.stdin.write(JSON.stringify(cmd) + '\n')
    } catch {
      /* ignore */
    }
  }

  return {
    proc,
    sendRect(rect) {
      send({ cmd: 'rect', x: rect.x, y: rect.y, w: rect.width, h: rect.height })
    },
    setActive(active) {
      send({ cmd: active ? 'activate' : 'deactivate' })
    },
    close() {
      send({ cmd: 'close' })
      // 兜底：2 秒后仍未退出则强杀
      setTimeout(() => {
        if (!exited) {
          try { proc.kill() } catch { /* ignore */ }
        }
      }, 2000).unref()
    },
    isAlive() {
      return !exited
    }
  }
}
