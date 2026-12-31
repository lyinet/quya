export type Language = 'en' | 'zh'

export function language(preference: string | null): Language {
  return preference === 'zh' ? 'zh' : 'en'
}

export const translations = {
  en: (...words: [string, string]) => words[0],
  zh: (...words: [string, string]) => words[1],
}
