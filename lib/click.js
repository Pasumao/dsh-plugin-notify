/**
 * 点击通知跳转对应 DSH 会话：协议 URI、注册表命令、点击信箱与路由处理器。
 *
 * 纯逻辑模块（零依赖、不触发子进程，便于离线测试）。真正的系统注册由
 * host 插件在 apply 时执行，PowerShell 点击处理脚本见 scripts/toast-click.ps1。
 */
import { readFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 自定义协议名；toast 的 protocol 激活会调用它，再由处理脚本拉起 dsh://open。 */
export const CLICK_SCHEME = 'dshnotify'
/** Host 提供给已打开 DSH 页面的读取信箱路由。 */
export const CLICK_ROUTE_PATH = '/api/notify.click'
/** 点击信箱有效期：超过后视为过期并丢弃。 */
export const CLICK_TTL_MS = 10 * 60 * 1000
/** 会话 id 白名单：只接受常见的 SessionId 字符，避免路径/注入问题。 */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/
/** 没有可用会话 id 时退回的 DSH 聚焦协议。 */
export const OPEN_FOCUS_URI = 'dsh://open'
/** Windows 注册表协议项（仅当前用户）。 */
export const CLICK_REGISTRY_KEY = 'HKCU\\Software\\Classes\\dshnotify'

/** 点击处理脚本写入、Host 读取的信箱文件（%LOCALAPPDATA%\\dsh-notify\\click.json）。 */
export function clickFile(env = process.env) {
  const base = env.LOCALAPPDATA || env.LocalAppData
    || join(env.USERPROFILE || homedir(), 'AppData', 'Local')
  return join(base, 'dsh-notify', 'click.json')
}

export function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_PATTERN.test(sessionId)
}

/** 生成 Toast 的 launch URI；无合法会话 id 时只聚焦 DSH。 */
export function buildClickLaunch(sessionId) {
  if (!isValidSessionId(sessionId)) return OPEN_FOCUS_URI
  return `${CLICK_SCHEME}://open?session=${encodeURIComponent(sessionId)}`
}

/**
 * `dshnotify://` 的 shell\open\command 值。
 * 用 conhost --headless 运行 PowerShell 5.1，避免弹控制台窗口、也不依赖 VBScript。
 */
export function protocolHandlerCommand({
  scriptPath,
  env = process.env,
  conhostPath,
  powershellPath,
}) {
  const windir = env.windir || env.WINDIR || 'C:\\Windows'
  const conhost = conhostPath || join(windir, 'System32', 'conhost.exe')
  const powershell = powershellPath
    || join(windir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return `"${conhost}" --headless "${powershell}" -NoProfile -NonInteractive `
    + `-ExecutionPolicy Bypass -WindowStyle Hidden -File "${scriptPath}" "%1"`
}

/** reg.exe 注册 dshnotify 协议所需的参数列表（不含 reg.exe 本身）。 */
export function protocolRegistryArgs({
  scriptPath,
  env = process.env,
  conhostPath,
  powershellPath,
}) {
  const command = protocolHandlerCommand({ scriptPath, env, conhostPath, powershellPath })
  return [
    ['add', CLICK_REGISTRY_KEY, '/ve', '/t', 'REG_SZ', '/d', 'URL:DSH Notify click handler', '/f'],
    ['add', CLICK_REGISTRY_KEY, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'],
    ['add', `${CLICK_REGISTRY_KEY}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', command, '/f'],
  ]
}

/**
 * 读取并清除点击信箱；返回合法且未过期的 sessionId，否则 null。
 * 过期、损坏、非法内容都直接丢弃，避免反复触发。
 */
export function consumeClick({ env = process.env, now = Date.now() } = {}) {
  const file = clickFile(env)
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    unlinkSync(file)
  } catch {
    // 文件可能刚被另一个轮询请求消费；读取到的内容仍可参与判断。
  }
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isValidSessionId(data?.sessionId)) return null
  const clickedAt = Number(data.clickedAt)
  if (!Number.isFinite(clickedAt)) return null
  const age = now - clickedAt
  if (age > CLICK_TTL_MS || age < -60_000) return null
  return data.sessionId
}

/** GET /api/notify.click 的处理函数：总是返回 200 JSON，无点击时 sessionId 为 null。 */
export function createClickFetchHandler({
  env = process.env,
  now = () => Date.now(),
  logger,
} = {}) {
  return async function fetchClick() {
    let sessionId = null
    try {
      sessionId = consumeClick({ env, now: now() })
      if (sessionId) logger?.info?.(`dsh-notify-windows: click -> session ${sessionId}`)
    } catch (error) {
      logger?.warn?.(`dsh-notify-windows: failed to consume click: ${String(error)}`)
    }
    return Response.json({ sessionId }, { headers: { 'cache-control': 'no-store' } })
  }
}
