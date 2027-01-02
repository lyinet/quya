import { useCallback, useState } from 'react'
import { Load } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { projectsPath, statsPath } from './projects'
import type { Project, ProjectLanguage } from './projects'
import { jobStates, metrics, statsCopy, validStats } from './projectStats'
import type { ProjectStats } from './projectStats'
import './projectStats.css'

type Props = { api: RequestApi, project: Project, lang: ProjectLanguage }
type SongSummary = { id: string, title: string }

function ProjectTime({ value, lang }: { value: string, lang: ProjectLanguage }) {
  const format = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })
  return <time dateTime={value}>{format.format(new Date(value))}</time>
}

export function ProjectStatsPanel({ api, project, lang, close }: Props & { close: () => void }) {
  const copy = statsCopy[lang]
  const [refresh, setRefresh] = useState(0)
  const id = project.id
  const validate = useCallback((value: unknown): value is ProjectStats => validStats(value, id), [id])
  const numbers = new Intl.NumberFormat(lang)
  return <section className="project-stats" aria-label={`${copy.stats} · ${project.name}`}>
    <div className="draft-head">
      <h4>{copy.stats} · {project.name}</h4>
      <button type="button" className="text-button" onClick={close}>{copy.close}</button>
    </div>
    <Load<ProjectStats> key={`${id}-${refresh}`} api={api} url={statsPath(id)} loading={copy.loading} validate={validate}
      errorCopy={{ failed: copy.readError, retry: copy.retry }}>
      {stats => <>
        {stats.song_count === 0 && <p role="status">{copy.empty}</p>}
        <dl className="project-totals">
          {metrics.map(key => <div key={key}>
            <dt>{copy[key]}</dt><dd>{numbers.format(stats[key])}</dd>
          </div>)}
        </dl>
        <h5>{copy.job_count}</h5>
        {stats.song_count > 0 && stats.job_count === 0 && <p role="status">{copy.noJobs}</p>}
        <dl className="project-totals job-states">
          {jobStates.map(key => <div key={key}>
            <dt>{copy[key]}</dt><dd>{numbers.format(stats[key])}</dd>
          </div>)}
        </dl>
        <p>{copy.note}</p>
        <div className="draft-line">
          <p>{copy.activity} · <ProjectTime value={stats.last_activity_at} lang={lang} /></p>
          <button type="button" className="text-button" onClick={() => setRefresh(value => value + 1)}>{copy.refresh}</button>
        </div>
      </>}
    </Load>
  </section>
}

export function ProjectDetails({ api, project, lang, close }: Props & { close: () => void }) {
  const [statsOpen, setStatsOpen] = useState(false)
  const [page, setPage] = useState(0)
  const copy = statsCopy[lang]
  const validDetail = useCallback((value: unknown): value is Project => {
    const detail = value as Project | undefined
    return detail?.id === project.id && detail.user_id === project.user_id &&
      typeof detail.name === 'string' && typeof detail.description === 'string' &&
      Number.isFinite(Date.parse(detail.created_at))
  }, [project.id, project.user_id])
  const path = `${projectsPath}/${project.id}`
  const list = `${path}/songs?limit=21&offset=${page * 20}`
  const errorCopy = { failed: copy.detailError, retry: copy.retry }
  return <section className="project-details" aria-label={copy.details}>
    <div className="draft-head">
      <h4>{copy.details}</h4>
      <button type="button" className="text-button" onClick={close}>{copy.closeDetails}</button>
    </div>
    <Load<Project> api={api} url={path} key={path} validate={validDetail} loading={copy.loadingDetails} errorCopy={errorCopy}>
      {detail => <>
        <strong>{detail.name}</strong>
        {detail.description && <p>{detail.description}</p>}
        <p>{copy.created} · <ProjectTime value={detail.created_at} lang={lang} /></p>
        {statsOpen
          ? <ProjectStatsPanel api={api} project={detail} lang={lang} close={() => setStatsOpen(false)} />
          : <button type="button" className="secondary-button" onClick={() => setStatsOpen(true)}>{copy.open}</button>}
        <h5>{copy.songList}</h5>
        <Load<SongSummary[]> api={api} url={list} key={list} loading={copy.loadingDetails} errorCopy={errorCopy}>
          {songs => <>
            {!songs.length && <p role="status">{copy.empty}</p>}
            <ul>{songs.slice(0, 20).map(song => <li key={song.id}>{song.title}</li>)}</ul>
            {page > 0 && <button type="button" className="text-button" onClick={() => setPage(page - 1)}>{copy.previousSongs}</button>}
            {songs.length > 20 && <button type="button" className="text-button" onClick={() => setPage(page + 1)}>{copy.nextSongs}</button>}
          </>}
        </Load>
      </>}
    </Load>
  </section>
}
