// Preserve array order, but ignore property order within objects, including
// objects inside arrays. Keep JSON null, an empty string and absence distinct.
function display(value: unknown) {
  return JSON.stringify(value, (_key, part) =>
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : part)
}

function flatten(params: Record<string, unknown>) {
  const fields = new Map<string, string>()
  function visit(value: unknown, path: string) {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
      for (const [key, child] of Object.entries(value)) {
        const name = /^\w+$/.test(key) ? (path ? '.' : '') + key : '[' + JSON.stringify(key) + ']'
        visit(child, path + name)
      }
    } else if (path) fields.set(path, display(value))
  }
  visit(params, '')
  return fields
}

export function parameterDiff(a: Record<string, unknown>, b: Record<string, unknown>) {
  const left = flatten(a)
  const right = flatten(b)
  const names = new Set([...left.keys(), ...right.keys()])
  return [...names].sort().map(name => ({
    name, a: left.get(name), b: right.get(name), changed: left.get(name) !== right.get(name),
  })).sort((x, y) => Number(y.changed) - Number(x.changed))
}
