/**
 * test-format.mjs — 通知文案与标签解析的离线单测（零依赖、不弹 Toast）。
 *
 * 运行：node scripts/test-format.mjs
 */
import assert from 'node:assert/strict'
import {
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

/** 用 ctx.get 提供可选服务；故意不把服务挂在 ctx 顶层，模拟真实 Cordis。 */
function mockCtx(services = {}) {
  return {
    get(name) {
      if (services[name] instanceof Error) throw services[name]
      return services[name]
    },
  }
}

console.log('resolveSessionLabel')

test('优先使用 ctx.get("sessionTitle") 服务', () => {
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

test('服务不可用时折 session.snapshotEvents() 的 session/title', () => {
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

test('服务抛错时仍能折 snapshotEvents()', () => {
  const ctx = mockCtx({ sessionTitle: new Error('not injected') })
  const session = {
    id: 's1',
    snapshotEvents: () => [{ type: 'session/title', data: { title: '画一只赛博朋克猫' } }],
  }
  assert.equal(resolveSessionLabel(ctx, session), '画一只赛博朋克猫')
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
