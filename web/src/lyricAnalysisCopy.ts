import type { GenerationHistoryLanguage } from './generations'

const en = {
  title: 'Rhyme & rhythm', language: 'Analysis language', analyze: 'Analyze lyrics', busy: 'Analyzing…',
  retry: 'Retry analysis', close: 'Hide analysis', failed: 'Could not analyze these lyrics. Please try again.',
  empty: 'Write a line to start. You can analyze unsaved edits.',
  limits: 'Use up to 512 lyric lines and 4,000 characters per section.',
  note: 'Estimates use Mandarin readings and English spelling. Each number points to a section and line.',
  regularity: 'Rhythm regularity', typical: 'Typical syllables per line', groups: 'Rhyme groups',
  solo: 'Add another line to compare rhythm.', group: 'Group', chars: 'chars', syllables: 'syllables',
  suggestions: 'Suggestions', clear: 'No changes suggested. Try reading the lines aloud.',
  repeat: 'Repeats {ref}. Keep it for a refrain or vary the wording.',
  near_repeat: 'Similar to {ref}. Try a different image or verb.',
  shorten: 'Try cutting a few syllables to get closer to {target}.',
  extend: 'Try adding a detail to get closer to {target} syllables.',
  unpaired: 'This ending stands alone. Try matching it with another line.',
}
export type AnalysisCopy = typeof en

export const analysisCopy = {
  en,
  zh: {
    title: '韵脚与节奏', language: '分析语言', analyze: '分析歌词', busy: '正在分析…',
    retry: '重试分析', close: '收起分析', failed: '歌词分析失败，请重试。',
    empty: '写下一行歌词即可开始分析，无需先保存。',
    limits: '最多分析 512 行有效歌词，每段最多 4000 字符。',
    note: '韵脚与音节按普通话读音和英文拼写估算。编号依次为段号和行号。',
    regularity: '节奏整齐度', typical: '每行音节中位数', groups: '押韵组数',
    solo: '再写一行即可对比节奏。', group: '押韵组', chars: '字', syllables: '音节',
    suggestions: '修改建议', clear: '暂无修改建议，可以朗读一遍听听节奏。',
    repeat: '与 {ref} 重复。可保留作副歌，或调整措辞。',
    near_repeat: '与 {ref} 相似。试试换一个意象或动词。',
    shorten: '可删减几个音节，让这一行更接近 {target} 个音节。',
    extend: '可补充一个细节，让这一行更接近 {target} 个音节。',
    unpaired: '这个韵脚还未成组，可在另一行尝试同韵结尾。',
  },
  'zh-Hant': {
    title: '韻腳與節奏', language: '分析語言', analyze: '分析歌詞', busy: '正在分析…',
    retry: '重試分析', close: '收起分析', failed: '歌詞分析失敗，請重試。',
    empty: '寫下一行歌詞即可開始分析，無需先儲存。',
    limits: '最多分析 512 行有效歌詞，每段最多 4000 個字元。',
    note: '韻腳與音節按普通話讀音和英文拼寫估算。編號依序為段號和行號。',
    regularity: '節奏整齊度', typical: '每行音節中位數', groups: '押韻組數',
    solo: '再寫一行即可比較節奏。', group: '押韻組', chars: '字', syllables: '音節',
    suggestions: '修改建議', clear: '暫無修改建議，可以朗讀一遍聽聽節奏。',
    repeat: '與 {ref} 重複。可保留作副歌，或調整措辭。',
    near_repeat: '與 {ref} 相似。試試換一個意象或動詞。',
    shorten: '可刪減幾個音節，讓這一行更接近 {target} 個音節。',
    extend: '可補充一個細節，讓這一行更接近 {target} 個音節。',
    unpaired: '這個韻腳還未成組，可在另一行嘗試同韻結尾。',
  },
} satisfies Record<GenerationHistoryLanguage, AnalysisCopy>
