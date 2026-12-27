/**
 * 构建期内置默认配置（公开仓库安全默认值）
 *
 * 部署方可在仓库根目录放置 rdm.config.json（已加入 .gitignore），
 * electron.vite.config.ts 会在 dev / build 时把其中的字段注入 __RDM_BUILD_CONFIG__。
 * 不放置该文件时，使用下面的公开默认值，源码可直接构建运行。
 */
export interface RdmBuiltinConfig {
  /** 默认共享数据文件地址（可带 token 参数）；为空则新装默认使用本机模式 */
  sharedDataUrl: string
  /** 新建连接留空时使用的全局默认密码；为空则不预设 */
  defaultConnectionPassword: string
  /** 共享数据 team: 密文的内置对称密钥（请按部署团队自行修改，且团队成员保持一致） */
  teamKey: string
  /** 版本更新检查与安装包下载服务根地址（静态目录，需含 version.json） */
  updateBaseUrl: string
  /** 更新服务访问令牌（仅附加到与 updateBaseUrl 同源的请求上） */
  updateToken: string
}

declare const __RDM_BUILD_CONFIG__: Partial<RdmBuiltinConfig> | undefined

const PUBLIC_DEFAULTS: RdmBuiltinConfig = {
  sharedDataUrl: '',
  defaultConnectionPassword: '',
  // 开源构建的占位口令，并非机密；生产团队务必通过 rdm.config.json 换成自己的密钥
  teamKey: 'rdm-open-source-default-team-key',
  updateBaseUrl: '',
  updateToken: ''
}

let cached: RdmBuiltinConfig | null = null

export function getBuiltinConfig(): RdmBuiltinConfig {
  if (cached) return cached
  const injected = typeof __RDM_BUILD_CONFIG__ !== 'undefined' && __RDM_BUILD_CONFIG__ ? __RDM_BUILD_CONFIG__ : {}
  cached = {
    sharedDataUrl: injected.sharedDataUrl ?? PUBLIC_DEFAULTS.sharedDataUrl,
    defaultConnectionPassword: injected.defaultConnectionPassword ?? PUBLIC_DEFAULTS.defaultConnectionPassword,
    teamKey: injected.teamKey || PUBLIC_DEFAULTS.teamKey,
    updateBaseUrl: injected.updateBaseUrl ?? PUBLIC_DEFAULTS.updateBaseUrl,
    updateToken: injected.updateToken ?? PUBLIC_DEFAULTS.updateToken
  }
  return cached
}
