import type { GenerationHistoryLanguage } from './generations'

const en = {
  title: 'Chord variations', empty: 'Add a chord to a lyric section to start.',
  help: 'Each chord lasts one bar. The same progression, mode, key and seed give the same variation. Each group of up to four bars in a section gets one change. Slash bass notes stay in place.',
  scope: 'Apply changes only the chords. Save the draft to keep them. Undo one step at a time before manually editing an affected chord list.',
  kind: 'Chord variation type', substitute: 'Common-tone substitution', borrow: 'Borrow from parallel minor',
  substituteHelp: 'Each substitute shares at least two chord tones with the original.',
  borrowHelp: 'Borrow triads from the natural minor scale with the same tonic as the selected major key.',
  key: 'Major key', seed: 'Chord seed', generate: 'Generate chord variation', next: 'Next chord seed',
  current: 'Original progression', candidate: 'Chord variation', changes: 'Changed chords',
  fit: 'Melody fit', measure: 'Share of accompanied melody time on chord tones.',
  noScore: 'No melody notes overlap the chords. You can still listen and apply the variation.',
  playCurrent: 'Play original progression', playCandidate: 'Play chord variation', stop: 'Stop chord preview',
  apply: 'Apply chord variation', undo: 'Undo chord variation', applied: 'Chord variations applied',
}

export const chordVariantCopy = {
  en,
  zh: {
    title: '和弦进行变体', empty: '先在歌词段落中添加和弦。',
    help: '每个和弦占一小节。相同的进行、模式、调性和种子会生成相同的变体。每段按四小节分组，每组改一处，末组不足四小节也算一组。保留斜线低音。',
    scope: '应用只修改和弦，保存草稿后保留。手动编辑相关和弦列表前，可逐步撤销。',
    kind: '和弦变体类型', substitute: '共同音替换', borrow: '同主音小调借用',
    substituteHelp: '替换和弦与原和弦至少有两个共同音。',
    borrowHelp: '从所选大调的同主音自然小调中借用三和弦。',
    key: '大调', seed: '和弦种子', generate: '生成和弦变体', next: '下一个和弦种子',
    current: '原和弦进行', candidate: '和弦变体', changes: '更改和弦数',
    fit: '旋律贴合度', measure: '在有和弦伴奏的旋律时长中，和弦内音所占的比例。',
    noScore: '旋律音符与和弦没有重叠，仍可试听并应用变体。',
    playCurrent: '试听原和弦进行', playCandidate: '试听和弦变体', stop: '停止和弦试听',
    apply: '应用和弦变体', undo: '撤销和弦变体', applied: '已应用和弦变体数',
  },
  'zh-Hant': {
    title: '和弦進行變體', empty: '先在歌詞段落中加入和弦。',
    help: '每個和弦占一小節。相同的進行、模式、調性和種子會產生相同的變體。每段按四小節分組，每組改一處，末組不足四小節也算一組。保留斜線低音。',
    scope: '套用只修改和弦，儲存草稿後保留。手動編輯相關和弦清單前，可逐步復原。',
    kind: '和弦變體類型', substitute: '共同音替換', borrow: '同主音小調借用',
    substituteHelp: '替換和弦與原和弦至少有兩個共同音。',
    borrowHelp: '從所選大調的同主音自然小調中借用三和弦。',
    key: '大調', seed: '和弦種子', generate: '產生和弦變體', next: '下一個和弦種子',
    current: '原和弦進行', candidate: '和弦變體', changes: '變更和弦數',
    fit: '旋律貼合度', measure: '在有和弦伴奏的旋律時長中，和弦內音所占的比例。',
    noScore: '旋律音符與和弦沒有重疊，仍可試聽並套用變體。',
    playCurrent: '試聽原和弦進行', playCandidate: '試聽和弦變體', stop: '停止和弦試聽',
    apply: '套用和弦變體', undo: '復原和弦變體', applied: '已套用和弦變體數',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>
