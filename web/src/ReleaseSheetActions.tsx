import { useContext, useState } from 'react'
import { Locale, useText } from './locale'
import { downloadSheet, releaseMarkdown } from './releaseSheet'
import type { ReleaseSheet } from './releaseSheet'
import type { VersionNode } from './versions'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'

interface Props {
  api: RequestApi
  songId: string
  release?: VersionNode
  disabled: boolean
}

type SheetStatus = 'copied' | 'download' | 'blocked' | 'changed'

export function ReleaseSheetActions({ api, songId, release, disabled }: Props) {
  const lang = useContext(Locale)
  const t = useText()
  const { busy, run, error } = useAction()
  const [status, setStatus] = useState<SheetStatus>()
  const unavailable = !release || disabled || busy

  function exportSheet(action: 'copy' | 'download') {
    if (!release || unavailable) return
    setStatus(undefined)
    void run<SheetStatus>(async signal => {
      const sheet = await api<ReleaseSheet>(`/api/songs/${songId}/release-sheet`, { signal })
      signal.throwIfAborted()
      if (sheet.is_release !== true || sheet.version_id !== release.id
        || sheet.version_number !== release.version_number) return 'changed'
      const markdown = releaseMarkdown(sheet, lang)
      if (action === 'download') {
        downloadSheet(markdown, sheet.version_number)
        return 'download'
      }
      try {
        await navigator.clipboard.writeText(markdown)
        return 'copied'
      } catch {
        return 'blocked'
      }
    }, setStatus)
  }

  return <>
    <div className="version-toolbar">
      {release
        ? <strong>{t('Release sheet', '发布单')} · V{release.version_number}</strong>
        : <p>{t('Set a release to export a Markdown sheet.', '请先设定正式版，再导出 Markdown 发布单。')}</p>}
      <button type="button" disabled={unavailable} onClick={() => exportSheet('download')}>
        {t('Download Markdown', '下载 Markdown')}
      </button>
      <button type="button" disabled={unavailable} onClick={() => exportSheet('copy')}>
        {t('Copy Markdown', '复制 Markdown')}
      </button>
    </div>
    {busy && <p role="status">{t('Preparing release sheet…', '正在准备发布单…')}</p>}
    {status === 'copied' && <p role="status">{t('Release sheet copied.', '发布单已复制。')}</p>}
    {status === 'download' && <p role="status">{t('Download started.', '已开始下载。')}</p>}
    {status === 'blocked' && <p role="alert">{t('Could not copy. Try Download Markdown.', '复制失败，请尝试下载 Markdown。')}</p>}
    {(error || status === 'changed') && <p role="alert" className="form-error">
      {t('Release sheet unavailable. Reload versions and try again.', '发布单暂不可用，请重新加载版本后重试。')}
    </p>}
  </>
}
