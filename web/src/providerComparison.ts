import type { GenerationHistoryLanguage } from './generations'

type Vote = 'first' | 'second' | 'tie'
export type ComparisonAction = 'start' | Vote | 'undo'
type Score = { provider: 'mock_a' | 'mock_b', wins: number }
type Reveal = { vote: Vote, first: Score, second: Score, ties: number, samples: number }
type Pair = { first: string, second: string, reveal?: Reveal }
export type ProviderComparison = { draft_id: string, revision: number, version: number, pair: Pair | null }

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key))
}

// The local simulator emits one second of 8 kHz mono 16-bit PCM with no metadata chunks.
function tone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 21392 || !/^[A-Za-z0-9+/]+$/.test(value)) return false
  const header = globalThis.atob(value.slice(0, 60))
  const pcm = new DataView(Uint8Array.from(header, c => c.charCodeAt(0)).buffer)
  return header.startsWith('RIFF') && pcm.getUint32(4, true) === 16036 && header.slice(8, 16) === 'WAVEfmt ' &&
    pcm.getUint32(16, true) === 16 && pcm.getUint16(20, true) === 1 && pcm.getUint16(22, true) === 1 &&
    pcm.getUint32(24, true) === 8000 && pcm.getUint32(28, true) === 16000 && pcm.getUint16(32, true) === 2 &&
    pcm.getUint16(34, true) === 16 && header.slice(36, 40) === 'data' && pcm.getUint32(40, true) === 16000
}

function score(value: unknown): value is Score {
  return record(value, ['provider', 'wins']) && (value.provider === 'mock_a' || value.provider === 'mock_b') &&
    count(value.wins)
}

function revealed(value: unknown): value is Reveal {
  if (!record(value, ['first', 'second', 'vote', 'ties', 'samples'])) return false
  const { first, second, vote, ties, samples } = value
  return score(first) && score(second) && first.provider !== second.provider && count(ties) && count(samples) &&
    first.wins + second.wins + ties === samples &&
    (vote === 'tie' ? ties > 0 : vote === 'first' ? first.wins > 0 : vote === 'second' && second.wins > 0)
}

export function isProviderComparison(value: unknown, draftId: string, revision: number,
  previous?: ProviderComparison, action?: ComparisonAction): value is ProviderComparison {
  if (!record(value, ['draft_id', 'revision', 'version', 'pair']) || value.draft_id !== draftId ||
    value.revision !== revision || !count(value.version) || (previous && value.version < previous.version)) return false
  const { pair } = value
  if (pair === null) return !action && (!previous || previous.pair === null)
  if (!value.version || !record(pair, ['first', 'second', 'reveal']) || !tone(pair.first) ||
    !tone(pair.second) || pair.first === pair.second || (pair.reveal !== undefined && !revealed(pair.reveal))) return false
  if (!action) return true
  if (!previous || value.version !== previous.version + 1) return false
  if (action === 'start') return !pair.reveal && (!previous.pair || !!previous.pair.reveal)
  if (!previous.pair || pair.first !== previous.pair.first || pair.second !== previous.pair.second) return false
  if (action === 'undo') return !!previous.pair.reveal && !pair.reveal
  return !previous.pair.reveal && pair.reveal?.vote === action
}

const en = {
  title: 'Blind provider comparison', open: 'Open comparison', close: 'Close comparison',
  intro: 'Compare two local test tones from the same saved draft. Each round shuffles the order and costs no credits.',
  dirty: 'Save your changes before starting a round.', start: 'Generate pair', next: 'Next round',
  first: 'Option 1', second: 'Option 2', voteFirst: 'Vote for option 1', voteSecond: 'Vote for option 2',
  tie: 'Tie', undo: 'Undo vote', chosen: 'Your vote', rate: 'Win rate', samples: 'Samples',
  wins: 'Wins', losses: 'Losses', ties: 'Ties',
  rules: 'Totals cover your drafts. A tie counts as one sample and no win for either provider.',
  final: 'Starting another round or saving a new revision ends the undo window.',
  pending: 'Updating comparison…', refresh: 'Refresh comparison',
  failed: 'Could not confirm the comparison. Refresh to check the latest vote.',
  conflict: 'The round or draft changed. Refresh the comparison or reopen the latest draft.',
}

export const comparisonCopy = {
  en,
  zh: {
    title: '供应商盲评对比台', open: '打开盲评', close: '关闭盲评',
    intro: '用同一份已保存草稿生成两段本地测试音。每轮随机排序，不消耗积分。',
    dirty: '请先保存修改，再开始新一轮。', start: '生成两份方案', next: '下一轮',
    first: '方案甲', second: '方案乙', voteFirst: '投给方案甲', voteSecond: '投给方案乙',
    tie: '平局', undo: '撤销投票', chosen: '你的选择', rate: '胜率', samples: '样本数',
    wins: '胜场', losses: '负场', ties: '平局数',
    rules: '统计汇总本账户各份草稿。平局给双方各计一个样本，均不计胜场。',
    final: '开始下一轮或保存新修订后，无法撤销本轮投票。',
    pending: '正在更新盲评…', refresh: '刷新盲评',
    failed: '无法确认盲评结果，请刷新核对最新投票。', conflict: '轮次或草稿已变更，请刷新盲评或重新打开最新草稿。',
  },
  'zh-Hant': {
    title: '供應商盲評對比台', open: '開啟盲評', close: '關閉盲評',
    intro: '用同一份已儲存的草稿產生兩段本機測試音。每輪隨機排序，不耗用點數。',
    dirty: '請先儲存變更，再開始新一輪。', start: '產生兩份方案', next: '下一輪',
    first: '方案甲', second: '方案乙', voteFirst: '投給方案甲', voteSecond: '投給方案乙',
    tie: '平手', undo: '撤銷投票', chosen: '你的選擇', rate: '勝率', samples: '樣本數',
    wins: '勝場', losses: '敗場', ties: '平手次數',
    rules: '統計涵蓋本帳號的各份草稿。平手時雙方各計一個樣本，均不計勝場。',
    final: '開始下一輪或儲存新修訂後，無法撤銷本輪投票。',
    pending: '正在更新盲評…', refresh: '重新整理盲評',
    failed: '無法確認盲評結果，請重新整理以核對最新投票。', conflict: '輪次或草稿已變更，請重新整理盲評或重新開啟最新草稿。',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>
