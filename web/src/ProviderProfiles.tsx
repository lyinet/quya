import { createContext, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  deleteProfilePath, generationHistoryCopy, profileCopiesPath, profileId, profileName, profileNameIssue,
  profileReference, profileSeconds, providerProfile, providerProfiles, readProfileCopies, trimProfileName,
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
  const [operation, setOperation] = useState<'duplicate' | 'rename' | 'delete'>('duplicate')
  const [confirming, setConfirming] = useState(false)
  // Retain the target through ambiguous receipts and failed read-only checks.
  const [deleteTarget, setDeleteTarget] = useState<ProfileSelection>()
  const [saved, setSaved] = useState<ProfileSelection>()
  const [draft, setDraft] = useState<string>()
  const [issue, setIssue] = useState<ReturnType<typeof profileNameIssue>>()
  // Async receipts must honor the latest choice, including switching away and back.
  const latestChoice = useRef({ id: choice })
  const { run, busy, error, errorStatus, errorCode, clearError } = useAction()
  const rejectedName = operation === 'rename' && (errorStatus === 400 || errorStatus === 409)
  const load = useEffectEvent((signal: AbortSignal) => api<unknown>(profileCopiesPath, { signal }))
  const acceptList = useEffectEvent(replaceCopies)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(readProfileCopies).then(items => {
      if (signal.aborted) return
      acceptList(items)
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
  const selected: ProfileSelection = options.find(item => profileId(item) === choice) ??
    { provider_profile: providerProfile(choice.split(':')[0]) }

  function choose(item: ProfileSelection, replacing?: string) {
    setConfirming(false)
    editName(undefined)
    const id = profileId(item)
    latestChoice.current = { id }
    setChoice(id)
    try {
      // Automatic fallback is local if another tab has already saved a newer choice.
      if (!replacing || window.localStorage.getItem(key) === replacing) window.localStorage.setItem(key, id)
    } catch {
      // Keep the choice for this panel if the browser blocks storage.
    }
  }

  function replaceCopies(items: ProfileSelection[]) {
    setCopies(items)
    const { id } = latestChoice.current
    if (id.includes(':') && !items.some(item => profileId(item) === id)) {
      choose({ provider_profile: providerProfile(id.split(':')[0]) }, id)
    }
  }

  function beginChange(next: typeof operation) {
    // run() clears the previous error. A new receipt cannot confirm the entire list.
    if (error && !rejectedName) setNeedsReload(true)
    setOperation(next)
    setSaved(undefined)
  }

  function duplicate() {
    if (status !== 'ready' || busy || draft !== undefined || confirming) return
    const version = latestChoice.current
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
      replaceCopies(copies.filter(c => profileId(c) !== profileId(item)))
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
    'deleteProfileFailed' | 'profileCopyMissing' {
    if (!error || (rejectedName && draft === undefined)) return
    if (operation === 'duplicate') return 'duplicateFailed'
    if (operation === 'delete') {
      return errorStatus === 404 && errorCode === 'profile_copy_not_found' ? 'profileCopyMissing' : 'deleteProfileFailed'
    }
    if (errorStatus === 409) return 'profileNameTaken'
    if (errorStatus === 400) return 'invalidProfileName'
    return 'renameFailed'
  }
  const failure = failureMessage()
  const canReload = status === 'failed' || (status === 'ready' && !busy && (needsReload || !!failure))
  return { options, selected, choose, duplicate, operation, saved, busy, status, retryLoad,
    draft, editName, rename, issue: issue ?? failure, canReload, confirming, setConfirming, confirmDelete,
    deleteTarget, selectedPendingDeletion: !!deleteTarget && profileId(deleteTarget) === profileId(selected) }
}

export function ProfilePicker({ profiles, lang }: {
  profiles: ReturnType<typeof useProviderProfiles>, lang: keyof typeof generationHistoryCopy
}) {
  const copy = generationHistoryCopy[lang]
  const { selected, busy, operation, draft, saved, issue, confirming, deleteTarget } = profiles
  const disabled = busy || profiles.status !== 'ready' || !!deleteTarget
  const success = { rename: copy.profileRenamed, duplicate: copy.profileCreated, delete: copy.profileDeleted }
  const seconds = profileSeconds[selected.provider_profile]
  const promptId = useId()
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
          <p id={promptId}>{copy.deleteProfilePrompt.replace('{name}', () => profileName(selected, lang))}</p>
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
      {profiles.status === 'failed' && <p role="alert">{copy.copiesFailed}</p>}
      {profiles.canReload && (
        <button type="button" className="secondary-button" onClick={profiles.retryLoad}>{copy.reloadCopies}</button>
      )}
    </fieldset>
  )
}
