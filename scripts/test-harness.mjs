/**
 * test-harness.mjs — dsh-plugin-notify 端到端测试（无需 dsh、无需重启）。
 *
 * 用带事件记录的 mock ctx 直接驱动插件处理器，验证「等待选择 / 任务完成 /
 * 任务被停止」三条链路都会真实弹出 Windows Toast（含中文渲染）。事件载荷
 * 与 dsh 源码中 `agent/status`、`session/event` 的契约保持一致。
 *
 * 运行：node scripts/test-harness.mjs
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const mod = await import(pathToFileURL(join(here, '..', 'lib', 'index.js')).href)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 记录 ctx.on 注册的处理器，便于手动派发事件。 */
const handlers = new Map()
const services = {
  /** mock workspaceRegistry：test-session 归属「dsh-notify」工作区。 */
  workspaceRegistry: {
    list: () => [
      {
        id: 'ws-1',
        path: 'D:\\dsh-workspace\\dsh-notify',
        title: 'dsh-notify',
        sessionIds: ['test-session'],
      },
    ],
  },
  // 故意不提供 sessionTitle 服务：验证「折 session.snapshotEvents()」路径。
}
const ctx = {
  agents: { list: () => [] },
  /** 真实 Cordis 通过 ctx.get(name) 取可选服务；不要求写进 inject。 */
  get(name) {
    return services[name]
  },
  on(name, cb) {
    if (!handlers.has(name)) handlers.set(name, [])
    handlers.get(name).push(cb)
    return () => {}
  },
  effect(fn) {
    return () => fn()
  },
  logger: {
    debug: (...a) => console.log('[debug]', ...a),
    warn: (...a) => console.log('[warn]', ...a),
    info: (...a) => console.log('[info]', ...a),
  },
}

mod.apply(ctx, { cooldownMs: 0, summaryMaxChars: 40 })

const emit = (name, ...args) => {
  for (const cb of handlers.get(name) ?? []) cb(...args)
}

const session = {
  id: 'test-session',
  header: { cwd: 'D:\\dsh-workspace\\dsh-notify' }, // 无 delegationDepth = 根会话
  // 0.3.0-rc.5 的会话日志入口是 snapshotEvents()，不再有 events 数组。
  snapshotEvents: () => [{ type: 'session/title', data: { title: '查询当前运行的dsh版本' } }],
}
const agent = { id: 'test-session', status: 'running', session }

function startTurn() {
  emit('agent/status', { agent, status: 'running' })
  emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
}

console.log('=== 场景 1：等你选择（ask_user_question）===')
startTurn()
emit('session/event', session, {
  type: 'user/message',
  data: {
    id: 'm1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: '修复通知里会话名展示' }],
  },
})
emit('session/event', session, {
  type: 'tool/call',
  data: {
    callId: 'c1',
    name: 'ask_user_question',
    arguments: '{"questions":[{"id":"q1","question":"选方案A还是方案B？"}]}',
  },
})
await sleep(6500)

console.log('=== 场景 2：任务完成 ===')
emit('session/event', session, { type: 'tool/result', data: { message: { toolCallId: 'c1' } } })
// 演练 session/title 事件缓存：此时标题应由新事件覆盖快照里的旧标题。
emit('session/event', session, { type: 'session/title', data: { title: '修复通知里会话名展示' } })
emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
emit('agent/status', { agent, status: 'idle' })
await sleep(6500)

console.log('=== 场景 3：任务被停止 ===')
startTurn()
emit('session/event', session, {
  type: 'turn/end',
  data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
})
emit('agent/status', { agent, status: 'idle' })
await sleep(6500)

console.log('done')
