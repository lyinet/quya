import assert from 'node:assert/strict'
import { URL } from 'node:url'
import test from 'node:test'
import { refreshSession } from '../src/auth.ts'
import {
  draft, emptyFilters, isInboxRoute, listPath, pageSize, searchFilters, searchFormKey,
} from '../src/inspirations.ts'

test('收集箱仅接受列表、新建和 UUID 详情路由', () => {
  for (const value of ['/inspirations', '/inspirations/new', '/inspirations/4e8ad39a-15a7-413e-b754-10f0fa623002']) {
    assert.equal(isInboxRoute(value), true)
  }
  for (const value of [null, '/login', '/inspirations/../admin', '/inspirations/unknown', '/inspirations/NEW']) {
    assert.equal(isInboxRoute(value), false)
  }
})

test('标签允许中英文逗号、保留内部空格和顺序，正文保留换行', () => {
  assert.deepEqual(draft('story', '  开头\n结尾 ', ' 雨， Warm Light,雨,，'), {
    kind: 'story', content: '开头\n结尾', tags: ['雨', 'Warm Light'],
  })
  assert.deepEqual(draft('text', '树', '').tags, [])
})

test('灵感和标签按 Unicode 字符计数并限制长度与数量', () => {
  assert.doesNotThrow(() => draft('text', '🌱'.repeat(10000), '🎧'.repeat(32)))
  assert.throws(() => draft('voice', '　', ''))
  assert.throws(() => draft('photo', '字'.repeat(10001), ''))
  assert.throws(() => draft('photo', '照片', '词'.repeat(33)))
  assert.throws(() => draft('text', '初稿', Array.from({ length: 13 }, (_, i) => i).join(',')))
})

test('列表请求独立编码关键词、类别和完整标签，翻页只跳过已展示的条目', () => {
  const url = new URL(listPath({ q: ' 甲 & 乙%_ ', tag: 'A+B', kind: 'photo', page: 1 }), 'http://localhost')
  assert.equal(url.pathname, '/api/inspirations')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    limit: String(pageSize + 1), offset: String(pageSize), q: '甲 & 乙%_', kind: 'photo', tag: 'A+B',
  })
  assert.equal(listPath(emptyFilters), `/api/inspirations?limit=${pageSize + 1}&offset=0`)
})

test('Paging changes the results URL but keeps the search form key / 翻页保留搜索表单，列表仍用已生效的条件', () => {
  const applied = searchFilters('photo', '夜 & 雨', 'A+B')
  for (const filters of [emptyFilters, applied]) {
    const next = { ...filters, page: 1 }
    assert.equal(searchFormKey(next), searchFormKey(filters))
    const params = new URL(listPath(next), 'http://localhost').searchParams
    assert.equal(params.get('offset'), String(pageSize))
    for (const key of ['kind', 'q', 'tag']) assert.equal(params.get(key) ?? '', filters[key])
  }
  for (const change of [{ kind: 'text' }, { q: '风' }, { tag: 'B' }, emptyFilters]) {
    assert.notEqual(searchFormKey({ ...applied, ...change }), searchFormKey(applied))
  }
  assert.notEqual(searchFormKey(searchFilters('', 'a:b', 'c')), searchFormKey(searchFilters('', 'a', 'b:c')))
})

test('搜索按 Unicode 字符限制关键词和单个精确标签，并从第一页开始', () => {
  const q = '🌱'.repeat(200)
  const tag = '🎧'.repeat(32)
  assert.deepEqual(searchFilters('voice', ` ${q} `, ` ${tag} `), { kind: 'voice', q, tag, page: 0 })
  assert.deepEqual(searchFilters('', ' ', ''), emptyFilters)
  assert.throws(() => searchFilters('', q + '字', ''))
  assert.throws(() => searchFilters('', 'a\0b', ''))
  for (const label of [tag + '字', '雨，夜', 'A,B', 'a\tb']) {
    assert.throws(() => searchFilters('', '', label))
  }
})

test('灵感保存期间续期暂时失败可重试，只有 401 表示登录失效', async t => {
  const statuses = [503, 200, 401]
  t.mock.method(globalThis, 'fetch', async () => new globalThis.Response('{}', { status: statuses.shift() }))
  await assert.rejects(refreshSession({}), /503/)
  await assert.rejects(refreshSession({}), /登录信息无效/)
  assert.equal(await refreshSession({}), null)
})
