const INLINE_MEDIA_PATTERN = /^data:(?:image|audio|video)\/[^;,]+;base64,/i
const INLINE_MEDIA_PLACEHOLDER = '[inline media removed]'

export function stripInlineMedia(value: unknown): unknown {
  if (typeof value === 'string') {
    return INLINE_MEDIA_PATTERN.test(value) ? INLINE_MEDIA_PLACEHOLDER : value
  }
  if (Array.isArray(value)) return value.map(stripInlineMedia)
  if (value && typeof value === 'object') {
    const scrubbed: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) scrubbed[key] = stripInlineMedia(child)
    return scrubbed
  }
  return value
}
