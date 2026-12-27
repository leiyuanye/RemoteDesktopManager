/**
 * 应用根组件
 * 布局：标题栏 → 标签栏（连接列表 + 各会话）→ 标签内容
 * 会话以浏览器式多标签打开，切换标签即切换对应的远程窗口
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { ConfigProvider, App as AntdApp, message, Modal, Spin, theme as antdTheme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import Layout from './components/Layout'
import TitleBar from './components/TitleBar'
import TabBar from './components/TabBar'
import type { TabItem } from './components/TabBar'
import ConnectionTree from './components/ConnectionTree'
import ConnectionForm from './components/ConnectionForm'
import SettingsPanel from './components/SettingsPanel'
import GroupManager from './components/GroupManager'
import SessionPane from './components/SessionPane'
import LoginScreen from './components/LoginScreen'
import { useTheme } from './hooks/useTheme'
import { groupConnections, collectGroups } from './utils/group'
import { pushSessionData, clearSessionStream } from './utils/sessionStream'
import type {
  AuthUser,
  ConnectionDisplay,
  CreateConnectionInput,
  UpdateConnectionInput,
  OpenMode,
  SessionEvent,
  CloudExpiration
} from './types'

// 示例数据
const sampleConnections: ConnectionDisplay[] = [
  { id: '1', clientName: '生产服务器-A', group: '生产环境', serverType: 'windows', ipAddress: '10.0.0.10', port: 3389, username: 'admin', hasPassword: true, bastionHosts: [], createdAt: '2026-01-15T08:00:00Z', updatedAt: '2026-06-10T10:00:00Z' },
  { id: '2', clientName: '测试服务器-B', group: '生产环境', serverType: 'windows', ipAddress: '10.0.0.20', port: 3389, username: 'testuser', hasPassword: true, bastionHosts: ['ops'], createdAt: '2026-02-20T09:00:00Z', updatedAt: '2026-06-09T14:00:00Z' },
  { id: '3', clientName: '开发服务器-C', group: '测试环境', serverType: 'linux', ipAddress: '192.168.1.100', port: 22, username: 'root', hasPassword: false, bastionHosts: [], createdAt: '2026-03-10T11:00:00Z', updatedAt: '2026-06-08T09:00:00Z' },
]

const TAB_LIST = 'list'

/** 会话标签 */
interface SessionTab {
  key: string
  connectionId: string
  title: string
  type: 'rdp' | 'ssh'
  username: string
  target: string
  /** 主进程会话 ID（建立成功后才有） */
  sessionId?: string
  status: 'starting' | 'connected' | 'error'
  message: string
}

export default function App() {
  const { theme: currentTheme, setTheme, isDark } = useTheme()
  const [connections, setConnections] = useState<ConnectionDisplay[]>([])
  const [loading, setLoading] = useState(true)
  const [encryptionOk, setEncryptionOk] = useState(true)
  const [formVisible, setFormVisible] = useState(false)
  const [editingConnection, setEditingConnection] = useState<ConnectionDisplay | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [messageApi, contextHolder] = message.useMessage()

  // ---- 登录与权限 ----
  /** 当前登录用户（null = 未登录，显示登录页） */
  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  /** 是否已完成登录状态检查（主进程返回前避免闪烁） */
  const [authReady, setAuthReady] = useState(!window.rdm?.auth)
  const [needsBootstrap, setNeedsBootstrap] = useState(false)
  const isAdmin = authUser?.role === 'admin'
  const readOnly = !isAdmin

  // 服务器搜索状态
  const [serverSearchKeyword, setServerSearchKeyword] = useState('')
  const [serverSearchSelectedIndex, setServerSearchSelectedIndex] = useState(-1)

  // 分组：当前筛选的分组（null 表示全部）与折叠状态
  const [activeGroup, setActiveGroup] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  // 密码查看相关状态（取消验证，直接显示）
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, string>>({})

  // 导出/导入 passphrase 弹窗
  const [exportModalVisible, setExportModalVisible] = useState(false)
  const [exportPassphrase, setExportPassphrase] = useState('')
  const [exporting, setExporting] = useState(false)
  const [importModalVisible, setImportModalVisible] = useState(false)
  const [importPassphrase, setImportPassphrase] = useState('')
  const [importing, setImporting] = useState(false)

  // 设置面板
  const [settingsVisible, setSettingsVisible] = useState(false)
  // 分组管理弹窗
  const [groupManagerVisible, setGroupManagerVisible] = useState(false)
  // 自定义空分组（分组管理中手动创建，持久化在设置里）
  const [customGroups, setCustomGroups] = useState<string[]>([])
  // 腾讯云轻量应用服务器（SecretId/SecretKey 随每个连接的数据一起保存与同步）
  const [rebootingId, setRebootingId] = useState<string | null>(null)
  /** 各连接的到期信息（key = 连接 id） */
  const [cloudExpirations, setCloudExpirations] = useState<Record<string, CloudExpiration>>({})
  /** 各连接到期时间拉取失败原因（key = 连接 id） */
  const [cloudExpiryErrors, setCloudExpiryErrors] = useState<Record<string, string>>({})
  const [cloudExpLoading, setCloudExpLoading] = useState(false)


  // 连接打开方式：外置 / 内置（来自设置）
  const [openMode, setOpenMode] = useState<OpenMode>('external')

  // ---- 标签页状态 ----
  const [tabs, setTabs] = useState<SessionTab[]>([])
  const [activeKey, setActiveKey] = useState<string>(TAB_LIST)
  const tabsRef = useRef<SessionTab[]>([])
  const activeKeyRef = useRef<string>(TAB_LIST)
  /** 会话 ID 尚未绑定时收到的 status/closed 事件，绑定后回放 */
  const pendingEventsRef = useRef(new Map<string, SessionEvent[]>())
  /** 标签内容区（停靠区域基准） */
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const setTabsBoth = useCallback((next: SessionTab[]) => {
    tabsRef.current = next
    setTabs(next)
  }, [])

  const setActiveBoth = useCallback((key: string) => {
    activeKeyRef.current = key
    setActiveKey(key)
  }, [])

  // ---- 初始化：登录状态 ----
  useEffect(() => {
    if (!window.rdm?.auth) return
    let cancelled = false
    const checkSession = async () => {
      try {
        const r = await window.rdm.auth.session()
        if (cancelled) return
        if (r.success) {
          setAuthUser(r.user ?? null)
          setNeedsBootstrap(!!r.needsBootstrap)
        } else {
          setAuthUser(null)
        }
      } catch {
        if (!cancelled) setAuthUser(null)
      } finally {
        if (!cancelled) setAuthReady(true)
      }
    }
    checkSession()
    return () => { cancelled = true }
  }, [])

  // ---- 初始化 ----
  useEffect(() => {
    if (!window.rdm) {
      setConnections(sampleConnections)
      setLoading(false)
      return
    }

    const initApp = async () => {
      try {
        const cryptoResult = await window.rdm.crypto.check()
        if (!cryptoResult.available) {
          setEncryptionOk(false)
          messageApi.warning({ content: cryptoResult.message, duration: 0 })
        }

        const listResult = await window.rdm.connection.list()
        if (listResult.success && listResult.data) {
          setConnections(listResult.data)
        } else {
          messageApi.info('使用示例数据')
          setConnections(sampleConnections)
        }

        // 读取连接打开方式设置
        try {
          const settingsResult = await window.rdm.settings.getTraySettings()
          if (settingsResult.success && settingsResult.data) {
            setOpenMode(settingsResult.data.openMode === 'embedded' ? 'embedded' : 'external')
          }
        } catch { /* ignore */ }

        // 渲染进程重载（如热更新）后恢复已有会话标签
        try {
          const sessionResult = await window.rdm.session.list()
          if (sessionResult.success && sessionResult.data && sessionResult.data.length > 0) {
            const restored: SessionTab[] = sessionResult.data.map((s) => ({
              key: s.id,
              connectionId: '',
              title: s.title,
              type: s.type,
              username: s.username,
              target: s.target,
              sessionId: s.id,
              status: s.status,
              message: s.message
            }))
            tabsRef.current = restored
            setTabs(restored)
          }
        } catch { /* ignore */ }
      } catch (e) {
        console.warn('初始化失败，使用示例数据:', e)
        setConnections(sampleConnections)
      } finally {
        setLoading(false)
      }
    }

    initApp()
  }, [])

  // ---- 会话事件（状态 / 输出 / 关闭） ----
  const applySessionEvent = useCallback((key: string, event: SessionEvent) => {
    if (event.type === 'status') {
      const next = tabsRef.current.map((t) =>
        t.key === key
          ? { ...t, status: event.status ?? t.status, message: event.message ?? t.message }
          : t
      )
      tabsRef.current = next
      setTabs(next)
      return
    }
    if (event.type === 'closed') {
      const list = tabsRef.current
      const idx = list.findIndex((t) => t.key === key)
      if (idx < 0) return
      const next = list.filter((t) => t.key !== key)
      tabsRef.current = next
      setTabs(next)
      if (activeKeyRef.current === key) {
        const fallback = next[Math.min(idx, next.length - 1)]
        setActiveBoth(fallback ? fallback.key : TAB_LIST)
      }
      const closed = list[idx]
      if (closed.sessionId) clearSessionStream(closed.sessionId)
      if (event.reason) messageApi.info(event.reason)
    }
  }, [messageApi, setActiveBoth])

  useEffect(() => {
    if (!window.rdm) return
    const off = window.rdm.session.onEvent((event: SessionEvent) => {
      if (event.type === 'data') {
        if (event.data) pushSessionData(event.sessionId, event.data)
        return
      }
      const tab = tabsRef.current.find((t) => t.sessionId === event.sessionId)
      if (!tab) {
        // sessionId 还没绑定到标签：先缓存，绑定后回放
        const buffered = pendingEventsRef.current.get(event.sessionId) ?? []
        buffered.push(event)
        pendingEventsRef.current.set(event.sessionId, buffered)
        return
      }
      applySessionEvent(tab.key, event)
    })
    return off
  }, [applySessionEvent])

  // ---- 加载列表 ----
  const loadConnections = useCallback(async (silent = false) => {
    if (!window.rdm) return
    if (!silent) setLoading(true)
    try {
      const r = await window.rdm.connection.list()
      if (r.success && r.data) setConnections(r.data)
      else if (!silent) messageApi.error(r.error || '获取连接列表失败')
    } catch (e) {
      if (!silent) messageApi.error(`加载异常: ${(e as Error).message}`)
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  // 共享数据被其它设备修改时（主进程文件监听触发），静默刷新列表
  useEffect(() => {
    if (!window.rdm?.connection?.onChanged) return
    const off = window.rdm.connection.onChanged(() => {
      void loadConnections(true)
    })
    return off
  }, [loadConnections])

  // 设置面板关闭后刷新打开方式（可能已在面板中修改）
  const reloadOpenMode = useCallback(async () => {
    if (!window.rdm) return
    try {
      const r = await window.rdm.settings.getTraySettings()
      if (r.success && r.data) {
        setOpenMode(r.data.openMode === 'embedded' ? 'embedded' : 'external')
      }
    } catch { /* ignore */ }
  }, [])


  // ---- 分组 + 搜索过滤 ----
  /** 重载自定义分组（来自设置里的 customGroups） */
  const reloadCustomGroups = useCallback(async () => {
    if (!window.rdm) return
    try {
      const r = await window.rdm.settings.getTraySettings()
      if (r.success && r.data) {
        setCustomGroups(Array.isArray(r.data.customGroups) ? r.data.customGroups : [])
      }
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    void reloadCustomGroups()
  }, [reloadCustomGroups])

  // 连接派生分组 + 自定义空分组 合并（排序保持拼音序）
  const groups = useMemo(() => {
    const set = new Set(customGroups)
    for (const name of collectGroups(connections)) set.add(name)
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }, [connections, customGroups])

  /** 有关键词时进入「全局搜索」模式：跨全部分组检索，忽略分组筛选 */
  const isSearching = serverSearchKeyword.trim().length > 0

  const visibleConnections = useMemo(() => {
    const kw = serverSearchKeyword.trim().toLowerCase()
    return connections.filter((c) => {
      if (kw) {
        return c.clientName.toLowerCase().includes(kw) || c.ipAddress.toLowerCase().includes(kw)
      }
      if (activeGroup !== null && (c.group || '').trim() !== activeGroup) return false
      return true
    })
  }, [connections, activeGroup, serverSearchKeyword])

  const sections = useMemo(() => groupConnections(visibleConnections), [visibleConnections])

  /** 搜索时强制展开所有分组，保证命中项一定可见 */
  const effectiveCollapsedGroups = useMemo(
    () => (isSearching ? new Set<string>() : collapsedGroups),
    [isSearching, collapsedGroups]
  )

  // 折叠后仍可见的连接，键盘 ↑↓ 与回车都基于它，保证高亮与实际视觉一致
  const visibleOrdered = useMemo(
    () => sections.filter((s) => !effectiveCollapsedGroups.has(s.name)).flatMap((s) => s.items),
    [sections, effectiveCollapsedGroups]
  )

  // 分组被删空时自动回到「全部」
  useEffect(() => {
    if (activeGroup !== null && !groups.includes(activeGroup)) setActiveGroup(null)
  }, [groups, activeGroup])

  const toggleGroupCollapse = useCallback((name: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }, [])

  // 工具栏「折叠全部分组 / 展开全部分组」
  const allGroupsCollapsed = groups.length > 0 && groups.every((g) => collapsedGroups.has(g))
  const toggleAllGroups = useCallback(() => {
    setCollapsedGroups((prev) => {
      if (groups.length > 0 && groups.every((g) => prev.has(g))) return new Set<string>()
      return new Set(groups)
    })
  }, [groups])

  // 「概览」入口：取消左侧选中，回到右侧首页概览界面（工具栏与目录树头部共用）
  const [overviewTick, setOverviewTick] = useState(0)
  const showOverview = useCallback(() => setOverviewTick((t) => t + 1), [])

  // ---- 标签操作 ----
  /** 关闭标签（同时结束对应会话） */
  const closeTab = useCallback((key: string) => {
    const list = tabsRef.current
    const idx = list.findIndex((t) => t.key === key)
    if (idx < 0) return
    const tab = list[idx]

    if (tab.sessionId && window.rdm?.session) {
      void window.rdm.session.close(tab.sessionId)
      clearSessionStream(tab.sessionId)
    }

    const next = list.filter((t) => t.key !== key)
    tabsRef.current = next
    setTabs(next)
    if (activeKeyRef.current === key) {
      const fallback = next[Math.min(idx, next.length - 1)]
      setActiveBoth(fallback ? fallback.key : TAB_LIST)
    }
  }, [setActiveBoth])

  /** 关闭全部会话标签，回到连接列表 */
  const closeAllTabs = useCallback(() => {
    for (const t of [...tabsRef.current]) closeTab(t.key)
    setActiveBoth(TAB_LIST)
  }, [closeTab, setActiveBoth])

  // ---- 登录 / 退出 ----
  const handleLoginSuccess = useCallback((u: AuthUser) => {
    setAuthUser(u)
    setNeedsBootstrap(false)
    void loadConnections(true)
  }, [loadConnections])

  const handleLogout = useCallback(async () => {
    closeAllTabs()
    setRevealedPasswords({})
    setSettingsVisible(false)
    setGroupManagerVisible(false)
    try { await window.rdm?.auth?.logout() } catch { /* ignore */ }
    setAuthUser(null)
    try {
      const r = await window.rdm?.auth?.session()
      if (r?.success) setNeedsBootstrap(!!r.needsBootstrap)
    } catch { /* ignore */ }
  }, [closeAllTabs])

  const warnReadOnly = useCallback(() => {
    messageApi.warning('当前为只读子账号，仅管理员可修改连接与设置')
  }, [messageApi])


  /** 拉取各连接自己的到期时间（每个连接使用自己的 SecretId/SecretKey） */
  const refreshExpirations = useCallback(async (silent = true) => {
    const api = window.rdm?.cloud
    if (!api) return
    const hasCloud = connections.some(
      (c) => (c.cloudInstanceId || '').trim() && (c.cloudSecretId || '').trim() && c.hasCloudSecretKey
    )
    if (!hasCloud) { setCloudExpirations({}); setCloudExpiryErrors({}); return }
    if (!silent) setCloudExpLoading(true)
    try {
      const r = await api.getExpirations()
      if (r.success && r.data) {
        setCloudExpirations(r.data.items)
        const errs: Record<string, string> = {}
        for (const f of r.data.failed) errs[f.connectionId] = f.error
        setCloudExpiryErrors(errs)
        if (!silent) {
          const failed = r.data.failed
          if (failed.length) {
            const first = failed[0]
            const name = connections.find((c) => c.id === first.connectionId)?.clientName || first.instanceId
            messageApi.warning(
              `已刷新 ${Object.keys(r.data.items).length} 台；${failed.length} 台失败：${name} - ${first.error}${failed.length > 1 ? ' 等' : ''}`,
              6
            )
          } else {
            messageApi.success(`已刷新 ${Object.keys(r.data.items).length} 台实例的到期时间`)
          }
        }
      } else if (!silent) {
        messageApi.error(r.error || '到期时间刷新失败')
      }
    } catch (e) {
      if (!silent) messageApi.error(`到期时间刷新异常: ${(e as Error).message}`)
    } finally {
      if (!silent) setCloudExpLoading(false)
    }
  }, [connections, messageApi])

  // 连接列表变化（载入 / 编辑 / 共享同步）后自动刷新到期时间
  useEffect(() => {
    if (!connections.some((c) => (c.cloudInstanceId || '').trim() && (c.cloudSecretId || '').trim() && c.hasCloudSecretKey)) return
    const t = setTimeout(() => { void refreshExpirations(true) }, 300)
    return () => clearTimeout(t)
  }, [connections, refreshExpirations])

  /** 调用主进程重启该连接的云实例（使用该连接自己的凭证） */
  const doReboot = useCallback(async (conn: ConnectionDisplay) => {
    const api = window.rdm?.cloud
    if (!api) { messageApi.error('云功能尚未加载，请完全关闭软件后重新启动'); return }
    setRebootingId(conn.id)
    try {
      const r = await api.reboot({ connectionId: conn.id })
      if (r.success) {
        messageApi.success(
          `已向腾讯云发送重启指令（${r.data?.instanceId || '实例'} · ${r.data?.region || ''}），通常 1-2 分钟后恢复，期间远程会断开`,
          6
        )
      } else {
        messageApi.error(r.error || '重启失败')
      }
    } catch (e) {
      messageApi.error(`重启异常: ${(e as Error).message}`)
    } finally {
      setRebootingId(null)
    }
  }, [messageApi])

  /** 点「重启服务器」：二次确认后执行 */
  const handleReboot = useCallback((c: ConnectionDisplay) => {
    if (readOnly) { warnReadOnly(); return }
    if (!window.rdm?.cloud) { messageApi.error('云功能尚未加载，请完全关闭软件后重新启动'); return }
    if (!c.cloudInstanceId) { messageApi.warning('请先在「编辑连接」里填写腾讯云实例 ID'); return }
    if (!c.cloudSecretId || !c.hasCloudSecretKey) {
      messageApi.warning('请先在「编辑连接」里填写该服务器的 SecretId 与 SecretKey'); return
    }
    Modal.confirm({
      title: '确认重启服务器',
      content: `即将重启云实例 ${c.cloudInstanceId}（对应「${c.clientName}」）。重启期间远程连接会断开，通常 1-2 分钟后恢复。`,
      okText: '立即重启',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => { await doReboot(c) }
    })
  }, [readOnly, warnReadOnly, messageApi, doReboot])

  // ---- 所有处理函数使用 useCallback 但避免互相引用 ----
  const handlers = {
    add: useCallback(() => {
      if (readOnly) { warnReadOnly(); return }
      setEditingConnection(null)
      setFormVisible(true)
    }, [readOnly, warnReadOnly]),

    edit: useCallback((c: ConnectionDisplay) => {
      if (readOnly) { warnReadOnly(); return }
      setEditingConnection(c)
      setFormVisible(true)
    }, [readOnly, warnReadOnly]),

    delete: useCallback((id: string) => {
      if (readOnly) { warnReadOnly(); return }
      if (!window.rdm) return
      const conn = connections.find(c => c.id === id)
      Modal.confirm({
        title: '确认删除',
        content: conn
          ? `确定要删除服务器「${conn.clientName}」（${conn.ipAddress}:${conn.port}）吗？删除后不可恢复。`
          : '确定要删除该服务器吗？删除后不可恢复。',
        okText: '删除',
        okType: 'danger',
        cancelText: '取消',
        onOk: async () => {
          const r = await window.rdm.connection.delete(id)
          if (r.success) {
            messageApi.success('已删除')
            loadConnections()
          } else {
            messageApi.error(r.error || '删除失败')
          }
        }
      })
    }, [loadConnections, connections, readOnly, warnReadOnly]),

    save: useCallback(async (v: CreateConnectionInput & { id?: string }) => {
      if (readOnly) { warnReadOnly(); return }
      if (!window.rdm) {
        messageApi.info('当前为浏览器预览模式，无法保存')
        setFormVisible(false)
        setEditingConnection(null)
        return
      }
      const r = v.id
        ? await window.rdm.connection.update({
            ...v,
            id: v.id,
            password: (v as UpdateConnectionInput).password || undefined,
            cloudSecretKey: (v as UpdateConnectionInput).cloudSecretKey || undefined
          })
        : await window.rdm.connection.save(v)
      if (r.success) {
        messageApi.success(v.id ? '已更新' : '已保存')
        setFormVisible(false)
        setEditingConnection(null)
        loadConnections()
      } else {
        messageApi.error(r.error || '保存失败')
      }
    }, [loadConnections, readOnly, warnReadOnly]),

    cancel: useCallback(() => {
      setFormVisible(false)
      setEditingConnection(null)
    }, []),

    // 服务器搜索：输入即过滤，并默认选中第一条命中项（列表会自动滚动到它）
    serverSearch: useCallback((keyword: string) => {
      const kw = keyword.trim()
      setServerSearchKeyword(kw)
      setServerSearchSelectedIndex(kw ? 0 : -1)
    }, []),

    serverSearchConnect: useCallback(() => {
      if (!isSearching) {
        messageApi.info('请输入关键词搜索服务器（支持名称与 IP）')
        return
      }
      if (visibleOrdered.length === 0) {
        messageApi.info('未找到匹配的服务器')
        return
      }
      const index =
        serverSearchSelectedIndex >= 0 && serverSearchSelectedIndex < visibleOrdered.length
          ? serverSearchSelectedIndex
          : 0
      handlers.connect(visibleOrdered[index].id)
    }, [visibleOrdered, isSearching, serverSearchSelectedIndex]),

    connect: useCallback(async (id: string) => {
      // 内置模式：在软件内新开标签页
      if (openMode === 'embedded' && window.rdm?.session) {
        await handlers.connectEmbedded(id)
        return
      }
      if (connectingId) {
        messageApi.warning('请等待当前连接完成')
        return
      }
      if (!window.rdm) {
        messageApi.info('当前为浏览器预览模式，RDP 连接仅在桌面客户端可用')
        return
      }
      setConnectingId(id)
      const start = Date.now()
      try {
        const r = await window.rdm.connection.connect(id)
        if (r.success) {
          messageApi.success(r.message || `会话结束 (${((Date.now() - start) / 1000).toFixed(0)}s)`)
        } else {
          messageApi.error(r.error || '连接失败')
        }
      } catch (e) {
        messageApi.error(`连接异常: ${(e as Error).message}`)
      } finally {
        setConnectingId(null)
      }
    }, [connectingId, openMode]),

    // 内置模式：新建标签页并打开会话
    connectEmbedded: useCallback(async (id: string) => {
      if (!window.rdm?.session) {
        messageApi.info('当前为浏览器预览模式，连接仅在桌面客户端可用')
        return
      }
      let conn = connections.find((c) => c.id === id)
      if (!conn) {
        // 渲染端列表可能过期（其它实例/设备刚写入）：先静默刷新再重试一次
        try {
          const r = await window.rdm.connection.list()
          if (r.success && r.data) {
            setConnections(r.data)
            conn = r.data.find((c) => c.id === id)
          }
        } catch { /* ignore */ }
      }
      if (!conn) {
        messageApi.error('未找到指定的连接，请刷新列表后重试')
        return
      }

      // 已经打开过同一连接：直接切到那个标签
      const existing = tabsRef.current.find((t) => t.connectionId === id || (t.title === conn.clientName && t.target === `${conn.ipAddress}:${conn.port}`))
      if (existing) {
        setActiveBoth(existing.key)
        return
      }

      const body = bodyRef.current
      if (!body) {
        messageApi.error('无法获取会话区域')
        return
      }
      const r0 = body.getBoundingClientRect()
      const rect = {
        x: Math.round(r0.left),
        y: Math.round(r0.top),
        width: Math.round(r0.width),
        height: Math.round(r0.height)
      }

      const key = 'tab-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      const tab: SessionTab = {
        key,
        connectionId: id,
        title: conn.clientName,
        type: conn.serverType === 'linux' ? 'ssh' : 'rdp',
        username: conn.username,
        target: `${conn.ipAddress}:${conn.port}`,
        status: 'starting',
        message: conn.serverType === 'linux' ? '正在建立 SSH 连接…' : '正在建立远程桌面连接…'
      }
      setTabsBoth([...tabsRef.current, tab])
      setActiveBoth(key)

      try {
        const r = await window.rdm.session.startEmbedded(id, rect)
        if (r.success && r.sessionId) {
          const sessionId = r.sessionId
          const next = tabsRef.current.map((t) =>
            t.key === key ? { ...t, sessionId } : t
          )
          tabsRef.current = next
          setTabs(next)
          // 回放绑定前收到的事件
          const buffered = pendingEventsRef.current.get(sessionId)
          if (buffered) {
            pendingEventsRef.current.delete(sessionId)
            buffered.forEach((ev) => applySessionEvent(key, ev))
          }
        } else {
          const next = tabsRef.current.filter((t) => t.key !== key)
          tabsRef.current = next
          setTabs(next)
          if (activeKeyRef.current === key) setActiveBoth(TAB_LIST)
          if ((r as { cancelled?: boolean }).cancelled) return
          messageApi.error(r.error || '会话启动失败')
        }
      } catch (e) {
        const next = tabsRef.current.filter((t) => t.key !== key)
        tabsRef.current = next
        setTabs(next)
        if (activeKeyRef.current === key) setActiveBoth(TAB_LIST)
        messageApi.error(`连接异常: ${(e as Error).message}`)
      }
    }, [connections, messageApi, applySessionEvent, setActiveBoth]),

    export: useCallback(() => {
      if (readOnly) { warnReadOnly(); return }
      setExportPassphrase('')
      setExportModalVisible(true)
    }, [readOnly, warnReadOnly]),

    confirmExport: useCallback(async () => {
      if (readOnly) { warnReadOnly(); return }
      if (!exportPassphrase.trim()) {
        messageApi.warning('请输入导出密码')
        return
      }
      if (!window.rdm) return
      setExporting(true)
      try {
        const r = await window.rdm.connection.exportList(exportPassphrase)
        if (r.success) {
          messageApi.success(r.message || '导出成功')
          setExportModalVisible(false)
        } else if (r.error && !r.error.includes('取消')) {
          messageApi.error(r.error)
        }
      } finally {
        setExporting(false)
      }
    }, [exportPassphrase, readOnly, warnReadOnly]),

    import: useCallback(() => {
      if (readOnly) { warnReadOnly(); return }
      setImportPassphrase('')
      setImportModalVisible(true)
    }, [readOnly, warnReadOnly]),

    confirmImport: useCallback(async () => {
      if (readOnly) { warnReadOnly(); return }
      if (!importPassphrase.trim()) {
        messageApi.warning('请输入导入密码（导出时设置的密码）')
        return
      }
      if (!window.rdm) return
      setImporting(true)
      try {
        const r = await window.rdm.connection.importList(importPassphrase)
        if (r.success) {
          messageApi.success(r.message || '导入成功')
          setImportModalVisible(false)
          loadConnections()
        } else if (r.error && !r.error.includes('取消')) {
          messageApi.error(r.error)
        }
      } finally {
        setImporting(false)
      }
    }, [importPassphrase, loadConnections, readOnly, warnReadOnly]),

    // 分组内拖拽排序：先本地乐观更新（拖完立刻定格），再写盘；失败则回读磁盘
    reorder: useCallback(async (orderedIds: string[]) => {
      if (readOnly) { warnReadOnly(); return }
      const idSet = new Set(orderedIds)
      setConnections((prev) => {
        const slots: number[] = []
        prev.forEach((c, idx) => { if (idSet.has(c.id)) slots.push(idx) })
        const byId = new Map(prev.map((c) => [c.id, c] as const))
        const sequence = orderedIds.map((id) => byId.get(id)).filter((c): c is ConnectionDisplay => !!c)
        if (slots.length !== sequence.length) return prev
        const next = [...prev]
        slots.forEach((slot, i) => { next[slot] = sequence[i] })
        return next
      })
      if (!window.rdm?.connection?.reorder) return
      const r = await window.rdm.connection.reorder(orderedIds)
      if (!r.success) {
        messageApi.error(r.error || '保存排序失败')
        void loadConnections(true)
      }
    }, [loadConnections, messageApi, readOnly, warnReadOnly]),

    viewPassword: useCallback(async (id: string) => {
      if (revealedPasswords[id]) {
        setRevealedPasswords(prev => {
          const next = { ...prev }
          delete next[id]
          return next
        })
        return
      }
      if (!window.rdm) return
      const r = await window.rdm.connection.getPassword(id)
      if (r.success && r.data !== undefined) {
        setRevealedPasswords(prev => ({ ...prev, [id]: r.data! }))
        setTimeout(() => {
          setRevealedPasswords(prev => {
            const next = { ...prev }
            delete next[id]
            return next
          })
        }, 30000)
      } else {
        messageApi.error(r.error || '获取密码失败')
      }
    }, [revealedPasswords])
  }

  // ---- 服务器搜索键盘导航 ----
  const handleServerSearchNavigate = useCallback((direction: 'up' | 'down' | 'activate') => {
    const total = visibleOrdered.length
    if (total === 0) return

    if (direction === 'up') {
      setServerSearchSelectedIndex(prev => {
        if (prev <= 0) return total - 1
        return prev - 1
      })
    } else if (direction === 'down') {
      setServerSearchSelectedIndex(prev => {
        if (prev >= total - 1) return 0
        return prev + 1
      })
    } else if (direction === 'activate') {
      setServerSearchSelectedIndex(prev => {
        if (prev < 0) {
          if (total === 1) {
            handlers.connect(visibleOrdered[0].id)
          }
          return prev
        }
        if (prev < visibleOrdered.length) {
          handlers.connect(visibleOrdered[prev].id)
        }
        return prev
      })
    }
  }, [visibleOrdered, handlers])

  // ---- 标签栏数据 ----
  const tabItems = useMemo<TabItem[]>(() => {
    const items: TabItem[] = [
      { key: TAB_LIST, title: '连接列表', kind: 'list', closable: false }
    ]
    for (const t of tabs) {
      items.push({
        key: t.key,
        title: t.title,
        kind: t.type,
        status: t.status,
        closable: true,
        hint: `${t.title} · ${t.username}@${t.target}`
      })
    }
    return items
  }, [tabs])

  const isListActive = activeKey === TAB_LIST

  // ---- 统一渲染 ----
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          colorPrimary: '#2563eb',
          borderRadius: 8,
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
        },
      }}
    >
      <AntdApp>
        {contextHolder}
        {!encryptionOk && (
          <div className="crypto-warning">
            加密服务不可用（safeStorage），密码将以不安全的方式存储
          </div>
        )}

        {/* 登录前：检查登录状态 / 显示登录页 */}
        {window.rdm && !authReady ? (
          <div className="login-screen">
            <TitleBar />
            <div className="login-body">
              <Spin size="large" />
            </div>
          </div>
        ) : window.rdm && !authUser ? (
          <LoginScreen needsBootstrap={needsBootstrap} onSuccess={handleLoginSuccess} />
        ) : (
        <>
        <div className="app-shell">
          {window.rdm && <TitleBar />}

          <TabBar
            tabs={tabItems}
            activeKey={activeKey}
            onSelect={setActiveBoth}
            onClose={closeTab}
            onCloseAll={closeAllTabs}
          />

          <div className="tab-body" ref={bodyRef}>
            {/* 连接列表页 */}
            <div className={'tab-page' + (isListActive ? ' tab-page-active' : '')}>
              <Layout
                showTitleBar={false}
                fullHeight
                hideGroupFilter
                onAdd={handlers.add}
                onServerSearch={handlers.serverSearch}
                onServerSearchConnect={handlers.serverSearchConnect}
                onServerSearchNavigate={handleServerSearchNavigate}
                groups={groups}
                activeGroup={activeGroup}
                onGroupChange={setActiveGroup}
                allGroupsCollapsed={allGroupsCollapsed}
                onToggleAllGroups={toggleAllGroups}
                currentUser={authUser}
                onLogout={handleLogout}
                readOnly={readOnly}
                searchActive={isSearching}
                onExport={handlers.export}
                onImport={handlers.import}
                onSettings={() => {
                  if (readOnly) { warnReadOnly(); return }
                  setSettingsVisible(true)
                }}
                onRefreshExpirations={() => { void refreshExpirations(false) }}
                cloudExpLoading={cloudExpLoading}
                onGroupManage={() => {
                  if (readOnly) { warnReadOnly(); return }
                  setGroupManagerVisible(true)
                }}
                theme={currentTheme}
                onThemeChange={setTheme}
              >
                <ConnectionTree
                  sections={sections}
                  groups={groups}
                  loading={loading}
                  connectingId={connectingId}
                  selectedIndex={serverSearchSelectedIndex}
                  revealedPasswords={revealedPasswords}
                  collapsedGroups={effectiveCollapsedGroups}
                  searchKeyword={serverSearchKeyword}
                  overviewTick={overviewTick}
                  readOnly={readOnly}
                  onToggleGroup={toggleGroupCollapse}
                  onAdd={handlers.add}
                  onEdit={handlers.edit}
                  onDelete={handlers.delete}
                  onConnect={handlers.connect}
                  onViewPassword={handlers.viewPassword}
                  onReorder={handlers.reorder}
                  rebootingId={rebootingId}
                  onReboot={handleReboot}
                  expirations={cloudExpirations}
                  expiryErrors={cloudExpiryErrors}
                />
              </Layout>
            </div>

            {/* 会话标签页（全部保持挂载，切换不丢状态） */}
            {tabs.map((t) =>
              t.sessionId ? (
                <SessionPane
                  key={t.key}
                  active={activeKey === t.key}
                  session={{
                    id: t.sessionId,
                    type: t.type,
                    title: t.title,
                    username: t.username,
                    target: t.target,
                    status: t.status,
                    message: t.message
                  }}
                />
              ) : (
                <div
                  key={t.key}
                  className={'session-pane' + (activeKey === t.key ? ' session-pane-active' : '')}
                >
                  <div className="session-placeholder">
                    <Spin />
                    <p>{t.message}</p>
                    <p className="session-placeholder-hint">可关闭该标签取消连接</p>
                  </div>
                </div>
              )
            )}
          </div>
        </div>

        <ConnectionForm
          visible={formVisible}
          editingConnection={editingConnection}
          groups={groups}
          onCancel={handlers.cancel}
          onSave={handlers.save}
        />

        {/* 导出弹窗 */}
        {exportModalVisible && (
          <div className="modal-overlay" onClick={() => setExportModalVisible(false)}>
            <div className="modal-content" onClick={e => e.stopPropagation()}>
              <h3>导出连接列表</h3>
              <p>请设置导出密码（用于加密保护）：</p>
              <input
                type="password"
                placeholder="请输入导出密码"
                value={exportPassphrase}
                onChange={e => setExportPassphrase(e.target.value)}
                className="modal-input"
                autoFocus
              />
              <div className="modal-actions">
                <button onClick={() => setExportModalVisible(false)}>取消</button>
                <button onClick={handlers.confirmExport} disabled={exporting}>
                  {exporting ? '导出中...' : '导出'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 导入弹窗 */}
        {importModalVisible && (
          <div className="modal-overlay" onClick={() => setImportModalVisible(false)}>
            <div className="modal-content" onClick={e => e.stopPropagation()}>
              <h3>导入连接列表</h3>
              <p>请输入导出时设置的密码：</p>
              <input
                type="password"
                placeholder="请输入导入密码"
                value={importPassphrase}
                onChange={e => setImportPassphrase(e.target.value)}
                className="modal-input"
                autoFocus
              />
              <div className="modal-actions">
                <button onClick={() => setImportModalVisible(false)}>取消</button>
                <button onClick={handlers.confirmImport} disabled={importing}>
                  {importing ? '导入中...' : '导入'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 分组管理面板 */}
        <GroupManager
          visible={groupManagerVisible}
          groups={groups.map((name) => ({
            name,
            count: connections.filter((c) => (c.group || '').trim() === name).length
          }))}
          onClose={() => setGroupManagerVisible(false)}
          onChanged={() => {
            void loadConnections(true)
            void reloadCustomGroups()
          }}
        />

        {/* 系统设置面板（仅管理员） */}
        {isAdmin && (
          <SettingsPanel
            visible={settingsVisible}
            onClose={() => {
              setSettingsVisible(false)
              void reloadOpenMode()
              // 数据源可能在设置中被切换（本机 ⇄ 共享），关闭后刷新列表
              void loadConnections(true)
            }}
          />
        )}

        </>
        )}
      </AntdApp>
    </ConfigProvider>
  )
}
