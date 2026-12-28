/**
 * test-events.mjs — 事件判定逻辑的离线单测（零依赖、不弹 Toast）。
 *
 * 运行：node scripts/test-events.mjs
 */
import assert from 'node:assert/strict'
import {
  REASON_KIND,
  isPendingToolResult,
  isQuestionReply,
  isRootSession,
  isUserMessage,
  normalizeConfig,
} from '../lib/index.js'

let passed = 0
function test(name, fn) {
  fn()
  passed++
  console.log(`  ok ${name}`)
}

console.log('isRootSession')

test('优先按 origin：subagent 即子会话，即使 delegationDepth 为 0', () => {
  assert.equal(isRootSession({ header: { origin: 'subagent', delegationDepth: 0 } }), false)
})

test('优先按 origin：非 subagent origin 视为根会话，忽略 delegationDepth', () => {
  assert.equal(isRootSession({ header: { origin: 'user', delegationDepth: 3 } }), true)
})

test('无 origin 时才回退 delegationDepth', () => {
  assert.equal(isRootSession({ header: { delegationDepth: 1 } }), false)
  assert.equal(isRootSession({ header: { delegationDepth: 0 } }), true)
  assert.equal(isRootSession({ header: {} }), true)
  assert.equal(isRootSession(undefined), true)
})

console.log('isUserMessage')

test('只认 source.kind === user 的真实用户输入', () => {
  assert.equal(isUserMessage({ source: { kind: 'user' } }), true)
  assert.equal(isUserMessage({ source: { kind: 'user-question-reply', callId: 'c1' } }), false)
  assert.equal(isUserMessage({}), false)
})

console.log('isQuestionReply')

test('识别匹配 callId 的迟到回答 source', () => {
  const reply = { source: { kind: 'user-question-reply', callId: 'c1', outcome: 'answered' } }
  assert.equal(isQuestionReply(reply, 'c1'), true)
  assert.equal(isQuestionReply(reply, 'c2'), false)
  assert.equal(isQuestionReply(reply, null), false)
  assert.equal(isQuestionReply({ source: { kind: 'user' } }, 'c1'), false)
})

console.log('isPendingToolResult')

test('识别 0.4.0 timed ask_user_question 超时返回的 pending 标记', () => {
  const pending = {
    message: {
      toolCallId: 'c1',
      content: [{ type: 'text', text: JSON.stringify({ pending: true, callId: 'c1', message: 'wait' }) }],
    },
  }
  assert.equal(isPendingToolResult(pending), true)
})

test('正常回答结果 / 旧 fixture / 非 JSON 内容不算 pending', () => {
  const answered = {
    message: {
      toolCallId: 'c1',
      content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: [], custom: 'A' }] }) }],
    },
  }
  assert.equal(isPendingToolResult(answered), false)
  assert.equal(isPendingToolResult({ message: { toolCallId: 'c1' } }), false)
  assert.equal(
    isPendingToolResult({ message: { content: [{ type: 'text', text: '{broken' }] } }),
    false,
  )
  assert.equal(
    isPendingToolResult({ message: { content: [{ type: 'text', text: '{"pending":false}' }] } }),
    false,
  )
})

console.log('REASON_KIND')

test('0.4.0 新增的 forked 结束原因有映射，不落到默认「任务完成」', () => {
  assert.equal(REASON_KIND.forked, 'aborted')
  assert.equal(REASON_KIND.completed, 'finished')
  assert.equal(REASON_KIND.aborted, 'aborted')
})

console.log('normalizeConfig')

test('非法/缺失的数值配置回退默认值，不再把冷却静默清成 0', () => {
  const fallback = normalizeConfig({ cooldownMs: 'abc', summaryMaxChars: NaN })
  assert.equal(fallback.cooldownMs, 10000)
  assert.equal(fallback.summaryMaxChars, 40)
  const blank = normalizeConfig({ cooldownMs: '', summaryMaxChars: null })
  assert.equal(blank.cooldownMs, 10000)
  assert.equal(blank.summaryMaxChars, 40)
})

test('合法数值保留并夹取到边界（0 冷却、1 字摘要、字符串数字）', () => {
  assert.equal(normalizeConfig({ cooldownMs: 0 }).cooldownMs, 0)
  assert.equal(normalizeConfig({ cooldownMs: -50 }).cooldownMs, 0)
  assert.equal(normalizeConfig({ cooldownMs: '2500' }).cooldownMs, 2500)
  assert.equal(normalizeConfig({ summaryMaxChars: 0 }).summaryMaxChars, 1)
  assert.equal(normalizeConfig({ summaryMaxChars: 999999 }).summaryMaxChars, 999999)
})

console.log(`\n[PASS] test-events: ${passed} 项通过`)
