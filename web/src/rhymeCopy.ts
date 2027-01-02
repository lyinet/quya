import type { GenerationHistoryLanguage } from './generations'

const en = {
  find: 'Find rhymes', close: 'Close rhymes', heading: 'Rhyme suggestions',
  help: 'Select a word or place the cursor on a line to rhyme its ending.',
  invalid: 'Choose one word or a line with a Chinese or English ending.',
  empty: 'No local matches for this word. Try another word.',
  line: 'Line', exact: 'Same rhyme', near: 'Near rhyme',
  noun: 'Noun', verb: 'Verb', adjective: 'Adjective', adverb: 'Adverb', number: 'Numeral',
  replace: 'Replace with', save: 'Replace and save with',
  auto: 'Choose a word to replace and save a new revision.',
  pending: 'Replacing a word saves all pending draft edits, including the melody and alignment, in the new revision.',
  manual: 'Choose a word to replace it. Save the draft to record your changes.',
  limit: 'Dimmed words would exceed 4,000 characters in this section.',
  estimate: 'Local estimates use Mandarin readings and English spelling.',
}

export const rhymeCopy = {
  en,
  zh: {
    find: '找同韵词', close: '收起同韵词', heading: '同韵词推荐',
    help: '选中一个词，或将光标放在任意一行，按该行韵脚找词。',
    invalid: '请选中一个词，或选择以中文或英文结尾的歌词行。',
    empty: '本地词库没有匹配项，请换一个词。',
    line: '行', exact: '同韵', near: '近韵',
    noun: '名词', verb: '动词', adjective: '形容词', adverb: '副词', number: '数词',
    replace: '替换为', save: '替换并保存为',
    auto: '点选候选词即可替换并保存新修订。',
    pending: '替换时，所有待保存的草稿修改（含旋律和对齐设置）都会一起保存到新修订。',
    manual: '点选候选词即可替换，保存草稿后记录修改。',
    limit: '灰色候选词会使本段超过 4000 个字符。',
    estimate: '本地按普通话读音和英文拼写估算。',
  },
  'zh-Hant': {
    find: '找同韻詞', close: '收起同韻詞', heading: '同韻詞推薦',
    help: '選取一個詞，或將游標放在任一行，依該行韻腳找詞。',
    invalid: '請選取一個詞，或選擇以中文或英文結尾的歌詞行。',
    empty: '本機詞庫沒有符合的詞，請換一個詞。',
    line: '行', exact: '同韻', near: '近韻',
    noun: '名詞', verb: '動詞', adjective: '形容詞', adverb: '副詞', number: '數詞',
    replace: '替換為', save: '替換並儲存為',
    auto: '點選候選詞即可替換並儲存新修訂。',
    pending: '替換時，所有待儲存的草稿變更（含旋律和對齊設定）都會一併儲存到新修訂。',
    manual: '點選候選詞即可替換，儲存草稿後記錄變更。',
    limit: '灰色候選詞會使本段超過 4000 個字元。',
    estimate: '在本機依普通話讀音和英文拼字估算。',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>
