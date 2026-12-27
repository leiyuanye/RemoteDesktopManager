/**
 * 渲染进程共享类型定义
 */

/** 预置堡垒机 / VPN 选项 */
export interface BastionHostOption {
  key: string
  label: string
  color: string
}

export const BASTION_HOST_OPTIONS: BastionHostOption[] = [
  { key: 'v5vpn',       label: 'V5VPN',            color: '#16a34a' },
  { key: 'inode',       label: 'iNode智能客户端',    color: '#2563eb' },
  { key: 'easyconnect', label: 'EasyConnect',       color: '#0d9488' },
  { key: 'opsclient',   label: '运维客户端',         color: '#0891b2' },
  { key: 'secoclient',  label: 'SecoClient',        color: '#dc2626' },
  { key: 'rgsslvpn',    label: 'RgSSL VPN',         color: '#1e3a5f' },
  { key: 'tgfw',        label: 'tgfw',              color: '#b91c1c' },
  { key: 'atrust',      label: 'aTrust',            color: '#059669' },
  { key: 'sslvpn',      label: 'SSLVPN Client',     color: '#1d4ed8' },
  { key: 'hillstone',   label: 'Hillstone',         color: '#1e40af' },
]

/** 服务器系统类型 */
export type ServerType = 'windows' | 'linux'

/** 前端展示用的连接数据 */
export interface ConnectionDisplay {
  id: string
  clientName: string
  /** 所属分组，空字符串表示未分组 */
  group: string
  serverType: ServerType
  ipAddress: string
  port: number
  username: string
  hasPassword: boolean
  bastionHosts: string[]
  /** 腾讯云轻量应用服务器实例 ID（选填）：可重启、显示到期时间 */
  cloudInstanceId?: string
  /** 实例所在地域（选填），未填时取实例 ID 前缀或默认广州 */
  cloudRegion?: string
  /** 该连接的腾讯云 SecretId（随连接数据同步） */
  cloudSecretId?: string
  /** 是否已保存 SecretKey（不返回明文） */
  hasCloudSecretKey?: boolean
  createdAt: string
  updatedAt: string
}

/** 新建连接输入 */
export interface CreateConnectionInput {
  clientName: string
  group?: string
  serverType?: ServerType
  ipAddress: string
  port: number
  username: string
  password: string
  bastionHosts: string[]
  /** 腾讯云实例 ID（选填），可带地域前缀：ap-shanghai/lhins-xxxxxxxx */
  cloudInstanceId?: string
  cloudRegion?: string
  cloudSecretId?: string
  /** 腾讯云 SecretKey 明文（仅保存时传入） */
  cloudSecretKey?: string
}

/** 更新连接输入 */
export interface UpdateConnectionInput {
  id: string
  clientName?: string
  group?: string
  serverType?: ServerType
  ipAddress?: string
  port?: number
  username?: string
  password?: string
  bastionHosts?: string[]
  cloudInstanceId?: string
  cloudRegion?: string
  cloudSecretId?: string
  /** 留空表示不修改已保存的 SecretKey；清空实例 ID / SecretId 时自动清除 */
  cloudSecretKey?: string
}

/** SSH 连接工具类型 */
export type SshClientType = 'xshell' | 'openssh' | 'custom'

/** 连接打开方式：external = 外置程序打开，embedded = 软件内置全屏打开 */
export type OpenMode = 'external' | 'embedded'

/** 数据存储方式：local 本机 / shared 共享文件夹（多人同步） */
export type DataMode = 'local' | 'shared'

/** 数据源对外信息 */
export interface DataSourceInfo {
  dataMode: DataMode
  sharedDir: string
  /** 本机模式数据文件所在目录（空 = 默认数据目录） */
  localDir: string
  hasTeamKey: boolean
  connectionsPath: string
  /** 默认数据文件位置（用于提示 / 恢复默认） */
  defaultConnectionsPath: string
  connectionCount: number
  /** 读取数据源后的提示（例如部分连接的密码无法解密） */
  warning?: string
}

/** 托盘设置 */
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
  /** 本机模式数据文件目录（空 = 默认数据目录） */
  localDir: string
  /** 是否已设置全局默认连接密码（密码本体不下发渲染端） */
  hasDefaultPassword?: boolean
  /** 自定义空分组（分组管理中手动创建，无连接也保留） */
  customGroups?: string[]
}

/** 内置会话事件（主进程 → 渲染进程） */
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

/** 当前登录用户 */
export interface AuthUser {
  username: string
  role: AccountRole
}

/** 账号列表项（管理用） */
export interface AccountPublic {
  id: string
  username: string
  role: AccountRole
  createdAt: string
  updatedAt: string
}

/** 更新安装包下载进度 */
export interface DownloadProgress {
  received: number
  total: number
  percent: number
}

// ======================== 腾讯云轻量应用服务器 ========================

/** 单个实例的到期信息 */
export interface CloudExpiration {
  instanceId: string
  name: string
  state: string
  stateLabel: string
  expiredTime: string
  region: string
}

/** 某个连接到期时间拉取失败的原因 */
export interface CloudExpirationFailure {
  connectionId: string
  instanceId: string
  error: string
}

/** 批量到期时间查询结果；items 以连接 id 为 key */
export interface CloudExpirationResult {
  items: Record<string, CloudExpiration>
  failed: CloudExpirationFailure[]
}

/** 重启结果 */
export interface CloudRebootResult {
  requestId: string
  instanceId: string
  region: string
}
