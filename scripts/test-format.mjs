/**
 * test-format.mjs — 通知文案与标签解析的离线单测（零依赖、不弹 Toast）。
 *
 * 运行：node scripts/test-format.mjs
 */
import assert from 'node:assert/strict'
import {
  DEFAULT_WORKSPACE_LABEL,
  UNNAMED_SESSION,
  composeNotification,
  resolveSessionLabel,
  resolveWorkspaceLabel,
} from '../lib/format.js'

let passed = 0
function test(name, fn) {
  fn()
  passed++
  console.log(`  ok ${name}`)
}

/**
 * 模拟 inject 声明后的真实 Cordis：已声明服务直接挂在 ctx 顶层属性上。
 * Error 值模拟「直访该属性即抛错」的异常宿主，用于验证降级守卫。
 */
function mockCtx(services = {}) {
  const ctx = {}
  for (const [name, value] of Object.entries(services)) {
    if (value instanceof Error) {
      Object.defineProperty(ctx, name, { enumerable: true, get() { throw value } })
    } else {
      ctx[name] = value
    }
  }
  return ctx
}

console.log('resolveSessionLabel')

test('优先使用已注入的 ctx.sessionTitle 服务', () => {
  const ctx = mockCtx({
    sessionTitle: {
      get: (session) => (session.id === 's1' ? { title: '查询当前运行的dsh版本' } : undefined),
    },
  })
  const session = {
    id: 's1',
    snapshotEvents: () => [{ type: 'session/title', data: { title: '旧标题' } }],
  }
  assert.equal(resolveSessionLabel(ctx, session), '查询当前运行的dsh版本')
})

test('服务缺失时折 session.snapshotEvents() 的 session/title', () => {
  const ctx = mockCtx()
  const session = {
    id: 's1',
    snapshotEvents: () => [
      { type: 'turn/start', data: {} },
      { type: 'session/title', data: { title: '修复通知里会话名展示' } },
    ],
  }
  assert.equal(resolveSessionLabel(ctx, session), '修复通知里会话名展示')
})

test('服务方法抛错（会话已关闭）时仍能折 snapshotEvents()', () => {
  const ctx = mockCtx({
    sessionTitle: { get: () => { throw new Error('session not live') } },
  })
  const session = {
    id: 's1',
    snapshotEvents: () => [{ type: 'session/title', data: { title: '画一只赛博朋克猫' } }],
  }
  assert.equal(resolveSessionLabel(ctx, session), '画一只赛博朋克猫')
})

test('服务无 get 方法 / 直访抛错时降级守卫兜底', () => {
  const session = {
    id: 's1',
    snapshotEvents: () => [{ type: 'session/title', data: { title: '日志标题' } }],
  }
  // 服务对象存在但没有 get：可选链守卫 → 折日志。
  assert.equal(resolveSessionLabel(mockCtx({ sessionTitle: {} }), session), '日志标题')
  // 直访属性即抛错（异常宿主）：try/catch 守卫 → 折日志。
  assert.equal(
    resolveSessionLabel(mockCtx({ sessionTitle: new Error('not injected') }), session),
    '日志标题',
  )
})

test('优先事件缓存，再折日志', () => {
  const session = { id: 's1', snapshotEvents: () => [{ type: 'session/title', data: { title: '日志标题' } }] }
  assert.equal(resolveSessionLabel(mockCtx(), session, '缓存标题'), '缓存标题')
})

test('会话无标题时兜底「未命名会话」，不再出现 #sessionId', () => {
  const session = { id: 'abcdef123456', snapshotEvents: () => [] }
  const label = resolveSessionLabel(mockCtx(), session)
  assert.equal(label, UNNAMED_SESSION)
  assert.equal(label.startsWith('#'), false)
  assert.equal(label.includes('abcdef12'), false)
})

console.log('resolveWorkspaceLabel')

test('按 workspaceRegistry.list() 的 sessionIds 匹配归属标题', () => {
  const ctx = mockCtx({
    workspaceRegistry: {
      list: () => [
        { title: 'dsh-notify', path: 'D:\\dsh-workspace\\dsh-notify', sessionIds: ['s1'] },
        { title: 'other', path: 'D:\\other', sessionIds: ['s2'] },
      ],
    },
  })
  assert.equal(resolveWorkspaceLabel(ctx, { id: 's1', header: { cwd: 'D:\\x' } }), 'dsh-notify')
})

test('服务缺失时兜底会话 cwd 目录名', () => {
  const ctx = mockCtx()
  assert.equal(resolveWorkspaceLabel(ctx, { id: 's1', header: { cwd: 'D:\\dsh-workspace\\dsh-notify' } }), 'dsh-notify')
})

test('标题为空时按 0.4.0 方式取 environments.mainDirectory(defaultEnvironmentId)', () => {
  let requested
  const ctx = mockCtx({
    workspaceRegistry: {
      list: () => [{ title: '', defaultEnvironmentId: 'env-1', sessionIds: ['s1'] }],
      environments: {
        mainDirectory: (id) => {
          requested = id
          return 'E:\\projects\\my-project'
        },
      },
    },
  })
  assert.equal(resolveWorkspaceLabel(ctx, { id: 's1', header: { cwd: 'D:\\fallback\\cwd-name' } }), 'my-project')
  assert.equal(requested, 'env-1')
})

test('默认工作区 default-workspace 映射为与界面一致的中文名', () => {
  assert.equal(DEFAULT_WORKSPACE_LABEL, '默认工作区')
  const ctx = mockCtx({
    workspaceRegistry: {
      list: () => [{ title: 'default-workspace', defaultEnvironmentId: 'env-1', sessionIds: ['s1'] }],
      environments: { mainDirectory: () => 'D:\\dsh\\default-workspace' },
    },
  })
  assert.equal(resolveWorkspaceLabel(ctx, { id: 's1', header: { cwd: 'D:\\x' } }), '默认工作区')
})

test('mainDirectory 抛错时回退 cwd；旧宿主仍可用 workspace.path 兜底目录名', () => {
  const failing = mockCtx({
    workspaceRegistry: {
      list: () => [{ title: '', defaultEnvironmentId: 'env-1', sessionIds: ['s1'] }],
      environments: { mainDirectory: () => { throw new Error('environment unavailable') } },
    },
  })
  assert.equal(
    resolveWorkspaceLabel(failing, { id: 's1', header: { cwd: 'D:\\dsh-workspace\\dsh-notify' } }),
    'dsh-notify',
  )
  const legacy = mockCtx({
    workspaceRegistry: {
      list: () => [{ title: '', path: 'D:\\legacy\\legacy-project', sessionIds: ['s1'] }],
    },
  })
  assert.equal(resolveWorkspaceLabel(legacy, { id: 's1', header: { cwd: 'D:\\fallback\\cwd-name' } }), 'legacy-project')
})

test('registry 无 list 方法 / list 抛错时降级守卫兜底 cwd', () => {
  const session = { id: 's1', header: { cwd: 'D:\\dsh-workspace\\dsh-notify' } }
  // 服务对象存在但没有 list：类型守卫 → cwd 兜底。
  assert.equal(resolveWorkspaceLabel(mockCtx({ workspaceRegistry: {} }), session), 'dsh-notify')
  // list 抛错：try/catch 守卫 → cwd 兜底。
  assert.equal(
    resolveWorkspaceLabel(
      mockCtx({ workspaceRegistry: { list: () => { throw new Error('registry disposed') } } }),
      session,
    ),
    'dsh-notify',
  )
  // 直访属性即抛错（异常宿主）：同样走 cwd 兜底。
  assert.equal(
    resolveWorkspaceLabel(mockCtx({ workspaceRegistry: new Error('not injected') }), session),
    'dsh-notify',
  )
})

console.log('composeNotification')

test('普通通知：标题 + 会话 + 工作区，无括号、无 # 短号', () => {
  const msg = composeNotification('finished', {
    prefix: 'dsh',
    sessionLabel: '查询当前运行的dsh版本',
    workspace: 'dsh-notify',
  })
  assert.deepEqual(msg, {
    title: 'dsh · 任务完成',
    line1: '会话:查询当前运行的dsh版本',
    line2: '工作区:dsh-notify',
  })
  assert.doesNotMatch(`${msg.title}${msg.line1}${msg.line2}`, /[【】{}]/)
  assert.equal(`${msg.title}${msg.line1}${msg.line2}`.includes('#'), false)
})

test('七类通知标题齐全，普通通知不再重复任务摘要', () => {
  const cases = {
    finished: '任务完成',
    aborted: '任务已停止',
    error: '任务出错',
    'max-tokens': '达到输出上限',
    blocked: '回合被阻断',
    disposed: '会话已关闭',
  }
  for (const [kind, title] of Object.entries(cases)) {
    const msg = composeNotification(kind, { prefix: 'dsh', sessionLabel: '会话A', workspace: 'ws' })
    assert.equal(msg.title, `dsh · ${title}`)
    assert.equal(msg.line1, '会话:会话A')
    assert.equal(msg.line2, '工作区:ws')
  }
})

test('等你选择通知：摘要 + 会话，三行不含工作区', () => {
  const msg = composeNotification('waiting', {
    prefix: 'dsh',
    sessionLabel: '查询当前运行的dsh版本',
    workspace: '不应显示',
    summary: '修复通知里会话名展示',
  })
  assert.deepEqual(msg, {
    title: 'dsh · 在等你选择',
    line1: '摘要:修复通知里会话名展示',
    line2: '会话:查询当前运行的dsh版本',
  })
  assert.equal(`${msg.title}${msg.line1}${msg.line2}`.includes('不应显示'), false)
})

test('等你选择通知空摘要显示「摘要:暂无」', () => {
  const msg = composeNotification('waiting', { prefix: 'dsh', sessionLabel: '会话A', summary: '' })
  assert.equal(msg.line1, '摘要:暂无')
  assert.equal(msg.line2, '会话:会话A')
})

test('空会话名兜底，工作区缺失时省略第二行', () => {
  const named = composeNotification('finished', { prefix: 'dsh' })
  assert.equal(named.line1, `会话:${UNNAMED_SESSION}`)
  assert.equal(named.line2, '')
  const noWorkspace = composeNotification('finished', { prefix: 'dsh', sessionLabel: '会话A' })
  assert.equal(noWorkspace.line1, '会话:会话A')
  assert.equal(noWorkspace.line2, '')
})

console.log(`\n[PASS] test-format: ${passed} 项通过`)
