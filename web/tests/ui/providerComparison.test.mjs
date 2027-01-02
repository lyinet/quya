import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { act, DraftEditor, h, mount, RequestError } from './render.mjs'
import { comparisonCopy, isProviderComparison } from '../../src/providerComparison.ts'

const id = '00000000-0000-0000-0000-000000000000'
const path = '/api/drafts/' + id + '/provider-comparison'
const initial = { draft_id: id, revision: 2, version: 0, pair: null }
const sequence = ['start', 'first', 'undo', 'tie', 'start', 'second', 'undo', 'first']

function tone(frequency) {
  const pcm = Buffer.alloc(16044)
  pcm.write('RIFF')
  pcm.writeUInt32LE(16036, 4)
  pcm.write('WAVEfmt ', 8)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(8000, 24)
  pcm.writeUInt32LE(16000, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36)
  pcm.writeUInt32LE(16000, 40)
  for (let i = 0; i < 8000; i++) pcm.writeInt16LE(Math.round(5000 * Math.sin(Math.PI * frequency * i / 4000)), 44 + 2 * i)
  return pcm.toString('base64')
}

// The offline suite also runs on its own. With the flag, play back Rust Board receipts verbatim.
function receipts() {
  if (process.env.QUYA_USE_COMPARISON_FIXTURE === '1') {
    return JSON.parse(readFileSync(new URL('../../../target/comparison-fixture.json', import.meta.url), 'utf8'))
  }
  const pairs = [{ first: tone(440), second: tone(330) }, { first: tone(277), second: tone(392) }]
  return sequence.map((vote, index) => {
    const pair = { ...pairs[Number(index >= 4)] }
    if (['first', 'second', 'tie'].includes(vote)) {
      pair.reveal = {
        vote, first: { provider: index < 4 ? 'mock_b' : 'mock_a', wins: Number(vote === 'first') },
        second: { provider: index < 4 ? 'mock_a' : 'mock_b', wins: Number(vote === 'second') },
        ties: Number(index >= 3), samples: index < 4 ? 1 : 2,
      }
    }
    return { ...initial, version: index + 1, pair }
  })
}

function fixture(t) {
  const view = mount(t)
  const rows = receipts()
  const draft = { id, project_id: 'project', song_id: 'song', version_id: 'version', version_number: 1,
    revision: 2, head_revision: 1, song_title: 'Synthetic', project_name: 'Test', generation_id: null,
    direction: { title: 'Fixture', genre: 'pop' }, sections: [{ kind: 'verse', text: 'One' }] }
  const state = { rows, latest: initial, calls: [], writes: [], mutate: value => value }
  async function api(url, { method, body } = {}) {
    if (url === path) {
      state.calls.push(method ?? 'GET')
      if (!method) return structuredClone(state.latest)
      state.writes.push(JSON.parse(body))
      state.latest = rows[state.latest.version]
      return state.mutate(structuredClone(state.latest))
    }
    if (method) state.writes.push({ unexpected: url })
    if (url === '/api/generations/queue') return { queued_count: 0, queue_version: 0 }
    if (url === '/api/providers/status') return { revision: 1, providers: [] }
    return []
  }
  const render = () => view.render(h(DraftEditor, { api, draft, navigate: assert.fail }))
  const panel = () => view.container.findAll('SECTION').find(el => el.getAttribute('class') === 'provider-comparison')
  const text = () => panel().textContent
  const sources = () => panel().findAll('AUDIO').map(el => el.getAttribute('src') ?? el.src)
  return { ...view, state, render, text, panel, sources, reopen: async () => {
    await view.render(null)
    await render()
    await view.click('Open comparison')
  } }
}

test('provider comparison in English plays an anonymous pair, reveals votes, counts a tie and undoes without replacing audio', async t => {
  const { render, state, panel, text, sources, click, button, reopen } = fixture(t)
  await render()
  assert.match(text(), /Blind provider comparison.*R2/)
  assert.deepEqual(state.calls, [])
  await click('Open comparison')
  await click('Generate pair')
  assert.equal(panel().findAll('ARTICLE').length, 2)
  assert.deepEqual(panel().findAll('AUDIO').map(el => el.getAttribute('aria-label')), ['Option 1', 'Option 2'])
  const original = sources()
  assert.equal(original.length, 2)
  assert.ok(original.every(src => src.startsWith('data:audio/wav;base64,UklG')))
  assert.notEqual(original[0], original[1])
  assert.doesNotMatch(text() + JSON.stringify(panel().findAll().map(el => el.attributes)), /mock[ _][abc]|win rate|reversed/i)
  const [left, right] = panel().findAll('AUDIO')
  await act(async () => {
    await left.play()
    left.emit('play')
    await right.play()
    right.emit('play')
  })
  assert.equal(left.paused, true)
  assert.equal(right.paused, false)
  assert.deepEqual(state.calls, ['GET', 'POST'])
  await act(async () => {
    const pick = button('Vote for option 1')
    pick.emit('click')
    pick.emit('click')
  })
  assert.equal(state.writes.length, 2)
  const names = { mock_a: 'Mock A', mock_b: 'Mock B' }
  const first = state.rows[1].pair.reveal
  assert.ok(text().includes('Option 1 · ' + names[first.first.provider]))
  assert.ok(text().includes('Option 2 · ' + names[first.second.provider]))
  assert.match(text(), /Your vote · Option 1.*Win rate100%Samples1Wins1Losses0Ties0.*Win rate0%Samples1Wins0Losses1Ties0/)
  await reopen()
  assert.match(text(), /Your vote · Option 1/)
  await click('Undo vote')
  assert.deepEqual(sources(), original)
  assert.doesNotMatch(text(), /Mock|Your vote|Win rate|Undo vote/)
  await click('Tie')
  assert.match(text(), /Your vote · Tie/)
  assert.equal(text().split('Win rate0%Samples1Wins0Losses0Ties1').length, 3)
  await click('Next round')
  assert.doesNotMatch(text(), /Mock|Win rate/)
  const next = sources()
  await click('Vote for option 2')
  assert.match(text(), /Your vote · Option 2.*Win rate0%Samples2Wins0Losses1Ties1.*Win rate50%Samples2Wins1Losses0Ties1/)
  await click('Undo vote')
  await reopen()
  assert.deepEqual(sources(), next)
  assert.doesNotMatch(text(), /Mock|Win rate/)
  await click('Vote for option 1')
  assert.match(text(), /Your vote · Option 1.*Win rate50%Samples2Wins1Losses0Ties1.*Win rate0%Samples2Wins0Losses1Ties1/)
  assert.deepEqual(state.writes, sequence.map((action, version) => ({ revision: 2, version, action })))
})

test('provider comparison switches languages in place and blocks new rounds with unsaved edits', async t => {
  const { render, click, container, text, state, button } = fixture(t)
  await render()
  await click('Open comparison')
  await click('Generate pair')
  for (const lang of ['zh', 'zh-Hant', 'en']) {
    const copy = comparisonCopy[lang]
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(comparisonCopy.en).sort())
    assert.ok(Object.values(copy).every(value => value.trim()))
    await act(async () => {
      const select = container.findAll('SELECT')[0]
      select.value = lang === 'zh-Hant' ? 'zh-TW' : lang
      select.emit('change')
    })
    assert.ok(text().includes(copy.title))
    for (const label of [copy.voteFirst, copy.voteSecond, copy.tie]) button(label)
  }
  assert.deepEqual(state.calls, ['GET', 'POST'])
  await click('Vote for option 1')
  await act(async () => {
    const field = container.findAll('TEXTAREA')[0]
    field.value = 'New edit'
    field.emit('input')
  })
  assert.notEqual(button('Next round').getAttribute('disabled'), null)
  await click('Undo vote')
  assert.equal(state.writes.length, 3)
})

test('provider comparison recovers an uncertain vote by reading without replaying it', async t => {
  const { render, click, text, state } = fixture(t)
  await render()
  await click('Open comparison')
  await click('Generate pair')
  state.mutate = () => { throw new RequestError('Conflict', '冲突', 409) }
  await click('Vote for option 1')
  assert.match(text(), /round or draft changed/)
  assert.doesNotMatch(text(), /Vote for|Mock/)
  await click('Refresh comparison')
  assert.match(text(), /Your vote · Option 1/)
  assert.deepEqual(state.calls, ['GET', 'POST', 'POST', 'GET'])
})

test('provider comparison rejects leaked order, invalid audio, altered pairs and inconsistent tallies', () => {
  const [blind, voted, undone] = receipts()
  const valid = (value, previous, action) => isProviderComparison(value, id, 2, previous, action)
  assert.ok(valid(blind, initial, 'start'))
  assert.ok(valid(voted, blind, 'first'))
  assert.ok(valid(undone, voted, 'undo'))
  for (const patch of [{ reversed: false }, { provider: 'mock_a' }, { reveal: voted.pair.reveal },
    { second: blind.pair.first }, { first: 'https://invalid.example/' }, { first: 'A'.repeat(21392) }]) {
    assert.equal(valid({ ...blind, pair: { ...blind.pair, ...patch } }, initial, 'start'), false)
  }
  for (const patch of [{ draft_id: 'other' }, { revision: 3 }, { version: 4 }, { pair: null }]) {
    assert.equal(valid({ ...voted, ...patch }, blind, 'first'), false)
  }
  const { first, second, reveal } = voted.pair
  assert.equal(valid({ ...voted, pair: { first: second, second: first, reveal } }, blind, 'first'), false)
  for (const patch of [{ vote: 'second' }, { samples: 0 }, { ties: 1 }, { first: reveal.second }]) {
    assert.equal(valid({ ...voted, pair: { first, second, reveal: { ...reveal, ...patch } } }, blind, 'first'), false)
  }
})
