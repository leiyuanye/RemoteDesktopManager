/**
 * 预加载脚本
 * 通过 contextBridge 安全地将 API 暴露给渲染进程
 * 这是渲染进程访问 Electron API 的唯一安全通道
 */

import { contextBridge, ipcRenderer } from 'electron'

// ======================== 类型定义（供渲染进程 TypeScript 使用）========================

export type SshClientType = 'xshell' | 'openssh' | 'custom'

export type OpenMode = 'external' | 'embedded'

export interface TraySettings {
  enableTray: boolean
  minimizeToTray: boolean
  closeToTray: boolean
  shortcutKey: string
  shortcutEnabled: boolean
  xshellPath: string
  sshClientType: SshClientType
  sshCustomPath: string
  sshCustomArgs: string
  openMode: OpenMode
  dataMode: DataMode
  sharedDir: string
}

/** 数据存储方式 */
export type DataMode = 'local' | 'shared'

/** 数据源对外信息 */
export interface DataSourceInfo {
  dataMode: DataMode
  sharedDir: string
  hasTeamKey: boolean
  connectionsPath: string
  connectionCount: number
  /** 读取数据源后的提示（例如部分连接的密码无法解密） */
  warning?: string
}

export interface SessionEvent {
  /** 事件所属会话 */
  sessionId: string
  type: 'status' | 'data' | 'closed'
  status?: 'starting' | 'connected' | 'error'
  message?: string
  data?: string
  reason?: string
}

/** 会话区域（CSS 像素，相对窗口客户区） */
export interface SessionRect {
  x: number
  y: number
  width: number
  height: number
}

/** 会话元信息（标签页数据源） */
export interface SessionMeta {
  id: string
  type: 'rdp' | 'ssh'
  title: string
  username: string
  target: string
  status: 'starting' | 'connected' | 'error'
  message: string
}

/** 登录账号角色：admin = 管理员（全部权限），user = 只读子账号（仅查看与连接） */
export type AccountRole = 'admin' | 'user'

export interface AuthUser {
  username: string
  role: AccountRole
}

export interface AccountPublic {
  id: string
  username: string
  role: AccountRole
  createdAt: string
  updatedAt: string
}

export interface DownloadProgress {
  received: number
  total: number
  percent: number
}

export interface RDM_API {
  crypto: {
    check: () => Promise<{ available: boolean; message: string }>
  }
  connection: {
    list: () => Promise<{
      success: boolean
      data?: ConnectionDisplay[]
      error?: string
    }>
    save: (input: CreateConnectionInput) => Promise<{
      success: boolean
      data?: ConnectionDisplay
      error?: string
    }>
    update: (input: UpdateConnectionInput) => Promise<{
      success: boolean
      data?: ConnectionDisplay
      error?: string
    }>
    delete: (id: string) => Promise<{
      success: boolean
      message?: string
      error?: string
    }>
    connect: (id: string) => Promise<{
      success: boolean
      message?: string
      error?: string
    }>
    onChanged: (listener: () => void) => () => void
  }
  settings: {
    getAutoStart: () => Promise<{ enabled: boolean }>
    setAutoStart: (enabled: boolean) => Promise<{ success: boolean; error?: string }>
    createDesktopShortcut: () => Promise<{ success: boolean; message?: string; error?: string }>
    getTraySettings: () => Promise<{ success: boolean; data?: TraySettings; error?: string }>
    setTraySettings: (settings: Partial<TraySettings>) => Promise<{ success: boolean; data?: TraySettings; error?: string; shortcutRegistered?: boolean; shortcutError?: string }>
    detectXshell: () => Promise<{ success: boolean; data?: { path: string }; error?: string }>
    pickXshell: () => Promise<{ success: boolean; data?: { path: string }; error?: string }>
    detectOpenSsh: () => Promise<{ success: boolean; data?: { path: string }; error?: string }>
    pickFile: () => Promise<{ success: boolean; data?: { path: string }; error?: string }>
    getDataSource: () => Promise<{ success: boolean; data?: DataSourceInfo }>
    setDataSource: (input: { mode: DataMode; sharedDir: string; localDir?: string; teamPassword: string }) => Promise<{ success: boolean; data?: DataSourceInfo; error?: string }>
    pickDirectory: () => Promise<{ success: boolean; data?: { path: string }; error?: string }>
    setDefaultPassword: (password: string) => Promise<{ success: boolean; data?: { hasDefaultPassword: boolean }; error?: string }>
    getDefaultPassword: () => Promise<{ success: boolean; data?: string; error?: string }>
  }
  auth: {
    session: () => Promise<{ success: boolean; user: AuthUser | null; needsBootstrap?: boolean; error?: string }>
    login: (username: string, password: string) => Promise<{ success: boolean; user?: AuthUser; error?: string }>
    logout: () => Promise<{ success: boolean }>
    listAccounts: () => Promise<{ success: boolean; data?: AccountPublic[]; current?: AuthUser | null; error?: string }>
    createAccount: (input: { username: string; password: string; role: AccountRole }) => Promise<{ success: boolean; data?: AccountPublic; error?: string }>
    deleteAccount: (id: string) => Promise<{ success: boolean; error?: string }>
    resetPassword: (id: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
    changePassword: (oldPassword: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
  }
  group: {
    rename: (oldName: string, newName: string) => Promise<{ success: boolean; data?: { changed: number }; error?: string }>
    delete: (name: string) => Promise<{ success: boolean; data?: { changed: number }; error?: string }>
    create: (name: string) => Promise<{ success: boolean; error?: string }>
  }
  window: {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
  },
  clipboard: {
    write: (text: string) => Promise<{ success: boolean; error?: string }>
  }
  session: {
    startEmbedded: (id: string, rect: SessionRect) => Promise<{
      success: boolean
      sessionId?: string
      sessionType?: 'rdp' | 'ssh'
      message?: string
      error?: string
      cancelled?: boolean
      fallbackExternal?: boolean
    }>
    list: () => Promise<{ success: boolean; data?: SessionMeta[] }>
    activate: (id: string, rect: SessionRect) => Promise<{ success: boolean; error?: string }>
    deactivate: (id: string) => Promise<{ success: boolean }>
    setRect: (id: string, rect: SessionRect) => Promise<{ success: boolean }>
    close: (id: string) => Promise<{ success: boolean; error?: string }>
    input: (id: string, data: string) => Promise<{ success: boolean }>
    resize: (id: string, size: { rows: number; cols: number; width: number; height: number }) => Promise<{ success: boolean }>
    onEvent: (listener: (event: SessionEvent) => void) => () => void
    onRequestRect: (listener: () => void) => () => void
  }
}

/**
 * 前端展示用的连接数据
 */
export interface ConnectionDisplay {
  id: string
  clientName: string
  group: string
  ipAddress: string
  port: number
  username: string
  hasPassword: boolean
  bastionHosts: string[]
  createdAt: string
  updatedAt: string
}

/**
 * 新建连接输入
 */
export interface CreateConnectionInput {
  clientName: string
  group?: string
  ipAddress: string
  port: number
  username: string
  password: string
  bastionHosts: string[]
}

/**
 * 更新连接输入
 */
export interface UpdateConnectionInput {
  id: string
  clientName?: string
  group?: string
  ipAddress?: string
  port?: number
  username?: string
  password?: string
  bastionHosts?: string[]
}

// ======================== 暴露 API ========================

contextBridge.exposeInMainWorld('rdm', {
  crypto: {
    check: () => ipcRenderer.invoke('crypto:check')
  },
  connection: {
    list: () => ipcRenderer.invoke('connection:list'),
    save: (input: CreateConnectionInput) =>
      ipcRenderer.invoke('connection:save', input),
    update: (input: UpdateConnectionInput) =>
      ipcRenderer.invoke('connection:update', input),
    delete: (id: string) =>
      ipcRenderer.invoke('connection:delete', id),
    reorder: (ids: string[]) =>
      ipcRenderer.invoke('connection:reorder', ids),
    connect: (id: string) =>
      ipcRenderer.invoke('connection:connect', id),
    exportList: (passphrase: string) =>
      ipcRenderer.invoke('connection:export', passphrase),
    importList: (passphrase: string) =>
      ipcRenderer.invoke('connection:import', passphrase),
    getPassword: (id: string) => ipcRenderer.invoke('connection:getPassword', id),
    onChanged: (listener: () => void) => {
      const handler = () => listener()
      ipcRenderer.on('connection:changed', handler)
      return () => ipcRenderer.removeListener('connection:changed', handler)
    }
  },
  auth: {
    verifyWindowsPassword: (password: string) =>
      ipcRenderer.invoke('auth:verifyWindowsPassword', password),
    session: () => ipcRenderer.invoke('auth:session'),
    login: (username: string, password: string) => ipcRenderer.invoke('auth:login', username, password),
    logout: () => ipcRenderer.invoke('auth:logout'),
    listAccounts: () => ipcRenderer.invoke('auth:listAccounts'),
    createAccount: (input: { username: string; password: string; role: AccountRole }) => ipcRenderer.invoke('auth:createAccount', input),
    deleteAccount: (id: string) => ipcRenderer.invoke('auth:deleteAccount', id),
    resetPassword: (id: string, newPassword: string) => ipcRenderer.invoke('auth:resetPassword', id, newPassword),
    changePassword: (oldPassword: string, newPassword: string) => ipcRenderer.invoke('auth:changePassword', oldPassword, newPassword)
  },
  settings: {
    getAutoStart: () => ipcRenderer.invoke('settings:getAutoStart'),
    setAutoStart: (enabled: boolean) => ipcRenderer.invoke('settings:setAutoStart', enabled),
    createDesktopShortcut: () => ipcRenderer.invoke('settings:createDesktopShortcut'),
    getTraySettings: () => ipcRenderer.invoke('settings:getTraySettings'),
    setTraySettings: (settings: Partial<TraySettings>) => ipcRenderer.invoke('settings:setTraySettings', settings),
    detectXshell: () => ipcRenderer.invoke('settings:detectXshell'),
    pickXshell: () => ipcRenderer.invoke('settings:pickXshell'),
    detectOpenSsh: () => ipcRenderer.invoke('settings:detectOpenSsh'),
    pickFile: () => ipcRenderer.invoke('settings:pickFile'),
    getDataSource: () => ipcRenderer.invoke('settings:getDataSource'),
    setDataSource: (input: { mode: DataMode; sharedDir: string; localDir?: string; teamPassword: string }) => ipcRenderer.invoke('settings:setDataSource', input),
    pickDirectory: () => ipcRenderer.invoke('settings:pickDirectory'),
    setDefaultPassword: (password: string) => ipcRenderer.invoke('settings:setDefaultPassword', password),
    getDefaultPassword: () => ipcRenderer.invoke('settings:getDefaultPassword')
  },
  group: {
    rename: (oldName: string, newName: string) => ipcRenderer.invoke('group:rename', oldName, newName),
    delete: (name: string) => ipcRenderer.invoke('group:delete', name),
    create: (name: string) => ipcRenderer.invoke('group:create', name)
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized')
  },
  clipboard: {
    write: (text: string) => ipcRenderer.invoke('clipboard:write', text)
  },
  session: {
    startEmbedded: (id: string, rect: SessionRect) => ipcRenderer.invoke('session:startEmbedded', id, rect),
    list: () => ipcRenderer.invoke('session:list'),
    activate: (id: string, rect: SessionRect) => ipcRenderer.invoke('session:activate', id, rect),
    deactivate: (id: string) => ipcRenderer.invoke('session:deactivate', id),
    setRect: (id: string, rect: SessionRect) => ipcRenderer.invoke('session:rect', id, rect),
    close: (id: string) => ipcRenderer.invoke('session:close', id),
    input: (id: string, data: string) => ipcRenderer.invoke('session:input', id, data),
    resize: (id: string, size: { rows: number; cols: number; width: number; height: number }) =>
      ipcRenderer.invoke('session:resize', id, size),
    onEvent: (listener: (event: SessionEvent) => void) => {
      const handler = (_e: unknown, event: SessionEvent) => listener(event)
      ipcRenderer.on('session:event', handler)
      return () => ipcRenderer.removeListener('session:event', handler)
    },
    onRequestRect: (listener: () => void) => {
      const handler = () => listener()
      ipcRenderer.on('session:request-rect', handler)
      return () => ipcRenderer.removeListener('session:request-rect', handler)
    }
  },
  cloud: {
    getExpirations: () => ipcRenderer.invoke('cloud:getExpirations'),
    reboot: (input: { connectionId: string }) => ipcRenderer.invoke('cloud:reboot', input)
  },
  update: {
    version: () => ipcRenderer.invoke('update:version'),
    check: () => ipcRenderer.invoke('update:check'),
    download: (url: string) => ipcRenderer.invoke('update:download', url),
    onDownloadProgress: (listener: (p: DownloadProgress) => void) => {
      const handler = (_e: unknown, p: DownloadProgress) => listener(p)
      ipcRenderer.on('update:download-progress', handler)
      return () => ipcRenderer.removeListener('update:download-progress', handler)
    }
  }
})