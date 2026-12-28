/**
 * 通知文案解析与格式化（纯函数，无副作用，便于离线测试）。
 *
 * `workspaceRegistry` / `sessionTitle` 都已在宿主插件的 `inject` 中声明，
 * 这里直接以 `ctx.<name>` 访问（cordis 下未声明的服务在插件 ctx 上不可达）。
 * 守卫保留：服务缺失或调用抛错时优雅降级——工作区退回会话 cwd 目录名，
 * 会话标题退回事件缓存与 `snapshotEvents()` 折日志，通知本身不受影响。
 */

export const UNNAMED_SESSION = '未命名会话'
/** 0.4.0 默认工作区的原始标题（与 dsh-workspace 的目录常量同名）。 */
const RAW_DEFAULT_WORKSPACE_TITLE = 'default-workspace'
/** 与 DSH 中文界面 `workspace.defaultName` 一致的默认工作区显示名。 */
export const DEFAULT_WORKSPACE_LABEL = '默认工作区'

export const LABEL_MAX_CHARS = 40

/** 超长文本截断并追加省略号（纯函数，index.js 复用同一实现）。 */
export function truncate(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

/** 取路径最后一段作为目录显示名（工作区标题的兜底）。 */
function pathBasename(path) {
  if (typeof path !== 'string' || !path) return ''
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
}

/**
 * 工作区主目录：0.4.0 起 Workspace.path 已移除，目录由 environment 管理，
 * 经 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 读取。
 * 旧宿主没有 environments 服务时回退到旧的 `workspace.path`。
 */
function workspaceDirectory(registry, workspace) {
  const environmentId = workspace?.defaultEnvironmentId
  const environments = registry?.environments
  if (environmentId != null && typeof environments?.mainDirectory === 'function') {
    try {
      const directory = environments.mainDirectory(environmentId)
      if (typeof directory === 'string' && directory.trim()) return directory
    } catch {
      // mainDirectory 异常时回退旧 path / cwd 兜底。
    }
  }
  return typeof workspace?.path === 'string' ? workspace.path : ''
}

/** 解析会话所属工作区显示名：按归属匹配 workspaceRegistry，找不到则退回 cwd 目录名。 */
export function resolveWorkspaceLabel(ctx, session) {
  const id = session?.id
  try {
    // workspaceRegistry 已声明注入，直访；服务缺失/无 list 时走 cwd 兜底。
    const registry = ctx?.workspaceRegistry
    if (registry && typeof registry.list === 'function') {
      const workspaces = registry.list()
      if (Array.isArray(workspaces)) {
        const match = workspaces.find(
          (ws) => ws && Array.isArray(ws.sessionIds) && id != null && ws.sessionIds.includes(id),
        )
        if (match) {
          const rawTitle = typeof match.title === 'string' ? match.title.trim() : ''
          // 与 client-ui-workspace 的 workspaceDisplayTitle 一致：默认工作区按界面语言
          // 显示本地化名称，而不是裸的 'default-workspace'。
          const title = rawTitle === RAW_DEFAULT_WORKSPACE_TITLE ? DEFAULT_WORKSPACE_LABEL : rawTitle
          const label = (title || pathBasename(workspaceDirectory(registry, match)) || '').trim()
          if (label) return truncate(label, LABEL_MAX_CHARS)
        }
      }
    }
  } catch {
    // workspaceRegistry 缺失/异常时忽略，走 cwd 兜底（降级守卫）。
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
    // sessionTitle 已声明注入，直访；服务缺失或 get 抛错（会话已关闭等）
    // 时继续走缓存与日志折叠（降级守卫）。
    const service = ctx?.sessionTitle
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
