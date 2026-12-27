/// <reference types="vite/client" />

/**
 * 渲染进程全局类型声明
 * 扩展 Window 接口，提供 rdm API 的类型提示
 */

import type {
  ConnectionDisplay,
  CreateConnectionInput,
  UpdateConnectionInput,
  TraySettings,
  SessionEvent,
  SessionMeta,
  SessionRect,
  DataSourceInfo,
  DataMode,
  AuthUser,
  AccountPublic,
  AccountRole,
  DownloadProgress,
  CloudExpirationResult,
  CloudRebootResult
} from './types'

declare global {
  interface Window {
    rdm: {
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
        reorder: (ids: string[]) => Promise<{
          success: boolean
          data?: { changed: number }
          error?: string
        }>
        connect: (id: string) => Promise<{
          success: boolean
          message?: string
          error?: string
        }>
        exportList: (passphrase: string) => Promise<{
          success: boolean
          message?: string
          error?: string
          path?: string
        }>
        importList: (passphrase: string) => Promise<{
          success: boolean
          message?: string
          error?: string
          data?: ConnectionDisplay[]
        }>
        getPassword: (id: string) => Promise<{
          success: boolean
          data?: string
          error?: string
        }>
        onChanged: (listener: () => void) => () => void
      }
      auth: {
        verifyWindowsPassword: (password: string) => Promise<{
          valid: boolean
          error?: string
        }>
        session: () => Promise<{ success: boolean; user: AuthUser | null; needsBootstrap?: boolean; error?: string }>
        login: (username: string, password: string) => Promise<{ success: boolean; user?: AuthUser; error?: string }>
        logout: () => Promise<{ success: boolean }>
        listAccounts: () => Promise<{ success: boolean; data?: AccountPublic[]; current?: AuthUser | null; error?: string }>
        createAccount: (input: { username: string; password: string; role: AccountRole }) => Promise<{ success: boolean; data?: AccountPublic; error?: string }>
        deleteAccount: (id: string) => Promise<{ success: boolean; error?: string }>
        resetPassword: (id: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
        changePassword: (oldPassword: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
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
      }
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
      cloud: {
        getExpirations: () => Promise<{ success: boolean; data?: CloudExpirationResult; error?: string }>
        reboot: (input: { connectionId: string }) => Promise<{
          success: boolean
          data?: CloudRebootResult
          error?: string
        }>
      }
      update: {
        version: () => Promise<string>
        check: () => Promise<{
          success: boolean
          data?: {
            currentVersion: string
            latestVersion: string
            hasUpdate: boolean
            notes: string
            date: string
            downloadUrl: string
          }
          error?: string
        }>
        download: (url: string) => Promise<{ success: boolean; data?: { path: string; opened: boolean }; error?: string }>
        onDownloadProgress: (listener: (p: DownloadProgress) => void) => () => void
      }
    }
  }
}