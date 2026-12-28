import { useState } from 'react'
import { ServiceStatus } from './ServiceStatus'

function Album() {
  return (
    <div className="album" aria-hidden="true">
      <div className="record">
        <div className="label"><img src="/quya.svg" alt="" /></div>
      </div>
      <div className="sleeve">
        <svg viewBox="0 0 340 340" fill="none">
          <text x="22" y="88" fill="currentColor" fontFamily="Arial, sans-serif" fontSize="86" fontWeight="bold" letterSpacing="-7">Quya</text>
          <path fill="currentColor" d="M290 24q1 23 24 24-23 1-24 24-1-23-24-24 23-1 24-24Z"/>
          {Array.from({ length: 26 }, (_, i) => (
            <path key={i} stroke="currentColor" strokeWidth="1.6"
              d={`M-20 ${147+i*6} C100 ${8+i*13} 200 ${410-i*10} 360 ${138+i*3.9}`} />
          ))}
          <g fill="currentColor" fontFamily="monospace" fontSize="10" letterSpacing="1">
            <text x="23" y="315">QUYA STUDIO</text>
            <text x="317" y="315" textAnchor="end">VOL. 01</text>
          </g>
        </svg>
      </div>
    </div>
  )
}

function Features() {
  return (
    <section aria-label="产品预览" className="grid gap-4 md:grid-cols-2 lg:gap-6">
      <details>
        <summary>
          <svg className="assistant" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M8 25l-4 3 1.5-7A12 12 0 1 1 8 25Z" />
            <path d="M10 14v4m4-8v12m4-10v8m4-6v4" />
          </svg>
          <span><strong>半句</strong>陪你把零散的灵感写成歌的 AI 音乐制作人</span>
        </summary>
        <p>只记得一句歌词，或一段模糊的旋律？半句将从你的故事出发，和你一起推敲歌词、探索曲风，找到想听的那段副歌。</p>
      </details>
      <details>
        <summary>
          <svg className="studio" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M6 4v4m0 6v14M16 4v14m0 6v4M26 4v7m0 6v11" />
            <circle cx="6" cy="11" r="3" /><circle cx="16" cy="21" r="3" /><circle cx="26" cy="14" r="3" />
          </svg>
          <span><strong>Quya Studio</strong>从编曲到混音，细细打磨作品的专业工作室</span>
        </summary>
        <p>在规划中的工作台里，你可以对比不同编曲，调整节奏、乐器和人声。每次修改都会留下一个可回听的版本。</p>
      </details>
    </section>
  )
}

export function App() {
  const [dark, setDark] = useState(false)

  return (
    <div className="page min-h-svh" data-theme={dark ? 'dark' : 'light'}>
      <div className="mx-auto max-w-[1240px] px-5 sm:px-10 lg:px-14">
        <header className="flex items-center justify-between gap-2 py-6 sm:py-8">
          <div className="flex items-center gap-2 text-base font-bold tracking-tight sm:text-xl">
            <img className="w-8 sm:w-10" src="/quya.svg" alt="" />
            曲芽音乐 · Quya
          </div>
          <div className="flex items-center gap-3 sm:gap-6">
            <ServiceStatus />
            <button className="theme-switch" onClick={() => setDark(!dark)}
              aria-label={dark ? '切换至浅色模式' : '切换至深色模式'}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {dark
                  ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>
                  : <path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z" />}
              </svg>
            </button>
          </div>
        </header>
        <main className="pb-14">
          <section className="hero grid items-center md:grid-cols-2">
            <div>
              <div className="eyebrow flex items-center gap-3 text-sm font-semibold tracking-widest">
                <svg width="28" height="24" viewBox="0 0 28 24" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
                  <path d="M2 10v4m6-9v14M14 2v20m6-15v10m6-7v4" />
                </svg>
                AI 原生音乐创作工作室
              </div>
              <h1>让每一个灵感，<br />生长成<em>音乐。</em></h1>
              <p className="intro">从半句歌词、一段哼唱开始，和 AI 一起探索声音的可能，创作真正属于你的音乐。</p>
            </div>
            <Album />
          </section>
          <Features />
        </main>
      </div>
    </div>
  )
}
