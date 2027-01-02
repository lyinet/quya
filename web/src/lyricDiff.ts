export interface LyricPair {
  a: readonly string[]
  b: readonly string[]
}

function isSectionList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(text => typeof text === 'string')
}

export function isLyricPair(value: unknown): value is LyricPair {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return 'a' in value && isSectionList(value.a) && 'b' in value && isSectionList(value.b)
}

export interface LyricLine {
  kind: 'added' | 'removed' | 'unchanged'
  text: string
  a?: number
  b?: number
}

// The diff emits removals before additions in each changed run. Align
// replacements within that run without shifting the next unchanged line.
export function sideBySide(rows: LyricLine[]) {
  const result: { left?: LyricLine, right?: LyricLine }[] = []
  let next = 0
  for (const row of rows) {
    if (row.kind === 'unchanged') {
      result.push({ left: row, right: row })
      next = result.length
    } else if (row.kind === 'removed') {
      result.push({ left: row })
    } else {
      if (next < result.length) result[next].right = row
      else result.push({ right: row })
      next++
    }
  }
  return result
}

function lines(sections: readonly string[]) {
  return sections.flatMap(text => text === '' ? [] : text.split(/\r\n?|\n/))
}

// LCS lengths against each prefix of B. Only the previous row is needed.
function lengths(a: string[], b: string[]) {
  const row = new Uint32Array(b.length + 1)
  for (const line of a) {
    let diagonal = 0
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]
      row[j] = line === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1])
      diagonal = above
    }
  }
  return row
}

// Hirschberg's algorithm finds unchanged lines without a full line-by-line matrix.
function commonLines(a: string[], b: string[]): string[] {
  if (!a.length || !b.length) return []
  if (a.length === 1) return b.includes(a[0]) ? a : []
  const mid = Math.floor(a.length / 2)
  const left = lengths(a.slice(0, mid), b)
  const right = lengths(a.slice(mid).reverse(), b.slice().reverse())
  let split = 0
  for (let j = 1; j <= b.length; j++) {
    if (left[j] + right[b.length - j] > left[split] + right[b.length - split]) split = j
  }
  return commonLines(a.slice(0, mid), b.slice(0, split))
    .concat(commonLines(a.slice(mid), b.slice(split)))
}

export function lyricDiff(pair: LyricPair): LyricLine[] {
  return diffItems(lines(pair.a), lines(pair.b))
}

export function diffItems(a: string[], b: string[]): LyricLine[] {
  const result: LyricLine[] = []
  let i = 0
  let j = 0
  function removed() {
    result.push({ kind: 'removed', text: a[i], a: i + 1 })
    i++
  }
  function added() {
    result.push({ kind: 'added', text: b[j], b: j + 1 })
    j++
  }
  function unchanged() {
    result.push({ kind: 'unchanged', text: a[i], a: i + 1, b: j + 1 })
    i++
    j++
  }
  while (i < a.length && a[i] === b[j]) unchanged()
  let endA = a.length
  let endB = b.length
  while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  // Emit each replacement as the removed A lines followed by the new B lines.
  for (const match of commonLines(a.slice(i, endA), b.slice(j, endB))) {
    while (a[i] !== match) removed()
    while (b[j] !== match) added()
    unchanged()
  }
  while (i < endA) removed()
  while (j < endB) added()
  while (i < a.length) unchanged()
  return result
}
