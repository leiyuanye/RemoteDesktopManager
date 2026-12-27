/**
 * 连接工作区 - 左侧树状目录 + 右侧连接详情（master-detail）
 *
 * - 左侧：分组为可折叠的树节点，连接为子节点；支持搜索过滤、双击连接、
 *         分组内拖拽排序、键盘搜索上下移动高亮
 * - 右侧：未选中时展示概览统计；选中后展示连接详情与连接/编辑/删除操作
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { App as AntdApp, Button, Spin, Tag, Tooltip } from 'antd'
import {
  EditOutlined,
  DeleteOutlined,
  LoadingOutlined,
  LockOutlined,
  UnlockOutlined,
  GlobalOutlined,
  UserOutlined,
  PlayCircleOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
  CopyOutlined,
  HolderOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  CaretRightOutlined,
  WindowsOutlined,
  LinuxOutlined,
  PlusOutlined,
  ApartmentOutlined,
  PoweroffOutlined,
  CloudServerOutlined,
  ClockCircleOutlined
} from '@ant-design/icons'
import type { ConnectionDisplay, CloudExpiration } from '../types'
import { BASTION_HOST_OPTIONS } from '../types'
import { UNGROUPED_LABEL } from '../utils/group'
import type { ConnectionSection } from '../utils/group'
import { moveWithinGroup } from '../utils/order'
import { formatExpiryDate, formatExpiryDateTime, expiryDaysLeft, expiryLevel, expiryTooltip } from '../utils/cloudExpiry'

const getBastionHost = (key: string) => BASTION_HOST_OPTIONS.find((o) => o.key === key)

interface Props {
  sections: ConnectionSection[]
  /** 全部分组名（含自定义空分组），用于渲染空分组节点 */
  groups: string[]
  loading: boolean
  connectingId: string | null
  selectedIndex: number
  revealedPasswords: Record<string, string>
  collapsedGroups: Set<string>
  searchKeyword: string
  onToggleGroup: (name: string) => void
  /** 外部触发「回到概览」的信号（每次 +1 时取消选中并显示右侧首页概览） */
  overviewTick?: number
  /** 只读子账号：隐藏新建/编辑/删除/拖拽排序，仅保留查看与连接 */
  readOnly?: boolean
  onAdd?: () => void
  onEdit: (c: ConnectionDisplay) => void
  onDelete: (id: string) => void
  onConnect: (id: string) => void
  onViewPassword: (id: string) => void
  /** 分组内拖拽排序：回传该分组连接的目标顺序 */
  onReorder?: (orderedIds: string[]) => void
  /** 腾讯云一键重启：重启回调与进行中标记（连接填了实例 ID 时显示按钮） */
  rebootingId?: string | null
  onReboot?: (c: ConnectionDisplay) => void
  /** 各连接的到期信息（key = 连接 id） */
  expirations?: Record<string, CloudExpiration>
  /** 各连接到期时间拉取失败原因（key = 连接 id） */
  expiryErrors?: Record<string, string>
}

interface DropTarget {
  id: string
  after: boolean
}

const TREE_WIDTH_KEY = 'rdm.connectionTreeWidth'
const readTreeWidth = (): number => {
  try {
    const v = Number(localStorage.getItem(TREE_WIDTH_KEY))
    if (Number.isFinite(v) && v >= 200 && v <= 520) return v
  } catch { /* ignore */ }
  return 300
}

const formatTime = (s: string): string => {
  if (!s) return '—'
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('zh-CN', { hour12: false })
}

const ConnectionTree: React.FC<Props> = ({
  sections, groups, loading, connectingId, selectedIndex, revealedPasswords,
  collapsedGroups, searchKeyword, onToggleGroup, overviewTick, readOnly = false,
  onAdd, onEdit, onDelete, onConnect, onViewPassword, onReorder,
  rebootingId = null, onReboot, expirations = {}, expiryErrors = {}
}) => {
  const { message } = AntdApp.useApp()
  const searching = searchKeyword.trim().length > 0
  const kw = searchKeyword.trim()
  const treeRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [treeWidth, setTreeWidth] = useState<number>(readTreeWidth)

  // 工具栏「概览」入口：取消选中，回到首次打开时的右侧概览界面
  useEffect(() => {
    if (overviewTick === undefined) return
    setSelectedId(null)
  }, [overviewTick])

  const showOverview = useCallback(() => setSelectedId(null), [setSelectedId])

  // ---- 树结构：按 groups 顺序（拼音序）+ 未分组置底 ----
  const treeGroups = useMemo<ConnectionSection[]>(() => {
    const itemMap = new Map<string, ConnectionDisplay[]>()
    for (const s of sections) itemMap.set(s.name, s.items)

    const list: ConnectionSection[] = []
    const seen = new Set<string>()
    for (const g of groups) {
      seen.add(g)
      const items = itemMap.get(g) ?? []
      if (searching && items.length === 0) continue
      list.push({ name: g, items })
    }
    // 防御：sections 里出现但 groups 未包含的分组
    for (const s of sections) {
      if (s.name && !seen.has(s.name)) list.push({ name: s.name, items: s.items })
    }
    const ungrouped = itemMap.get('')
    if (ungrouped && ungrouped.length > 0) list.push({ name: '', items: ungrouped })
    return list
  }, [sections, groups, searching])

  const total = useMemo(
    () => sections.reduce((sum, s) => sum + s.items.length, 0),
    [sections]
  )

  /** 当前可见（未被折叠）的连接，顺序与 App 的键盘导航 visibleOrdered 一致 */
  const flatVisible = useMemo(
    () => treeGroups.filter((g) => !collapsedGroups.has(g.name)).flatMap((g) => g.items),
    [treeGroups, collapsedGroups]
  )

  // 折叠分组不取消选中：非搜索时从全部（含折叠分组）里找；
  // 搜索时只在命中的可见项里找，避免列表没命中却还展示旧连接
  const selected = useMemo(() => {
    if (!selectedId) return null
    if (searching) return flatVisible.find((c) => c.id === selectedId) ?? null
    for (const g of treeGroups) {
      const hit = g.items.find((c) => c.id === selectedId)
      if (hit) return hit
    }
    return null
  }, [treeGroups, flatVisible, selectedId, searching])

  /** 当前选中连接的到期信息与错误原因 */
  const selectedExpiry = selected ? expirations[selected.id] : undefined
  const selectedExpiryError = selected ? expiryErrors[selected.id] : undefined

  // 统计概览（不随搜索变化时按全量，搜索时用命中集合）
  const stats = useMemo(() => {
    const all = treeGroups.flatMap((g) => g.items)
    return {
      total: all.length,
      groups: groups.filter((g) => treeGroups.some((tg) => tg.name === g && tg.items.length > 0)).length,
      windows: all.filter((c) => c.serverType !== 'linux').length,
      linux: all.filter((c) => c.serverType === 'linux').length
    }
  }, [treeGroups, groups])

  // ---- 键盘搜索高亮 → 同步选中详情并滚动到可视区域 ----
  useEffect(() => {
    if (selectedIndex < 0) return
    const hit = flatVisible[selectedIndex]
    if (hit) setSelectedId(hit.id)
  }, [selectedIndex, flatVisible])

  useEffect(() => {
    if (selectedIndex < 0) return
    const el = treeRef.current?.querySelector('.tree-node.is-kb-focus')
    el?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex, treeGroups, collapsedGroups])

  // 非搜索状态下，选中的连接被删除/移走时清空选中
  useEffect(() => {
    if (!selectedId || searching) return
    const exists = treeGroups.some((g) => g.items.some((c) => c.id === selectedId))
    if (!exists) setSelectedId(null)
  }, [treeGroups, selectedId, searching])

  // ---- 左侧宽度拖拽 ----
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = treeWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(200, Math.min(520, startW + (ev.clientX - startX)))
      setTreeWidth(next)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.classList.remove('is-resizing-tree')
    }
    document.body.classList.add('is-resizing-tree')
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [treeWidth])

  useEffect(() => {
    try { localStorage.setItem(TREE_WIDTH_KEY, String(treeWidth)) } catch { /* ignore */ }
  }, [treeWidth])

  // ---- 复制 ----
  const handleCopy = useCallback(async (text: string, label: string) => {
    try {
      if (window.rdm?.clipboard) {
        const r = await window.rdm.clipboard.write(text)
        if (!r.success) throw new Error(r.error || '复制失败')
      } else {
        await navigator.clipboard.writeText(text)
      }
      message.success(`${label}已复制`)
    } catch (e) {
      message.error(`复制失败: ${(e as Error).message}`)
    }
  }, [message])

  // ---- 拖拽排序（仅分组内，搜索禁用；只读账号不可拖拽） ----
  const canDrag = !searching && !!onReorder && !readOnly

  const resetDrag = () => {
    draggingRef.current = null
    setDraggingId(null)
    setDropTarget(null)
  }

  const handleDragStart = (e: React.DragEvent<HTMLSpanElement>, id: string) => {
    draggingRef.current = id
    setDraggingId(id)
    setDropTarget(null)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
    const row = e.currentTarget.closest('.tree-node')
    if (row) {
      try { e.dataTransfer.setDragImage(row, 24, 15) } catch { /* ignore */ }
    }
  }

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    if (!draggingRef.current) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const after = e.clientY - rect.top > rect.height / 2
    setDropTarget((prev) => (prev && prev.id === id && prev.after === after ? prev : { id, after }))
  }

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDropTarget((prev) => (prev && prev.id === id ? null : prev))
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>, section: ConnectionSection, targetId: string) => {
    e.preventDefault()
    e.stopPropagation()
    const sourceId = draggingRef.current
    const rect = e.currentTarget.getBoundingClientRect()
    const after = e.clientY - rect.top > rect.height / 2
    resetDrag()
    if (!sourceId || sourceId === targetId) return
    const ids = section.items.map((i) => i.id)
    if (!ids.includes(sourceId)) return
    const next = moveWithinGroup(ids, sourceId, targetId, after)
    if (next) onReorder?.(next)
  }

  // ---- 加载 / 空状态 ----
  if (loading) {
    return (
      <div className="conn-workspace">
        <div className="conn-workspace-loading">
          <Spin size="large" />
          <span>正在加载连接列表…</span>
        </div>
      </div>
    )
  }

  const noConnections = total === 0 && !searching

  let flatIndex = -1

  return (
    <div className="conn-workspace">
      {/* ==================== 左侧树 ==================== */}
      <aside className="conn-tree-pane" style={{ width: treeWidth }}>
        <div className="conn-tree-head">
          <span className="conn-tree-head-title">连接目录</span>
          <span className="conn-tree-head-count">{total}</span>
          <span className="conn-tree-head-spacer" />
          <Tooltip title="返回右侧连接概览">
            <button
              type="button"
              className={`conn-tree-overview-btn${selected ? '' : ' is-active'}`}
              onClick={showOverview}
            >
              <ApartmentOutlined />
              <span>概览</span>
            </button>
          </Tooltip>
        </div>

        <div className="conn-tree-scroll" ref={treeRef}>
          {total === 0 && searching && (
            <div className="conn-tree-empty">
              <div className="conn-tree-empty-title">未找到匹配的连接</div>
              <div className="conn-tree-empty-desc">没有名称或 IP 包含「{kw}」的服务器</div>
            </div>
          )}

          {noConnections && (
            <div className="conn-tree-empty">
              <div className="conn-tree-empty-icon"><ApartmentOutlined /></div>
              <div className="conn-tree-empty-title">还没有连接</div>
              <div className="conn-tree-empty-desc">点击右上角「新建连接」添加第一台服务器</div>
            </div>
          )}

          {treeGroups.map((group) => {
            const collapsed = !searching && collapsedGroups.has(group.name)
            return (
              <div className="tree-group" key={group.name || '__ungrouped__'}>
                <button
                  type="button"
                  className={`tree-group-row ${collapsed ? 'is-collapsed' : ''} ${searching ? 'is-static' : ''}`}
                  onClick={() => { if (!searching) onToggleGroup(group.name) }}
                  title={group.name || UNGROUPED_LABEL}
                >
                  <CaretRightOutlined className="tree-caret" />
                  {collapsed
                    ? <FolderOutlined className="tree-folder-icon" />
                    : <FolderOpenOutlined className="tree-folder-icon" />}
                  <span className="tree-group-name">{group.name || UNGROUPED_LABEL}</span>
                  <span className="tree-group-count">{group.items.length}</span>
                </button>

                {!collapsed && (
                  <div className="tree-children">
                    {group.items.map((c) => {
                      flatIndex += 1
                      const idx = flatIndex
                      const isConnecting = connectingId === c.id
                      const isSelected = selectedId === c.id
                      const isKbFocus = selectedIndex === idx && selectedIndex >= 0
                      const isLinux = c.serverType === 'linux'
                      const expInfo = expirations[c.id]
                      const dropCls = dropTarget && dropTarget.id === c.id
                        ? (dropTarget.after ? ' drop-after' : ' drop-before') : ''
                      return (
                        <div
                          key={c.id}
                          className={[
                            'tree-node',
                            isSelected ? 'is-selected' : '',
                            isKbFocus ? 'is-kb-focus' : '',
                            isConnecting ? 'is-connecting' : '',
                            draggingId === c.id ? 'is-dragging' : ''
                          ].filter(Boolean).join(' ') + dropCls}
                          onClick={() => setSelectedId(c.id)}
                          onDoubleClick={() => { if (connectingId === null) onConnect(c.id) }}
                          onDragOver={(e) => handleDragOver(e, c.id)}
                          onDragLeave={(e) => handleDragLeave(e, c.id)}
                          onDrop={(e) => handleDrop(e, group, c.id)}
                          title={`${c.clientName}\n${c.username}@${c.ipAddress}:${c.port}`}
                        >
                          {canDrag && (
                            <span
                              className="tree-drag-handle"
                              draggable
                              title="按住拖拽调整顺序"
                              onClick={(e) => e.stopPropagation()}
                              onDragStart={(e) => handleDragStart(e, c.id)}
                              onDragEnd={resetDrag}
                            >
                              <HolderOutlined />
                            </span>
                          )}
                          <span className={`tree-node-icon ${isLinux ? 'is-linux' : 'is-windows'}`}>
                            {isConnecting
                              ? <LoadingOutlined spin />
                              : (isLinux ? <LinuxOutlined /> : <WindowsOutlined />)}
                          </span>
                          <span className="tree-node-name">{c.clientName}</span>
                          {isConnecting
                            ? <span className="tree-node-status">连接中</span>
                            : (expInfo?.expiredTime && (
                              <Tooltip title={expiryTooltip(expInfo.expiredTime)}>
                                <span className={`tree-node-expiry is-${expiryLevel(expInfo.expiredTime)}`}>
                                  {formatExpiryDate(expInfo.expiredTime)}
                                </span>
                              </Tooltip>
                            ))}
                        </div>
                      )
                    })}
                    {group.items.length === 0 && (
                      <div className="tree-group-empty">暂无连接</div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div className="conn-tree-foot">
          {readOnly ? (
            <>
              <span>只读账号</span>
              <span className="conn-tree-foot-dot">·</span>
              <span>双击连接</span>
            </>
          ) : (
            <>
              <span>双击连接</span>
              <span className="conn-tree-foot-dot">·</span>
              <span>拖动把手排序</span>
            </>
          )}
        </div>
      </aside>

      {/* 拖动分隔条 */}
      <div
        className="conn-tree-resizer"
        onMouseDown={startResize}
        role="separator"
        aria-orientation="vertical"
        title="拖动调整目录宽度"
      />

      {/* ==================== 右侧详情 / 概览 ==================== */}
      <main className="conn-detail-pane">
        {selected ? (
          <div className="conn-detail">
            <div className="conn-detail-hero">
              <div className={`conn-detail-os ${selected.serverType === 'linux' ? 'is-linux' : 'is-windows'}`}>
                {selected.serverType === 'linux' ? <LinuxOutlined /> : <WindowsOutlined />}
              </div>
              <div className="conn-detail-heading">
                <h2 className="conn-detail-title">{selected.clientName}</h2>
                <div className="conn-detail-sub">
                  <span className="conn-detail-sub-item">
                    <FolderOutlined />
                    {(selected.group || '').trim() || UNGROUPED_LABEL}
                  </span>
                  <span className={`conn-detail-os-tag ${selected.serverType === 'linux' ? 'is-linux' : 'is-windows'}`}>
                    {selected.serverType === 'linux' ? 'Linux' : 'Windows'}
                  </span>
                </div>
              </div>
              <div className="conn-detail-actions">
                <Button
                  type="primary"
                  size="middle"
                  icon={connectingId === selected.id ? <LoadingOutlined /> : <PlayCircleOutlined />}
                  disabled={connectingId !== null}
                  onClick={() => onConnect(selected.id)}
                >
                  {connectingId === selected.id ? '连接中…' : '连接'}
                </Button>
                {!readOnly && (
                  <>
                    {selected.cloudInstanceId && (
                      <Button
                        icon={<PoweroffOutlined />}
                        loading={rebootingId === selected.id}
                        onClick={() => onReboot?.(selected)}
                      >
                        重启服务器
                      </Button>
                    )}
                    <Button icon={<EditOutlined />} onClick={() => onEdit(selected)}>编辑</Button>
                    <Button danger icon={<DeleteOutlined />} onClick={() => onDelete(selected.id)}>删除</Button>
                  </>
                )}
                {readOnly && (
                  <span className="conn-detail-readonly-tag" title="只读子账号仅可查看与连接服务器，不能修改连接">
                    <LockOutlined /> 只读账号 · 仅查看与连接
                  </span>
                )}
              </div>
            </div>

            <div className="conn-detail-grid">
              <section className="conn-detail-card">
                <div className="conn-detail-card-title">连接信息</div>

                <div className="conn-detail-row">
                  <span className="conn-detail-label"><GlobalOutlined /> 地址</span>
                  <span className="conn-detail-value">
                    <Tooltip title="点击复制 IP:端口">
                      <button
                        type="button"
                        className="conn-detail-copy"
                        onClick={() => handleCopy(`${selected.ipAddress}:${selected.port}`, 'IP')}
                      >
                        <span className="conn-detail-mono">{selected.ipAddress}:{selected.port}</span>
                        <CopyOutlined className="conn-detail-copy-icon" />
                      </button>
                    </Tooltip>
                  </span>
                </div>

                {selected.cloudInstanceId && (
                  <div className="conn-detail-row">
                    <span className="conn-detail-label"><CloudServerOutlined /> 云实例</span>
                    <span className="conn-detail-value">
                      <span className="conn-detail-mono">{selected.cloudInstanceId}</span>
                    </span>
                  </div>
                )}
                {selected.cloudInstanceId && !selectedExpiry?.expiredTime && selectedExpiryError && (
                  <div className="conn-detail-row">
                    <span className="conn-detail-label"><ClockCircleOutlined /> 到期时间</span>
                    <span className="conn-detail-value">
                      <Tooltip title={selectedExpiryError}>
                        <span className="conn-detail-expiry is-expired" style={{ fontWeight: 400 }}>
                          获取失败：{selectedExpiryError.length > 30 ? selectedExpiryError.slice(0, 30) + '…' : selectedExpiryError}
                        </span>
                      </Tooltip>
                    </span>
                  </div>
                )}
                {selectedExpiry?.expiredTime && (
                  <div className="conn-detail-row">
                    <span className="conn-detail-label"><ClockCircleOutlined /> 到期时间</span>
                    <span className="conn-detail-value conn-detail-value-inline">
                      <span className={`conn-detail-expiry is-${expiryLevel(selectedExpiry.expiredTime)}`}>
                        {formatExpiryDateTime(selectedExpiry.expiredTime)}
                      </span>
                      <Tag
                        color={expiryLevel(selectedExpiry.expiredTime) === 'expired' ? 'error' : expiryLevel(selectedExpiry.expiredTime) === 'soon' ? 'warning' : 'success'}
                        className="tag-modern"
                        style={{ margin: 0 }}
                      >
                        {(() => {
                          const days = expiryDaysLeft(selectedExpiry.expiredTime)
                          if (days === null) return '—'
                          if (days < 0) return `已过期 ${-days} 天`
                          if (days === 0) return '今天到期'
                          return `剩余 ${days} 天`
                        })()}
                      </Tag>
                    </span>
                  </div>
                )}

                <div className="conn-detail-row">
                  <span className="conn-detail-label"><UserOutlined /> 用户名</span>
                  <span className="conn-detail-value">
                    <button
                      type="button"
                      className="conn-detail-copy"
                      onClick={() => handleCopy(selected.username, '用户名')}
                    >
                      <span className="conn-detail-text">{selected.username || '—'}</span>
                      <CopyOutlined className="conn-detail-copy-icon" />
                    </button>
                  </span>
                </div>

                <div className="conn-detail-row">
                  <span className="conn-detail-label"><LockOutlined /> 密码</span>
                  <span className="conn-detail-value conn-detail-value-inline">
                    {selected.hasPassword
                      ? <Tag icon={<LockOutlined />} color="success" className="tag-modern" style={{ margin: 0 }}>已设密码</Tag>
                      : <Tag icon={<UnlockOutlined />} color="warning" className="tag-modern" style={{ margin: 0 }}>无密码</Tag>}
                    {selected.hasPassword && (
                      <Tooltip title={revealedPasswords[selected.id] ? '隐藏密码' : '查看密码'}>
                        <button
                          type="button"
                          className="conn-detail-icon-btn"
                          onClick={() => onViewPassword(selected.id)}
                        >
                          {revealedPasswords[selected.id]
                            ? <EyeInvisibleOutlined />
                            : <EyeOutlined />}
                        </button>
                      </Tooltip>
                    )}
                  </span>
                </div>

                {revealedPasswords[selected.id] && (
                  <div className="password-reveal-box conn-detail-password">
                    <LockOutlined className="password-reveal-icon" />
                    <Tooltip title="点击复制密码">
                      <button
                        type="button"
                        className="password-reveal-text password-reveal-copy"
                        onClick={() => handleCopy(revealedPasswords[selected.id], '密码')}
                      >
                        <span className="password-reveal-text-inner">{revealedPasswords[selected.id]}</span>
                        <CopyOutlined className="copy-icon" />
                      </button>
                    </Tooltip>
                    <span className="password-reveal-timer">（30秒后隐藏）</span>
                  </div>
                )}

                <div className="conn-detail-row">
                  <span className="conn-detail-label">堡垒机 / VPN</span>
                  <span className="conn-detail-value">
                    {selected.bastionHosts && selected.bastionHosts.length > 0 ? (
                      <span className="connection-card-bastions conn-detail-bastions">
                        {selected.bastionHosts.map((key) => {
                          const host = getBastionHost(key)
                          if (!host) return null
                          return (
                            <span
                              key={key}
                              className="bastion-tag"
                              style={{
                                background: host.color + '18',
                                color: host.color,
                                borderColor: host.color + '40'
                              }}
                            >
                              <span className="bastion-tag-dot" style={{ background: host.color }} />
                              {host.label}
                            </span>
                          )
                        })}
                      </span>
                    ) : (
                      <span className="conn-detail-muted">未设置</span>
                    )}
                  </span>
                </div>
              </section>

              <section className="conn-detail-card">
                <div className="conn-detail-card-title">附加信息</div>
                <div className="conn-detail-row">
                  <span className="conn-detail-label">系统类型</span>
                  <span className="conn-detail-value">{selected.serverType === 'linux' ? 'Linux' : 'Windows'}</span>
                </div>
                <div className="conn-detail-row">
                  <span className="conn-detail-label">所属分组</span>
                  <span className="conn-detail-value">{(selected.group || '').trim() || UNGROUPED_LABEL}</span>
                </div>
                <div className="conn-detail-row">
                  <span className="conn-detail-label">创建时间</span>
                  <span className="conn-detail-value">{formatTime(selected.createdAt)}</span>
                </div>
                <div className="conn-detail-row">
                  <span className="conn-detail-label">更新时间</span>
                  <span className="conn-detail-value">{formatTime(selected.updatedAt)}</span>
                </div>
              </section>
            </div>

            <div className="conn-detail-tip">
              小提示：在左侧双击该连接可直接发起连接；Enter 可连接搜索高亮项。
            </div>
          </div>
        ) : noConnections ? (
          <div className="conn-detail-overview">
            <div className="conn-overview-icon"><DesktopPlaceholder /></div>
            <h2 className="conn-overview-title">开始管理你的服务器</h2>
            <p className="conn-overview-desc">新建连接后，会按分组列在左侧目录树里，点击查看详情，双击即可连接。</p>
            {onAdd && !readOnly && (
              <Button type="primary" icon={<PlusOutlined />} onClick={onAdd}>新建连接</Button>
            )}
            {readOnly && (
              <p className="conn-overview-readonly">当前为只读子账号，服务器连接由管理员统一维护。</p>
            )}
          </div>
        ) : (
          <div className="conn-detail-overview">
            <div className="conn-overview-icon"><ApartmentOutlined /></div>
            <h2 className="conn-overview-title">
              {searching ? `找到 ${total} 个匹配连接` : '连接中心'}
            </h2>
            <p className="conn-overview-desc">
              {searching
                ? <>左侧已按分组列出包含「{kw}」的服务器，点击查看详情，双击直接连接。</>
                : '在左侧目录树中选择一台服务器查看详情；双击连接即可打开会话。'}
            </p>

            {!searching && (
              <div className="conn-overview-stats">
                <div className="conn-stat-card">
                  <div className="conn-stat-value">{stats.total}</div>
                  <div className="conn-stat-label">连接总数</div>
                </div>
                <div className="conn-stat-card">
                  <div className="conn-stat-value">{stats.groups}</div>
                  <div className="conn-stat-label">分组</div>
                </div>
                <div className="conn-stat-card">
                  <div className="conn-stat-value is-windows">{stats.windows}</div>
                  <div className="conn-stat-label">Windows</div>
                </div>
                <div className="conn-stat-card">
                  <div className="conn-stat-value is-linux">{stats.linux}</div>
                  <div className="conn-stat-label">Linux</div>
                </div>
              </div>
            )}

            <div className="conn-overview-hints">
              <span><b>单击</b> 查看详情</span>
              <span><b>双击</b> 直接连接</span>
              {!readOnly && <span><b>拖动</b> 左侧把手调整同组顺序</span>}
              <span><b>拖动分隔线</b> 调整目录宽度</span>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

/** 概览占位图标（纯 SVG，避免额外资源依赖） */
const DesktopPlaceholder: React.FC = () => (
  <svg width="56" height="56" viewBox="0 0 56 56" fill="none" aria-hidden="true">
    <rect x="6" y="10" width="44" height="28" rx="4" stroke="currentColor" strokeWidth="2.4" />
    <path d="M21 46h14M28 38v8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    <path d="M15 20h10M15 26h16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" opacity="0.55" />
  </svg>
)

export default ConnectionTree
