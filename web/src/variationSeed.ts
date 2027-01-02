export const maxSeed = 0xffffffff

export function parseSeed(value: string) {
  return /^[0-9]{1,10}$/.test(value) && Number(value) <= maxSeed ? Number(value) : null
}

// One local 32-bit sequence per request. Mixing before scaling keeps adjacent
// seeds useful even for a transformation that only needs a single draw.
export function seededIndex(seed: number) {
  let state = seed
  return (length: number) => {
    state = (state + 0x9e3779b9) >>> 0
    let x = Math.imul(state ^ (state >>> 16), 0x21f0aaad)
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
    return Math.floor(((x ^ (x >>> 15)) >>> 0) / 0x100000000 * length)
  }
}
