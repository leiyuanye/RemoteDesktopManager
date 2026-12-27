/**
 * 应用主布局
 * 结构：TitleBar（无边框标题栏）+ Toolbar（工具栏）+ Content（主体）
 * 竖屏优化：紧凑工具栏，次要功能收纳进下拉菜单
 */

import React, { useState, useEffect, useRef } from 'react'
import { Button, Input, Switch, Tooltip, message, Dropdown, Select } from 'antd'
import type { MenuProps } from 'antd'
import {
  PlusOutlined,
  SearchOutlined,
  ExportOutlined,
  ImportOutlined,
  SunOutlined,
  MoonOutlined,
  DesktopOutlined,
  SettingOutlined,
  FolderOutlined,
  LinkOutlined,
  VerticalAlignTopOutlined,
  VerticalAlignBottomOutlined,
  NodeCollapseOutlined,
  NodeExpandOutlined,
  UserOutlined,
  LogoutOutlined,
  ClockCircleOutlined,
} from '@ant-design/icons'
import TitleBar from './TitleBar'
import type { AuthUser } from '../types'

type ThemeMode = 'light' | 'dark' | 'system'

interface LayoutProps {
  children: React.ReactNode
  onAdd: () => void
  onServerSearch?: (keyword: string) => void
  onServerSearchConnect?: () => void
  onServerSearchNavigate?: (direction: 'up' | 'down' | 'activate') => void
  groups?: string[]
  activeGroup?: string | null
  onGroupChange?: (group: string | null) => void
  /** 是否已折叠全部分组 */
  allGroupsCollapsed?: boolean
  /** 折叠 / 展开全部分组 */
  onToggleAllGroups?: () => void
  /** 当前登录用户（显示在工具栏右侧，可退出登录） */
  currentUser?: AuthUser | null
  onLogout?: () => void
  /** 只读子账号：隐藏新建连接、导入导出、分组管理与系统设置入口 */
  readOnly?: boolean
  searchActive?: boolean
  onExport?: () => void
  onImport?: () => void
  onSettings?: () => void
  onGroupManage?: () => void
  /** 手动刷新各连接的到期时间 */
  onRefreshExpirations?: () => void
  cloudExpLoading?: boolean
  theme?: ThemeMode
  onThemeChange?: (theme: ThemeMode) => void
  /** 是否渲染自定义标题栏（标签页模式下由外层统一渲染） */
  showTitleBar?: boolean
  /** 内容区不滚动（由子组件自己管理分栏滚动） */
  fullHeight?: boolean
  /** 隐藏工具栏的分组下拉（左侧树已承担分组导航） */
  hideGroupFilter?: boolean
}

const Layout: React.FC<LayoutProps> = ({ children, onAdd, onServerSearch, onServerSearchConnect, onServerSearchNavigate, groups, activeGroup, onGroupChange, allGroupsCollapsed = false, onToggleAllGroups, currentUser, onLogout, readOnly = false, searchActive, onExport, onImport, onSettings, onGroupManage, onRefreshExpirations, cloudExpLoading = false, theme, onThemeChange, showTitleBar = true, fullHeight = false, hideGroupFilter = false }) => {
  const [autoStart, setAutoStart] = useState(false)
  const [autoStartLoading, setAutoStartLoading] = useState(true)
  const [messageApi, contextHolder] = message.useMessage()
  const isElectron = !!window.rdm

  // 滚动到顶部/底部悬浮按钮逻辑
  const contentRef = useRef<HTMLDivElement | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const [showScrollBtns, setShowScrollBtns] = useState(false)
  const [atTop, setAtTop] = useState(true)
  const [atBottom, setAtBottom] = useState(false)

  useEffect(() => {
    const container = contentRef.current
    if (!container) return

    let justMounted = true
    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = container
      const scrollable = scrollHeight - clientHeight > 8
      setAtTop(scrollTop <= 8)
      setAtBottom(scrollTop + clientHeight >= scrollHeight - 8)
      if (scrollable && !justMounted) {
        setShowScrollBtns(true)
        if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current)
        hideTimerRef.current = window.setTimeout(() => setShowScrollBtns(false), 1800)
      } else if (!scrollable) {
        setShowScrollBtns(false)
      }
      justMounted = false
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    onScroll()
    return () => {
      container.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current)
    }
  }, [])

  const scrollToTop = () => {
    contentRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const scrollToBottom = () => {
    const el = contentRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  useEffect(() => {
    if (window.rdm) {
      window.rdm.settings.getAutoStart().then((r) => {
        setAutoStart(r.enabled)
        setAutoStartLoading(false)
      })
    } else {
      setAutoStartLoading(false)
    }
  }, [])

  const handleAutoStartChange = async (checked: boolean) => {
    if (!window.rdm) return
    setAutoStart(checked)
    const r = await window.rdm.settings.setAutoStart(checked)
    if (!r.success) messageApi.error(r.error || '设置失败')
  }

  const handleCreateDesktopShortcut = async () => {
    if (!window.rdm) return
    try {
      const r = await window.rdm.settings.createDesktopShortcut()
      if (r.success) messageApi.success('桌面快捷方式已创建！')
      else messageApi.error(r.error || '创建失败')
    } catch (e) {
      messageApi.error(`创建失败: ${(e as Error).message}`)
    }
  }

  // 设置下拉菜单（主题、开机启动、桌面快捷方式）
  const settingsMenuItems: MenuProps['items'] = [
    {
      key: 'theme-group',
      type: 'group',
      label: '主题',
      children: [
        {
          key: 'light',
          icon: <SunOutlined />,
          label: '亮色',
          onClick: () => onThemeChange?.('light'),
        },
        {
          key: 'dark',
          icon: <MoonOutlined />,
          label: '暗色',
          onClick: () => onThemeChange?.('dark'),
        },
        {
          key: 'system',
          icon: <DesktopOutlined />,
          label: '跟随系统',
          onClick: () => onThemeChange?.('system'),
        },
      ],
    },
    { type: 'divider' },
    {
      key: 'autostart',
      label: (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>开机自启动</span>
          <Switch
            size="small"
            checked={autoStart}
            loading={autoStartLoading}
            onChange={handleAutoStartChange}
            onClick={(_, e) => e.stopPropagation()}
          />
        </div>
      ),
    },
    {
      key: 'shortcut',
      icon: <LinkOutlined />,
      label: '创建桌面快捷方式',
      onClick: handleCreateDesktopShortcut,
    },
    { type: 'divider' },
    ...(readOnly ? [] : [
      {
        key: 'group-manage',
        icon: <FolderOutlined />,
        label: '分组管理',
        onClick: onGroupManage,
      },
      {
        key: 'system-settings',
        icon: <SettingOutlined />,
        label: '系统设置',
        onClick: onSettings,
      },
      ...(onRefreshExpirations ? [{
        key: 'cloud-refresh',
        icon: <ClockCircleOutlined />,
        label: cloudExpLoading ? '正在刷新到期时间…' : '刷新到期时间',
        onClick: onRefreshExpirations,
      }] : []),
    ] as NonNullable<MenuProps['items']>),
    ...(readOnly ? [] : [{ type: 'divider' as const }]),
    ...(currentUser ? [
      {
        key: 'user-logout',
        icon: <LogoutOutlined />,
        label: `退出登录（${currentUser.username}）`,
        onClick: onLogout,
      },
    ] as NonNullable<MenuProps['items']> : []),
  ]

  return (
    <div className="app-layout">
      {contextHolder}

      {/* 无边框自定义标题栏（仅 Electron 环境，标签页模式下由外层渲染） */}
      {showTitleBar && isElectron && <TitleBar />}

      {/* 工具栏 */}
      <div className="app-toolbar">
        <div className="app-toolbar-left">
          <div className="search-group">
            {!hideGroupFilter && groups && groups.length > 0 && (
              <Select
                className="group-filter"
                size="small"
                value={activeGroup ?? '__all__'}
                onChange={(v) => onGroupChange?.(v === '__all__' ? null : v)}
                options={[
                  { value: '__all__', label: '全部分组' },
                  ...groups.map((g) => ({ value: g, label: g }))
                ]}
                popupMatchSelectWidth={false}
                disabled={searchActive}
                title={searchActive ? '搜索时忽略分组筛选' : (activeGroup ?? '全部分组')}
              />
            )}
            {onToggleAllGroups && (
              <Tooltip title={allGroupsCollapsed ? '展开全部分组' : '折叠全部分组'}>
                <Button
                  type="text"
                  size="small"
                  className="toolbar-ghost-btn toolbar-collapse-all-btn"
                  icon={allGroupsCollapsed ? <NodeExpandOutlined /> : <NodeCollapseOutlined />}
                  onClick={onToggleAllGroups}
                >
                  {allGroupsCollapsed ? '展开全部' : '折叠全部'}
                </Button>
              </Tooltip>
            )}
            {onServerSearch && (
              <div className="search-input-wrapper">
                <Input
                  placeholder="搜索名称 / IP（回车连接）"
                  prefix={<SearchOutlined />}
                  allowClear
                  onChange={(e) => onServerSearch?.(e.target.value)}
                  onPressEnter={onServerSearchConnect}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      onServerSearchNavigate?.('up')
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      onServerSearchNavigate?.('down')
                    }
                    // 回车交给 onPressEnter 统一处理，避免一次按键触发两次连接
                  }}
                  size="small"
                />
              </div>
            )}
          </div>
        </div>

        <div className="app-toolbar-right">
          {/* 导入/导出（仅管理员） */}
          {isElectron && !readOnly && onExport && onImport && (
            <>
              <Tooltip title="导出连接列表">
                <Button
                  type="text"
                  size="small"
                  icon={<ExportOutlined />}
                  onClick={onExport}
                  className="toolbar-ghost-btn"
                />
              </Tooltip>
              <Tooltip title="导入连接列表">
                <Button
                  type="text"
                  size="small"
                  icon={<ImportOutlined />}
                  onClick={onImport}
                  className="toolbar-ghost-btn"
                />
              </Tooltip>
            </>
          )}

          {/* 设置菜单 */}
          <Dropdown menu={{ items: settingsMenuItems, selectedKeys: [theme || 'system'] }} placement="bottomRight" trigger={['click']}>
            <Tooltip title="设置">
              <Button
                type="text"
                size="small"
                icon={<SettingOutlined />}
                className="toolbar-ghost-btn"
              />
            </Tooltip>
          </Dropdown>

          {/* 当前账号（点击可退出登录） */}
          {currentUser && (
            <Dropdown
              placement="bottomRight"
              trigger={['click']}
              menu={{
                items: [
                  {
                    key: 'info',
                    disabled: true,
                    label: (
                      <div className="toolbar-user-info">
                        <b>{currentUser.username}</b>
                        <span>{currentUser.role === 'admin' ? '管理员 · 全部权限' : '只读子账号 · 仅查看与连接'}</span>
                      </div>
                    )
                  },
                  { type: 'divider' },
                  { key: 'logout', icon: <LogoutOutlined />, label: '退出登录 / 切换账号', onClick: onLogout }
                ]
              }}
            >
              <button type="button" className="toolbar-user-btn" title="当前账号">
                <UserOutlined />
                <span className="toolbar-user-name">{currentUser.username}</span>
                <span className={`toolbar-role-tag ${currentUser.role === 'admin' ? 'is-admin' : 'is-user'}`}>
                  {currentUser.role === 'admin' ? '管理员' : '只读'}
                </span>
              </button>
            </Dropdown>
          )}

          {/* 新建连接（仅管理员） */}
          {!readOnly && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={onAdd}
              size="small"
              className="btn-primary"
            >
              新建连接
            </Button>
          )}

          {/* 作者标识 */}
          <span className="author-badge" title="本工具作者">
            <span className="author-badge-icon">✦</span>
            作者 · 生活就是敲敲敲
          </span>
        </div>
      </div>

      {/* 主体内容区 */}
      <div className={`app-content${fullHeight ? ' app-content-full' : ''}`} ref={contentRef}>
        {children}
      </div>

      {/* 滚动到顶部 / 去到底部悬浮按钮 */}
      {showScrollBtns && (
        <div className="scroll-fab-group">
          {!atTop && (
            <button className="scroll-fab" onClick={scrollToTop} title="回到顶部">
              <VerticalAlignTopOutlined />
            </button>
          )}
          {!atBottom && (
            <button className="scroll-fab" onClick={scrollToBottom} title="去到底部">
              <VerticalAlignBottomOutlined />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export default Layout
