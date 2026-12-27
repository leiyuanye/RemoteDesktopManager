/**
 * 会话标签页内容
 *
 * - RDP：整块区域作为「停靠容器」，主进程把 mstsc 窗口贴到这块矩形上；
 *        建立中显示加载提示，连上后由原生窗口覆盖（DOM 只是底板）
 * - SSH：xterm.js 真实终端，输出经 sessionStream 分发，切换标签不丢历史
 *
 * 所有会话页都保持挂载（非激活时 display:none），切换标签不会丢终端状态。
 */

import React, { useEffect, useRef } from 'react'
import { Spin } from 'antd'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { SessionMeta } from '../types'
import { takeSessionBuffer, subscribeSessionData } from '../utils/sessionStream'

interface SessionPaneProps {
  session: SessionMeta
  active: boolean
}

/** 读取元素矩形（CSS 像素，相对窗口客户区） */
function rectOf(el: HTMLElement | null): { x: number; y: number; width: number; height: number } | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width < 1 || r.height < 1) return null
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }
}

/** SSH 终端 */
function SessionTerminal({ session, active }: SessionPaneProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !window.rdm) return

    const term = new Terminal({
      fontSize: 13,
      fontFamily: 'Consolas, "Courier New", monospace',
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: {
        background: '#0f172a',
        foreground: '#e2e8f0',
        cursor: '#38bdf8',
        selectionBackground: '#334155'
      }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term
    fitRef.current = fit

    const pending = takeSessionBuffer(session.id)
    if (pending) term.write(pending)
    const off = subscribeSessionData(session.id, (data) => term.write(data))

    term.onData((data) => {
      void window.rdm?.session.input(session.id, data)
    })

    const doFit = (): void => {
      if (!host.clientWidth || !host.clientHeight) return
      try {
        fit.fit()
        const { rows, cols } = term
        void window.rdm?.session.resize(session.id, {
          rows,
          cols,
          width: Math.round(host.clientWidth),
          height: Math.round(host.clientHeight)
        })
      } catch { /* ignore */ }
    }

    const observer = new ResizeObserver(() => {
      if (host.clientWidth > 0) doFit()
    })
    observer.observe(host)
    requestAnimationFrame(doFit)

    return () => {
      observer.disconnect()
      off()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [session.id])

  // 切到本标签：重新适配尺寸并聚焦
  useEffect(() => {
    if (!active) return
    const host = hostRef.current
    if (!host) return
    const raf = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
        termRef.current?.focus()
        if (termRef.current) {
          const { rows, cols } = termRef.current
          void window.rdm?.session.resize(session.id, {
            rows,
            cols,
            width: Math.round(host.clientWidth),
            height: Math.round(host.clientHeight)
          })
        }
      } catch { /* ignore */ }
    })
    return () => cancelAnimationFrame(raf)
  }, [active, session.id])

  return <div className="session-terminal-host" ref={hostRef} />
}

export default function SessionPane({ session, active }: SessionPaneProps): React.ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const isSsh = session.type === 'ssh'

  // 激活：告诉主进程把该会话窗口贴到本标签区域；非激活：隐藏窗口
  useEffect(() => {
    if (!window.rdm?.session) return
    if (!active) {
      void window.rdm.session.deactivate(session.id)
      return
    }
    const el = rootRef.current
    if (!el) return

    // 等一帧，确保标签布局完成后再上报区域
    const raf = requestAnimationFrame(() => {
      const rect = rectOf(el)
      if (!rect) return
      void window.rdm.session.activate(session.id, rect)
    })

    const reportRect = (): void => {
      const rect = rectOf(el)
      if (!rect) return
      void window.rdm.session.setRect(session.id, rect)
    }

    const observer = new ResizeObserver(reportRect)
    observer.observe(el)

    // 宿主窗口最大化/缩放后，主进程会广播请求重测（此时 DOM 布局已稳定）。
    // 仅依赖 ResizeObserver 在某些布局下不会触发，这里兜底强制重报一次。
    const offRequest = window.rdm.session.onRequestRect?.(() => {
      requestAnimationFrame(() => requestAnimationFrame(reportRect))
    })

    // window 尺寸变化兜底
    window.addEventListener('resize', reportRect)

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      offRequest?.()
      window.removeEventListener('resize', reportRect)
    }
  }, [active, session.id])

  return (
    <div className={'session-pane' + (active ? ' session-pane-active' : '')} ref={rootRef} data-session-id={session.id}>
      {isSsh ? (
        <SessionTerminal session={session} active={active} />
      ) : (
        <div className="session-rdp-holder">
          {session.status !== 'connected' && (
            <div className="session-placeholder">
              {session.status === 'starting' ? <Spin /> : null}
              <p>{session.message || '正在建立远程桌面连接，请稍候…'}</p>
              {session.status === 'starting' && (
                <p className="session-placeholder-hint">通常需要 5~15 秒，可关闭标签中止</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
