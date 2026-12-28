/**
 * dsh-notify-windows — 任务结束 Windows 通知插件（纯 host 端）
 *
 * 当 agent「不再运行」时（正常运行完成 / 被中止 / 出错 / 达到输出上限 /
 * 停下来等待用户选择 / 会话被关闭），弹一条 Windows 原生 Toast 通知（常驻
 * 到手动关闭）。点击通知时经 dshnotify:// 协议处理脚本写入点击信箱，已打开
 * 的 DSH 页面轮询 /api/notify.click 后切到对应会话对话。
 *
 * 通知正文固定为两行：普通通知是「会话:xxx / 工作区:xxx」，等待选择通知是
 * 「摘要:xxx / 会话:xxx」。`workspaceRegistry` / `sessionTitle` / `agents` 三个
 * 宿主服务都写进 `inject` 声明后直访（cordis 下未声明的服务在插件 ctx 上不可达）：
 * 工作区标题按会话归属匹配（兜底用会话 cwd 的目录名），会话显示名优先官方
 * `sessionTitle` 服务、再取缓存的 `session/title` 事件、再折 `session.snapshotEvents()`
 * 日志（与 UI sidebar 一致），兜底显示「未命名会话」。服务缺失/异常时各访问点
 * 都有降级守卫，不影响通知本身。
 *
 * 触发信号（均为主机端 Cordis 事件）：
 *   - `agent/status`（idle ⇄ running）：running→idle 即「不再运行」。
 *   - `session/event`：读取 turn 结束原因、最近用户指令、ask_user_question 等待。
 *   - `agent/disposed`：会话被关闭/清除的兜底。
 *
 * 通知实现：零依赖，spawn Windows PowerShell 5.1 的 ToastNotificationManager
 * （原生 Toast，自定义 logo + 常驻）。标题/正文/点击目标经环境变量（UTF-16）传入，
 * 脚本经 -EncodedCommand（UTF-16LE base64）传入，规避代码页与引号转义问题。
 * 浏览器半区是手写的 lib/client.js，由 package.json 的 dsh.client 声明零构建加载。
 *
 * @module dsh-notify-windows
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LABEL_MAX_CHARS,
  UNNAMED_SESSION,
  composeNotification,
  resolveSessionLabel,
  resolveWorkspaceLabel,
  truncate,
} from './format.js'
import {
  CLICK_ROUTE_PATH,
  buildClickLaunch,
  createClickFetchHandler,
  protocolRegistryArgs,
} from './click.js'

export const name = 'dsh-plugin-notify-windows'
// cordis inject 声明：未声明的服务在插件 ctx 上不可达（直访抛错/为 undefined）。
// workspaceRegistry / sessionTitle = 工作区与会话标签；agents = 激活时播种已在运行
// 的 agent（AgentRegistry.list()）。connection 是可选服务，仍经 apply 内
// `ctx.inject(['connection'], …)` 动态等待——静态声明会让无 connection 的宿主
// （离线测试/精简 profile）整个插件不加载。
export const inject = ['workspaceRegistry', 'sessionTitle', 'agents']

/** 默认配置；patch 条目的 `config` 字段按对象合并覆盖。 */
const DEFAULT_CONFIG = {
  /** 总开关。 */
  enabled: true,
  /** 仅根会话（用户自己的会话）通知；子代理默认不刷屏。 */
  rootsOnly: true,
  /** 分类型开关。 */
  notifyFinished: true,
  notifyAborted: true,
  notifyError: true,
  notifyWaiting: true,
  notifyDisposed: true,
  /** 同一会话、同一类型两次通知的最小间隔（毫秒，防连发）。 */
  cooldownMs: 10000,
  /** 通知标题前缀。 */
  titlePrefix: 'dsh',
  /** 自定义通知图标 PNG 路径；默认用插件自带的 dsh 鲸鱼 logo。设为空串则不显示自定义图标。 */
  iconPath: undefined,
  /** Toast 归属的 AppUserModelID；默认借用 Windows PowerShell 5.1 已注册的 AUMID。 */
  aumid: '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe',
  /** 用户指令摘要截断长度（字符）。 */
  summaryMaxChars: 40,
  /** 覆盖 PowerShell 路径；默认探测 5.1 的绝对路径。 */
  powershellPath: undefined,
}

/** 取有限数值，非法/缺失时回退默认值（避免 NaN/非数字把冷却等配置静默清成 0）。 */
function finiteNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function normalizeConfig(config) {
  const cfg = { ...DEFAULT_CONFIG }
  if (config && typeof config === 'object') Object.assign(cfg, config)
  cfg.cooldownMs = Math.max(0, Math.floor(finiteNumber(cfg.cooldownMs, DEFAULT_CONFIG.cooldownMs)))
  cfg.summaryMaxChars = Math.max(1, Math.floor(finiteNumber(cfg.summaryMaxChars, DEFAULT_CONFIG.summaryMaxChars)))
  return cfg
}

/** Windows PowerShell 5.1 绝对路径（保底探测）。 */
function defaultPowershellPath() {
  const windir = process.env.windir || process.env.WINDIR || 'C:\\Windows'
  return join(windir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** 点击处理脚本路径（相对本模块定位，链接/拷贝部署均可用）。 */
function defaultProtocolScriptPath() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'toast-click.ps1')
}

/**
 * 注册当前用户级 dshnotify:// 协议处理器（HKCU\Software\Classes\dshnotify）。
 * 失败只记 warn，不影响通知与插件加载；测试可设 DSH_NOTIFY_SKIP_REGISTRY=1 跳过。
 */
function registerClickProtocol(ctx, cfg) {
  if (process.platform !== 'win32' || process.env.DSH_NOTIFY_SKIP_REGISTRY === '1') return
  const scriptPath = defaultProtocolScriptPath()
  if (!existsSync(scriptPath)) {
    ctx.logger?.warn?.(`dsh-notify-windows: click handler script missing: ${scriptPath}`)
    return
  }
  const powershellPath = cfg.powershellPath || defaultPowershellPath()
  try {
    const commands = protocolRegistryArgs({ scriptPath, powershellPath })
    for (const args of commands) {
      execFileSync('reg.exe', args, { stdio: 'ignore', windowsHide: true, timeout: 5000 })
    }
    ctx.logger?.debug?.('dsh-notify-windows: dshnotify protocol handler registered')
  } catch (error) {
    ctx.logger?.warn?.(`dsh-notify-windows: failed to register click protocol: ${String(error)}`)
  }
}

/** 插件自带的 dsh 鲸鱼 logo PNG（相对本模块定位，链接/拷贝部署均可用）。 */
function defaultIconPath() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'dsh.png')
}

/**
 * 清洗后的子进程环境：拷贝 process.env 并剔除疑似密钥项
 * （key 名匹配 /KEY|SECRET|TOKEN|PASSWORD/i，大小写不敏感）——
 * toast 脚本只需要系统与通知变量，不该继承 dsh 进程里的凭据。
 */
function sanitizedEnv(extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/KEY|SECRET|TOKEN|PASSWORD/i.test(key)) continue
    env[key] = value
  }
  return { ...env, ...extra }
}

/**
 * 弹 Toast 的 PowerShell 脚本。全部参数从环境变量读取：
 *   DSH_NOTICE_TITLE / DSH_NOTICE_LINE1 / DSH_NOTICE_LINE2 /
 *   DSH_NOTICE_ICON_PATH(logo PNG) / DSH_NOTICE_AUMID(Toast 归属) /
 *   DSH_NOTICE_LAUNCH(点击时打开的 protocol URI)
 * 用 ToastNotificationManager 发原生 Toast：自定义 logo + scenario="reminder"
 * 常驻；有 DSH_NOTICE_LAUNCH 时用 activationType="protocol"，否则退回 background。
 * ToastGeneric 最多 3 个 <text>：标题 + 两行正文；空行省略。
 */
const TOAST_SCRIPT = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
function XmlEscape([string]$s) { return $s.Replace('&','&amp;').Replace('<','&lt;').Replace('>','&gt;').Replace('"','&quot;').Replace("'",'&apos;') }
$title = [string]$env:DSH_NOTICE_TITLE
$line1 = [string]$env:DSH_NOTICE_LINE1
$line2 = [string]$env:DSH_NOTICE_LINE2
$icon = [string]$env:DSH_NOTICE_ICON_PATH
$aumid = [string]$env:DSH_NOTICE_AUMID
$launch = [string]$env:DSH_NOTICE_LAUNCH
$iconPart = ''
if ($icon -and (Test-Path $icon)) {
  $iconUri = 'file:///' + ($icon.Replace('\\','/'))
  $iconPart = '<image placement="appLogoOverride" src="' + (XmlEscape $iconUri) + '" hint-crop="circle"/>'
}
$line1Part = ''
if ($line1) { $line1Part = '<text>' + (XmlEscape $line1) + '</text>' }
$line2Part = ''
if ($line2) { $line2Part = '<text>' + (XmlEscape $line2) + '</text>' }
$activation = 'activationType="background"'
if ($launch) { $activation = 'activationType="protocol" launch="' + (XmlEscape $launch) + '"' }
$xmlText = '<toast scenario="reminder" ' + $activation + '><visual><binding template="ToastGeneric">' + $iconPart + '<text>' + (XmlEscape $title) + '</text>' + $line1Part + $line2Part + '</binding></visual></toast>'
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($xmlText)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)
`.trim()

/** 派发一条通知（fire-and-forget；失败仅记日志，绝不影响 dsh）。 */
function fireToast(ctx, cfg, { title, line1 = '', line2 = '', sessionId = '' }) {
  const ps = cfg.powershellPath || defaultPowershellPath()
  const iconPath = cfg.iconPath === undefined ? defaultIconPath() : (cfg.iconPath ?? '')
  // -EncodedCommand（UTF-16LE base64）：脚本里即便含双引号/换行也不受命令行转义影响。
  const encoded = Buffer.from(TOAST_SCRIPT, 'utf16le').toString('base64')
  let child
  try {
    child = spawn(
      ps,
      ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      {
        env: sanitizedEnv({
          DSH_NOTICE_TITLE: title,
          DSH_NOTICE_LINE1: line1,
          DSH_NOTICE_LINE2: line2,
          DSH_NOTICE_ICON_PATH: existsSync(iconPath) ? iconPath : '',
          DSH_NOTICE_AUMID: cfg.aumid,
          DSH_NOTICE_LAUNCH: buildClickLaunch(sessionId),
        }),
        windowsHide: true,
        stdio: 'ignore',
      },
    )
  } catch (error) {
    ctx.logger?.warn?.(`dsh-notify-windows: failed to launch notification: ${String(error)}`)
    return
  }
  child.on('error', (error) => {
    ctx.logger?.warn?.(`dsh-notify-windows: notification process error: ${String(error)}`)
  })
}

/** 从一条 user/message 里取第一个文本块作为任务摘要。 */
function summarizePrompt(message, maxChars) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ''
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      return truncate(block.text.replace(/\s+/g, ' ').trim(), maxChars)
    }
  }
  return ''
}

/** 从 ask_user_question 的调用参数里取问题文本（等你选择通知的摘要用）。 */
function extractQuestion(rawArguments) {
  try {
    const parsed = JSON.parse(rawArguments)
    const question = Array.isArray(parsed?.questions)
      ? parsed.questions.find((item) => typeof item?.question === 'string' && item.question)
      : null
    return question ? truncate(question.question, 60) : ''
  } catch {
    return ''
  }
}

/**
 * 根会话判定：0.4.0 用 header.origin === 'subagent' 标记子代理会话，优先按 origin；
 * 旧宿主/旧记录没有 origin 时回退 delegationDepth（null/0 视为根会话）。
 */
export function isRootSession(session) {
  const header = session?.header
  const origin = header?.origin
  if (origin != null) return origin !== 'subagent'
  const depth = header?.delegationDepth
  return depth == null || depth === 0
}

/** user/message 是否为真实用户输入（0.4.0 同一事件也承载注入消息与迟到回答）。 */
export function isUserMessage(message) {
  return message?.source?.kind === 'user'
}

/** 迟到的用户问题回答：0.4.0 timed 模式下以 user/message（来源 user-question-reply）到达。 */
export function isQuestionReply(message, callId) {
  return callId != null && message?.source?.kind === 'user-question-reply' && message.source.callId === callId
}

/** tool/result 记录的文本 JSON 是否带 pending: true（0.4.0 timed ask_user_question 超时）。 */
export function isPendingToolResult(result) {
  const blocks = result?.message?.content
  if (!Array.isArray(blocks)) return false
  const text = blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim()
  if (!text) return false
  try {
    const parsed = JSON.parse(text)
    return parsed != null && typeof parsed === 'object' && parsed.pending === true
  } catch {
    return false
  }
}

/** turn/end 的 TurnEndReason.kind → 通知类别。 */
export const REASON_KIND = {
  completed: 'finished',
  aborted: 'aborted',
  error: 'error',
  interrupted: 'error',
  'max-tokens': 'max-tokens',
  blocked: 'blocked',
  // 0.4.0 新增：fork 种子用 forked 封口继承的未完成回合，不是正常完成。
  forked: 'aborted',
}

function createState() {
  return {
    running: false,
    turnStarted: false,
    lastReason: null,
    lastPrompt: '',
    waiting: false,
    waitingCallId: null,
    /** 当前等待选择的问题文本（tool/call 参数提取），清除等待时置空。 */
    waitingText: '',
    /** 最近一次可见的会话对象（通知时用于解析位置，随事件更新）。 */
    session: null,
    /** 工作区/会话标签缓存，通知时解析失败可回退。 */
    workspaceLabel: '',
    sessionLabel: '',
    /** 最近一次 session/title 事件文本，服务/日志都不可用时兜底。 */
    sessionTitle: '',
    /** 各类型上次通知时间戳，按类型冷却。 */
    lastToastAt: {},
  }
}

/** 清空等待选择状态（问题已回答 / 工具结果非 pending 时共用）。 */
function clearWaiting(state) {
  state.waiting = false
  state.waitingCallId = null
  state.waitingText = ''
}

export function apply(ctx, config = {}) {
  const cfg = normalizeConfig(config)
  if (!cfg.enabled) return

  const states = new Map()

  // 点击通知跳转：注册协议处理器，并通过可选 connection 服务暴露点击信箱路由。
  // 用 ctx.inject 动态等待服务，没有 connection 的宿主（离线测试 / 精简 profile）照常弹通知。
  if (typeof ctx.inject === 'function') {
    registerClickProtocol(ctx, cfg)
    ctx.inject(['connection'], (connectionCtx) => {
      const connection = connectionCtx.connection ?? connectionCtx.get?.('connection')
      const registry = connection?.fetch
      if (!registry || typeof registry.register !== 'function') {
        ctx.logger?.warn?.('dsh-notify-windows: connection.fetch unavailable; click-to-open disabled')
        return
      }
      registry.register({
        path: CLICK_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: createClickFetchHandler({ logger: ctx.logger }),
      })
    })
  }

  const isRoot = (agent) => isRootSession(agent?.session)
  const isTracked = (agent) => (cfg.rootsOnly ? isRoot(agent) : true)

  const stateFor = (id) => {
    let state = states.get(id)
    if (!state) {
      state = createState()
      states.set(id, state)
    }
    return state
  }

  const notify = (id, state, kind, session) => {
    const now = Date.now()
    const last = state.lastToastAt[kind] ?? 0
    if (now - last < cfg.cooldownMs) return
    state.lastToastAt[kind] = now

    // 会话名/工作区：优先现取，会话对象缺失时回退状态缓存。
    const live = session ?? state.session
    const freshWorkspace = live ? resolveWorkspaceLabel(ctx, live) : ''
    const workspace = freshWorkspace || state.workspaceLabel
    const sessionLabel = live
      ? resolveSessionLabel(ctx, live, state.sessionTitle)
      : (state.sessionLabel || state.sessionTitle || UNNAMED_SESSION)
    if (live) {
      if (freshWorkspace) state.workspaceLabel = freshWorkspace
      state.sessionLabel = sessionLabel
      if (sessionLabel !== UNNAMED_SESSION) state.sessionTitle = sessionLabel
    }
    const message = composeNotification(kind, {
      prefix: cfg.titlePrefix,
      sessionLabel,
      workspace,
      summary: state.waitingText || state.lastPrompt,
    })
    fireToast(ctx, cfg, { ...message, sessionId: live?.id ?? id })
    ctx.logger?.debug?.(
      `dsh-notify-windows: ${kind} -> "${message.title}" (session ${id}; ${message.line1}${message.line2 ? `; ${message.line2}` : ''})`,
    )
  }

  const onStatus = ({ agent, status }) => {
    if (!isTracked(agent)) return
    const state = stateFor(agent.id)
    state.session = agent.session ?? state.session

    if (status === 'running') {
      state.running = true
      return
    }

    // running → idle：agent 不再运行。
    if (!state.running) return
    state.running = false

    const active = state.turnStarted || state.waiting
    const kind = REASON_KIND[state.lastReason] ?? 'finished'
    state.turnStarted = false
    state.lastReason = null

    // 空转（唤醒后消息被清空、无实际回合）不通知。
    if (!active) return

    const gate = {
      finished: cfg.notifyFinished,
      aborted: cfg.notifyAborted,
      error: cfg.notifyError,
      'max-tokens': cfg.notifyFinished,
      blocked: cfg.notifyAborted,
    }[kind]
    if (gate === false) return

    notify(agent.id, state, kind, agent.session)
  }

  const onSessionEvent = (session, event) => {
    if (cfg.rootsOnly && !isRootSession(session)) return
    const state = stateFor(session.id)
    state.session = session

    switch (event.type) {
      case 'turn/start':
        state.turnStarted = true
        break
      case 'turn/end':
        state.lastReason = event.data?.reason?.kind ?? null
        break
      case 'user/message': {
        const message = event.data
        // 0.4.0 timed ask_user_question：超时后问题仍可回答，迟到回答会以
        // source.kind = 'user-question-reply' 的 user/message 到达；此时清掉等待态。
        if (isQuestionReply(message, state.waitingCallId)) clearWaiting(state)
        // 只把真实用户输入当作任务摘要；注入消息/回答消息不覆盖 lastPrompt。
        if (isUserMessage(message)) {
          const text = summarizePrompt(message, cfg.summaryMaxChars)
          if (text) state.lastPrompt = text
        }
        break
      }
      case 'session/title': {
        const title = event.data?.title
        if (typeof title === 'string' && title.trim()) {
          state.sessionTitle = truncate(title.trim(), LABEL_MAX_CHARS)
          state.sessionLabel = state.sessionTitle
        }
        break
      }
      case 'tool/call': {
        const call = event.data
        if (call?.name === 'ask_user_question') {
          state.waiting = true
          state.waitingCallId = call.callId
          state.waitingText = extractQuestion(call.arguments)
          // 此刻状态仍是 running：立即提醒用户回来做选择。
          if (state.running && cfg.notifyWaiting) notify(session.id, state, 'waiting', session)
        }
        break
      }
      case 'tool/result': {
        const result = event.data
        // 0.4.0 timed 模式超时返回 { pending: true, ... }，问题仍然可回答，
        // 不能仅凭 tool/result 就清空等待态。
        if (
          state.waiting
          && result?.message?.toolCallId === state.waitingCallId
          && !isPendingToolResult(result)
        ) clearWaiting(state)
        break
      }
      default:
        break
    }
  }

  const onDisposed = ({ agent }) => {
    const state = states.get(agent.id)
    if (!state) return
    const wasRunning = state.running
    states.delete(agent.id)
    // agent/disposed 在会话分离前派发，agent.session 仍可读；异常时 notify 走状态缓存兜底。
    if (wasRunning && cfg.notifyDisposed) notify(agent.id, state, 'disposed', agent.session)
  }

  // 激活时播种：已 running 的 agent 记为「有活动」，完成时照常通知；
  // 空闲的 agent 不产生状态（避免历史会话刷屏）。
  // agents 已声明注入（AgentRegistry.list(): Agent[] 同步读，返回新数组）；
  // 守卫与 try/catch 保留——服务异常时跳过播种，仅依赖事件。
  try {
    const agents = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : null
    if (Array.isArray(agents)) {
      for (const agent of agents) {
        if (isTracked(agent) && agent.status === 'running') {
          const state = stateFor(agent.id)
          state.running = true
          state.turnStarted = true
        }
      }
    }
  } catch {
    // agents 服务异常时不播种，仅依赖事件。
  }

  const offStatus = ctx.on('agent/status', onStatus)
  const offSession = ctx.on('session/event', onSessionEvent)
  const offDisposed = ctx.on('agent/disposed', onDisposed)

  ctx.effect(() => () => {
    offStatus()
    offSession()
    offDisposed()
    states.clear()
  })
}
