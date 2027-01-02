import type { GenerationHistoryLanguage } from './generations'
import type { EnergyPlan, Section, SectionArrangement } from './drafts'

const en = {
  title: 'Section energy', curve: 'Energy curve', level: 'Energy level', density: 'Instrument density',
  help: 'Each point represents one section. The line shows energy from 1 to 5. The bars show instrument density.',
  save: 'Apply the suggestions to update generation settings. Save the draft to keep the curve and applied settings.',
  scope: 'Undo restores the previous generation settings while this editor stays open.',
  unconfirmed: 'Could not confirm the saved draft and its arrangement. Your edits are still here. Try saving again.',
  sparse: 'Sparse', medium: 'Medium', dense: 'Dense',
  sparseTip: 'Leave room around one lead instrument.',
  mediumTip: 'Pair a rhythm part with a supporting texture.',
  denseTip: 'Spread bass, rhythm and accents across registers.',
  space: 'Let notes ring between phrases.', pulse: 'Keep a steady pulse under the vocal.',
  drive: 'Emphasize the backbeat to maintain momentum.',
  build: 'Shorten the rhythmic pattern to build tension.',
  lift: 'Accent the first downbeat for a clear lift.',
  drop: 'Soften the attack and leave a breath at the entrance.',
  layer: 'Stagger new parts to keep the pulse clear.',
  thin: 'Let the backing parts fall away in stages.',
  suggestion: 'Suggestion', plan: 'Plan', applied: 'Generation settings', none: 'Unset',
  pending: 'Sections to update', matched: 'Generation settings match the curve.',
  apply: 'Apply arrangement', undo: 'Undo arrangement',
}

export const sectionEnergyCopy = {
  en,
  zh: {
    title: '段落能量编排', curve: '能量曲线', level: '能量等级', density: '乐器密度',
    help: '每个点代表一个段落，折线显示 1 至 5 级能量，柱形显示乐器密度。',
    save: '保存草稿可保留曲线。应用建议会更新生成参数，生成前请先保存。',
    scope: '本次编辑中可撤销编排，恢复上一次的生成参数。',
    unconfirmed: '无法确认草稿和编排是否保存成功。修改仍在编辑器中，请再次保存。',
    sparse: '稀疏', medium: '适中', dense: '密集',
    sparseTip: '为一件主奏乐器留出空间。', mediumTip: '用节奏声部搭配一层和声铺底。',
    denseTip: '将低音、节奏和点缀分布在不同音区。',
    space: '在乐句之间留足余音。', pulse: '在人声下方保持稳定律动。', drive: '加强反拍以维持推进感。',
    build: '缩短节奏型，逐步增强张力。', lift: '突出第一拍的重音，拉开段落反差。',
    drop: '减轻起音，在进入段落时留一口气。', layer: '错开新增声部的进入时间，保持节拍清晰。',
    thin: '让伴奏声部依次淡出。',
    suggestion: '编排建议', plan: '计划', applied: '生成参数', none: '未设置',
    pending: '待更新段落数', matched: '生成参数与曲线一致。',
    apply: '应用编排建议', undo: '撤销编排',
  },
  'zh-Hant': {
    title: '段落能量編排', curve: '能量曲線', level: '能量等級', density: '樂器密度',
    help: '每個點代表一個段落，折線顯示 1 至 5 級能量，長條顯示樂器密度。',
    save: '儲存草稿可保留曲線。套用建議會更新產生參數，產生前請先儲存。',
    scope: '本次編輯中可復原編排，還原上一次的產生參數。',
    unconfirmed: '無法確認草稿和編排是否儲存成功。變更仍在編輯器中，請再次儲存。',
    sparse: '稀疏', medium: '適中', dense: '密集',
    sparseTip: '為一件主奏樂器留出空間。', mediumTip: '用節奏聲部搭配一層和聲鋪底。',
    denseTip: '將低音、節奏和點綴分布在不同音域。',
    space: '在樂句之間留足餘音。', pulse: '在人聲下方保持穩定律動。', drive: '加強反拍以維持推進感。',
    build: '縮短節奏型，逐步增強張力。', lift: '突出第一拍的重音，拉開段落反差。',
    drop: '減輕起音，在進入段落時留一口氣。', layer: '錯開新增聲部的進入時間，保持節拍清晰。',
    thin: '讓伴奏聲部依次淡出。',
    suggestion: '編排建議', plan: '計畫', applied: '產生參數', none: '未設定',
    pending: '待更新段落數', matched: '產生參數與曲線一致。',
    apply: '套用編排建議', undo: '復原編排',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>

export function describeEnergy(lang: GenerationHistoryLanguage, point?: EnergyPlan | SectionArrangement) {
  const c = sectionEnergyCopy[lang]
  if (!point) return c.none
  return [point.level + '/5', c[point.density], ...('cue' in point ? [c[point.cue]] : [])].join(' · ')
}

export function energySummary(lang: GenerationHistoryLanguage, section?: Section) {
  if (!section?.energy_plan && !section?.arrangement) return ''
  const c = sectionEnergyCopy[lang]
  return [c.plan, describeEnergy(lang, section.energy_plan), c.applied, describeEnergy(lang, section.arrangement)].join(' · ')
}
