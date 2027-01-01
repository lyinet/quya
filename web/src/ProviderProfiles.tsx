import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  generationHistoryCopy, profileId, profileName, profileSeconds, providerProfile, providerProfiles, readProfileCopies,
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
  const [created, setCreated] = useState<ProfileSelection>()
  const changes = useRef(0)
  const { run, busy, error, clearError } = useAction()
  const load = useEffectEvent((signal: AbortSignal) => api<unknown>('/api/provider-profiles/copies', { signal }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(readProfileCopies).then(items => {
      if (signal.aborted) return
      setCopies(items)
      setStatus('ready')
    }, () => {
      if (!signal.aborted) setStatus('failed')
    })
    return () => controller.abort()
  }, [reload])

  // Never send a stored copy number until the current account confirms it.
  const options = [...builtIns, ...copies]
  const selected = options.find(item => profileId(item) === choice) ??
    { provider_profile: providerProfile(choice.split(':')[0]) }

  function choose(item: ProfileSelection) {
    changes.current++
    setCreated(undefined)
    // Keep read-only recovery available until the user checks the list or retries.
    const id = profileId(item)
    setChoice(id)
    try {
      window.localStorage.setItem(key, id)
    } catch {
      // Keep the choice for this panel if the browser blocks storage.
    }
  }

  function duplicate() {
    if (status !== 'ready' || busy) return
    const version = changes.current
    setCreated(undefined)
    void run(async signal => {
      const response = await api<unknown>('/api/provider-profiles/duplicate', {
        method: 'POST', signal, body: JSON.stringify(selected),
      })
      const [item] = readProfileCopies([response])
      if (item.provider_profile !== selected.provider_profile || copies.some(c => profileId(c) === profileId(item))) {
        throw new TypeError('Unconfirmed profile copy')
      }
      return item
    }, item => {
      setCopies([...copies, item])
      // A later manual choice always wins over a slow duplicate response.
      if (changes.current === version) choose(item)
      setCreated(item)
    })
  }

  function retryLoad() {
    // A failed POST may have committed. Reconcile with a GET, retaining the
    // last confirmed choices until a complete list arrives.
    clearError()
    setStatus('loading')
    setReload(value => value + 1)
  }

  return { options, selected, choose, duplicate, created, busy, error, status, retryLoad }
}

export function ProfilePicker({ profiles, lang }: {
  profiles: ReturnType<typeof useProviderProfiles>, lang: keyof typeof generationHistoryCopy
}) {
  const copy = generationHistoryCopy[lang]
  const { selected, busy, created } = profiles
  const seconds = profileSeconds[selected.provider_profile]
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
          disabled={busy || profiles.status !== 'ready'}>
          {busy ? copy.duplicatingProfile : copy.duplicateProfile}
        </button>
      </div>
      <p>{copy.profileHint.replace('{seconds}', String(seconds))}</p>
      {profiles.status === 'loading' && <p role="status">{copy.loadingCopies}</p>}
      {created && <p role="status">{copy.profileCreated.replace('{name}', profileName(created, lang))}</p>}
      {profiles.error && <p role="alert">{copy.duplicateFailed}</p>}
      {profiles.status === 'failed' && <p role="alert">{copy.copiesFailed}</p>}
      {(profiles.error || profiles.status === 'failed') && (
        <button type="button" className="secondary-button" onClick={profiles.retryLoad}>{copy.reloadCopies}</button>
      )}
    </fieldset>
  )
}
