import { createContext, useContext } from 'react'
import { translations } from './language'
import type { Language } from './language'

export const Locale = createContext<Language>('en')

export function useText() {
  return translations[useContext(Locale)]
}
