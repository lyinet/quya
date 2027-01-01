import { kinds } from './drafts'
import type { Section } from './drafts'
import { fusionCopy, geneFields } from './fusion'
import type { Language } from './language'
import type { VersionReuse } from './reuse'
import { blindWinRate, stars, versionCopy } from './versions'
import type { VersionNode } from './versions'

export interface ReleaseSheet extends Pick<VersionNode,
  'version_number' | 'is_release' | 'rating' | 'blind_wins' | 'blind_total'> {
  version_id: string
  song_title: string
  sections: Section[]
  genes: VersionReuse['genes']
}

// Titles and musical fields occupy a single line, including in Markdown with raw HTML enabled.
function inline(text: string) {
  return text.trim().replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()<>#+.!|~&@:$-]/g, '\\$&')
}

// A longer fence keeps even Markdown pasted into lyrics literal, with its line breaks intact.
function lyricsBlock(text: string) {
  const length = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length + 1), 3)
  const fence = '`'.repeat(length)
  return [fence, text.replace(/\r\n?/g, '\n'), fence].join('\n')
}

export function releaseMarkdown(sheet: ReleaseSheet, lang: Language = 'en') {
  const zh = lang === 'zh'
  const copy = versionCopy[lang]
  const title = inline(sheet.song_title ?? '') || (zh ? '未命名歌曲' : 'Untitled song')
  const rating = sheet.rating && stars.includes(sheet.rating) ? `${sheet.rating} / 5` : copy.unrated
  const rate = blindWinRate(sheet)
  let results = zh ? '暂无盲听战绩' : 'No blind results'
  if (rate !== null) {
    const percent = rate.toLocaleString(zh ? 'zh-CN' : 'en-US', { style: 'percent', maximumFractionDigits: 1 })
    results = `${percent} (${sheet.blind_wins} / ${sheet.blind_total})`
  }
  const lines = [
    `# ${zh ? '发布单' : 'Release sheet'} · ${title}`, '',
    `- **${copy.release}** · V${sheet.version_number}`,
    `- ${copy.rating} · ${rating}`,
    `- ${copy.winRate} · ${results}`,
  ]
  const genes: string[] = []
  for (const key of geneFields) {
    const value = sheet.genes?.[key]
    const text = Array.isArray(value) ? value.map(inline).filter(Boolean).join(zh ? '、' : ', ')
      : inline(value ?? '')
    if (text) genes.push(`- ${fusionCopy[lang][key]} · ${text}`)
  }
  if (genes.length) lines.push('', `## ${copy.genes}`, '', ...genes)

  lines.push('', zh ? '## 歌词' : '## Lyrics')
  const sections = sheet.sections?.filter(section => section.text?.trim()) ?? []
  if (!sections.length) lines.push('', zh ? '暂无已保存的歌词。' : 'No saved lyrics.')
  for (const { kind, text } of sections) {
    lines.push('', `### ${kinds[kind][zh ? 1 : 0]}`, '', lyricsBlock(text))
  }
  return lines.join('\n') + '\n'
}

export function downloadSheet(markdown: string, version: number) {
  const link = document.createElement('a')
  link.download = `quya-release-v${version}.md`
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
  try {
    link.href = url
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}
