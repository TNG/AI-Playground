export type TextMapper = (text: string) => string
type EntryOverride = (key: string, child: unknown) => unknown

export const CYCLIC_VALUE = 'value refers to itself'

export function mapStrings(
  value: unknown,
  fn: TextMapper,
  override?: EntryOverride,
  ancestors: Set<object> = new Set(),
): unknown {
  if (typeof value === 'string') return fn(value)
  if (!value || typeof value !== 'object') return value
  if (ancestors.has(value)) throw new Error(CYCLIC_VALUE)
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((child) => mapStrings(child, fn, override, ancestors))
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        fn(key),
        override?.(key, child) ?? mapStrings(child, fn, override, ancestors),
      ]),
    )
  } finally {
    ancestors.delete(value)
  }
}

export function textLines(text: string): string[] {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

const HOME_PLACEHOLDER = '~'

export function homeScrubber(home: string): TextMapper {
  const parts = home.split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0) return (text) => text
  const escaped = parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const leading = /^[\\/]/.test(home) ? '[\\\\/]' : ''
  const pattern = new RegExp(`${leading}${escaped.join('[\\\\/]+')}(?![\\w-])`, 'gi')
  return (text) => text.replace(pattern, HOME_PLACEHOLDER)
}
