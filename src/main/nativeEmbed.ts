/**
 * 原生窗口停靠模块（Windows 专用）
 *
 * 背景（关键踩坑）：
 * mstsc 的远程画面由 GPU（DirectComposition / DXGI）直接合成，不走普通 GDI 消息循环。
 * 一旦用 SetParent 把它改成子窗口，合成目标不会跟着切换 —— 结果是
 * 「SetParent 成功、窗口句柄正确、但画面全黑」。
 *
 * 因此这里改用业界通用的「跟随停靠」方案：
 * 目标窗口仍保持顶层窗口身份（渲染链路不变，画面正常输出），但：
 *   1. 剥掉标题栏 / 边框，改为无边框弹出窗口
 *   2. 设置 owner 为宿主窗口 —— 不出现在任务栏、始终贴在宿主之上、随宿主最小化
 *   3. 用屏幕坐标精确定位到宿主内容区，视觉上与「内嵌」完全一致
 *   4. 宿主移动 / 缩放 / 最大化时同步重排，跟随不漂移
 *
 * 其他踩坑记录：
 * - 延迟初始化不能写成 `if (!user32 || !fn) return 0`，首次调用 fn 必然为空
 * - mstsc 进程内有多个窗口（#32770 对话框 / TSC_POPUP 提示窗 / TscShellContainerClass 会话窗），
 *   必须按窗口类名挑真正的会话窗口，否则会把进度提示框停靠过来
 */

import type { BrowserWindow } from 'electron'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let koffi: any = null
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let user32: any = null

// 分步容错：类型注册失败（如重复注册）不应连带 user32 加载失败
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  koffi = require('koffi')
} catch (e) {
  console.warn('[embed] koffi 加载失败，内置打开将回退外置:', (e as Error).message)
}

if (koffi) {
  try {
    koffi.struct('RDMRECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' })
  } catch { /* 已注册过，忽略 */ }
  try {
    koffi.struct('RDMPOINT', { x: 'long', y: 'long' })
  } catch { /* 已注册过，忽略 */ }
  try {
    user32 = koffi.load('user32.dll')
  } catch (e) {
    console.warn('[embed] user32.dll 加载失败，内置打开将回退外置:', (e as Error).message)
  }
}

/** 原生窗口停靠是否可用 */
export function isNativeEmbedAvailable(): boolean {
  return user32 !== null
}

// ======================== 延迟初始化的函数表 ========================

/* eslint-disable @typescript-eslint/no-explicit-any */
const f: any = { ready: false }
/* eslint-enable @typescript-eslint/no-explicit-any */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function api(): any {
  if (f.ready) return f
  if (!user32) return null

  const u = user32
  const proto = koffi.proto('rdmWndEnumProc', 'bool', ['intptr', 'intptr'], '__stdcall')
  f.wndenumPtr = koffi.pointer(proto)

  f.enumWindows = u.func('__stdcall', 'EnumWindows', 'bool', [f.wndenumPtr, 'intptr'])
  f.getWindowThreadProcessId = u.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', [
    'intptr',
    koffi.out(koffi.pointer('uint32'))
  ])
  f.isWindowVisible = u.func('__stdcall', 'IsWindowVisible', 'bool', ['intptr'])
  f.isWindow = u.func('__stdcall', 'IsWindow', 'bool', ['intptr'])
  f.getClassNameW = u.func('__stdcall', 'GetClassNameW', 'int', ['intptr', 'void *', 'int'])
  f.getWindowTextW = u.func('__stdcall', 'GetWindowTextW', 'int', ['intptr', 'void *', 'int'])
  f.getWindowLongW = u.func('__stdcall', 'GetWindowLongW', 'long', ['intptr', 'int'])
  f.setWindowLongW = u.func('__stdcall', 'SetWindowLongW', 'long', ['intptr', 'int', 'long'])
  // 64 位下 owner 是 8 字节句柄，必须走 Ptr 版本，否则会被截断
  try {
    f.setWindowLongPtrW = u.func('__stdcall', 'SetWindowLongPtrW', 'intptr', ['intptr', 'int', 'intptr'])
  } catch {
    f.setWindowLongPtrW = null
  }
  f.getParent = u.func('__stdcall', 'GetParent', 'intptr', ['intptr'])
  f.setWindowPos = u.func('__stdcall', 'SetWindowPos', 'bool', [
    'intptr',
    'intptr',
    'int',
    'int',
    'int',
    'int',
    'uint32'
  ])
  f.getClientRect = u.func('__stdcall', 'GetClientRect', 'bool', ['intptr', koffi.out(koffi.pointer('RDMRECT'))])
  f.getWindowRect = u.func('__stdcall', 'GetWindowRect', 'bool', ['intptr', koffi.out(koffi.pointer('RDMRECT'))])
  f.clientToScreen = u.func('__stdcall', 'ClientToScreen', 'bool', ['intptr', koffi.inout(koffi.pointer('RDMPOINT'))])
  f.setFocus = u.func('__stdcall', 'SetFocus', 'intptr', ['intptr'])
  f.showWindow = u.func('__stdcall', 'ShowWindow', 'bool', ['intptr', 'int'])
  f.isZoomed = u.func('__stdcall', 'IsZoomed', 'bool', ['intptr'])
  f.isIconic = u.func('__stdcall', 'IsIconic', 'bool', ['intptr'])
  f.setForegroundWindow = u.func('__stdcall', 'SetForegroundWindow', 'bool', ['intptr'])

  f.ready = true
  return f
}

// ======================== 常量 ========================

const WS_VISIBLE = 0x10000000
const WS_POPUP = 0x80000000
const SWP_NOZORDER = 0x0004
const SWP_NOACTIVATE = 0x0010
const SWP_FRAMECHANGED = 0x0020
const SWP_SHOWWINDOW = 0x0040
const GWL_STYLE = -16
const GWL_EXSTYLE = -20
/** 64 位下 owner 句柄索引（GWLP_HWNDPARENT） */
const GWLP_HWNDPARENT = -8
const WS_EX_TOOLWINDOW = 0x00000080
const WS_EX_APPWINDOW = 0x00040000
const SW_HIDE = 0
const SW_SHOW = 5

/** 顶层窗口样式位：POPUP | CAPTION | SYSMENU | THICKFRAME | MINIMIZEBOX | MAXIMIZEBOX | DLGFRAME | BORDER */
const STYLE_STRIP =
  0x80000000 | 0x00c00000 | 0x00080000 | 0x00040000 | 0x00020000 | 0x00010000 | 0x00400000 | 0x00800000

/** mstsc 真正承载远程画面的会话窗口类名 */
const MSTSC_SESSION_CLASS = 'TscShellContainerClass'

/** 需要跳过的辅助窗口类名（对话框、输入法、音频设备、剪贴板管道等） */
const SKIP_CLASSES = new Set([
  '#32770', // 通用对话框（凭据/错误提示）
  'TSC_POPUP_PARENT_WNDCLASS', // 连接过程提示浮层
  'tooltips_class32',
  'MSCTFIME UI',
  'IME',
  'Default IME',
  'SoPY_Status',
  'SoPY_Hint',
  'SoPY_UI',
  'Sogou_TSF_UI',
  'RDPSoundDVCWnd',
  'RdpClipRdrWindowClass',
  'Chrome_WidgetWin_0',
  'Chrome_SystemMessageWindow'
])

// ======================== 工具函数 ========================

export interface WindowInfo {
  hwnd: number
  pid: number
  visible: boolean
  className: string
  title: string
}

interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

function readString(fnName: 'getClassNameW' | 'getWindowTextW', hwnd: number): string {
  const a = api()
  if (!a) return ''
  try {
    const buf = Buffer.alloc(1024)
    const n = a[fnName](hwnd, buf, 512)
    if (!n) return ''
    return buf.toString('utf16le', 0, n * 2)
  } catch {
    return ''
  }
}

/** 枚举指定进程的所有顶层窗口 */
export function listProcessWindows(pid: number): WindowInfo[] {
  const a = api()
  if (!a) return []

  const list: WindowInfo[] = []
  const cb = koffi.register((hwnd: number) => {
    const pidBuf = new Uint32Array(1)
    try {
      a.getWindowThreadProcessId(hwnd, pidBuf)
    } catch {
      return true
    }
    if (pidBuf[0] !== pid) return true
    list.push({
      hwnd,
      pid,
      visible: !!a.isWindowVisible(hwnd),
      className: readString('getClassNameW', hwnd),
      title: readString('getWindowTextW', hwnd)
    })
    return true
  }, a.wndenumPtr)

  try {
    a.enumWindows(cb, 0)
  } catch (e) {
    console.warn('[embed] EnumWindows 失败:', (e as Error).message)
  } finally {
    koffi.unregister(cb)
  }
  return list
}

/**
 * 从进程窗口列表中挑选会话窗口
 * 优先 mstsc 的会话窗口类，其次按「可见 + 非辅助窗口」兜底
 */
function pickSessionWindow(list: WindowInfo[], allowFallback: boolean): number {
  const sessionWins = list.filter((w) => w.className === MSTSC_SESSION_CLASS)
  const visibleSession = sessionWins.find((w) => w.visible)
  if (visibleSession) return visibleSession.hwnd

  if (!allowFallback) return 0

  const candidate = list.find((w) => w.visible && !SKIP_CLASSES.has(w.className))
  return candidate ? candidate.hwnd : 0
}

/** 获取窗口客户区尺寸（物理像素） */
export function getClientSize(hwnd: number): { width: number; height: number } {
  const a = api()
  if (!a || !hwnd) return { width: 0, height: 0 }
  try {
    const rect = {}
    if (!a.getClientRect(hwnd, rect)) return { width: 0, height: 0 }
    const r = rect as Rect
    return {
      width: Math.max(0, r.right - r.left),
      height: Math.max(0, r.bottom - r.top)
    }
  } catch (e) {
    console.warn('[embed] GetClientRect 失败:', (e as Error).message)
    return { width: 0, height: 0 }
  }
}

/** 从 BrowserWindow 提取原生 HWND（Windows x64） */
export function getWindowHwnd(win: BrowserWindow): number {
  try {
    const buf = win.getNativeWindowHandle()
    if (buf.length >= 8) return Number(buf.readBigUInt64LE(0))
    if (buf.length >= 4) return buf.readUInt32LE(0)
    return 0
  } catch (e) {
    console.warn('[embed] 获取窗口句柄失败:', (e as Error).message)
    return 0
  }
}

/** 目标窗口是否仍存活 */
export function isWindowAlive(hwnd: number): boolean {
  const a = api()
  if (!a || !hwnd) return false
  try {
    return !!a.isWindow(hwnd)
  } catch {
    return false
  }
}

// ======================== 停靠操作 ========================

export interface DockOptions {
  pid: number
  /** 宿主窗口（Electron 主窗口）句柄 */
  ownerHwnd: number
  /** 相对宿主客户区的偏移与尺寸（物理像素） */
  x: number
  y: number
  width: number
  height: number
  timeoutMs?: number
  /** 建立阶段用户取消 */
  shouldCancel?: () => boolean
}

/** 把宿主客户区坐标换算成屏幕坐标 */
function toScreen(ownerHwnd: number, x: number, y: number): { x: number; y: number } | null {
  const a = api()
  if (!a) return null
  try {
    const pt = { x: Math.round(x), y: Math.round(y) }
    if (!a.clientToScreen(ownerHwnd, pt)) return null
    return { x: pt.x, y: pt.y }
  } catch {
    return null
  }
}

/**
 * 等待目标进程出现会话窗口，并停靠到宿主内容区
 * @returns 成功返回已停靠窗口句柄；失败（超时 / 取消 / 连接报错）返回 0
 */
export async function dockProcessWindow(opts: DockOptions): Promise<number> {
  if (!user32) {
    console.warn('[embed] user32 不可用')
    return 0
  }
  const a = api()
  if (!a) return 0
  if (!opts.ownerHwnd) {
    console.warn('[embed] 宿主窗口句柄无效')
    return 0
  }

  const { pid, ownerHwnd, x, y, width, height } = opts
  const timeoutMs = opts.timeoutMs ?? 30000
  const shouldCancel = opts.shouldCancel

  const startAt = Date.now()
  const deadline = startAt + timeoutMs
  let targetHwnd = 0
  let lastLog = 0
  /** 出现错误/凭据对话框的起始时间，用于快速失败 */
  let dialogSince = 0

  while (Date.now() < deadline) {
    if (shouldCancel?.()) {
      console.log('[embed] 用户取消连接，停止等待')
      return 0
    }
    const list = listProcessWindows(pid)
    // 前 70% 时间只认 mstsc 会话窗口类，避免把连接提示框停靠过来
    const allowFallback = Date.now() - startAt > timeoutMs * 0.7
    targetHwnd = pickSessionWindow(list, allowFallback)
    if (targetHwnd) break

    // 连接失败：mstsc 弹 #32770 且会话窗口始终不出现 → 3 秒后放弃，交由外置模式展示错误
    const hasSessionWindow = list.some((w) => w.className === MSTSC_SESSION_CLASS)
    const hasDialog = list.some((w) => w.visible && w.className === '#32770')
    if (hasDialog && !hasSessionWindow) {
      if (!dialogSince) dialogSince = Date.now()
      else if (Date.now() - dialogSince > 3000) {
        console.warn('[embed] 检测到远程桌面错误对话框，放弃内置停靠')
        break
      }
    } else {
      dialogSince = 0
    }

    if (Date.now() - lastLog > 4000) {
      lastLog = Date.now()
      const brief = list
        .filter((w) => w.visible)
        .map((w) => w.className + (w.title ? '「' + w.title + '」' : ''))
        .join(', ')
      console.log('[embed] 等待会话窗口... pid=' + pid + ' 可见窗口: [' + brief + ']')
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  if (!targetHwnd) {
    console.warn('[embed] 超时未找到目标进程会话窗口, pid:', pid)
    return 0
  }

  const screenPt = toScreen(ownerHwnd, x, y)
  if (!screenPt) {
    console.warn('[embed] 客户区坐标换算失败')
    return 0
  }

  // 1) 先隐藏，避免样式切换时闪一下带标题栏的窗口
  try { a.showWindow(targetHwnd, SW_HIDE) } catch { /* ignore */ }

  // 2) 剥掉标题栏与边框，改为无边框弹出窗口（保持顶层身份，GPU 渲染链路不受影响）
  try {
    const style = a.getWindowLongW(targetHwnd, GWL_STYLE)
    const newStyle = (((style & ~STYLE_STRIP) >>> 0) | WS_POPUP | WS_VISIBLE) >>> 0
    a.setWindowLongW(targetHwnd, GWL_STYLE, newStyle | 0)
  } catch (e) {
    console.warn('[embed] 修改窗口样式失败:', (e as Error).message)
  }

  // 3) 去掉 Alt+Tab 卡片与任务栏入口
  try {
    const ex = a.getWindowLongW(targetHwnd, GWL_EXSTYLE)
    const newEx = (((ex | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW) >>> 0) | 0
    a.setWindowLongW(targetHwnd, GWL_EXSTYLE, newEx)
  } catch { /* ignore */ }

  // 4) 设置 owner：始终贴在宿主之上，随宿主最小化，不进任务栏
  try {
    const owner = Number(ownerHwnd)
    if (a.setWindowLongPtrW) a.setWindowLongPtrW(targetHwnd, GWLP_HWNDPARENT, owner)
    else a.setWindowLongW(targetHwnd, GWLP_HWNDPARENT, owner)
  } catch (e) {
    console.warn('[embed] 设置 owner 失败:', (e as Error).message)
  }

  // 5) 若处于最大化/最小化状态先还原，否则不响应定位
  try {
    if (a.isIconic(targetHwnd)) a.showWindow(targetHwnd, 9 /* SW_RESTORE */)
    else if (a.isZoomed(targetHwnd)) a.showWindow(targetHwnd, 9 /* SW_RESTORE */)
  } catch { /* ignore */ }

  // 6) 定位到宿主内容区（屏幕坐标）
  try {
    a.setWindowPos(
      targetHwnd,
      0,
      screenPt.x,
      screenPt.y,
      Math.max(1, Math.round(width)),
      Math.max(1, Math.round(height)),
      SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW
    )
    a.showWindow(targetHwnd, SW_SHOW)
    a.setFocus(targetHwnd)
  } catch (e) {
    console.warn('[embed] 定位停靠窗口失败:', (e as Error).message)
    return 0
  }

  const cls = readString('getClassNameW', targetHwnd)
  const rect = {}
  a.getWindowRect(targetHwnd, rect)
  const r = rect as Rect
  console.log(
    '[embed] 会话窗口已停靠, hwnd:',
    targetHwnd,
    cls,
    '屏幕位置:',
    r.left + ',' + r.top,
    r.right - r.left + 'x' + (r.bottom - r.top)
  )
  return targetHwnd
}

/** 重新定位已停靠的窗口（宿主移动 / 缩放时调用，坐标相对宿主客户区） */
export function repositionDockedWindow(
  childHwnd: number,
  ownerHwnd: number,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  const a = api()
  if (!a || !childHwnd || !ownerHwnd) return
  if (!isWindowAlive(childHwnd)) return
  const screenPt = toScreen(ownerHwnd, x, y)
  if (!screenPt) return
  try {
    a.setWindowPos(
      childHwnd,
      0,
      screenPt.x,
      screenPt.y,
      Math.max(1, Math.round(width)),
      Math.max(1, Math.round(height)),
      SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
    )
  } catch { /* ignore */ }
}

/** 隐藏停靠窗口（宿主最小化时） */
export function hideDockedWindow(childHwnd: number): void {
  const a = api()
  if (!a || !childHwnd) return
  try { a.showWindow(childHwnd, SW_HIDE) } catch { /* ignore */ }
}

/** 显示停靠窗口（宿主恢复时） */
export function showDockedWindow(childHwnd: number): void {
  const a = api()
  if (!a || !childHwnd) return
  try { a.showWindow(childHwnd, SW_SHOW) } catch { /* ignore */ }
}

/** 解除停靠关系（不关闭目标进程） */
export function detachDockedWindow(childHwnd: number): void {
  const a = api()
  if (!a || !childHwnd) return
  try {
    if (a.setWindowLongPtrW) a.setWindowLongPtrW(childHwnd, GWLP_HWNDPARENT, 0)
    else a.setWindowLongW(childHwnd, GWLP_HWNDPARENT, 0)
  } catch { /* ignore */ }
}
