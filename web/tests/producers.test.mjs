import assert from 'node:assert/strict'
import test from 'node:test'
import { chatPayload, directionText, isProducerRoute } from '../src/producers.ts'

const id = '0986d326-e086-45c0-a5cd-6115599faadc'

test('半句仅允许会话首页和 UUID 详情，拒绝站外地址与 API 路径', () => {
  assert.equal(isProducerRoute('/producers'), true)
  assert.equal(isProducerRoute(`/producers/${id}`), true)
  for (const path of [null, 'https://example.test/producers', '/producers/chat', '/producers/../me', `/producers/${id}/directions`]) {
    assert.equal(isProducerRoute(path), false)
  }
})

test('首次发送省略会话 ID，续聊保留换行，按 Unicode 字符计数', () => {
  assert.deepEqual(chatPayload('　家乡  '), { message: '家乡' })
  assert.deepEqual(chatPayload('钢琴\n女声', id), { session_id: id, message: '钢琴\n女声' })
  assert.doesNotThrow(() => chatPayload('🎹'.repeat(2000)))
  for (const text of [' 　', 'a\0b', '🎹'.repeat(2001)]) assert.throws(() => chatPayload(text))
})

test('复制的创作方向保留六个字段和乐器顺序', () => {
  const card = {
    title: '夏天', genre: '民谣', mood: '怀旧', instruments: ['钢琴', '口琴'],
    vocals: '男声', perspective: '回望童年',
  }
  assert.equal(directionText(card), '夏天\nGenre · 民谣\nMood · 怀旧\nInstruments · 钢琴, 口琴\nVocals · 男声\nPerspective · 回望童年')
  assert.equal(directionText(card, 'zh'), '《夏天》\n曲风 民谣\n情绪 怀旧\n乐器 钢琴、口琴\n演唱 男声\n视角 回望童年')
})
