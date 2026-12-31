export type ProducerRoute = '/producers' | `/producers/${string}`

export function isProducerRoute(path: unknown): path is ProducerRoute {
  return typeof path === 'string' && /^\/producers(?:\/[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12})?$/.test(path)
}

export interface Direction {
  title: string
  genre: string
  mood: string
  instruments: string[]
  vocals: string
  perspective: string
}

export interface ProducerSession {
  session_id: string
  messages: { role: 'user' | 'assistant', content: string }[]
  directions: [Direction, Direction, Direction] | null
}

export interface ProducerSummary {
  session_id: string
  topic: string
}

export function chatPayload(text: string, sessionId?: string) {
  const message = text.trim()
  if (!message || [...message].length > 2000 || message.includes('\0')) {
    throw new Error('请填写 1 到 2000 个字符，不能含空字符')
  }
  return sessionId ? { session_id: sessionId, message } : { message }
}

export function directionText(direction: Direction, locale: 'en' | 'zh' = 'en') {
  if (locale === 'en') return [
    direction.title,
    `Genre · ${direction.genre}`,
    `Mood · ${direction.mood}`,
    `Instruments · ${direction.instruments.join(', ')}`,
    `Vocals · ${direction.vocals}`,
    `Perspective · ${direction.perspective}`,
  ].join('\n')
  return [
    `《${direction.title}》`,
    `曲风 ${direction.genre}`,
    `情绪 ${direction.mood}`,
    `乐器 ${direction.instruments.join('、')}`,
    `演唱 ${direction.vocals}`,
    `视角 ${direction.perspective}`,
  ].join('\n')
}
