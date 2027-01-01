import { createContext, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  generationHistoryCopy, profileId, profileName, profileNameIssue, profileReference, profileSeconds,
  providerProfile, providerProfiles, readProfileCopies, trimProfileName,
} from './generations'
import type { ProfileSelection } from './generations'

export const ProfileAccount = createContext<string | undefined>(undefined)
const profileKey = 'quya.providerProfile'
const builtIns: ProfileSelection[] = providerProfiles.map(provider_profile => ({ provider_profile }))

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
  const [choice, setChoice] = useState(() => savedProfile(key))
  const [copies, setCopies] = useState<ProfileSelection[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [reload, setReload] = useState(0)
  const [needsReload, setNeedsReload] = useState(false)
  const [operation, setOperation] = useState<'duplicate' | 'rename'>('duplicate')
  const [saved, setSaved] = useState<ProfileSelection>()
  const [draft, setDraft] = useState<string>()
  const [issue, setIssue] = useState<ReturnType<typeof profileNameIssue>>()
  const changes = useRef(0)
  const { run, busy, error, errorStatus, clearError } = useAction()
  const rejectedName = operation === 'rename' && (errorStatus === 400 || errorStatus === 409)
  const load = useEffectEvent((signal: AbortSignal) => api<unknown>('/api/provider-profiles/copies', { signal }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(readProfileCopies).then(items => {
      if (signal.aborted) return
      setCopies(items)
      setNeedsReload(false)
      setStatus('ready')
    }, () => {
      if (!signal.aborted) setStatus('failed')
    })
    return () => controller.abort()
  }, [reload])

  // Never send a stored copy number until the current account confirms it.
  const options = [...builtIns, ...copies]
  const selected: ProfileSelection = options.find(item => profileId(item) === choice) ??
    { provider_profile: providerProfile(choice.split(':')[0]) }

  function choose(item: ProfileSelection) {
    changes.current++
    editName(undefined)
    const id = profileId(item)
    setChoice(id)
    try {
      window.localStorage.setItem(key, id)
    } catch {
      // Keep the choice for this panel if the browser blocks storage.
    }
  }

  function beginChange(next: typeof operation) {
    // run() clears the previous error. A new receipt cannot confirm the entire list.
    if (error && !rejectedName) setNeedsReload(true)
    setOperation(next)
    setSaved(undefined)
  }

  function duplicate() {
    if (status !== 'ready' || busy || draft !== undefined) return
    const version = changes.current
    beginChange('duplicate')
    void run(async signal => {
      const response = await api<unknown>('/api/provider-profiles/duplicate', {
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
      if (changes.current === version) choose(item)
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
      const response = await api<unknown>('/api/provider-profiles/rename', {
        method: 'POST', signal, body: JSON.stringify({ ...profileReference(selected), name }),
      })
      const [item] = readProfileCopies([response])
      if (profileId(item) !== id || item.provider_profile_name !== name) {
        throw new TypeError('Unconfirmed profile rename')
      }
      return item
    }, item => {
      // Keep a later selection intact, even when the response arrives out of order.
      setCopies(current => current.map(c => profileId(c) === id ? item : c))
      setDraft(undefined)
      setSaved(item)
    })
  }

  function retryLoad() {
    // A failed POST may have committed. Reconcile with a GET, retaining the
    // last confirmed choices until a complete list arrives.
    clearError()
    editName(undefined)
    setStatus('loading')
    setReload(value => value + 1)
  }

  // A late validation error belongs to the editor that submitted the name.
  const failure: ReturnType<typeof profileNameIssue> | 'duplicateFailed' | 'renameFailed' =
    !error || (rejectedName && draft === undefined) ? undefined : operation === 'duplicate' ? 'duplicateFailed'
      : errorStatus === 409 ? 'profileNameTaken' : errorStatus === 400 ? 'invalidProfileName' : 'renameFailed'
  const canReload = status === 'failed' || (status === 'ready' && !busy && (needsReload || !!failure))
  return { options, selected, choose, duplicate, operation, saved, busy, status, retryLoad,
    draft, editName, rename, issue: issue ?? failure, canReload }
}

export function ProfilePicker({ profiles, lang }: {
  profiles: ReturnType<typeof useProviderProfiles>, lang: keyof typeof generationHistoryCopy
}) {
  const copy = generationHistoryCopy[lang]
  const { selected, busy, operation, draft, saved, issue } = profiles
  const disabled = busy || profiles.status !== 'ready'
  const seconds = profileSeconds[selected.provider_profile]
  const hintId = useId()
  const errorId = useId()
  const invalid = issue === 'invalidProfileName' || issue === 'profileNameTaken'
  return (
    <fieldset className="generation-profiles" lang={lang}>
      <legend>{copy.profileChoice}</legend>
      <div>
        {profiles.options.map(item => (
          <button type="button" className="secondary-button" key={profileId(item)}
            aria-pressed={profileId(selected) === profileId(item)} onClick={() => profiles.choose(item)}>
            {profileName(item, lang)}
          </button>
        ))}
        <button type="button" className="secondary-button duplicate-profile" onClick={profiles.duplicate}
          disabled={disabled || draft !== undefined}>
          {busy && operation === 'duplicate' ? copy.duplicatingProfile : copy.duplicateProfile}
        </button>
        {selected.provider_profile_copy && draft === undefined && (
          <button type="button" className="secondary-button" disabled={disabled}
            onClick={() => profiles.editName(selected.provider_profile_name ?? '')}>
            {copy.renameProfile}
          </button>
        )}
      </div>
      <p>{selected.provider_profile_name && copy[selected.provider_profile] + ' · '}
        {copy.profileHint.replace('{seconds}', String(seconds))}</p>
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
      {saved && <p role="status">{(operation === 'rename' ? copy.profileRenamed : copy.profileCreated)
        .replace('{name}', () => profileName(saved, lang))}</p>}
      {issue && <p id={errorId} role="alert">{copy[issue]}</p>}
      {profiles.status === 'failed' && <p role="alert">{copy.copiesFailed}</p>}
      {profiles.canReload && (
        <button type="button" className="secondary-button" onClick={profiles.retryLoad}>{copy.reloadCopies}</button>
      )}
    </fieldset>
  )
}
