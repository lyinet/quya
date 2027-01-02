export const projectFiles = ['project.json', 'songs.json', 'versions.json', 'lyrics.json', 'generations.json'] as const
export type ProjectFile = { path: typeof projectFiles[number], records: number, bytes: number, sha256: string }

function check(valid: unknown): asserts valid {
  if (!valid) throw new TypeError('Invalid Quya project archive')
}

// Only accept the exact sequence of flat names supplied by the caller.
export function readTarEntries(bytes: Uint8Array<ArrayBuffer>, paths: readonly string[]) {
  const decode = new TextDecoder('utf-8', { fatal: true })
  let offset = 0
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  for (const path of paths) {
    const header = bytes.subarray(offset, offset + 512)
    const field = (start: number, end: number) => decode.decode(header.subarray(start, end))
    check(header.length === 512 && field(0, path.length) === path && !header.subarray(path.length, 100).some(Boolean))
    check(header[156] === 48 && field(257, 265) === 'ustar\x0000' &&
      !header.subarray(157, 257).some(Boolean) && !header.subarray(345).some(Boolean))
    const sum = header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0)
    check(field(148, 156) === sum.toString(8).padStart(6, '0') + '\0 ')
    const octal = field(124, 136)
    check(/^[0-7]{11}\0$/.test(octal))
    const size = Number.parseInt(octal, 8)
    const start = offset + 512
    offset = start + Math.ceil(size / 512) * 512
    check(size > 0 && offset <= bytes.length && !bytes.subarray(start + size, offset).some(Boolean))
    files.set(path, bytes.subarray(start, start + size))
  }
  check(bytes.length === offset + 1024 && !bytes.subarray(offset).some(Boolean))
  return files
}

type Row = Record<string, unknown>
// Only these fields have been checked by checkLinks. Consumers must validate
// any other metadata before using it in a release.
export type ProjectSnapshot = {
  project: { id: string, name: string }
  songs: { id: string, project_id: string, title: string }[]
  versions: (Row & { id: string, song_id: string, version_number: number,
    parent_version_id: string | null, generation_job_id: string | null })[]
  lyrics: (Row & { version_id: string, sections: unknown[] })[]
  jobs: (Row & { id: string, song_id: string, source_version_id: string | null, version_id: string | null })[]
}

function index(rows: Row[], field = 'id') {
  const result = new Map<string, Row>()
  for (const row of rows) {
    const id = row?.[field]
    check(typeof id === 'string' && id && !result.has(id))
    result.set(id, row)
  }
  return result
}

export function checkLinks(projectId: string, [project, songs, versions, lyrics, jobs]: Row[][]) {
  check(project[0]?.id === projectId && typeof project[0].name === 'string')
  const songMap = index(songs)
  const versionMap = index(versions)
  const jobMap = index(jobs)
  const versionNumbers = new Set<string>()
  index(lyrics, 'version_id')
  for (const song of songs) check(song.project_id === projectId && typeof song.title === 'string')
  for (const version of versions) {
    const { song_id, parent_version_id: parent, generation_job_id: job } = version
    check(typeof song_id === 'string' && songMap.has(song_id))
    const number = version.version_number
    check(typeof number === 'number' && Number.isSafeInteger(number) && number > 0)
    const key = `${song_id}:${number}`
    check(!versionNumbers.has(key))
    versionNumbers.add(key)
    check(parent === null || (typeof parent === 'string' && parent !== version.id && versionMap.get(parent)?.song_id === song_id))
    check(job === null || (typeof job === 'string' && jobMap.get(job)?.version_id === version.id))
  }
  // A pair of mutually referencing nodes passes simple existence checks.
  // Walk each branch once, without recursion on deep version trees.
  const resolved = new Set<Row>()
  for (const version of versions) {
    const branch = new Set<Row>()
    let node: Row | undefined = version
    while (node && !resolved.has(node)) {
      check(!branch.has(node))
      branch.add(node)
      node = typeof node.parent_version_id === 'string' ? versionMap.get(node.parent_version_id) : undefined
    }
    for (const item of branch) resolved.add(item)
  }
  for (const lyric of lyrics) {
    check(typeof lyric.version_id === 'string' && versionMap.has(lyric.version_id) && Array.isArray(lyric.sections))
  }
  for (const job of jobs) {
    const { song_id, source_version_id: source, version_id: output } = job
    check(typeof song_id === 'string' && songMap.has(song_id))
    check(source === null || (typeof source === 'string' && versionMap.get(source)?.song_id === song_id))
    check(output === null || (typeof output === 'string' && versionMap.get(output)?.song_id === song_id &&
      versionMap.get(output)?.generation_job_id === job.id))
  }
  return { project: project[0], songs, versions, lyrics, jobs } as ProjectSnapshot
}

export async function sha256(data: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  signal.throwIfAborted()
  const digest = await crypto.subtle.digest('SHA-256', data)
  signal.throwIfAborted()
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function readProjectArchive(blob: Blob, projectId: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  signal.throwIfAborted()
  const files = readTarEntries(bytes, [...projectFiles, 'manifest.json'])
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const manifest = JSON.parse(decoder.decode(files.get('manifest.json')))
  check(manifest?.format === 'quya-project' && manifest.version === 1 && manifest.project_id === projectId &&
    Array.isArray(manifest.files) && manifest.files.length === projectFiles.length)
  const documents: Row[][] = []
  for (const [i, path] of projectFiles.entries()) {
    const entry = manifest.files[i]
    const data = files.get(path)!
    check(entry?.path === path && entry.bytes === data.byteLength)
    check(entry.sha256 === await sha256(data, signal))
    const content = JSON.parse(decoder.decode(data))
    const rows = i === 0 ? [content] : content
    check(Array.isArray(rows) && entry.records === rows.length)
    documents.push(rows)
  }
  const snapshot = checkLinks(projectId, documents)
  return { entries: manifest.files as ProjectFile[], snapshot }
}

export async function verifyProjectArchive(blob: Blob, projectId: string, signal: AbortSignal): Promise<ProjectFile[]> {
  return (await readProjectArchive(blob, projectId, signal)).entries
}

export const exportCopy = {
  en: {
    open: 'Export project', close: 'Close export', loading: 'Preparing project archive…',
    checking: 'Checking files and SHA-256 hashes…', verified: 'All five files verified',
    manifest: 'View manifest', records: 'Records', bytes: 'Bytes',
    note: 'The TAR archive includes saved project data, songs, version trees, lyrics and generation records. Audio is excluded. Exporting costs no credits.',
    empty: 'This project has no songs. The archive includes project details and empty lists.',
    lyrics: 'Lyric snapshots', noVersions: 'No saved versions in this project.',
    noLyrics: 'No saved lyrics in this project.', noJobs: 'No generation records in this project.',
    unavailable: 'This project is unavailable. Refresh the project list.',
    failed: 'Could not prepare the archive. Try again.',
    invalid: 'The files do not match this project or its manifest. Download blocked.',
    unsupported: 'SHA-256 verification requires a secure browser context. Open the app over HTTPS or localhost.',
    refresh: 'Prepare a new archive', retry: 'Retry export', download: 'Download verified archive',
    started: 'TAR download started.', blocked: 'Could not start the download. Check browser permissions and try again.',
  },
  'zh-CN': {
    open: '导出项目', close: '关闭导出', loading: '正在打包项目…',
    checking: '正在核对文件和 SHA-256 校验值…', verified: '五份文件均已通过校验',
    manifest: '查看清单', records: '记录数', bytes: '字节数',
    note: 'TAR 包包含已保存的项目信息、歌曲、版本树、歌词和生成记录，不含音频。导出不消耗积分。',
    empty: '项目还没有歌曲。导出包会保留项目信息和空列表。',
    lyrics: '歌词快照数', noVersions: '此项目没有已保存的版本。',
    noLyrics: '此项目没有已保存的歌词。', noJobs: '此项目暂无生成记录。',
    unavailable: '项目不可用，请刷新项目列表。',
    failed: '项目打包失败，请重试。',
    invalid: '文件与当前项目或清单不一致，已阻止下载。',
    unsupported: 'SHA-256 校验需要安全的浏览器环境，请通过 HTTPS 或 localhost 打开应用。',
    refresh: '重新打包', retry: '重试导出', download: '下载已校验的项目包',
    started: '已开始下载 TAR 包。', blocked: '无法开始下载，请检查浏览器权限后重试。',
  },
  'zh-TW': {
    open: '匯出專案', close: '關閉匯出', loading: '正在封裝專案…',
    checking: '正在核對檔案與 SHA-256 校驗值…', verified: '五份檔案均已通過校驗',
    manifest: '檢視清單', records: '記錄數', bytes: '位元組數',
    note: 'TAR 封存檔包含已儲存的專案資訊、歌曲、版本樹、歌詞與生成記錄，不含音訊。匯出不消耗積分。',
    empty: '專案尚無歌曲。封存檔會保留專案資訊與空清單。',
    lyrics: '歌詞快照數', noVersions: '此專案沒有已儲存的版本。',
    noLyrics: '此專案沒有已儲存的歌詞。', noJobs: '此專案尚無生成記錄。',
    unavailable: '專案無法使用，請重新整理專案清單。',
    failed: '專案封裝失敗，請重試。',
    invalid: '檔案與目前專案或清單不符，已阻止下載。',
    unsupported: 'SHA-256 校驗需要安全的瀏覽器環境，請透過 HTTPS 或 localhost 開啟應用程式。',
    refresh: '重新封裝', retry: '重試匯出', download: '下載已校驗的專案封存檔',
    started: '已開始下載 TAR 封存檔。', blocked: '無法開始下載，請檢查瀏覽器權限後重試。',
  },
}
