/**
 * IPC 事件处理器
 * 注册所有主进程与渲染进程之间的 IPC 通信通道
 */

import { ipcMain, app, BrowserWindow, dialog, clipboard, screen } from 'electron'
import { join, dirname } from 'path'
import { readFile, writeFile } from 'fs/promises'
import {
  getAllConnections,
  getAllConnectionsFresh,
  getRawConnections,
  getConnectionById,
  saveConnection,
  updateConnection,
  deleteConnection,
  reorderConnections,
  batchImportConnections,
  getSettings,
  updateSettings,
  setDataSource,
  getDataSource,
  onConnectionsChanged,
  findConnectionByIdReloading,
  getDefaultPassword,
  hasDefaultPassword,
  setDefaultPassword,
  renameGroup,
  deleteGroup,
  createGroup
} from './store'
import { encryptPassword, decryptPassword, portableEncrypt, portableDecrypt, isEncryptionAvailable, verifyWindowsPassword } from './crypto'
import { startRdpConnection, validateIp, validatePort } from './rdp'
import { startSshConnection, findXshellPath, findOpenSshPath } from './ssh'
import { checkUpdate, downloadUpdate } from './updater'
import {
  getAuthSession,
  loginAccount,
  logoutAccount,
  getCurrentUser,
  requireAdmin,
  listAccountsPublic,
  createAccount,
  deleteAccount,
  resetAccountPassword,
  changeOwnPassword
} from './accounts'
import {
  setSessionEmitter,
  startRdpSession,
  startSshSession,
  listSessions,
  activateSession,
  deactivateSession,
  updateSessionRect,
  relayoutVisibleSessions,
  setSessionsVisible,
  closeSessionById,
  writeSessionInput,
  resizeSessionTerminal
} from './sessionManager'
import { getWindowHwnd } from './nativeEmbed'

import {
  parseInstanceSpec,
  describeExpirations,
  rebootInstance,
  DEFAULT_CLOUD_REGION,
  type CloudQueryTarget,
  type CloudExpirationFailure
} from './tencentCloud'


/** 注册所有 IPC 处理器 */
export function registerIpcHandlers(): void {
  console.log('📡 注册 IPC 处理器...')

  /** 写操作权限校验：仅管理员可执行（未登录 / 只读子账号返回错误对象） */
  const adminDenied = (): { success: false; error: string } | null => {
    const err = requireAdmin()
    return err ? { success: false, error: err } : null
  }
  /** 登录校验：未登录返回错误对象 */
  const loginDenied = (): { success: false; error: string } | null => {
    return getCurrentUser() ? null : { success: false, error: '请先登录' }
  }

  // ======================== 加密状态检查 ========================

  /**
   * 检查加密模块是否可用
   */
  ipcMain.handle('crypto:check', () => {
    return {
      available: isEncryptionAvailable(),
      message: isEncryptionAvailable()
        ? '加密模块可用（safeStorage / DPAPI）'
        : '加密模块不可用！请确保在 Windows 环境下运行，且用户已登录。'
    }
  })

  // ======================== 连接列表 ========================

  /**
   * 获取所有连接列表（不含密码）
   */
  ipcMain.handle('connection:list', async () => {
    try {
      // 每次都从磁盘取最新，避免多实例 / 其它设备写入后本机缓存过期
      const connections = await getAllConnectionsFresh()
      return { success: true, data: connections }
    } catch (error) {
      return {
        success: false,
        error: `获取连接列表失败: ${(error as Error).message}`
      }
    }
  })

  // ======================== 保存连接 ========================

  /**
   * 保存新连接
   * 入参包含明文密码，主进程加密后存储
   */
  ipcMain.handle('connection:save', async (_event, input) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      // 验证必填字段
      if (!input.clientName || input.clientName.trim() === '') {
        return { success: false, error: '客户名称不能为空' }
      }
      if (!input.ipAddress || input.ipAddress.trim() === '') {
        return { success: false, error: 'IP 地址不能为空' }
      }
      if (!validateIp(input.ipAddress)) {
        return { success: false, error: `无效的 IP 地址: ${input.ipAddress}` }
      }
      if (input.port !== undefined && !validatePort(input.port)) {
        return { success: false, error: `无效的端口号: ${input.port}，范围 1-65535` }
      }
      // 用户名不填默认使用 Administrator
      if (!input.username || input.username.trim() === '') {
        input.username = 'Administrator'
      }

      const result = await saveConnection(input, encryptPassword)
      return { success: true, data: result }
    } catch (error) {
      return {
        success: false,
        error: `保存连接失败: ${(error as Error).message}`
      }
    }
  })

  // ======================== 更新连接 ========================

  /**
   * 更新已有连接
   * 如果提供了新密码则加密后更新，否则保持原密码不变
   */
  ipcMain.handle('connection:update', async (_event, input) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      if (!input.id) {
        return { success: false, error: '连接 ID 不能为空' }
      }

      // 验证可选字段
      if (input.ipAddress !== undefined) {
        if (!input.ipAddress.trim()) {
          return { success: false, error: 'IP 地址不能为空' }
        }
        if (!validateIp(input.ipAddress)) {
          return { success: false, error: `无效的 IP 地址: ${input.ipAddress}` }
        }
      }
      if (input.port !== undefined && !validatePort(input.port)) {
        return { success: false, error: `无效的端口号: ${input.port}，范围 1-65535` }
      }

      const result = await updateConnection(input, encryptPassword)
      if (!result) {
        return { success: false, error: '未找到指定的连接' }
      }
      return { success: true, data: result }
    } catch (error) {
      return {
        success: false,
        error: `更新连接失败: ${(error as Error).message}`
      }
    }
  })

  // ======================== 删除连接 ========================

  /**
   * 删除连接
   */
  ipcMain.handle('connection:delete', async (_event, id: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      if (!id) {
        return { success: false, error: '连接 ID 不能为空' }
      }
      const deleted = await deleteConnection(id)
      if (!deleted) {
        return { success: false, error: '未找到指定的连接' }
      }
      return { success: true, message: '连接已删除' }
    } catch (error) {
      return {
        success: false,
        error: `删除连接失败: ${(error as Error).message}`
      }
    }
  })

  // ======================== 拖拽排序 ========================

  /**
   * 调整同一分组内连接的显示顺序
   * ids 为该分组连接的目标顺序（只影响这些记录的相对位置）
   */
  ipcMain.handle('connection:reorder', async (_event, ids: string[]) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      if (!Array.isArray(ids) || ids.length < 2) {
        return { success: false, error: '排序参数不合法' }
      }
      const changed = await reorderConnections(ids)
      return { success: true, data: { changed } }
    } catch (error) {
      return {
        success: false,
        error: `保存排序失败: ${(error as Error).message}`
      }
    }
  })

  // ======================== RDP 连接 ========================

  /**
   * 启动 RDP 远程桌面连接
   * 根据 ID 获取连接详情，解密密码，然后启动 RDP
   */
  ipcMain.handle('connection:connect', async (_event, id: string) => {
    try {
      const needLogin = loginDenied()
      if (needLogin) return needLogin
      if (!id) {
        return { success: false, error: '连接 ID 不能为空' }
      }

      // 获取连接信息（缓存未命中时自动重读磁盘，自愈多实例/多设备场景）
      const connection = await findConnectionByIdReloading(id)
      if (!connection) {
        return { success: false, error: '未找到指定的连接（ID: ' + id + '）' }
      }

      // 连接未设密码时回退到设置中的全局默认密码
      let decryptedPassword: string
      if (connection.encryptedPassword) {
        try {
          decryptedPassword = decryptPassword(connection.encryptedPassword)
        } catch (error) {
          return {
            success: false,
            error: `密码解密失败: ${(error as Error).message}。请尝试重新保存连接密码。`
          }
        }
      } else {
        decryptedPassword = getDefaultPassword()
        if (!decryptedPassword) {
          return { success: false, error: '该连接未设置密码，且未在设置中配置默认密码，无法自动登录' }
        }
        console.log('[connect] 连接未设密码，已使用全局默认密码:', connection.clientName)
      }

      if (!decryptedPassword) {
        return { success: false, error: '密码为空，无法连接' }
      }

      // 根据系统类型分流：windows -> RDP/mstsc，linux -> SSH/Xshell
      let result
      if (connection.serverType === 'linux') {
        console.log('🚀 启动 Linux SSH 连接:', connection.clientName)
        result = await startSshConnection(
          connection.ipAddress,
          connection.port,
          connection.username,
          decryptedPassword
        )
      } else {
        // 启动 RDP 连接（此操作为异步阻塞，等待 mstsc 关闭）
        result = await startRdpConnection(
          connection.ipAddress,
          connection.port,
          connection.username,
          decryptedPassword
        )
      }

      return { success: true, message: result.message }
    } catch (error) {
      return {
        success: false,
        error: `连接失败: ${(error as Error).message}`
      }
    }
  })

  // ======================== 设置：开机自启动 ========================

  /**
   * 计算自启动/快捷方式使用的可执行文件路径、参数和工作目录
   * - dev 模式：process.execPath 是 electron.exe，必须把应用路径作为参数传入
   * - portable 包：process.execPath 是 %TEMP% 下随机解压目录里的 exe，
   *   必须用 PORTABLE_EXECUTABLE_FILE 指向原始便携 exe，否则重启后临时目录被清理导致无法自启动
   */
  function getLoginItemPath() {
    if (!app.isPackaged) {
      return {
        path: process.execPath,
        args: [app.getAppPath()],
        dir: app.getAppPath()
      }
    }
    const portablePath = process.env.PORTABLE_EXECUTABLE_FILE
    if (portablePath) {
      return {
        path: portablePath,
        args: [],
        dir: process.env.PORTABLE_EXECUTABLE_DIR || dirname(portablePath)
      }
    }
    return { path: process.execPath, args: [], dir: dirname(process.execPath) }
  }

  ipcMain.handle('settings:getAutoStart', () => {
    try {
      const { path, args } = getLoginItemPath()
      const settings = app.getLoginItemSettings({ path, args })
      return { enabled: settings.openAtLogin }
    } catch (error) {
      return { enabled: false }
    }
  })

  ipcMain.handle('settings:setAutoStart', (_event, enabled: boolean) => {
    try {
      const { path, args } = getLoginItemPath()
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path,
        args
      })
      return { success: true }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // ======================== 设置：创建桌面快捷方式 ========================
  
  // ======================== 设置：托盘配置 ========================

ipcMain.handle('settings:getTraySettings', () => {
  try {
    const settings = getSettings()
    // 不把加密后的默认密码/团队密码原文下发给渲染端
    const { defaultPasswordEncrypted, ...rest } = settings
    return {
      success: true,
      data: { ...rest, defaultPasswordEncrypted: '', hasDefaultPassword: defaultPasswordEncrypted.length > 0 }
    }
  } catch (error) {
    return { success: false, error: (error as Error).message }
  }
})

ipcMain.handle('settings:setTraySettings', async (_event, settings: any) => {
  try {
    const denied = adminDenied()
    if (denied) return denied
    // 默认密码与团队密码不通过本通道修改（各自有独立 IPC），避免渲染端旧值覆盖
    const { defaultPasswordEncrypted: _dp, hasDefaultPassword: _hdp, teamKeyEncrypted: _tk, ...rest } = settings || {}
    const result = await updateSettings(rest)
    
    // 如果快捷键被修改或启用状态变化，重新注册
    if (settings.shortcutKey !== undefined || settings.shortcutEnabled !== undefined) {
      const { reRegisterGlobalShortcut } = require('./index')
      if (result.shortcutEnabled && result.shortcutKey) {
        const ok = reRegisterGlobalShortcut(result.shortcutKey)
        return {
          success: true,
          data: result,
          shortcutRegistered: ok,
          shortcutError: ok
            ? ''
            : `快捷键 ${result.shortcutKey} 注册失败，可能与其他程序冲突，请更换其他快捷键`
        }
      } else {
        const { globalShortcut } = require('electron')
        globalShortcut.unregisterAll()
      }
    }
    
    return { success: true, data: result }
  } catch (error) {
    return { success: false, error: (error as Error).message }
  }
})

  // 全局默认连接密码（连接未设置密码时自动使用）
  ipcMain.handle('settings:setDefaultPassword', async (_event, password: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      await setDefaultPassword(String(password ?? ''))
      return { success: true, data: { hasDefaultPassword: hasDefaultPassword() } }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // 读取当前默认密码（设置界面回显，供管理员核对；仅管理员可读）
  ipcMain.handle('settings:getDefaultPassword', () => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      return { success: true, data: getDefaultPassword() }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // 分组管理：重命名 / 删除（成员连接同步更新）
  ipcMain.handle('group:rename', async (_event, oldName: string, newName: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      const changed = await renameGroup(String(oldName ?? ''), String(newName ?? ''))
      return { success: true, data: { changed } }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('group:delete', async (_event, name: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      const changed = await deleteGroup(String(name ?? ''))
      return { success: true, data: { changed } }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('group:create', async (_event, name: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      await createGroup(String(name ?? ''))
      return { success: true }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // 数据源信息（本机 / 共享文件夹）
  ipcMain.handle('settings:getDataSource', () => ({
    success: true,
    data: getDataSource()
  }))

  // 切换数据源（含共享目录校验、数据迁移、团队密码校验）
  ipcMain.handle('settings:setDataSource', async (_event, input: { mode: 'local' | 'shared'; sharedDir: string; localDir?: string; teamPassword: string }) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      const data = await setDataSource({
        mode: input?.mode === 'shared' ? 'shared' : 'local',
        sharedDir: String(input?.sharedDir ?? ''),
        localDir: String(input?.localDir ?? ''),
        teamPassword: String(input?.teamPassword ?? '')
      })
      return { success: true, data }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // 选择共享目录
  ipcMain.handle('settings:pickDirectory', async () => {
    try {
      const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
      const r = await dialog.showOpenDialog(win!, {
        properties: ['openDirectory', 'createDirectory']
      })
      if (r.canceled || !r.filePaths.length) return { success: false }
      return { success: true, data: { path: r.filePaths[0] } }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // 共享数据被其它设备修改时，广播给渲染进程刷新列表
  onConnectionsChanged(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('connection:changed')
    }
  })

ipcMain.handle('settings:detectXshell', async () => {
  try {
    const path = await findXshellPath()
    return { success: true, data: { path } }
  } catch (error) {
    return { success: false, error: (error as Error).message }
  }
})

ipcMain.handle('settings:pickXshell', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win!, {
      title: '选择 Xshell 可执行文件',
      filters: [{ name: 'Xshell', extensions: ['exe'] }],
      properties: ['openFile']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '用户取消' }
    }
    return { success: true, data: { path: result.filePaths[0] } }
  } catch (error) {
    return { success: false, error: `选择文件失败: ${(error as Error).message}` }
  }
})

ipcMain.handle('settings:detectOpenSsh', async () => {
  try {
    const path = await findOpenSshPath()
    return { success: true, data: { path } }
  } catch (error) {
    return { success: false, error: (error as Error).message }
  }
})

ipcMain.handle('settings:pickFile', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win!, {
      title: '选择终端工具可执行文件',
      filters: [
        { name: '可执行文件', extensions: ['exe', 'lnk', 'bat', 'cmd', 'com'] },
        { name: '所有文件', extensions: ['*'] }
      ],
      properties: ['openFile']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '用户取消' }
    }
    return { success: true, data: { path: result.filePaths[0] } }
  } catch (error) {
    return { success: false, error: `选择文件失败: ${(error as Error).message}` }
  }
})

ipcMain.handle('settings:createDesktopShortcut', async () => {
    try {
      const { exec } = require('child_process')
      const { promisify } = require('util')
      const { writeFile: fsWriteFile } = require('fs/promises')
      const { unlink: fsUnlink } = require('fs/promises')
      const { tmpdir } = require('os')
      const { randomUUID } = require('crypto')
      const execAsync = promisify(exec)
  
      const desktopPath = join(app.getPath('desktop'), 'Windows运维远程桌面管理工具.lnk')

      const { path: targetPath, args: targetArgs, dir: workingDir } = getLoginItemPath()

      // 图标源：打包后使用 exe 自身嵌入的图标，开发模式使用 resources/icon.ico
      const iconPath = app.isPackaged
        ? `${targetPath},0`
        : join(app.getAppPath(), 'resources', 'icon.ico')

      // 将 PowerShell 脚本写入临时文件，避免命令行引号嵌套问题
      const psFilePath = join(tmpdir(), `rdm_shortcut_${randomUUID()}.ps1`)
      const psScript = [
        '$WshShell = New-Object -ComObject WScript.Shell',
        `$Shortcut = $WshShell.CreateShortcut('${desktopPath}')`,
        `$Shortcut.TargetPath = '${targetPath}'`,
        targetArgs.length > 0 ? `$Shortcut.Arguments = '${targetArgs.join(' ')}'` : '',
        `$Shortcut.WorkingDirectory = '${workingDir}'`,
        // 使用 exe 本身作为图标源（exe 已嵌入正确图标，,0 表示第一个图标资源）
        `$Shortcut.IconLocation = '${iconPath}'`,
        "$Shortcut.Description = 'Windows运维远程桌面管理工具 v1.0.0'",
        '$Shortcut.Save()'
      ].join('\r\n')
  
      // 关键：PowerShell 默认以系统编码（中文 Windows 为 GBK）读取脚本文件
      // 必须写入 UTF-8 BOM 头，否则脚本中的中文路径会乱码
      const BOM = Buffer.from([0xEF, 0xBB, 0xBF])
      const content = Buffer.from(psScript, 'utf-8')
      await fsWriteFile(psFilePath, Buffer.concat([BOM, content]))
  
      try {
        // 使用 -File 执行脚本文件，避免引号转义问题
        await execAsync(`powershell -ExecutionPolicy Bypass -File "${psFilePath}"`)
      } finally {
        // 清理临时脚本
        try { await fsUnlink(psFilePath) } catch { /* ignore */ }
      }
  
      return { success: true, message: `桌面快捷方式已创建: ${desktopPath}` }
    } catch (error) {
      return { success: false, error: `创建桌面快捷方式失败: ${(error as Error).message}` }
    }
  })

  // ======================== 导入 / 导出连接列表（带密码） ========================

  /**
   * 导出连接列表为 JSON 文件（含密码，使用 portableEncrypt 加密）
   * 前端先弹窗输入 passphrase，然后传入此 handler
   */
  ipcMain.handle('connection:export', async (event, passphrase: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      if (!passphrase) {
        return { success: false, error: '请输入导出密码' }
      }

      const win = BrowserWindow.fromWebContents(event.sender)
      const rawConnections = getRawConnections()

      // 用 portableEncrypt 加密密码（可跨机器使用）
      const exportData = {
        version: '2.1',
        exportedAt: new Date().toISOString(),
        count: rawConnections.length,
        connections: rawConnections.map(c => {
          let encryptedPwd = ''
          if (c.encryptedPassword) {
            try {
              const plaintext = decryptPassword(c.encryptedPassword)
              encryptedPwd = portableEncrypt(plaintext, passphrase)
            } catch (e) {
              console.warn(`⚠️ 导出密码失败: ${c.clientName}, 跳过密码`)
            }
          }
          let encryptedCloudKey = ''
          if (c.encryptedCloudSecretKey) {
            try {
              const plaintext = decryptPassword(c.encryptedCloudSecretKey)
              encryptedCloudKey = plaintext ? portableEncrypt(plaintext, passphrase) : ''
            } catch (e) {
              console.warn(`⚠️ 导出云密钥失败: ${c.clientName}, 跳过云密钥`)
            }
          }
          return {
            clientName: c.clientName,
            group: c.group || '',
            serverType: c.serverType || 'windows',
            ipAddress: c.ipAddress,
            port: c.port,
            username: c.username,
            bastionHosts: c.bastionHosts || [],
            encryptedPassword: encryptedPwd,
            cloudInstanceId: c.cloudInstanceId || '',
            cloudRegion: c.cloudRegion || '',
            cloudSecretId: c.cloudSecretId || '',
            encryptedCloudSecretKey: encryptedCloudKey
          }
        })
      }

      const result = await dialog.showSaveDialog(win!, {
        title: '导出连接列表',
        defaultPath: `RDM连接列表_${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON 文件', extensions: ['json'] }]
      })

      if (result.canceled || !result.filePath) {
        return { success: false, error: '用户取消导出' }
      }

      const json = JSON.stringify(exportData, null, 2)
      await writeFile(result.filePath, json, 'utf-8')
      return { success: true, message: `已导出 ${rawConnections.length} 条连接（含加密密码）`, path: result.filePath }
    } catch (error) {
      return { success: false, error: `导出失败: ${(error as Error).message}` }
    }
  })

  /**
   * 从 JSON 文件导入连接列表（含密码，需提供导出时设置的 passphrase）
   * 流程：选择文件 → 输入 passphrase → 解密密码 → 用 safeStorage 重新加密
   */
  ipcMain.handle('connection:import', async (event, passphrase: string) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      if (!passphrase) {
        return { success: false, error: '请输入导入密码（导出时设置的密码）' }
      }

      const win = BrowserWindow.fromWebContents(event.sender)

      const result = await dialog.showOpenDialog(win!, {
        title: '导入连接列表',
        filters: [{ name: 'JSON 文件', extensions: ['json'] }],
        properties: ['openFile']
      })

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, error: '用户取消导入' }
      }

      const filePath = result.filePaths[0]
      const content = await readFile(filePath, 'utf-8')
      const data = JSON.parse(content)

      // 验证数据格式
      if (!data.connections || !Array.isArray(data.connections)) {
        return { success: false, error: '无效的连接列表文件：缺少 connections 数组' }
      }

      // 过滤有效连接
      const validItems = data.connections.filter((c: any) =>
        c.clientName && c.ipAddress && c.username
      )

      if (validItems.length === 0) {
        return { success: false, error: '文件中没有有效的连接数据' }
      }

      // 解密 portableEncrypt 密码并用 safeStorage 重新加密
      const decryptAndReencrypt = (portableEncrypted: string): string => {
        const plaintext = portableDecrypt(portableEncrypted, passphrase)
        return encryptPassword(plaintext)
      }

      const imported = await batchImportConnections(validItems, decryptAndReencrypt)
      return { success: true, data: imported, message: `成功导入 ${imported.length} 条连接（含密码）` }
    } catch (error) {
      const msg = (error as Error).message
      if (msg.includes('解密失败') || msg.includes('口令')) {
        return { success: false, error: '密码不正确，请确认导出时设置的密码' }
      }
      return { success: false, error: `导入失败: ${msg}` }
    }
  })

  // ======================== 登录与账号权限 ========================

  ipcMain.handle('auth:session', async () => {
    try {
      const s = await getAuthSession()
      return { success: true, ...s }
    } catch (error) {
      return { success: false, user: null, needsBootstrap: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('auth:login', async (_event, username: string, password: string) => {
    try {
      return await loginAccount(String(username ?? ''), String(password ?? ''))
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('auth:logout', () => {
    logoutAccount()
    return { success: true }
  })

  ipcMain.handle('auth:listAccounts', async () => {
    try {
      const r = await listAccountsPublic()
      if (!r.success) return r
      return { success: true, data: r.data, current: getCurrentUser() }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('auth:createAccount', async (_event, input: { username?: string; password?: string; role?: string }) => {
    try {
      return await createAccount(input || {})
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('auth:deleteAccount', async (_event, id: string) => {
    try {
      return await deleteAccount(String(id ?? ''))
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('auth:resetPassword', async (_event, id: string, newPassword: string) => {
    try {
      return await resetAccountPassword(String(id ?? ''), String(newPassword ?? ''))
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('auth:changePassword', async (_event, oldPassword: string, newPassword: string) => {
    try {
      return await changeOwnPassword(String(oldPassword ?? ''), String(newPassword ?? ''))
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // ======================== 查看密码（需 Windows 登录验证） ========================

  /**
   * 验证 Windows 登录密码
   */
  ipcMain.handle('auth:verifyWindowsPassword', async (_event, password: string) => {
    return verifyWindowsPassword(password)
  })

  /**
   * 获取指定连接的解密密码（需先通过 OS 验证）
   */
  ipcMain.handle('connection:getPassword', (_event, id: string) => {
    try {
      const connection = getConnectionById(id)
      if (!connection) {
        return { success: false, error: '未找到连接' }
      }
      if (!connection.encryptedPassword) {
        return { success: false, error: '该连接未设置密码' }
      }
      const plaintext = decryptPassword(connection.encryptedPassword)
      return { success: true, data: plaintext }
    } catch (error) {
      return { success: false, error: `解密失败: ${(error as Error).message}` }
    }
  })

  // ======================== 窗口控制（无边框标题栏）========================

  /**
   * 最小化窗口
   */
  ipcMain.handle('window:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.minimize()
  })

  /**
   * 最大化 / 还原窗口
   */
  ipcMain.handle('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win?.isMaximized()) {
      win.unmaximize()
    } else {
      win?.maximize()
    }
  })

  /**
   * 关闭窗口
   */
  ipcMain.handle('window:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.close()
  })

  /**
   * 查询窗口是否已最大化
   */
  ipcMain.handle('window:isMaximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isMaximized() ?? false
  })

  console.log('✅ IPC 处理器注册完成')

  // ======================== 剪贴板 ========================

  /**
   * 复制文本到系统剪贴板
   */
  ipcMain.handle('clipboard:write', (_event, text: string) => {
    try {
      clipboard.writeText(String(text ?? ''))
      return { success: true }
    } catch (error) {
      return { success: false, error: `复制失败: ${(error as Error).message}` }
    }
  })

  // ======================== 内置会话（多标签） ========================

  const mainWindowOf = (): BrowserWindow | null =>
    BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null

  /** CSS 像素矩形 → 物理像素（停靠窗口按物理像素定位） */
  const toDockRect = (win: BrowserWindow, rect: { x: number; y: number; width: number; height: number }) => {
    const k = screen.getDisplayMatching(win.getBounds()).scaleFactor
    return {
      x: Math.round((rect?.x ?? 0) * k),
      y: Math.round((rect?.y ?? 0) * k),
      width: Math.round((rect?.width ?? 0) * k),
      height: Math.round((rect?.height ?? 0) * k)
    }
  }

  setSessionEmitter((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('session:event', event)
    }
  })

  // 主窗口移动 / 缩放：停靠窗口是独立顶层窗口，必须跟着宿主走
  // 注意：本函数在 createWindow 之前执行，此时 getAllWindows() 为空，
  // 因此必须监听 browser-window-created，对每个新窗口动态挂载。
  const attachWindowSync = (w: Electron.BrowserWindow): void => {
    if (w.isDestroyed()) return

    // 直接向渲染层测量当前 active 会话区域的真实 CSS 尺寸，再据此更新 rect 并重排。
    // 不依赖 ResizeObserver 的异步上报时机——最大化时主进程事件早于渲染层重排，
    // 旧的 session.rect 会把远程窗口"定"在小尺寸，导致放大不跟随。
    const measureAndRelayout = (): void => {
      if (w.isDestroyed() || w.webContents.isDestroyed()) return
      void w.webContents.executeJavaScript(`(() => {
        var el = document.querySelector('.session-pane-active[data-session-id]');
        if (!el) return null;
        var r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return null;
        return { id: el.getAttribute('data-session-id'), x: r.left, y: r.top, width: r.width, height: r.height };
      })()`).then((info: { id: string; x: number; y: number; width: number; height: number } | null) => {
        if (!info || w.isDestroyed()) return
        updateSessionRect(info.id, toDockRect(w, info))
        relayoutVisibleSessions()
      }).catch(() => { /* 渲染层尚未就绪，忽略 */ })
    }

    // 尺寸类事件：先立即用旧矩形重排避免闪烁，再延时多次测量真实尺寸彻底对齐。
    // 最大化/还原时渲染层 DOM 重排有延迟，用多次测量覆盖不同布局阶段。
    let relayoutTimer: NodeJS.Timeout | null = null
    const relayoutSoon = (): void => {
      relayoutVisibleSessions()
      const delays = [60, 200, 450]
      delays.forEach((ms) => {
        setTimeout(() => {
          if (!w.isDestroyed()) measureAndRelayout()
        }, ms)
      })
      if (relayoutTimer) clearTimeout(relayoutTimer)
      relayoutTimer = setTimeout(() => {
        relayoutTimer = null
        if (!w.isDestroyed()) relayoutVisibleSessions()
      }, 600)
    }
    const relayout = (): void => relayoutVisibleSessions()
    w.on('move', relayout)
    w.on('resize', relayoutSoon)
    w.on('maximize', relayoutSoon)
    w.on('unmaximize', relayoutSoon)
    w.on('enter-full-screen', relayoutSoon)
    w.on('leave-full-screen', relayoutSoon)
    w.on('restore', () => {
      setSessionsVisible(true)
      relayoutSoon()
    })
    w.on('minimize', () => setSessionsVisible(false))
    w.on('show', () => setSessionsVisible(true))
    // 已有会话存在时（如重启渲染进程后恢复），挂载完立刻对齐一次
    relayout()
  }
  BrowserWindow.getAllWindows().forEach(attachWindowSync)
  app.on('browser-window-created', (_e, w) => attachWindowSync(w))

  /**
   * 启动内置会话（新标签页）
   * RDP：mstsc 停靠到指定矩形；失败自动回退外置打开
   * SSH：ssh2 真实终端，数据经 session:event 推送
   */
  ipcMain.handle('session:startEmbedded', async (_event, id: string, rect: { x: number; y: number; width: number; height: number }) => {
    try {
      const needLogin = loginDenied()
      if (needLogin) return needLogin
      if (!id) return { success: false, error: '连接 ID 不能为空' }

      const connection = await findConnectionByIdReloading(id)
      if (!connection) return { success: false, error: '未找到指定的连接（ID: ' + id + '）' }

      let password: string
      if (connection.encryptedPassword) {
        try {
          password = decryptPassword(connection.encryptedPassword)
        } catch (error) {
          return { success: false, error: `密码解密失败: ${(error as Error).message}。请尝试重新保存连接密码。` }
        }
      } else {
        password = getDefaultPassword()
        if (!password) return { success: false, error: '该连接未设置密码，且未在设置中配置默认密码，无法自动登录' }
        console.log('[session] 连接未设密码，已使用全局默认密码:', connection.clientName)
      }
      if (!password) return { success: false, error: '密码为空，无法连接' }

      const win = mainWindowOf()
      if (!win) return { success: false, error: '主窗口不可用' }

      const { ipAddress: ip, port, username, clientName } = connection
      const title = clientName || ip
      const dockRect = toDockRect(win, rect)

      if (connection.serverType === 'linux') {
        const sessionId = await startSshSession({ ip, port, username, password, title })
        return { success: true, sessionId, sessionType: 'ssh' }
      }

      const ownerHwnd = getWindowHwnd(win)
      if (!ownerHwnd) return { success: false, error: '获取窗口句柄失败' }

      try {
        const sessionId = await startRdpSession({
          ip,
          port,
          username,
          password,
          title,
          ownerHwnd,
          rect: dockRect,
          scaleFactor: screen.getDisplayMatching(win.getBounds()).scaleFactor
        })
        return { success: true, sessionId, sessionType: 'rdp' }
      } catch (embedErr) {
        const errMsg = (embedErr as Error).message
        if (errMsg === 'SESSION_CANCELLED') {
          return { success: false, cancelled: true, error: '已取消连接' }
        }
        console.warn('[session] RDP 内置打开失败，回退外置:', errMsg)
        await startRdpConnection(ip, port, username, password)
        return {
          success: false,
          fallbackExternal: true,
          error: '内置打开失败，已改用外置远程桌面窗口: ' + errMsg
        }
      }
    } catch (error) {
      return { success: false, error: `内置会话启动失败: ${(error as Error).message}` }
    }
  })

  // 当前所有会话（渲染进程刷新后恢复标签用）
  ipcMain.handle('session:list', () => ({
    success: true,
    data: listSessions()
  }))

  // 切换标签：显示并定位该会话窗口，隐藏其它会话
  ipcMain.handle('session:activate', (_event, id: string, rect: { x: number; y: number; width: number; height: number }) => {
    try {
      const win = mainWindowOf()
      if (!win) return { success: false, error: '主窗口不可用' }
      activateSession(id, toDockRect(win, rect))
      return { success: true }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // 切回列表页：隐藏会话窗口
  ipcMain.handle('session:deactivate', (_event, id: string) => {
    deactivateSession(id)
    return { success: true }
  })

  // 会话区域变化（窗口缩放 / 布局变化）
  ipcMain.handle('session:rect', (_event, id: string, rect: { x: number; y: number; width: number; height: number }) => {
    const win = mainWindowOf()
    if (!win) return { success: false }
    updateSessionRect(id, toDockRect(win, rect))
    return { success: true }
  })

  // 宿主窗口尺寸/最大化变化后，广播要求渲染层重新测量并上报会话矩形。
  // 这是窗口跟随修复的关键：主进程 maximize 事件早于渲染层 DOM 重排，
  // 主动让渲染层在新布局稳定后重新 setRect，避免远程窗口停在旧尺寸。
  const notifyRects = (): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('session:request-rect')
    }
  }
  app.on('browser-window-created', (_e2: unknown, w2: Electron.BrowserWindow) => {
    if (!w2 || w2.isDestroyed()) return
    let t: NodeJS.Timeout | null = null
    const schedule = (): void => {
      if (t) clearTimeout(t)
      t = setTimeout(() => { t = null; notifyRects() }, 120)
    }
    w2.on('resize', schedule)
    w2.on('maximize', schedule)
    w2.on('unmaximize', schedule)
    w2.on('enter-full-screen', schedule)
    w2.on('leave-full-screen', schedule)
  })

  // 关闭指定会话
  ipcMain.handle('session:close', (_event, id: string) => {
    try {
      closeSessionById(id)
      return { success: true }
    } catch (error) {
      return { success: false, error: `断开失败: ${(error as Error).message}` }
    }
  })

  // SSH 终端键盘输入
  ipcMain.handle('session:input', (_event, id: string, data: string) => {
    writeSessionInput(id, String(data ?? ''))
    return { success: true }
  })

  // SSH 终端尺寸变化
  ipcMain.handle('session:resize', (_event, id: string, size: { rows: number; cols: number; width: number; height: number }) => {
    resizeSessionTerminal(
      id,
      Math.max(2, Math.floor(size?.rows ?? 24)),
      Math.max(2, Math.floor(size?.cols ?? 80)),
      Math.max(0, Math.floor(size?.width ?? 0)),
      Math.max(0, Math.floor(size?.height ?? 0))
    )
    return { success: true }
  })

  // 当前软件版本（取自打包的 package.json）
  ipcMain.handle('update:version', async () => app.getVersion())

  // 检查更新
  ipcMain.handle('update:check', async () => {
    try {
      const info = await checkUpdate()
      return { success: true, data: info }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  // 下载更新安装包（下载过程中通过 update:download-progress 推送进度）
  ipcMain.handle('update:download', async (event, url: string) => {
    try {
      const sender = event.sender
      const result = await downloadUpdate(url, (p) => {
        try {
          if (!sender.isDestroyed()) sender.send('update:download-progress', p)
        } catch { /* ignore */ }
      })
      return { success: true, data: result }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  // ======================== 腾讯云轻量应用服务器 ========================

  /**
   * 按各连接自己的 SecretId / SecretKey 批量拉取到期时间。
   * 未配置云凭证的连接直接跳过；单个连接失败记录在 failed 里，不影响其它连接。
   */
  ipcMain.handle('cloud:getExpirations', async () => {
    try {
      const denied = loginDenied()
      if (denied) return denied
      const targets: CloudQueryTarget[] = []
      const failed: CloudExpirationFailure[] = []
      for (const c of getRawConnections()) {
        const spec = parseInstanceSpec(c.cloudInstanceId || '', c.cloudRegion || DEFAULT_CLOUD_REGION)
        if (!spec) continue
        const secretId = String(c.cloudSecretId || '').trim()
        if (!secretId || !c.encryptedCloudSecretKey) continue
        let secretKey = ''
        try {
          secretKey = decryptPassword(c.encryptedCloudSecretKey).trim()
        } catch (e) {
          failed.push({
            connectionId: c.id,
            instanceId: spec.instanceId,
            error: `SecretKey 解密失败：${(e as Error).message}`
          })
          continue
        }
        if (!secretKey) {
          failed.push({ connectionId: c.id, instanceId: spec.instanceId, error: 'SecretKey 为空，请编辑连接重新填写' })
          continue
        }
        targets.push({
          connectionId: c.id,
          instanceId: spec.instanceId,
          region: spec.region,
          secretId,
          secretKey
        })
      }
      const data = await describeExpirations(targets)
      data.failed.push(...failed)
      return { success: true, data }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  /** 重启实例：实例 ID 与密钥都来自该连接自己的字段 */
  ipcMain.handle('cloud:reboot', async (_event, input: { connectionId?: string }) => {
    try {
      const denied = adminDenied()
      if (denied) return denied
      const conn = getRawConnections().find((c) => c.id === String(input?.connectionId || ''))
      if (!conn) return { success: false, error: '未找到对应的连接，请刷新后重试' }
      const spec = parseInstanceSpec(conn.cloudInstanceId || '', conn.cloudRegion || DEFAULT_CLOUD_REGION)
      if (!spec) {
        return { success: false, error: '请先在「编辑连接」里填写正确的轻量应用服务器实例 ID（lhins-xxxxxxxx）' }
      }
      const secretId = String(conn.cloudSecretId || '').trim()
      if (!secretId || !conn.encryptedCloudSecretKey) {
        return { success: false, error: '该连接尚未填写腾讯云 SecretId / SecretKey，请先在「编辑连接」里补充' }
      }
      let secretKey = ''
      try {
        secretKey = decryptPassword(conn.encryptedCloudSecretKey).trim()
      } catch (e) {
        return { success: false, error: `SecretKey 解密失败，请编辑连接重新填写：${(e as Error).message}` }
      }
      if (!secretKey) return { success: false, error: 'SecretKey 为空，请编辑连接重新填写' }
      const r = await rebootInstance(spec.instanceId, spec.region, secretId, secretKey)
      return {
        success: true,
        data: { requestId: r.requestId, instanceId: spec.instanceId, region: spec.region }
      }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

}
