import { createContext, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { RequestError, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  defaultProfilePath, deleteProfilePath, duplicateProfilePath, generationHistoryCopy, profileId, profileName, profileNameIssue,
  profileReference, profilesPath, profileSeconds, providerProfile, providerProfiles, readDefaultProfileId,
  readProfileCopies, readProviderProfiles, renameProfilePath, trimProfileName,
} from './generations'
import type { ProfileSelection } from './generations'

export const ProfileAccount = createContext<string | undefined>(undefined)
const profileKey = 'quya.providerProfile'
const builtIns: ProfileSelection[] = providerProfiles.map(provider_profile => ({ provider_profile }))
const copyFilters = ['all', 'default', 'selected'] as const
const copyOrders = ['originalOrder', 'nameAZ', 'defaultAndSelectedFirst'] as const

function savedProfile(key: string) {
  try {
    // Only S35's built-in preferences can migrate across accounts. Two users
    // may both have a Fast (copy) with the same ordinal.
    return window.localStorage.getItem(key) ?? providerProfile(window.localStorage.getItem(profileKey))
  } catch {
    return 'balanced'
  }
}

export function useProviderProfiles(api: RequestApi) {
  const account = useContext(ProfileAccount)
  const key = account ? `${profileKey}:${account}` : profileKey
  const [choice, setChoice] = useState(() => ({ id: savedProfile(key), manual: false }))
  const [defaultId, setDefaultId] = useState<string>()
  // A confirmed empty list remains searchable during a reload, even if that reload fails.
  const [confirmedCopies, setCopies] = useState<ProfileSelection[]>()
  const copies = confirmedCopies ?? []
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [reload, setReload] = useState(0)
  const [needsReload, setNeedsReload] = useState(false)
  const [operation, setOperation] = useState<'duplicate' | 'rename' | 'delete' | 'default'>('duplicate')
  const [confirming, setConfirming] = useState(false)
  // Retain the target through ambiguous receipts and failed read-only checks.
  const [deleteTarget, setDeleteTarget] = useState<ProfileSelection>()
  const [saved, setSaved] = useState<ProfileSelection>()
  const [draft, setDraft] = useState<string>()
  const [issue, setIssue] = useState<ReturnType<typeof profileNameIssue>>()
  // Async receipts must honor the latest choice, including switching away and back.
  const latestChoice = useRef(choice)
  const { run, busy, error, errorStatus, errorCode, clearError } = useAction()
  const rejectedName = operation === 'rename' && (errorStatus === 400 || errorStatus === 409)
  const load = useEffectEvent((signal: AbortSignal) => api<unknown>(profilesPath, { signal }))
  const acceptList = useEffectEvent(replaceCopies)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(readProviderProfiles).then(({ copies, defaultId }) => {
      if (signal.aborted) return
      acceptList(copies, defaultId)
      setDeleteTarget(undefined)
      setNeedsReload(false)
      setStatus('ready')
    }, () => {
      if (!signal.aborted) setStatus('failed')
    })
    return () => controller.abort()
  }, [reload])

  // Never send a stored copy number until the current account confirms it.
  const options = [...builtIns, ...copies]
  const selected: ProfileSelection = options.find(item => profileId(item) === choice.id) ??
    { provider_profile: providerProfile(choice.id.split(':')[0]) }

  function select(id: string, manual: boolean) {
    latestChoice.current = { id, manual }
    setChoice(latestChoice.current)
  }

  function choose(item: ProfileSelection, replacing?: string) {
    setConfirming(false)
    editName(undefined)
    const id = profileId(item)
    select(id, !replacing)
    try {
      // Automatic fallback is local if another tab has already saved a newer choice.
      if (!replacing || window.localStorage.getItem(key) === replacing) window.localStorage.setItem(key, id)
    } catch {
      // Keep the choice for this panel if the browser blocks storage.
    }
  }

  function replaceCopies(items: ProfileSelection[], nextDefault: string | undefined) {
    setCopies(items)
    setDefaultId(nextDefault)
    const { id, manual } = latestChoice.current
    const missing = id.includes(':') && !items.some(item => profileId(item) === id)
    // The account preference outranks browser storage, never a later user click.
    if (nextDefault && (!manual || missing)) {
      select(nextDefault, false)
    } else if (missing) {
      choose({ provider_profile: providerProfile(id.split(':')[0]) }, id)
    }
  }

  function removeCopy(id: string) {
    replaceCopies(copies.filter(c => profileId(c) !== id), defaultId === id ? undefined : defaultId)
  }

  function beginChange(next: typeof operation) {
    // run() clears the previous error. A new receipt cannot confirm the entire list.
    if (error && !rejectedName) setNeedsReload(true)
    setOperation(next)
    setSaved(undefined)
  }

  function setDefault() {
    const id = profileId(selected)
    if (id === defaultId || status !== 'ready' || busy || draft !== undefined || confirming || deleteTarget) return
    beginChange('default')
    void run(async signal => {
      const receipt = await api<unknown>(defaultProfilePath, {
        method: 'POST', redirect: 'error', signal, body: JSON.stringify(profileReference(selected)),
      }).catch((reason: unknown) => {
        // Another tab may have deleted the copy. A generic 404 proves nothing about it.
        if (!signal.aborted && selected.provider_profile_copy && reason instanceof RequestError &&
          reason.status === 404 && reason.code === 'profile_copy_not_found') {
          removeCopy(id)
        }
        throw reason
      })
      if (readDefaultProfileId(receipt) !== id) throw new TypeError('Unconfirmed default profile')
      return selected
    }, item => {
      // Mark the confirmed target without overriding a more recent selection.
      setDefaultId(id)
      setSaved(item)
    })
  }

  function duplicate() {
    if (status !== 'ready' || busy || draft !== undefined || confirming) return
    const version = latestChoice.current
    beginChange('duplicate')
    void run(async signal => {
      const response = await api<unknown>(duplicateProfilePath, {
        method: 'POST', signal, body: JSON.stringify(profileReference(selected)),
      })
      const [item] = readProfileCopies([response])
      if (item.provider_profile_name || item.provider_profile !== selected.provider_profile ||
        copies.some(c => profileId(c) === profileId(item))) {
        throw new TypeError('Unconfirmed profile copy')
      }
      return item
    }, item => {
      setCopies([...copies, item])
      // A later manual choice always wins over a slow duplicate response.
      if (latestChoice.current === version) choose(item)
      setSaved(item)
    })
  }

  function editName(value: string | undefined) {
    setSaved(undefined)
    setDraft(value)
    setIssue(undefined)
    if (rejectedName) clearError()
  }

  function rename() {
    if (!selected.provider_profile_copy || draft === undefined || busy || status !== 'ready') return
    const name = trimProfileName(draft)
    const id = profileId(selected)
    const invalid = profileNameIssue(name) ?? (copies.some(c =>
      profileId(c) !== id && c.provider_profile_name === name) ? 'profileNameTaken' : undefined)
    if (invalid) {
      setIssue(invalid)
      return
    }
    beginChange('rename')
    void run(async signal => {
      const response = await api<unknown>(renameProfilePath, {
        method: 'POST', signal, body: JSON.stringify({ ...profileReference(selected), name }),
      })
      const [item] = readProfileCopies([response])
      if (profileId(item) !== id || item.provider_profile_name !== name) {
        throw new TypeError('Unconfirmed profile rename')
      }
      return item
    }, item => {
      // Keep a later selection intact, even when the response arrives out of order.
      setCopies(current => current?.map(c => profileId(c) === id ? item : c))
      setDraft(undefined)
      setSaved(item)
    })
  }

  function confirmDelete() {
    if (!confirming || !selected.provider_profile_copy || busy || status !== 'ready') return
    setConfirming(false)
    setDeleteTarget(selected)
    beginChange('delete')
    void run(async signal => {
      const receipt = await api<Partial<ProfileSelection> & { deleted?: boolean }>(deleteProfilePath, {
        method: 'POST', redirect: 'error', signal, body: JSON.stringify(profileReference(selected)),
      })
      if (receipt?.deleted !== true || receipt.provider_profile !== selected.provider_profile ||
        receipt.provider_profile_copy !== selected.provider_profile_copy) {
        throw new TypeError('Unconfirmed profile deletion')
      }
      return selected
    }, item => {
      setDeleteTarget(undefined)
      removeCopy(profileId(item))
      setSaved(item)
    })
  }

  function retryLoad() {
    // A failed POST may have committed. Reconcile with a GET, retaining the
    // last confirmed choices until a complete list arrives.
    clearError()
    setConfirming(false)
    editName(undefined)
    setStatus('loading')
    setReload(value => value + 1)
  }

  // A late validation error belongs to the editor that submitted the name.
  function failureMessage(): ReturnType<typeof profileNameIssue> | 'duplicateFailed' | 'renameFailed' |
    'deleteProfileFailed' | 'defaultProfileFailed' | 'profileCopyMissing' {
    if (!error || (rejectedName && draft === undefined)) return
    if (operation === 'duplicate') return 'duplicateFailed'
    if (operation === 'delete' || operation === 'default') {
      if (errorStatus === 404 && errorCode === 'profile_copy_not_found') return 'profileCopyMissing'
      return operation === 'delete' ? 'deleteProfileFailed' : 'defaultProfileFailed'
    }
    if (errorStatus === 409) return 'profileNameTaken'
    if (errorStatus === 400) return 'invalidProfileName'
    return 'renameFailed'
  }
  const failure = failureMessage()
  const canReload = status === 'failed' || (status === 'ready' && !busy && (needsReload || !!failure))
  return { copies: confirmedCopies, selected, choose, duplicate, operation, saved, busy, status, retryLoad, defaultId, setDefault,
    awaitingDefault: status === 'loading' && !choice.manual,
    draft, editName, rename, issue: issue ?? failure, canReload, confirming, setConfirming, confirmDelete,
    deleteTarget, selectedPendingDeletion: !!deleteTarget && profileId(deleteTarget) === profileId(selected) }
}

export function ProfilePicker({ profiles, lang }: {
  profiles: ReturnType<typeof useProviderProfiles>, lang: keyof typeof generationHistoryCopy
}) {
  const copy = generationHistoryCopy[lang]
  const { copies, selected, busy, operation, draft, saved, issue, confirming, deleteTarget } = profiles
  const disabled = busy || profiles.status !== 'ready' || !!deleteTarget
  const selectedId = profileId(selected)
  const isDefault = profiles.defaultId === selectedId
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<typeof copyFilters[number]>('all')
  const [order, setOrder] = useState<typeof copyOrders[number]>('originalOrder')
  const search = useRef<HTMLInputElement>(null)
  const filterId = useId()
  const sortId = useId()
  const resultsId = useId()
  const retainedId = useId()
  const keyword = trimProfileName(query).toLowerCase()
  const filterLabels = { all: copy.allStatuses, default: copy.defaultOnly, selected: copy.selectedOnly }
  const counts = { all: 0, default: 0, selected: 0 }
  // Filter only the rendered copies. Selection, validation and submission use the full account list.
  const matches: ProfileSelection[] = []
  const retained: ProfileSelection[] = []
  for (const item of copies ?? []) {
    const id = profileId(item)
    const status = { all: true, default: id === profiles.defaultId, selected: id === selectedId }
    const nameMatches = !keyword || profileName(item, lang).toLowerCase().includes(keyword)
    // A single name match can be both the account default and the current selection.
    if (nameMatches) {
      for (const key of copyFilters) if (status[key]) counts[key]++
    }
    if (nameMatches && status[filter]) matches.push(item)
    else if (status.default || status.selected) retained.push(item)
  }
  // Both groups are local to this render. Stable ties keep the confirmed account order.
  if (order !== 'originalOrder') {
    const names = order === 'nameAZ' ? new Intl.Collator(lang, { sensitivity: 'accent', numeric: true }) : undefined
    const rank = (item: ProfileSelection) => {
      const id = profileId(item)
      return id === profiles.defaultId ? 0 : id === selectedId ? 1 : 2
    }
    const compare = (a: ProfileSelection, b: ProfileSelection) => names
      ? names.compare(profileName(a, lang), profileName(b, lang))
      : rank(a) - rank(b)
    matches.sort(compare)
    retained.sort(compare)
  }
  const emptyMessage = !copies?.length ? copy.noSavedCopies
    : filter === 'all' ? copy.noMatchingCopies : copy.noFilteredCopies
  const success = {
    rename: copy.profileRenamed, duplicate: copy.profileCreated, delete: copy.profileDeleted,
    default: copy.defaultProfileSaved,
  }
  const seconds = profileSeconds[selected.provider_profile]
  const promptId = useId()
  const hintId = useId()
  const errorId = useId()
  const invalid = issue === 'invalidProfileName' || issue === 'profileNameTaken'

  function profileButton(item: ProfileSelection) {
    const id = profileId(item)
    return (
      <button type="button" className="secondary-button" key={id}
        aria-pressed={selectedId === id} onClick={() => profiles.choose(item)}>
        {profileName(item, lang)}
        {profiles.defaultId === id && <span className="profile-default"> {copy.defaultProfile}</span>}
      </button>
    )
  }

  return (
    <fieldset className="generation-profiles" lang={lang}>
      <legend>{copy.profileChoice}</legend>
      <div>{builtIns.map(profileButton)}</div>
      {copies && (
        <>
          <div className="profile-search" role="search" aria-label={copy.searchCopies}>
            <label>{copy.searchCopies}
              <input type="search" ref={search} value={query} autoComplete="off" aria-describedby={resultsId}
                onChange={event => setQuery(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
                }} />
            </label>
            <button type="button" className="secondary-button" disabled={!query && filter === 'all'}
              onClick={() => {
                setQuery('')
                setFilter('all')
                search.current?.focus()
              }}>{filter === 'all' ? copy.clearCopySearch : copy.clearCopyFilters}</button>
          </div>
          <div className="profile-filters" role="group" aria-labelledby={filterId}>
            <span id={filterId}>{copy.filterCopies}</span>
            {copyFilters.map(key => (
              <button type="button" className="secondary-button" key={key}
                aria-pressed={filter === key} aria-describedby={resultsId} onClick={() => setFilter(key)}>
                {filterLabels[key]} · {counts[key]}
              </button>
            ))}
          </div>
          <div className="profile-sort" role="group" aria-labelledby={sortId}>
            <span id={sortId}>{copy.sortCopies}</span>
            {copyOrders.map(key => (
              <button type="button" className="secondary-button" key={key}
                aria-pressed={order === key} aria-describedby={resultsId} onClick={() => setOrder(key)}>
                {copy[key]}
              </button>
            ))}
          </div>
          <p id={resultsId} className="profile-results" role="status">
            {copy.matchingCopies} · {matches.length} / {copies.length}
            {!matches.length && ' · ' + emptyMessage}
          </p>
          {matches.length > 0 && <div>{matches.map(profileButton)}</div>}
          {retained.length > 0 && (
            <div className="profile-retained" role="group" aria-labelledby={retainedId}>
              <span id={retainedId}>{filter === 'all' ? copy.outsideCopySearch : copy.outsideCopyFilters}</span>
              {retained.map(profileButton)}
            </div>
          )}
        </>
      )}
      <div>
        <button type="button" className="secondary-button" onClick={profiles.setDefault}
          disabled={disabled || isDefault || draft !== undefined || confirming}>
          {busy && operation === 'default' ? copy.settingDefaultProfile : copy.setDefaultProfile}
        </button>
        <button type="button" className="secondary-button duplicate-profile" onClick={profiles.duplicate}
          disabled={disabled || draft !== undefined || confirming}>
          {busy && operation === 'duplicate' ? copy.duplicatingProfile : copy.duplicateProfile}
        </button>
        {selected.provider_profile_copy && draft === undefined && !confirming && (
          <>
            <button type="button" className="secondary-button" disabled={disabled}
              onClick={() => profiles.editName(selected.provider_profile_name ?? '')}>
              {copy.renameProfile}
            </button>
            <button type="button" className="secondary-button" disabled={disabled}
              onClick={() => profiles.setConfirming(true)}>
              {busy && profiles.selectedPendingDeletion ? copy.deletingProfile : copy.deleteProfile}
            </button>
          </>
        )}
      </div>
      <p>{selected.provider_profile_name && copy[selected.provider_profile] + ' · '}
        {copy.profileHint.replace('{seconds}', String(seconds))}</p>
      {confirming && (
        <div className="profile-delete" role="group" aria-labelledby={promptId}
          onKeyDown={event => {
            if (event.key === 'Escape') profiles.setConfirming(false)
          }}>
          <p id={promptId}>{copy.deleteProfilePrompt.replace('{name}', () => profileName(selected, lang))}
            {isDefault && ' ' + copy.deleteDefaultNotice}</p>
          <button type="button" className="secondary-button" autoFocus
            onClick={() => profiles.setConfirming(false)}>{copy.cancelDeleteProfile}</button>
          <button type="button" className="primary-button" disabled={disabled}
            onClick={profiles.confirmDelete}>{copy.confirmDeleteProfile}</button>
        </div>
      )}
      {draft !== undefined && (
        <>
          <div className="profile-rename">
            <label>{copy.profileLabel}
              <input type="text" value={draft} autoFocus disabled={disabled} autoComplete="off"
                placeholder={profileName(selected, lang)} aria-invalid={invalid}
                aria-describedby={invalid ? `${hintId} ${errorId}` : hintId}
                onChange={event => profiles.editName(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Enter' || event.key === 'Escape') {
                    event.preventDefault()
                    if (event.key === 'Enter') profiles.rename()
                    else profiles.editName(undefined)
                  }
                }} />
            </label>
            <button type="button" className="primary-button" disabled={disabled} onClick={profiles.rename}>
              {busy ? copy.renamingProfile : copy.saveProfile}
            </button>
            <button type="button" className="secondary-button" disabled={busy}
              onClick={() => profiles.editName(undefined)}>{copy.cancelRename}</button>
          </div>
          <p id={hintId}>{copy.profileNameHint}</p>
        </>
      )}
      {profiles.status === 'loading' && <p role="status">{copy.loadingCopies}</p>}
      {saved && <p role="status">{success[operation].replace('{name}', () => profileName(saved, lang))}</p>}
      {issue && <p id={errorId} role="alert">
        {deleteTarget && <strong>{profileName(deleteTarget, lang)} · </strong>}{copy[issue]}
      </p>}
      {profiles.status === 'failed' && <p role="alert">{copies ? copy.reloadCopiesFailed : copy.copiesFailed}</p>}
      {profiles.canReload && (
        <button type="button" className="secondary-button" onClick={profiles.retryLoad}>{copy.reloadCopies}</button>
      )}
    </fieldset>
  )
}
