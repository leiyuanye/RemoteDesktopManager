/**
 * 腾讯云「轻量应用服务器 Lighthouse」接入（主进程）
 *
 * 设计要点（本软件只管理轻量应用服务器）：
 * - 凭证：随连接数据保存（SecretId 明文、SecretKey 由 store 按共享/本机模式加密），
 *   每个连接各自一套，不再有全局独立的 cloud.json 密钥配置。
 * - 签名：Node 内置 https + crypto 实现 TC3-HMAC-SHA256（SignedHeaders = content-type;host;x-tc-action）。
 * - 业务 API：DescribeInstances（含 ExpiredTime 到期时间）、RebootInstances（仅 InstanceIds，无 StopType）。
 * - 实例 ID 统一为 lhins-xxxxxxxx，可带地域前缀 ap-shanghai/lhins-xxxxxxxx。
 */

import { createHash, createHmac } from 'crypto'
import { request as httpsRequest, type RequestOptions } from 'https'

const HOST = 'lighthouse.tencentcloudapi.com'
const SERVICE = 'lighthouse'
const VERSION = '2020-03-24'
const ALGORITHM = 'TC3-HMAC-SHA256'
const SIGNED_HEADERS = 'content-type;host;x-tc-action'
const REQUEST_TIMEOUT_MS = 15000
/** DescribeInstances 的 InstanceIds / Limit 单次上限（官方文档：100） */
const API_BATCH_SIZE = 100
/** 多个账号并发请求时的并发上限，避免几百个账号一次打满连接 */
const API_CONCURRENCY = 8
/** 未带地域前缀且连接未填地域时使用的默认地域 */
export const DEFAULT_CLOUD_REGION = 'ap-guangzhou'

/** 单个实例的到期信息（下发给渲染层，按连接 id 索引） */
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

/** 到期时间批量查询结果 */
export interface CloudExpirationResult {
  /** key = 连接 id */
  items: Record<string, CloudExpiration>
  failed: CloudExpirationFailure[]
}

/** 一条待查询到期时间的连接（凭证已由调用方解密） */
export interface CloudQueryTarget {
  connectionId: string
  /** 已解析出的纯实例 ID（lhins-xxxxxxxx） */
  instanceId: string
  /** 已解析出的地域 */
  region: string
  secretId: string
  secretKey: string
}

interface ApiCredentials {
  secretId: string
  secretKey: string
}

// ======================== 实例 ID 解析 ========================

export interface InstanceSpec {
  instanceId: string
  region: string
}

/**
 * 编辑页填写的实例 ID：`lhins-xxxxxxxx`，可带地域前缀 `ap-shanghai/lhins-xxxxxxxx`。
 * 未带前缀时使用连接上填写的默认地域；本软件只支持轻量应用服务器。
 */
export function parseInstanceSpec(spec: string, defaultRegion?: string): InstanceSpec | null {
  const s = String(spec || '').trim()
  if (!s) return null
  const slash = s.lastIndexOf('/')
  const id = slash >= 0 ? s.slice(slash + 1) : s
  const region = (slash >= 0 ? s.slice(0, slash) : String(defaultRegion || '').trim()) || DEFAULT_CLOUD_REGION
  if (!/^lhins-[a-z0-9]+$/i.test(id) || !/^[a-z][a-z0-9-]*$/i.test(region)) return null
  return { instanceId: id, region }
}

// ======================== TC3-HMAC-SHA256 签名 ========================

const sha256hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const hmac = (key: Buffer | string, msg: string): Buffer => createHmac('sha256', key).update(msg, 'utf8').digest()

interface ApiError { Code: string; Message: string }
interface ApiResponseBody { RequestId?: string; Error?: ApiError; [key: string]: unknown }

/** 常见错误码翻译成中文人话 */
function friendlyError(code: string, message: string): string {
  const idFormat = '实例 ID 格式不正确，轻量应用服务器应形如 lhins-xxxxxxxx'
  const noPermission = '当前密钥无权限执行该操作，请到腾讯云 CAM 给该密钥授权 lighthouse:DescribeInstances / lighthouse:RebootInstances'
  const map: Record<string, string> = {
    'AuthFailure.SignatureExpire': '签名已过期：请确认本机系统时间准确（与北京时间相差不能超过 5 分钟）',
    'AuthFailure.SignatureFailure': '签名校验失败：请检查 SecretId / SecretKey 是否正确',
    'AuthFailure.InvalidSecretId': 'SecretId 不存在或已禁用，请到腾讯云控制台核对',
    'AuthFailure.SecretIdNotFound': 'SecretId 不存在，请到腾讯云控制台核对',
    'AuthFailure.InvalidAuthorization': '鉴权信息格式错误，请检查 SecretId / SecretKey',
    'UnauthorizedOperation': noPermission,
    'AuthFailure.UnauthorizedOperation': noPermission,
    'UnauthorizedOperation.NoPermission': noPermission,
    'UnauthorizedOperation.TokenInvalid': noPermission,
    'ResourceNotFound.InstanceIdNotFound': '实例不存在或不在所选地域，请编辑连接核对实例 ID 与地域',
    'InvalidParameterValue.InstanceIdMalformed': idFormat,
    'InvalidParameterValue.Duplicated': '实例 ID 有重复，请检查',
    'InvalidParameterValue.LimitExceeded': '一次查询的实例数量超限，请稍后重试',
    'UnsupportedOperation.InstanceStateRebooting': '实例正在重启中，请稍后再试',
    'UnsupportedOperation.InstanceStateStopped': '实例已关机，请先到控制台开机',
    'UnsupportedOperation.InstanceStateStarting': '实例正在开机中，请稍后再试',
    'UnsupportedOperation.LatestOperationUnfinished': '实例上一次操作尚未完成，请稍后再试',
    'OperationDenied.InstanceCreating': '实例正在创建中，暂不能重启',
    'OperationDenied.InstanceOperationInProgress': '实例正在执行其他操作，请稍后再试',
    'FailedOperation.InstanceOperationFailed': '实例操作失败，请到腾讯云控制台查看实例状态',
    'MutexOperation.TaskRunning': '相同的任务正在运行，请稍后再试',
    'InvalidParameterValue': '参数取值错误，请检查地域与实例 ID',
    'MissingParameter': '缺少必要参数，请检查连接里填写的云凭证',
    'RequestLimitExceeded': '请求过于频繁，请稍后再试',
    'InternalError': '腾讯云服务内部错误，请稍后重试',
    'InternalServerError': '腾讯云服务内部错误，请稍后重试'
  }
  if (map[code]) return map[code]
  if (code.startsWith('AuthFailure')) return `密钥鉴权失败（${code}）：${message || '请检查 SecretId / SecretKey'}`
  return `${code}${message ? '：' + message : ''}`
}

function postApi(body: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const options: RequestOptions = { host: HOST, path: '/', method: 'POST', headers, timeout: REQUEST_TIMEOUT_MS }
    const req = httpsRequest(options, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    })
    req.on('timeout', () => req.destroy(new Error('连接腾讯云超时，请检查网络或代理设置')))
    req.on('error', (e) => reject(new Error(`无法连接腾讯云：${e.message}`)))
    req.write(body, 'utf8')
    req.end()
  })
}

export interface Tc3Auth {
  authorization: string
  headers: Record<string, string>
  canonicalRequest: string
  stringToSign: string
  signature: string
  credentialScope: string
}

/** 构造 TC3 签名与请求头（独立导出，便于与官方示例逐字对照 / 单测） */
export function buildTc3Authorization(
  action: string,
  body: string,
  timestamp: string,
  region: string,
  secretId: string,
  secretKey: string
): Tc3Auth {
  const date = new Date(Number(timestamp) * 1000).toISOString().slice(0, 10)
  const canonicalHeaders =
    `content-type:application/json; charset=utf-8\n` +
    `host:${HOST}\n` +
    `x-tc-action:${action.toLowerCase()}\n`
  const canonicalRequest =
    `POST\n/\n\n${canonicalHeaders}\n${SIGNED_HEADERS}\n${sha256hex(body)}`
  const credentialScope = `${date}/${SERVICE}/tc3_request`
  const stringToSign =
    `${ALGORITHM}\n${timestamp}\n${credentialScope}\n${sha256hex(canonicalRequest)}`
  const secretDate = hmac('TC3' + secretKey, date)
  const secretService = hmac(secretDate, SERVICE)
  const secretSigning = hmac(secretService, 'tc3_request')
  const signature = hmac(secretSigning, stringToSign).toString('hex')
  const authorization =
    `${ALGORITHM} Credential=${secretId}/${credentialScope}, ` +
    `SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`
  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Type': 'application/json; charset=utf-8',
    Host: HOST,
    'X-TC-Action': action,
    'X-TC-Version': VERSION,
    'X-TC-Region': region,
    'X-TC-Timestamp': timestamp
  }
  return { authorization, headers, canonicalRequest, stringToSign, signature, credentialScope }
}

/** 调用云 API，返回 Response 内容；业务错误直接抛中文提示 */
async function callApi(
  action: string,
  payload: Record<string, unknown>,
  region: string,
  credentials: ApiCredentials
): Promise<ApiResponseBody> {
  const body = JSON.stringify(payload)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const auth = buildTc3Authorization(
    action, body, timestamp, region, credentials.secretId, credentials.secretKey
  )
  const text = await postApi(body, auth.headers)
  let parsed: { Response?: ApiResponseBody }
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`腾讯云返回了无法解析的内容（HTTP 响应异常）：${text.slice(0, 160)}`)
  }
  const resp = parsed.Response
  if (!resp) throw new Error('腾讯云响应缺少 Response 字段')
  if (resp.Error) throw new Error(friendlyError(resp.Error.Code, resp.Error.Message))
  return resp
}

// ======================== 业务接口 ========================

const STATE_LABELS: Record<string, string> = {
  PENDING: '创建中',
  LAUNCH_FAILED: '创建失败',
  RUNNING: '运行中',
  STOPPED: '已关机',
  STARTING: '开机中',
  STOPPING: '关机中',
  REBOOTING: '重启中',
  SHUTDOWN: '待销毁',
  TERMINATING: '销毁中',
  DELETING: '删除中',
  FREEZING: '冻结中'
}

interface InstanceInfo {
  id: string
  name: string
  state: string
  stateLabel: string
  expiredTime: string
}

/** Lighthouse 的 DescribeInstances 返回 ExpiredTime */
function toInfo(raw: Record<string, unknown>): InstanceInfo {
  const state = String(raw.InstanceState ?? '')
  return {
    id: String(raw.InstanceId ?? ''),
    name: String(raw.InstanceName ?? ''),
    state,
    stateLabel: STATE_LABELS[state] || state || '未知',
    expiredTime: String(raw.ExpiredTime ?? '')
  }
}

async function queryInstances(
  payload: Record<string, unknown>,
  region: string,
  credentials: ApiCredentials
): Promise<InstanceInfo[]> {
  const resp = await callApi('DescribeInstances', payload, region, credentials)
  const set = Array.isArray(resp.InstanceSet) ? resp.InstanceSet as Record<string, unknown>[] : []
  return set.map(toInfo)
}

/** 简单并发池：限制同时进行的异步任务数量 */
async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const size = Math.max(1, Math.min(limit, items.length))
  const runners = Array.from({ length: size }, async () => {
    while (true) {
      const idx = cursor++
      if (idx >= items.length) return
      await worker(items[idx])
    }
  })
  await Promise.all(runners)
}

interface ExpirationBatch {
  region: string
  credentials: ApiCredentials
  targets: Array<{ connectionId: string; instanceId: string }>
}

/**
 * 批量拉取各连接的轻量应用服务器到期时间（DescribeInstances 的 ExpiredTime）。
 * - 每个连接使用自己的 SecretId/SecretKey；相同凭证 + 相同地域的连接合并请求，每次最多 100 个实例 ID
 * - 多个账号按并发池请求（上限 8），单个连接失败只记录原因、不影响其它连接
 * - 返回值 items 以连接 id 为 key
 */
export async function describeExpirations(targets: CloudQueryTarget[]): Promise<CloudExpirationResult> {
  const result: CloudExpirationResult = { items: {}, failed: [] }

  // 按 地域 → SecretId → SecretKey 分组（避免拼接密钥字符串落日志）
  const grouped = new Map<string, Map<string, Map<string, CloudQueryTarget[]>>>()
  for (const t of targets ?? []) {
    const region = String(t.region || '').trim()
    const secretId = String(t.secretId || '').trim()
    const secretKey = String(t.secretKey || '').trim()
    const instanceId = String(t.instanceId || '').trim()
    if (!region || !secretId || !secretKey || !instanceId) continue
    if (!grouped.has(region)) grouped.set(region, new Map())
    const bySecretId = grouped.get(region)!
    if (!bySecretId.has(secretId)) bySecretId.set(secretId, new Map())
    const byKey = bySecretId.get(secretId)!
    const list = byKey.get(secretKey) ?? []
    list.push({ ...t, region, secretId, secretKey, instanceId })
    byKey.set(secretKey, list)
  }

  // 拆成每次不超过 100 个实例 ID 的请求批次
  const batches: ExpirationBatch[] = []
  for (const [region, bySecretId] of grouped) {
    for (const [secretId, byKey] of bySecretId) {
      for (const [secretKey, list] of byKey) {
        for (let i = 0; i < list.length; i += API_BATCH_SIZE) {
          batches.push({
            region,
            credentials: { secretId, secretKey },
            targets: list.slice(i, i + API_BATCH_SIZE).map((t) => ({
              connectionId: t.connectionId,
              instanceId: t.instanceId
            }))
          })
        }
      }
    }
  }

  await runPool(batches, API_CONCURRENCY, async (batch) => {
    try {
      const list = await queryInstances(
        { InstanceIds: batch.targets.map((t) => t.instanceId) },
        batch.region,
        batch.credentials
      )
      const byId = new Map(list.map((it) => [it.id, it]))
      for (const t of batch.targets) {
        const info = byId.get(t.instanceId)
        if (!info) {
          result.failed.push({
            connectionId: t.connectionId,
            instanceId: t.instanceId,
            error: `在 ${batch.region} 地域未找到该实例，请核对实例 ID 与地域`
          })
          continue
        }
        result.items[t.connectionId] = {
          instanceId: info.id,
          name: info.name,
          state: info.state,
          stateLabel: info.stateLabel,
          expiredTime: info.expiredTime,
          region: batch.region
        }
      }
    } catch (e) {
      const message = (e as Error).message
      console.warn(`[cloud] 拉取 ${batch.region} 到期时间失败:`, message)
      for (const t of batch.targets) {
        result.failed.push({ connectionId: t.connectionId, instanceId: t.instanceId, error: message })
      }
    }
  })

  return result
}

/** 重启单个实例；返回腾讯云 RequestId。Lighthouse 的 RebootInstances 不支持 StopType */
export async function rebootInstance(
  instanceId: string,
  region: string,
  secretId: string,
  secretKey: string
): Promise<{ requestId: string }> {
  const id = String(instanceId || '').trim()
  if (!id) throw new Error('没有可重启的实例')
  if (!secretId || !secretKey) throw new Error('该连接未填写完整的腾讯云 SecretId / SecretKey')
  const resp = await callApi('RebootInstances', { InstanceIds: [id] }, region, { secretId, secretKey })
  return { requestId: String(resp.RequestId ?? '') }
}
