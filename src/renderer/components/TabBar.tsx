/**
 * 浏览器式标签栏
 * 第一个固定为「连接列表」，其后是各个已打开的会话标签（可关闭）
 */

import React from 'react'
import { CloseOutlined, DesktopOutlined, CodeOutlined, AppstoreOutlined, LoadingOutlined } from '@ant-design/icons'

export type TabKind = 'list' | 'rdp' | 'ssh'

export interface TabItem {
  key: string
  title: string
  kind: TabKind
  status?: 'starting' | 'connected' | 'error'
  closable: boolean
  /** 鼠标悬停提示（IP、用户等） */
  hint?: string
}

interface TabBarProps {
  tabs: TabItem[]
  activeKey: string
  onSelect: (key: string) => void
  onClose: (key: string) => void
  /** 关闭全部会话标签 */
  onCloseAll?: () => void
}

function TabIcon({ kind }: { kind: TabKind }): React.ReactElement {
  if (kind === 'rdp') return <DesktopOutlined />
  if (kind === 'ssh') return <CodeOutlined />
  return <AppstoreOutlined />
}

export default function TabBar({ tabs, activeKey, onSelect, onClose, onCloseAll }: TabBarProps): React.ReactElement {
  const hasSessionTabs = tabs.some((t) => t.closable)
  return (
    <div className="tab-bar">
      <div className="tab-strip">
        {tabs.map((tab) => {
          const active = tab.key === activeKey
          return (
            <div
              key={tab.key}
              className={'tab-item' + (active ? ' tab-item-active' : '') + (tab.kind === 'list' ? ' tab-item-list' : '')}
              onClick={() => onSelect(tab.key)}
              onAuxClick={(e) => {
                if (e.button === 1 && tab.closable) {
                  e.preventDefault()
                  onClose(tab.key)
                }
              }}
              title={tab.hint || tab.title}
              role="tab"
              aria-selected={active}
            >
              <span className={'tab-icon tab-icon-' + tab.kind}>
                {tab.status === 'starting' ? <LoadingOutlined spin /> : <TabIcon kind={tab.kind} />}
              </span>
              <span className="tab-title">{tab.title}</span>
              {tab.status === 'error' && <span className="tab-dot tab-dot-error" />}
              {tab.closable && (
                <button
                  type="button"
                  className="tab-close"
                  title="关闭标签"
                  onClick={(e) => {
                    e.stopPropagation()
                    onClose(tab.key)
                  }}
                >
                  <CloseOutlined />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {hasSessionTabs && onCloseAll && (
        <button type="button" className="tab-close-all" onClick={onCloseAll} title="关闭全部会话标签">
          关闭全部会话
        </button>
      )}
    </div>
  )
}
