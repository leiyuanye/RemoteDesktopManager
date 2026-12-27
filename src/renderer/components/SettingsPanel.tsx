/**
 * 设置面板组件
 * 用于配置托盘图标、快捷键等选项
 */

import { useState, useEffect, useRef } from 'react'
import { Switch, Button, message, Tag, Modal } from 'antd'
import {
  SettingOutlined, ExportOutlined, ImportOutlined, SyncOutlined,
  FolderOpenOutlined, KeyOutlined, DatabaseOutlined, InfoCircleOutlined, CloseOutlined,
  EyeOutlined, EyeInvisibleOutlined, SafetyCertificateOutlined, UserAddOutlined,
  TeamOutlined, DeleteOutlined, UserOutlined, LoadingOutlined
} from '@ant-design/icons'
import type { TraySettings, DataMode, DataSourceInfo, AccountPublic, AccountRole, DownloadProgress } from '../types'
import { getBuiltinConfig } from '../../shared/defaults'

interface SettingsPanelProps {
  visible: boolean
  onClose: () => void
}

const shortcutOptions = [
  { value: 'Ctrl+Shift+R', label: 'Ctrl + Shift + R' },
  { value: 'Ctrl+Alt+R', label: 'Ctrl + Alt + R' },
  { value: 'Ctrl+Shift+F', label: 'Ctrl + Shift + F' },
  { value: 'Ctrl+Alt+F', label: 'Ctrl + Alt + F' },
  { value: 'Ctrl+R', label: 'Ctrl + R' },
  { value: 'F12', label: 'F12' },
]

/** 连接打开方式选项 */
const openModeOptions = [
  { value: 'embedded' as const, label: '软件内置打开（默认）', desc: '在软件内全屏打开：远程桌面原生嵌入窗口内显示' },
  { value: 'external' as const, label: '外置打开', desc: '使用系统远程桌面程序（mstsc）窗口打开会话' },
]

/** 数据存储方式选项 */
const dataModeOptions = [
  { value: 'shared' as const, label: '远程数据文件（多人同步，默认）', desc: '读取服务器上的团队数据文件，增删改自动写回并同步给其他人' },
  { value: 'local' as const, label: '本机存储', desc: '连接数据只保存在当前电脑，可自定义保存目录；换机器需重新录入' },
]

/** 内置默认值（与主进程 defaultSettings 保持一致） */
const DEFAULT_OPEN_MODE = 'embedded' as const
const DEFAULT_DATA_MODE = 'shared' as const
const BUILTIN_CONFIG = getBuiltinConfig()
const DEFAULT_SHARED_DIR = BUILTIN_CONFIG.sharedDataUrl
const DEFAULT_PASSWORD = BUILTIN_CONFIG.defaultConnectionPassword

const CUSTOM_OPTION_VALUE = '__custom__'
/** 解析 http(s) 数据源地址里的文件名（多团队文件切换用） */
function parseHttpShared(url: string): { name: string; dirPath: string } | null {
  const raw = (url || '').trim()
  if (!/^https?:\/\//i.test(raw)) return null
  try {
    const u = new URL(raw)
    const parts = u.pathname.split('/').filter(Boolean)
    const name = parts.length ? decodeURIComponent(parts[parts.length - 1]) : ''
    return { name, dirPath: parts.slice(0, -1).join('/') }
  } catch {
    return null
  }
}

/** 把 http(s) 数据源地址的最后一段文件名替换为指定团队文件名（保留目录与 token 参数） */
function withTeamFile(url: string, name: string): string | null {
  const raw = (url || '').trim()
  const clean = (name || '').trim().replace(/[\\/]/g, '')
  if (!clean) return null
  if (!/^https?:\/\//i.test(raw)) return null
  try {
    const u = new URL(raw)
    const parts = u.pathname.split('/').filter(Boolean)
    const fileName = /\.json$/i.test(clean) ? clean : clean + '.json'
    if (parts.length) parts[parts.length - 1] = fileName
    else parts.push(fileName)
    u.pathname = '/' + parts.map(encodeURIComponent).join('/')
    return u.toString()
  } catch {
    return null
  }
}

/** Electron 支持的非字符按键名称（确保捕获的快捷键能被 globalShortcut 识别） */
const NAMED_KEYS = new Set([
  'Space', 'Enter', 'Tab', 'Up', 'Down', 'Left', 'Right',
  'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete',
  'Insert', 'PrintScreen', 'Esc'
])

const KEY_ALIAS: Record<string, string> = {
  ' ': 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Esc'
}

const isFunctionKey = (key: string) => /^F([1-9]|1[0-9]|2[0-4])$/.test(key)

/** 校验按键组合是否为 Electron 可识别的合法加速键 */
const isValidKeyToken = (key: string) =>
  /^[A-Z0-9]$/.test(key) || NAMED_KEYS.has(key) || isFunctionKey(key)

export default function SettingsPanel({ visible, onClose }: SettingsPanelProps) {
  const [settings, setSettings] = useState<TraySettings>({
    enableTray: true,
    minimizeToTray: true,
    closeToTray: false,
    shortcutKey: 'Ctrl+Shift+R',
    shortcutEnabled: true,
    xshellPath: '',
    sshClientType: 'xshell',
    sshCustomPath: '',
    sshCustomArgs: '',
    openMode: 'embedded',
    dataMode: DEFAULT_SHARED_DIR ? 'shared' : 'local',
    sharedDir: DEFAULT_SHARED_DIR,
    localDir: ''
  })
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [dataSource, setDataSource] = useState<DataSourceInfo | null>(null)
  const [defaultPassword, setDefaultPassword] = useState('')
  /** 默认密码是否明文显示（默认显示，方便核对） */
  const [showDefaultPwd, setShowDefaultPwd] = useState(true)
  /** null = 不变；'' = 清除默认密码；其他 = 设置为新密码 */
  const defaultPasswordApplyRef = useRef<string | null>(null)
  const [messageApi, contextHolder] = message.useMessage()

  // 检查更新
  interface UpdateInfo {
    currentVersion: string
    latestVersion: string
    hasUpdate: boolean
    notes: string
    date: string
    downloadUrl: string
  }
  const [checking, setChecking] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null)
  const [downloadedPath, setDownloadedPath] = useState('')
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [appVersion, setAppVersion] = useState('')
  const [teamFileDraft, setTeamFileDraft] = useState('')
  const [checkError, setCheckError] = useState('')
  const [activeTab, setActiveTab] = useState<'general' | 'data' | 'about' | 'accounts'>('general')

  // 账号管理（仅管理员）
  const [accounts, setAccounts] = useState<AccountPublic[]>([])
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [myUsername, setMyUsername] = useState('')
  const [myRole, setMyRole] = useState<AccountRole>('admin')
  const [newUsername, setNewUsername] = useState('')
  const [newUserPwd, setNewUserPwd] = useState('')
  const [newUserRole, setNewUserRole] = useState<AccountRole>('user')
  const [creatingAccount, setCreatingAccount] = useState(false)
  const [resetTargetId, setResetTargetId] = useState<string | null>(null)
  const [resetPwdValue, setResetPwdValue] = useState('')
  const [resettingPwd, setResettingPwd] = useState(false)
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [changingPwd, setChangingPwd] = useState(false)
  // 更新安装包下载进度（主进程推送）
  useEffect(() => {
    if (!window.rdm?.update?.onDownloadProgress) return
    const off = window.rdm.update.onDownloadProgress((p) => setDownloadProgress(p))
    return off
  }, [])

  const handleCheckUpdate = async () => {
    if (!window.rdm?.update) {
      messageApi.warning('当前版本不支持检查更新，请升级到最新版')
      return
    }
    setChecking(true)
    setCheckError('')
    setUpdateInfo(null)
    setDownloadProgress(null)
    setDownloadedPath('')
    try {
      const res = await window.rdm.update.check()
      if (res.success && res.data) {
        setUpdateInfo(res.data)
      } else {
        setCheckError(res.error || '检查失败，请稍后重试')
      }
    } catch (e) {
      setCheckError((e as Error).message || '检查失败')
    } finally {
      setChecking(false)
    }
  }

  const handleDownloadUpdate = async () => {
    if (!updateInfo?.downloadUrl) return
    if (downloading) return
    setDownloading(true)
    setDownloadedPath('')
    setDownloadProgress({ received: 0, total: 0, percent: 0 })
    try {
      const res = await window.rdm.update.download(updateInfo.downloadUrl)
      if (res.success) {
        setDownloadProgress((prev) => ({ received: prev?.received || 0, total: prev?.total || 0, percent: 100 }))
        setDownloadedPath(res.data?.path || '')
        messageApi.success('安装包已下载到「下载」文件夹并已打开位置，请双击安装覆盖升级')
      } else {
        setDownloadProgress(null)
        messageApi.error('下载失败：' + (res.error || '未知错误'))
      }
    } catch (e) {
      setDownloadProgress(null)
      messageApi.error('下载失败：' + (e as Error).message)
    } finally {
      setDownloading(false)
    }
  }

  const formatMB = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1) + ' MB'

  // 多团队：快速把当前 http 数据源切换到另一个团队数据文件（如 teamA.json / teamB.json）
  const applyTeamFile = () => {
    const next = withTeamFile(settings.sharedDir, teamFileDraft)
    if (!next) {
      messageApi.warning('请输入团队数据文件名，例如 teamA.json')
      return
    }
    setSettings(prev => ({ ...prev, sharedDir: next }))
  }

  /** 加载账号列表（仅管理员） */
  const loadAccounts = async () => {
    if (!window.rdm?.auth?.listAccounts) return
    setAccountsLoading(true)
    try {
      const r = await window.rdm.auth.listAccounts()
      if (r.success && r.data) {
        setAccounts(r.data)
        if (r.current) {
          setMyUsername(r.current.username)
          setMyRole(r.current.role)
        }
      } else {
        messageApi.error(r.error || '加载账号列表失败')
      }
    } catch (e) {
      messageApi.error('加载账号列表失败：' + (e as Error).message)
    } finally {
      setAccountsLoading(false)
    }
  }

  // 切换到「账号权限」页时刷新账号列表
  useEffect(() => {
    if (visible && activeTab === 'accounts') void loadAccounts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, activeTab])

  const handleCreateAccount = async () => {
    if (!window.rdm?.auth?.createAccount) return
    const name = newUsername.trim()
    if (!name) {
      messageApi.warning('请输入子账号用户名')
      return
    }
    if (newUserPwd.length < 4) {
      messageApi.warning('密码至少 4 位')
      return
    }
    setCreatingAccount(true)
    try {
      const r = await window.rdm.auth.createAccount({ username: name, password: newUserPwd, role: newUserRole })
      if (r.success) {
        messageApi.success(`已创建${newUserRole === 'admin' ? '管理员' : '只读子账号'}「${name}」`)
        setNewUsername('')
        setNewUserPwd('')
        setNewUserRole('user')
        await loadAccounts()
      } else {
        messageApi.error(r.error || '创建失败')
      }
    } catch (e) {
      messageApi.error('创建失败：' + (e as Error).message)
    } finally {
      setCreatingAccount(false)
    }
  }

  const handleDeleteAccount = (acc: AccountPublic) => {
    Modal.confirm({
      title: '删除子账号',
      content: `确定删除账号「${acc.username}」吗？删除后该账号将无法登录。`,
      okText: '删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        const r = await window.rdm.auth.deleteAccount(acc.id)
        if (r.success) {
          messageApi.success('账号已删除')
          await loadAccounts()
        } else {
          messageApi.error(r.error || '删除失败')
        }
      }
    })
  }

  const handleResetAccountPwd = async (acc: AccountPublic) => {
    if (resetPwdValue.length < 4) {
      messageApi.warning('新密码至少 4 位')
      return
    }
    setResettingPwd(true)
    try {
      const r = await window.rdm.auth.resetPassword(acc.id, resetPwdValue)
      if (r.success) {
        messageApi.success(`已重置「${acc.username}」的密码`)
        setResetTargetId(null)
        setResetPwdValue('')
      } else {
        messageApi.error(r.error || '重置失败')
      }
    } catch (e) {
      messageApi.error('重置失败：' + (e as Error).message)
    } finally {
      setResettingPwd(false)
    }
  }

  const handleChangeMyPwd = async () => {
    if (!window.rdm?.auth?.changePassword) return
    if (!oldPwd) {
      messageApi.warning('请输入原密码')
      return
    }
    if (newPwd.length < 4) {
      messageApi.warning('新密码至少 4 位')
      return
    }
    if (newPwd !== confirmPwd) {
      messageApi.warning('两次输入的新密码不一致')
      return
    }
    setChangingPwd(true)
    try {
      const r = await window.rdm.auth.changePassword(oldPwd, newPwd)
      if (r.success) {
        messageApi.success('密码已修改，下次登录请使用新密码')
        setOldPwd('')
        setNewPwd('')
        setConfirmPwd('')
      } else {
        messageApi.error(r.error || '修改失败')
      }
    } catch (e) {
      messageApi.error('修改失败：' + (e as Error).message)
    } finally {
      setChangingPwd(false)
    }
  }

  // 地址变化时同步输入框里的文件名
  useEffect(() => {
    const info = parseHttpShared(settings.sharedDir)
    setTeamFileDraft(info?.name || '')
  }, [settings.sharedDir])

  useEffect(() => {
    if (!visible) return
    
    const loadSettings = async () => {
      if (!window.rdm) return
      setLoading(true)
      setDefaultPassword('')
      defaultPasswordApplyRef.current = null
      setDownloadProgress(null)
      setDownloadedPath('')
      setCheckError('')
      setUpdateInfo(null)
      // 当前版本以主进程 app.getVersion() 为准（不再写死旧版本号）
      try {
        if (typeof window.rdm.update?.version === 'function') {
          const ver = await window.rdm.update.version()
          if (ver) setAppVersion(String(ver))
        }
      } catch { /* ignore */ }
      // 回显当前默认密码，方便管理员核对
      try {
        if (typeof window.rdm.settings.getDefaultPassword === 'function') {
          const dp = await window.rdm.settings.getDefaultPassword()
          if (dp && dp.success && typeof dp.data === 'string') {
            setDefaultPassword(dp.data)
          }
        }
      } catch { /* ignore */ }
      try {
        const result = await window.rdm.settings.getTraySettings()
        if (result.success && result.data) {
          setSettings(result.data)
        }
        // 当前数据源信息（共享目录 / 已保存团队密码 / 数据文件位置）
        try {
          const ds = await window.rdm.settings.getDataSource()
          if (ds.success && ds.data) {
            setDataSource(ds.data)
            setSettings(prev => ({
              ...prev,
              dataMode: ds.data!.dataMode,
              sharedDir: ds.data!.sharedDir,
              localDir: ds.data!.localDir || ''
            }))
          }
        } catch { /* ignore */ }
      } catch (e) {
        console.warn('加载设置失败:', e)
      } finally {
        setLoading(false)
      }
    }
    
    loadSettings()
  }, [visible])

  // 自定义快捷键：监听键盘组合
  useEffect(() => {
    if (!capturing) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const parts: string[] = []
      if (e.ctrlKey) parts.push('Ctrl')
      if (e.altKey) parts.push('Alt')
      if (e.shiftKey) parts.push('Shift')
      if (e.metaKey) parts.push('Super')
      const key = e.key
      // 仅按修饰键时继续等待主键；Esc 取消捕获
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return
      if (key === 'Escape') {
        setCapturing(false)
        return
      }
      // 将浏览器按键名转换为 Electron 可识别的加速键
      const keyName = KEY_ALIAS[key] ?? (key.length === 1 ? key.toUpperCase() : key)
      // 无修饰键时仅允许功能键，避免误注册普通字符
      const hasModifier = parts.length > 0
      if (!hasModifier && !isFunctionKey(keyName)) return
      // 校验是否为合法加速键，非法则继续等待（如方向键、空格已被别名转换）
      if (!isValidKeyToken(keyName)) return
      const combo = [...parts, keyName].join('+')
      setSettings(prev => ({ ...prev, shortcutKey: combo }))
      setCapturing(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing])

  /** 数据源是否需要应用（模式 / 地址变化） */
  const isDataSourceDirty = (): boolean => {
    const dir = (settings.sharedDir || '').trim()
    if (!dataSource) return settings.dataMode === 'shared' || (settings.localDir || '').trim().length > 0
    if (dataSource.dataMode !== settings.dataMode) return true
    if (settings.dataMode === 'shared') return dataSource.sharedDir.trim() !== dir
    return (dataSource.localDir || '').trim() !== (settings.localDir || '').trim()
  }


  const handleSave = async () => {
    if (!window.rdm) {
      messageApi.info('当前为浏览器预览模式，无法保存设置')
      return
    }

    // 前置校验：共享模式必须填数据文件地址
    if (settings.dataMode === 'shared' && !(settings.sharedDir || '').trim()) {
      messageApi.error('请填写数据文件地址（如 \\\\192.168.1.10\\RDM\\DataSource.json 或 http://127.0.0.1/DataSource.json）')
      return
    }

    setSaving(true)
    let sourceWarning = ''
    try {
      // 先切换数据源（可能涉及数据迁移 / 团队密码校验），失败则中止保存
      if (isDataSourceDirty()) {
        const ds = await window.rdm.settings.setDataSource({
          mode: settings.dataMode,
          sharedDir: (settings.sharedDir || '').trim(),
          localDir: (settings.localDir || '').trim(),
          teamPassword: ''
        })
        if (!ds.success) {
          messageApi.error(ds.error || '数据源切换失败')
          return
        }
        if (ds.data) {
          setDataSource(ds.data)
          if (ds.data.warning) sourceWarning = ds.data.warning
        }
      }

      // 全局默认连接密码：仅在填写了新值 / 明确清除时提交
      const appliedPwd = defaultPasswordApplyRef.current
      if (appliedPwd !== null) {
        // 防御：旧版本 preload 未暴露该方法（应用启动后 preload 不会热更新）
        if (typeof window.rdm.settings.setDefaultPassword !== 'function') {
          messageApi.error('默认密码功能尚未加载，请完全关闭软件后重新启动再试')
          return
        }
        const dp = await window.rdm.settings.setDefaultPassword(appliedPwd)
        if (!dp.success) {
          messageApi.error(dp.error || '默认密码保存失败')
          return
        }
        defaultPasswordApplyRef.current = null
        setSettings(prev => ({ ...prev, hasDefaultPassword: appliedPwd !== '' }))
      }

      const result = await window.rdm.settings.setTraySettings(settings)
      if (result.success) {
        if (result.shortcutRegistered === false) {
          messageApi.warning(result.shortcutError || '快捷键注册失败，请更换其他快捷键')
        } else if (sourceWarning) {
          messageApi.warning(sourceWarning)
        } else {
          messageApi.success('设置已保存')
        }
        onClose()
      } else {
        messageApi.error(result.error || '保存失败')
      }
    } catch (e) {
      messageApi.error(`保存异常: ${(e as Error).message}`)
    } finally {
      setSaving(false)
    }
  }

  const handleReset = () => {
    setSettings({
      enableTray: true,
      minimizeToTray: true,
      closeToTray: false,
      shortcutKey: 'Ctrl+Shift+R',
      shortcutEnabled: true,
      xshellPath: '',
      sshClientType: 'xshell',
      sshCustomPath: '',
      sshCustomArgs: '',
      openMode: DEFAULT_OPEN_MODE,
      dataMode: DEFAULT_DATA_MODE,
      sharedDir: DEFAULT_SHARED_DIR,
      localDir: ''
    })
    setDefaultPassword(DEFAULT_PASSWORD)
    setShowDefaultPwd(true)
    defaultPasswordApplyRef.current = DEFAULT_PASSWORD
    setSettings(prev => ({ ...prev, hasDefaultPassword: true }))
    setActiveTab('general')
    messageApi.info('已恢复默认设置，点击「保存设置」后生效')
  }

  const handlePickSharedDir = async () => {
    if (!window.rdm) return
    const pick = await window.rdm.settings.pickDirectory()
    if (pick.success && pick.data?.path) {
      const base = pick.data!.path.replace(/[\\/]+$/, '')
      setSettings(prev => ({ ...prev, sharedDir: base + '\\DataSource.json' }))
    }
  }

  /** 选择本机数据文件保存目录 */
  const handlePickLocalDir = async () => {
    if (!window.rdm) return
    const pick = await window.rdm.settings.pickDirectory()
    if (pick.success && pick.data?.path) {
      setSettings(prev => ({ ...prev, localDir: pick.data!.path.replace(/[\\/]+$/, '') }))
    }
  }

  if (!visible) return null

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content settings-modal settings-modal-v2" onClick={e => e.stopPropagation()}>
        {contextHolder}

        <div className="settings-v2-head">
          <div className="settings-v2-head-left">
            <span className="modal-icon"><SettingOutlined /></span>
            <div className="settings-v2-heading">
              <h3>系统设置</h3>
              <p>连接打开方式、数据同步、账号权限与版本更新</p>
            </div>
          </div>
          <button type="button" className="settings-v2-close" onClick={onClose} aria-label="关闭设置">
            <CloseOutlined />
          </button>
        </div>

        {loading ? (
          <div className="settings-v2-loading">加载中...</div>
        ) : (
          <div className="settings-v2-body">
            <nav className="settings-v2-nav">
              <button
                type="button"
                className={'settings-v2-nav-item' + (activeTab === 'general' ? ' is-active' : '')}
                onClick={() => setActiveTab('general')}
              >
                <SettingOutlined />
                <span className="settings-v2-nav-text">
                  <b>常规</b>
                  <i>打开方式 · 托盘 · 快捷键</i>
                </span>
              </button>
              <button
                type="button"
                className={'settings-v2-nav-item' + (activeTab === 'data' ? ' is-active' : '')}
                onClick={() => setActiveTab('data')}
              >
                <DatabaseOutlined />
                <span className="settings-v2-nav-text">
                  <b>数据与密码</b>
                  <i>默认密码 · 数据同步</i>
                </span>
              </button>
              <button
                type="button"
                className={'settings-v2-nav-item' + (activeTab === 'accounts' ? ' is-active' : '')}
                onClick={() => setActiveTab('accounts')}
              >
                <SafetyCertificateOutlined />
                <span className="settings-v2-nav-text">
                  <b>账号权限</b>
                  <i>管理员 · 只读子账号</i>
                </span>
              </button>
              <button
                type="button"
                className={'settings-v2-nav-item' + (activeTab === 'about' ? ' is-active' : '')}
                onClick={() => setActiveTab('about')}
              >
                <InfoCircleOutlined />
                <span className="settings-v2-nav-text">
                  <b>关于与更新</b>
                  <i>当前版本 · 检查更新</i>
                </span>
              </button>
            </nav>

            <div className="settings-v2-content">
              {activeTab === 'general' && (
                <div className="settings-v2-pane">
                  {/* 连接打开方式 */}
                  <div className="settings-section">
                    <h4>连接打开方式</h4>
                    <div className="open-mode-group">
                      {openModeOptions.map((opt) => (
                        <label key={opt.value} className={'open-mode-item' + (settings.openMode === opt.value ? ' active' : '')}>
                          <input
                            type="radio"
                            name="openMode"
                            value={opt.value}
                            checked={settings.openMode === opt.value}
                            onChange={() => setSettings(prev => ({ ...prev, openMode: opt.value }))}
                          />
                          <span className="open-mode-text">
                            <b>{opt.label}</b>
                            <i>{opt.desc}</i>
                          </span>
                        </label>
                      ))}
                    </div>
                    {settings.openMode === 'embedded' && (
                      <p className="settings-section-desc">
                        内置模式会在会话期间自动最大化软件窗口，远程桌面原生嵌入窗口内显示；若嵌入失败将自动回退外置窗口。
                      </p>
                    )}
                  </div>

                  {/* 托盘图标设置 */}
                  <div className="settings-section">
                    <h4>托盘图标</h4>
                    <div className="setting-row">
                      <span className="setting-row-label">启用托盘图标</span>
                      <Switch
                        checked={settings.enableTray}
                        onChange={(checked) => setSettings(prev => ({ ...prev, enableTray: checked }))}
                      />
                    </div>
                    <div className="setting-row">
                      <span className="setting-row-label">最小化到托盘</span>
                      <Switch
                        checked={settings.minimizeToTray}
                        onChange={(checked) => setSettings(prev => ({ ...prev, minimizeToTray: checked }))}
                        disabled={!settings.enableTray}
                      />
                    </div>
                    <div className="setting-row">
                      <span className="setting-row-label">关闭到托盘</span>
                      <Switch
                        checked={settings.closeToTray}
                        onChange={(checked) => setSettings(prev => ({ ...prev, closeToTray: checked }))}
                        disabled={!settings.enableTray}
                      />
                    </div>
                  </div>

                  {/* 快捷键设置 */}
                  <div className="settings-section">
                    <h4>快捷键</h4>
                    <div className="setting-row">
                      <span className="setting-row-label">启用快捷键唤起</span>
                      <Switch
                        checked={settings.shortcutEnabled}
                        onChange={(checked) => setSettings(prev => ({ ...prev, shortcutEnabled: checked }))}
                      />
                    </div>
                    <div className="setting-row">
                      <span className="setting-row-label">唤起快捷键</span>
                      <select
                        className="shortcut-select"
                        value={shortcutOptions.some(o => o.value === settings.shortcutKey) ? settings.shortcutKey : CUSTOM_OPTION_VALUE}
                        onChange={(e) => {
                          if (e.target.value === CUSTOM_OPTION_VALUE) {
                            const current = settings.shortcutKey === CUSTOM_OPTION_VALUE ? '' : settings.shortcutKey
                            setSettings(prev => ({ ...prev, shortcutKey: current }))
                            setTimeout(() => setCapturing(true), 60)
                          } else {
                            setSettings(prev => ({ ...prev, shortcutKey: e.target.value }))
                            setCapturing(false)
                          }
                        }}
                        disabled={!settings.shortcutEnabled}
                      >
                        {shortcutOptions.map(option => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                        <option value={CUSTOM_OPTION_VALUE}>自定义...</option>
                      </select>
                    </div>
                    {!shortcutOptions.some(o => o.value === settings.shortcutKey) && (
                      <div
                        className={`hotkey-capture ${capturing ? 'capturing' : ''}`}
                        tabIndex={0}
                        onClick={() => setCapturing(true)}
                      >
                        {capturing
                          ? '请按下快捷键组合…'
                          : (settings.shortcutKey || '点击此处按下快捷键')}
                        <span className="hotkey-capture-hint">
                          {capturing ? '（按 Esc 取消）' : '点击后按键盘组合'}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'data' && (
                <div className="settings-v2-pane">
                  {/* 默认连接密码 */}
                  <div className="settings-section">
                    <h4><KeyOutlined /> 默认连接密码</h4>
                    <p className="settings-section-desc">
                      连接未单独设置密码时自动使用；连接自身有密码则优先用自己的。
                    </p>
                    <div className="setting-row">
                      <span className="setting-row-label">当前默认密码</span>
                      <div className="setting-row-control">
                        <input
                          type={showDefaultPwd ? 'text' : 'password'}
                          className="shortcut-select"
                          value={defaultPassword}
                          onChange={(e) => {
                            setDefaultPassword(e.target.value)
                            defaultPasswordApplyRef.current = e.target.value
                          }}
                          placeholder="未设置（连接无密码时将无法自动登录）"
                          autoComplete="off"
                          spellCheck={false}
                        />
                        <Button
                          icon={showDefaultPwd ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                          onClick={() => setShowDefaultPwd((v) => !v)}
                          title={showDefaultPwd ? '隐藏密码' : '显示密码'}
                        />
                        {settings.hasDefaultPassword && (
                          <Button
                            danger
                            onClick={() => {
                              defaultPasswordApplyRef.current = ''
                              setDefaultPassword('')
                              setSettings(prev => ({ ...prev, hasDefaultPassword: false }))
                              messageApi.info('将在点击「保存设置」后清除默认密码')
                            }}
                          >
                            清除
                          </Button>
                        )}
                      </div>
                    </div>
                    <p className="settings-section-desc">
                      上方输入框直接显示当前生效的默认密码，可直接核对；修改后点击「保存设置」生效（内置默认值 <code>{DEFAULT_PASSWORD}</code>）。
                    </p>
                    <p className="settings-section-desc">
                      默认密码保存在本机（系统级加密），不会写入共享数据文件；共享模式下各电脑可各自设置。
                    </p>
                  </div>

                  {/* 数据同步（数据源） */}
                  <div className="settings-section">
                    <h4><SyncOutlined /> 数据同步</h4>
                    <p className="settings-section-desc">
                      连接数据存放在何处。远程数据文件可多人共用，任意一端新增 / 修改 / 删除后，其他使用者会在数秒内自动同步。
                    </p>

                    <div className="open-mode-group">
                      {dataModeOptions.map((opt) => (
                        <label key={opt.value} className={'open-mode-item' + (settings.dataMode === opt.value ? ' active' : '')}>
                          <input
                            type="radio"
                            name="dataMode"
                            value={opt.value}
                            checked={settings.dataMode === opt.value}
                            onChange={() => setSettings(prev => ({ ...prev, dataMode: opt.value as DataMode }))}
                          />
                          <span className="open-mode-text">
                            <b>{opt.label}</b>
                            <i>{opt.desc}</i>
                          </span>
                        </label>
                      ))}
                    </div>

                    {settings.dataMode === 'local' && (
                      <>
                        <div className="setting-row">
                          <span className="setting-row-label">数据文件目录</span>
                          <div className="setting-row-control">
                            <input
                              className="shortcut-select xshell-path-input"
                              value={settings.localDir}
                              onChange={(e) => setSettings(prev => ({ ...prev, localDir: e.target.value }))}
                              placeholder="留空则使用默认目录（系统用户数据目录）"
                            />
                            <Button icon={<FolderOpenOutlined />} onClick={handlePickLocalDir}>浏览</Button>
                            <Button
                              onClick={() => setSettings(prev => ({ ...prev, localDir: '' }))}
                              disabled={!settings.localDir}
                            >
                              默认
                            </Button>
                          </div>
                        </div>
                        <p className="settings-section-desc">
                          连接数据保存为该目录下的 <code>connections.json</code>。更换目录时会把当前连接写入新目录；新目录若已有同名文件会先备份为 <code>connections.backup-时间.json</code>；原目录文件不会自动删除。
                        </p>
                        {dataSource && dataSource.dataMode === 'local' && (
                          <p className="settings-section-desc">
                            当前数据文件：<code className="ds-path">{dataSource.connectionsPath}</code>（{dataSource.connectionCount} 条连接）
                          </p>
                        )}
                      </>
                    )}

                    {settings.dataMode === 'shared' && (
                      <>
                        <div className="setting-row">
                          <span className="setting-row-label">数据文件地址</span>
                          <div className="setting-row-control">
                            <input
                              className="shortcut-select xshell-path-input"
                              value={settings.sharedDir}
                              onChange={(e) => setSettings(prev => ({ ...prev, sharedDir: e.target.value }))}
                              placeholder="http://服务器IP:8899/teamA.json?token=xxx"
                            />
                            <Button icon={<FolderOpenOutlined />} onClick={handlePickSharedDir}>浏览</Button>
                          </div>
                        </div>

                        {parseHttpShared(settings.sharedDir) && (
                          <div className="setting-row">
                            <span className="setting-row-label">团队数据文件</span>
                            <div className="setting-row-control">
                              <input
                                className="shortcut-select xshell-path-input"
                                value={teamFileDraft}
                                onChange={(e) => setTeamFileDraft(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') applyTeamFile() }}
                                placeholder="如 teamA.json、teamB.json：每个团队用不同文件名，数据各自独立"
                              />
                              <Button onClick={applyTeamFile}>使用该文件</Button>
                            </div>
                          </div>
                        )}

                        <p className="settings-section-desc">
                          软件内置共享密钥加密连接密码，换电脑可直接使用。多团队共用时给每个团队不同文件名即可（如 <code>teamA.json</code>、<code>teamB.json</code>），数据独立保存；目标文件不存在时会新建空文件，切换团队不会把当前团队连接带过去。
                        </p>
                        {dataSource && dataSource.dataMode === 'shared' && dataSource.sharedDir.trim() && (
                          <div className="settings-current-path">
                            <span>当前数据文件（{dataSource.connectionCount} 条连接 · 已启用同步）</span>
                            <code className="ds-path">{dataSource.connectionsPath}</code>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'about' && (
                <div className="settings-v2-pane">
                  <div className="settings-section">
                    <h4>版本与更新</h4>
                    <div className="setting-row">
                      <span className="setting-row-label">当前版本</span>
                      <code className="ds-path">v{updateInfo?.currentVersion || appVersion || '未知'}</code>
                    </div>
                    <div className="setting-row">
                      <span className="setting-row-label">在线升级</span>
                      <Button onClick={handleCheckUpdate} loading={checking} icon={<SyncOutlined />}>
                        检查更新
                      </Button>
                    </div>
                    {checkError && (
                      <p className="settings-section-desc settings-error-text">检查失败：{checkError}</p>
                    )}
                    {updateInfo && !updateInfo.hasUpdate && (
                      <p className="settings-section-desc settings-ok-text">
                        已是最新版本（v{updateInfo.latestVersion}）
                      </p>
                    )}
                    {updateInfo && updateInfo.hasUpdate && (
                      <div className="update-available">
                        <p className="settings-update-title">
                          发现新版本 v{updateInfo.latestVersion}{updateInfo.date ? '（' + updateInfo.date + '）' : ''}
                        </p>
                        {updateInfo.notes && (
                          <p className="settings-section-desc settings-update-notes">{updateInfo.notes}</p>
                        )}
                        <Button
                          type="primary"
                          onClick={handleDownloadUpdate}
                          loading={downloading}
                          disabled={downloading}
                          icon={downloading ? undefined : <ExportOutlined />}
                          size="small"
                        >
                          {downloading
                            ? `正在下载${downloadProgress?.total ? ' ' + Math.round(downloadProgress.percent) + '%' : '…'}`
                            : (downloadedPath ? '重新下载安装包' : '下载安装包')}
                        </Button>
                        {downloadProgress && (
                          <div className="update-progress">
                            <div className="update-progress-track">
                              <div
                                className={'update-progress-fill' + (downloadProgress.total > 0 ? '' : ' is-indeterminate')}
                                style={{ width: downloadProgress.total > 0 ? `${Math.max(2, Math.min(100, downloadProgress.percent))}%` : '35%' }}
                              />
                            </div>
                            <span className="update-progress-text">
                              {downloadProgress.total > 0
                                ? `${formatMB(downloadProgress.received)} / ${formatMB(downloadProgress.total)}（${Math.round(downloadProgress.percent)}%）`
                                : (downloading ? '正在连接下载服务器…' : (downloadedPath ? '已完成' : ''))}
                            </span>
                          </div>
                        )}
                        {downloadedPath && !downloading && (
                          <p className="settings-section-desc settings-ok-text" style={{ marginTop: 6 }}>
                            已下载到：{downloadedPath}（已打开所在文件夹）
                          </p>
                        )}
                        <p className="settings-section-desc" style={{ marginTop: 8 }}>
                          下载完成后会自动打开「下载」文件夹，双击安装包覆盖即可升级，你的连接数据不会丢失。
                        </p>
                      </div>
                    )}
                    {!updateInfo && !checkError && (
                      <p className="settings-section-desc">
                        点击「检查更新」会访问更新服务器，比较版本并给出最新安装包下载入口。
                      </p>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'accounts' && (
                <div className="settings-v2-pane">
                  {/* 当前登录账号 */}
                  <div className="settings-section">
                    <h4><SafetyCertificateOutlined /> 当前登录账号</h4>
                    <div className="setting-row account-me-row">
                      <span className="account-avatar"><UserOutlined /></span>
                      <div className="account-me-info">
                        <b>{myUsername || '—'}</b>
                        <span className={`account-role-tag ${myRole === 'admin' ? 'is-admin' : 'is-user'}`}>
                          {myRole === 'admin' ? '管理员 · 全部权限' : '只读子账号 · 仅查看与连接'}
                        </span>
                      </div>
                    </div>
                    <div className="account-pwd-row">
                      <input
                        type="password"
                        className="shortcut-select"
                        placeholder="原密码"
                        value={oldPwd}
                        onChange={(e) => setOldPwd(e.target.value)}
                        autoComplete="off"
                      />
                      <input
                        type="password"
                        className="shortcut-select"
                        placeholder="新密码（至少 4 位）"
                        value={newPwd}
                        onChange={(e) => setNewPwd(e.target.value)}
                        autoComplete="off"
                      />
                      <input
                        type="password"
                        className="shortcut-select"
                        placeholder="确认新密码"
                        value={confirmPwd}
                        onChange={(e) => setConfirmPwd(e.target.value)}
                        autoComplete="off"
                        onKeyDown={(e) => { if (e.key === 'Enter') handleChangeMyPwd() }}
                      />
                      <Button type="primary" onClick={handleChangeMyPwd} loading={changingPwd}>
                        修改密码
                      </Button>
                    </div>
                    <p className="settings-section-desc">
                      管理员拥有全部权限；只读子账号只能查看和连接服务器，无法新增、编辑、删除连接，也不能修改分组或系统设置。
                    </p>
                  </div>

                  {/* 子账号管理 */}
                  <div className="settings-section">
                    <h4><TeamOutlined /> 子账号管理</h4>
                    <div className="account-create-row">
                      <input
                        className="shortcut-select"
                        placeholder="子账号用户名"
                        value={newUsername}
                        onChange={(e) => setNewUsername(e.target.value)}
                        maxLength={20}
                      />
                      <input
                        type="password"
                        className="shortcut-select"
                        placeholder="初始密码（至少 4 位）"
                        value={newUserPwd}
                        onChange={(e) => setNewUserPwd(e.target.value)}
                        autoComplete="off"
                        onKeyDown={(e) => { if (e.key === 'Enter') handleCreateAccount() }}
                      />
                      <select
                        className="shortcut-select account-role-select"
                        value={newUserRole}
                        onChange={(e) => setNewUserRole(e.target.value === 'admin' ? 'admin' : 'user')}
                      >
                        <option value="user">只读用户</option>
                        <option value="admin">管理员</option>
                      </select>
                      <Button
                        type="primary"
                        icon={<UserAddOutlined />}
                        onClick={handleCreateAccount}
                        loading={creatingAccount}
                      >
                        创建
                      </Button>
                    </div>

                    {accountsLoading ? (
                      <div className="account-list-loading"><LoadingOutlined spin /> 加载账号…</div>
                    ) : accounts.length === 0 ? (
                      <div className="account-list-empty">暂无账号</div>
                    ) : (
                      <div className="account-list">
                        {accounts.map((acc) => {
                          const isSelf = acc.username.toLowerCase() === myUsername.toLowerCase()
                          const isResetting = resetTargetId === acc.id
                          return (
                            <div className="account-row" key={acc.id}>
                              <div className="account-row-main">
                                <span className={`account-avatar ${acc.role === 'admin' ? 'is-admin' : ''}`}><UserOutlined /></span>
                                <div className="account-row-info">
                                  <div className="account-row-name">
                                    <b>{acc.username}</b>
                                    <span className={`account-role-tag ${acc.role === 'admin' ? 'is-admin' : 'is-user'}`}>
                                      {acc.role === 'admin' ? '管理员' : '只读'}
                                    </span>
                                    {isSelf && <span className="account-self-tag">当前登录</span>}
                                  </div>
                                  <span className="account-row-time">创建于 {acc.createdAt ? new Date(acc.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
                                </div>
                                <div className="account-row-actions">
                                  <Button
                                    size="small"
                                    onClick={() => {
                                      if (isResetting) { setResetTargetId(null); setResetPwdValue('') }
                                      else { setResetTargetId(acc.id); setResetPwdValue('') }
                                    }}
                                  >
                                    {isResetting ? '取消' : '重置密码'}
                                  </Button>
                                  <Button
                                    size="small"
                                    danger
                                    icon={<DeleteOutlined />}
                                    disabled={isSelf}
                                    onClick={() => handleDeleteAccount(acc)}
                                  >
                                    删除
                                  </Button>
                                </div>
                              </div>
                              {isResetting && (
                                <div className="account-reset-row">
                                  <input
                                    type="password"
                                    className="shortcut-select"
                                    placeholder="输入新密码（至少 4 位）"
                                    value={resetPwdValue}
                                    onChange={(e) => setResetPwdValue(e.target.value)}
                                    autoComplete="off"
                                    autoFocus
                                    onKeyDown={(e) => { if (e.key === 'Enter') handleResetAccountPwd(acc) }}
                                  />
                                  <Button type="primary" size="small" loading={resettingPwd} onClick={() => handleResetAccountPwd(acc)}>
                                    确认重置
                                  </Button>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}

                    <p className="settings-section-desc">
                      账号保存在团队数据文件旁（<code>accounts-数据文件名.json</code>，首次登录自动创建），团队各电脑登录时自动同步；admin 拥有全部权限，只读子账号仅可查看与连接。创建后请把账号密码告知对应同事。
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="modal-actions settings-v2-foot">
          <Button onClick={handleReset} icon={<ImportOutlined />} disabled={loading || saving}>
            恢复默认
          </Button>
          <span className="settings-v2-foot-spacer" />
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            onClick={handleSave}
            loading={saving}
            disabled={loading}
            icon={<ExportOutlined />}
          >
            保存设置
          </Button>
        </div>
      </div>
    </div>
  )
}
