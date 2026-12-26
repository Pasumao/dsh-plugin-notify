/**
 * dsh-notify-windows — 任务结束 Windows 通知插件（纯 host 端）+ Windows 环境系统提示
 *
 * 当 agent「不再运行」时（正常运行完成 / 被中止 / 出错 / 达到输出上限 /
 * 停下来等待用户选择 / 会话被关闭），弹一条 Windows 原生 Toast 通知（常驻
 * 到手动关闭）。点击通知时经 dshnotify:// 协议处理脚本写入点击信箱，已打开
 * 的 DSH 页面轮询 /api/notify.click 后切到对应会话对话。
 *
 * 同时向系统提示词注入一段 Windows 环境段落：告知模型当前宿主是 Windows
 * （路径分隔符、PowerShell、编码与换行等硬约束），减少跨平台幻觉。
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
import { UNNAMED_SESSION, composeNotification, resolveSessionLabel, resolveWorkspaceLabel } from './format.js'
import {
  CLICK_ROUTE_PATH,
  buildClickLaunch,
  createClickFetchHandler,
  protocolRegistryArgs,
} from './click.js'

export const name = 'dsh-plugin-notify-windows'
// cordis inject 声明：未声明的服务在插件 ctx 上不可达（直访抛错/为 undefined）。
// systemPrompt = Windows 环境系统提示段落；workspaceRegistry / sessionTitle =
// 工作区与会话标签；agents = 激活时播种已在运行的 agent（AgentRegistry.list()）。
// connection 是可选服务，仍经 apply 内 `ctx.inject(['connection'], …)` 动态等待——
// 静态声明会让无 connection 的宿主（离线测试/精简 profile）整个插件不加载。
export const inject = ['systemPrompt', 'workspaceRegistry', 'sessionTitle', 'agents']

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

function normalizeConfig(config) {
  const cfg = { ...DEFAULT_CONFIG }
  if (config && typeof config === 'object') Object.assign(cfg, config)
  cfg.cooldownMs = Math.max(0, Math.floor(Number(cfg.cooldownMs) || 0))
  cfg.summaryMaxChars = Math.max(1, Math.floor(Number(cfg.summaryMaxChars) || 40))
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
    ctx.logger.warn(`dsh-notify-windows: failed to launch notification: ${String(error)}`)
    return
  }
  child.on('error', (error) => {
    ctx.logger.warn(`dsh-notify-windows: notification process error: ${String(error)}`)
  })
}

function truncate(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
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

/** turn/end 的 TurnEndReason.kind → 通知类别。 */
const REASON_KIND = {
  completed: 'finished',
  aborted: 'aborted',
  error: 'error',
  interrupted: 'error',
  'max-tokens': 'max-tokens',
  blocked: 'blocked',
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

/** 注入系统提示词的 Windows 环境段落文本。 */
const WINDOWS_PROMPT_SECTION = [
  '## Windows 运行环境（dsh-notify-windows）',
  '',
  '当前 dsh 宿主运行在 Windows 上。写命令、脚本与路径时遵守：',
  '- 路径用反斜杠 `C:\\dir\\file`（字符串里写 `\\\\` 转义），盘符大小写不敏感；',
  '- Shell 是 Windows PowerShell（5.1 兼容）：`Get-Content` / `Stop-Process` 等 cmdlet；',
  '  bash 语法（`&&` 链、`grep`、`sed`）不可直接使用；',
  '- 文本文件一律 UTF-8 无 BOM：PowerShell 5.1 的 `Set-Content -Encoding UTF8` 与 `>`',
  '  重定向会写 BOM / UTF-16，会炸 JSON/YAML 解析，改配置请用编辑工具；',
  '- 换行 CRLF/LF 混用会让脚本与 git 出怪问题，脚本统一 LF；',
  '- 进程管理用 `tasklist` / `Get-Process` 查、`Stop-Process -Force` 杀，杀前核对 PID；',
  '- 控制台输出默认本地代码页（GBK），跨编码读写先显式声明 `-Encoding UTF8`。',
].join('\n')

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

  // Windows 环境系统提示段落（enabled 总开关同时控制通知与本段落）。
  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    const disposeSection = ctx.effect(() => ctx.systemPrompt.section({
      name: 'windows-environment',
      order: 900,
      text: WINDOWS_PROMPT_SECTION,
    }), 'dsh-notify-windows: windows system prompt section')
    ctx.effect(() => () => {
      if (disposeSection) disposeSection()
    })
  }

  const isRoot = (agent) => {
    const depth = agent?.session?.header?.delegationDepth
    return depth == null || depth === 0
  }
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

    const prefix = cfg.titlePrefix

    // 会话名/工作区：优先现取，会话对象缺失时回退状态缓存。
    const live = session ?? state.session
    let workspace = live ? resolveWorkspaceLabel(ctx, live) : state.workspaceLabel
    let sessionLabel = live
      ? resolveSessionLabel(ctx, live, state.sessionTitle)
      : (state.sessionLabel || state.sessionTitle || UNNAMED_SESSION)
    if (!workspace) workspace = state.workspaceLabel
    if (!sessionLabel) sessionLabel = state.sessionLabel || UNNAMED_SESSION
    if (live) {
      if (workspace) state.workspaceLabel = workspace
      if (sessionLabel) state.sessionLabel = sessionLabel
      if (sessionLabel !== UNNAMED_SESSION) state.sessionTitle = sessionLabel
    }
    const message = composeNotification(kind, {
      prefix,
      sessionLabel,
      workspace,
      summary: state.waitingText || state.lastPrompt,
    })
    fireToast(ctx, cfg, { ...message, sessionId: live?.id ?? id })
    ctx.logger.debug(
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
    const depth = session.header?.delegationDepth
    if (cfg.rootsOnly && depth != null && depth !== 0) return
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
        const text = summarizePrompt(event.data, cfg.summaryMaxChars)
        if (text) state.lastPrompt = text
        break
      }
      case 'session/title': {
        const title = event.data?.title
        if (typeof title === 'string' && title.trim()) {
          state.sessionTitle = truncate(title.trim(), 40)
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
        if (state.waiting && result?.message?.toolCallId === state.waitingCallId) {
          state.waiting = false
          state.waitingCallId = null
          state.waitingText = ''
        }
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
          stateFor(agent.id).running = true
          stateFor(agent.id).turnStarted = true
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
