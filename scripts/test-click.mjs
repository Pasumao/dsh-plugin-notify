/**
 * test-click.mjs — 通知点击跳转的离线单测（零依赖、不写真实注册表、不弹 Toast）。
 *
 * 运行：node scripts/test-click.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLICK_REGISTRY_KEY,
  CLICK_ROUTE_PATH,
  CLICK_TTL_MS,
  buildClickLaunch,
  clickFile,
  consumeClick,
  createClickFetchHandler,
  isValidSessionId,
  protocolHandlerCommand,
  protocolRegistryArgs,
} from '../lib/click.js'

let passed = 0
async function test(name, fn) {
  await fn()
  passed++
  console.log(`  ok ${name}`)
}

function withTempEnv(fn) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-notify-click-'))
  const env = { LOCALAPPDATA: root }
  try {
    return fn(env, root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function writeMailbox(env, data) {
  mkdirSync(join(env.LOCALAPPDATA, 'dsh-notify'), { recursive: true })
  writeFileSync(clickFile(env), typeof data === 'string' ? data : JSON.stringify(data), 'utf8')
}

console.log('session id / launch URI')

await test('合法 SessionId 白名单', () => {
  assert.equal(isValidSessionId('sess-123_abc.def'), true)
  assert.equal(isValidSessionId(''), false)
  assert.equal(isValidSessionId('../escape'), false)
  assert.equal(isValidSessionId('a b'), false)
  assert.equal(isValidSessionId('x'.repeat(129)), false)
})

await test('生成 protocol launch URI，非法 id 退回 dsh://open', () => {
  assert.equal(buildClickLaunch('session-1'), 'dshnotify://open?session=session-1')
  assert.equal(buildClickLaunch('bad/id'), 'dsh://open')
  assert.equal(buildClickLaunch(undefined), 'dsh://open')
})

console.log('protocol handler / registry')

await test('conhost --headless handler 命令引用路径与 %1', () => {
  const cmd = protocolHandlerCommand({
    scriptPath: 'C:\\Program Files\\dsh\\scripts\\toast-click.ps1',
    env: { windir: 'C:\\Windows' },
  })
  assert.match(cmd, /^"C:\\Windows\\System32\\conhost\.exe" --headless "C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe"/)
  assert.ok(cmd.includes('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden'))
  assert.ok(cmd.includes('-File "C:\\Program Files\\dsh\\scripts\\toast-click.ps1" "%1"'))
})

await test('注册表参数含 URL Protocol 与 open\\command', () => {
  const args = protocolRegistryArgs({
    scriptPath: 'C:\\dsh\\scripts\\toast-click.ps1',
    env: { windir: 'C:\\Windows' },
  })
  assert.equal(args.length, 3)
  assert.deepEqual(args[0].slice(0, 2), ['add', CLICK_REGISTRY_KEY])
  assert.equal(args[1][args[1].indexOf('/v') + 1], 'URL Protocol')
  assert.equal(args[1][args[1].indexOf('/d') + 1], '')
  assert.equal(args[2][1], CLICK_REGISTRY_KEY + '\\shell\\open\\command')
  assert.match(args[2][args[2].indexOf('/d') + 1], /conhost\.exe" --headless/)
})

console.log('click mailbox')

await test('consumeClick 读取合法点击后删除文件', () => {
  withTempEnv((env) => {
    writeMailbox(env, { sessionId: 'session-1', clickedAt: 1000 })
    const file = clickFile(env)
    assert.equal(consumeClick({ env, now: 1000 }), 'session-1')
    assert.equal(existsSync(file), false)
    assert.equal(consumeClick({ env, now: 1000 }), null)
  })
})

await test('consumeClick 丢弃过期、损坏与非法内容', () => {
  withTempEnv((env) => {
    const file = clickFile(env)
    for (const payload of [
      { sessionId: 'session-1', clickedAt: 1000 - CLICK_TTL_MS - 1 },
      '{broken',
      { sessionId: '../escape', clickedAt: 1000 },
      { sessionId: 'session-1' },
    ]) {
      writeMailbox(env, payload)
      assert.equal(consumeClick({ env, now: 1000 }), null)
      assert.equal(existsSync(file), false)
    }
  })
})

await test('fetch handler 返回 sessionId 与 no-store，再次读取为 null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-notify-click-'))
  try {
    const env = { LOCALAPPDATA: dir }
    writeMailbox(env, { sessionId: 'session-9', clickedAt: 5000 })
    const handler = createClickFetchHandler({ env, now: () => 5000 })
    const first = await handler()
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await first.json(), { sessionId: 'session-9' })
    const second = await handler()
    assert.deepEqual(await second.json(), { sessionId: null })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

console.log('host plugin wiring')

process.env.DSH_NOTIFY_SKIP_REGISTRY = '1'
const { apply } = await import('../lib/index.js')

await test('apply 注入 connection 时注册 GET /api/notify.click', async () => {
  const routes = []
  // inject 声明后的真实形态：workspaceRegistry / sessionTitle / agents 直挂 ctx。
  const ctx = {
    workspaceRegistry: { list: () => [] },
    sessionTitle: { get: () => undefined },
    agents: { list: () => [] },
    on: () => () => {},
    effect: (fn) => {
      fn()
      return () => {}
    },
    logger: { debug() {}, warn() {}, info() {} },
    inject(deps, cb) {
      assert.deepEqual(deps, ['connection'])
      cb({
        connection: {
          fetch: {
            register(route) {
              routes.push(route)
            },
          },
        },
      })
    },
  }
  apply(ctx, { cooldownMs: 0 })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, CLICK_ROUTE_PATH)
  assert.deepEqual(routes[0].methods, ['GET'])
  assert.equal(routes[0].requestBody, 'buffered')
  assert.equal(typeof routes[0].fetch, 'function')
})

console.log(`\n[PASS] test-click: ${passed} 项通过`)
