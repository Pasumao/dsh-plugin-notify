/**
 * 通知文案解析与格式化（纯函数，无副作用，便于离线测试）。
 *
 * 会话标题/工作区都按可选能力读取：优先 `ctx.get(...)`，不要求写进
 * `inject`——插件在缺少这些服务的 profile 里仍应正常弹通知。
 */

export const UNNAMED_SESSION = '未命名会话'

const LABEL_MAX_CHARS = 40

function truncate(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

/** 取路径最后一段作为目录显示名（工作区标题的兜底）。 */
function pathBasename(path) {
  if (typeof path !== 'string' || !path) return ''
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
}

/** 读取可选服务；`ctx.get` 绕过 Cordis 的 inject 限制，缺失/异常时返回 undefined。 */
function optionalService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const service = ctx.get(name)
      if (service !== undefined) return service
    }
    return ctx?.[name]
  } catch {
    return undefined
  }
}

/** 解析会话所属工作区显示名：按归属匹配 workspaceRegistry，找不到则退回 cwd 目录名。 */
export function resolveWorkspaceLabel(ctx, session) {
  const id = session?.id
  try {
    const registry = optionalService(ctx, 'workspaceRegistry')
    if (registry && typeof registry.list === 'function') {
      const workspaces = registry.list()
      if (Array.isArray(workspaces)) {
        const match = workspaces.find(
          (ws) => ws && Array.isArray(ws.sessionIds) && id != null && ws.sessionIds.includes(id),
        )
        if (match) {
          const label = (match.title || pathBasename(match.path) || '').trim()
          if (label) return truncate(label, LABEL_MAX_CHARS)
        }
      }
    }
  } catch {
    // workspaceRegistry 服务不可用时忽略，走 cwd 兜底。
  }
  return truncate(pathBasename(session?.header?.cwd), LABEL_MAX_CHARS)
}

/** 从事件日志里找最后一条 session/title（兼容 snapshotEvents 与旧 events 数组）。 */
function titleFromEvents(events) {
  if (!Array.isArray(events)) return ''
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type === 'session/title' && typeof event.data?.title === 'string' && event.data.title.trim()) {
      return event.data.title.trim()
    }
  }
  return ''
}

/**
 * 解析会话显示名：优先 sessionTitle 服务，其次事件缓存，再次会话日志，最后兜底。
 * 不再返回 `#sessionId` 短号。
 */
export function resolveSessionLabel(ctx, session, cachedTitle = '') {
  try {
    const service = optionalService(ctx, 'sessionTitle')
    const title = service?.get?.(session)?.title
    if (typeof title === 'string' && title.trim()) return truncate(title.trim(), LABEL_MAX_CHARS)
  } catch {
    // sessionTitle 服务不可用 / 会话已关闭时忽略，继续走缓存与日志折叠。
  }
  if (typeof cachedTitle === 'string' && cachedTitle.trim()) {
    return truncate(cachedTitle.trim(), LABEL_MAX_CHARS)
  }
  try {
    const events = typeof session?.snapshotEvents === 'function'
      ? session.snapshotEvents()
      : session?.events
    const title = titleFromEvents(events)
    if (title) return truncate(title, LABEL_MAX_CHARS)
  } catch {
    // 会话已分离等异常时忽略，走无名兜底。
  }
  return UNNAMED_SESSION
}

const TITLES = {
  finished: '任务完成',
  aborted: '任务已停止',
  error: '任务出错',
  'max-tokens': '达到输出上限',
  blocked: '回合被阻断',
  waiting: '在等你选择',
  disposed: '会话已关闭',
}

/**
 * 组装 Toast 的三行文本。
 * 普通通知：标题 + `会话:xxx` + `工作区:xxx`；
 * 等待选择：标题 + `摘要:xxx` + `会话:xxx`（Windows ToastGeneric 最多 3 个 text）。
 */
export function composeNotification(kind, { prefix = 'dsh', sessionLabel, workspace, summary } = {}) {
  const label = typeof sessionLabel === 'string' && sessionLabel.trim() ? sessionLabel.trim() : UNNAMED_SESSION
  const title = `${prefix} · ${TITLES[kind] ?? TITLES.finished}`

  if (kind === 'waiting') {
    const text = typeof summary === 'string' && summary.trim() ? summary.trim() : '暂无'
    return {
      title,
      line1: `摘要:${text}`,
      line2: `会话:${label}`,
    }
  }

  const workspaceLabel = typeof workspace === 'string' ? workspace.trim() : ''
  return {
    title,
    line1: `会话:${label}`,
    line2: workspaceLabel ? `工作区:${workspaceLabel}` : '',
  }
}
