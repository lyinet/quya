import assert from 'node:assert/strict'
import test from 'node:test'
import { isQuyaHealthy } from '../src/health.ts'

const response = { status: 'ok', service: 'quya-server', version: '1.2.3' }

test('接受正常的 Quya 健康响应，允许服务升级和新增字段', () => {
  assert.equal(isQuyaHealthy(response), true)
  assert.equal(isQuyaHealthy({ ...response, version: '2.0.0', uptime: 42 }), true)
})

test('拒绝其他服务和异常状态', () => {
  assert.equal(isQuyaHealthy({ ...response, service: 'other' }), false)
  assert.equal(isQuyaHealthy({ ...response, status: 'error' }), false)
})

test('拒绝不完整或格式错误的响应', () => {
  for (const data of [null, 'ok', { status: 'ok' }, { status: 'ok', service: 'quya-server' }]) {
    assert.equal(isQuyaHealthy(data), false)
  }
  for (const version of [null, 1, '   ']) {
    assert.equal(isQuyaHealthy({ ...response, version }), false)
  }
})
