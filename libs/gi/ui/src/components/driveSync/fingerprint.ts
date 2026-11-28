// Content identity of a backup, used to tell real edits apart from noise.
// `lastEdit` and view state change just by browsing, so they are ignored; so is
// the order of records, which depends on how storage happens to iterate.
const IGNORED_KEYS = new Set(['lastEdit', 'updateTime', 'optCharKey'])
const isIgnored = (key: string) =>
  IGNORED_KEYS.has(key) || key.startsWith('display_')

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([k, v]) => !isIgnored(k) && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

// Only the record lists themselves are order-independent; arrays inside a
// record (e.g. multi-target lists) keep their order.
function canonicalSlot(slot: Record<string, unknown>): string {
  return Object.entries(slot)
    .filter(([k]) => !isIgnored(k))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) =>
      Array.isArray(v)
        ? `${k}:${v.map(canonical).sort().join(',')}`
        : `${k}:${canonical(v)}`
    )
    .join(';')
}

// cyrb53: small, synchronous, and collision-safe enough for change detection.
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

export function fingerprint(backup: object): string {
  const slots = [1, 2, 3, 4].map((n) => {
    const slot = (backup as Record<string, unknown>)[`slot${n}`]
    return slot && typeof slot === 'object'
      ? canonicalSlot(slot as Record<string, unknown>)
      : ''
  })
  return hash(slots.join('|'))
}
