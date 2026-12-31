import { useText } from './locale'
import type { Direction } from './producers'

// A saved direction is complete, but a manual version can supply just one field.
export function DirectionDetails({ item }: { item: Partial<Omit<Direction, 'title'>> }) {
  const t = useText()
  return (
    <dl>
      {item.genre && <><dt>{t('Genre', '曲风')}</dt><dd>{item.genre}</dd></>}
      {item.mood && <><dt>{t('Mood', '情绪')}</dt><dd>{item.mood}</dd></>}
      {item.instruments && <><dt>{t('Instruments', '乐器')}</dt><dd>{item.instruments.join(t(', ', '、'))}</dd></>}
      {item.vocals && <><dt>{t('Vocals', '演唱')}</dt><dd>{item.vocals}</dd></>}
      {item.perspective && <><dt>{t('Perspective', '视角')}</dt><dd>{item.perspective}</dd></>}
    </dl>
  )
}
