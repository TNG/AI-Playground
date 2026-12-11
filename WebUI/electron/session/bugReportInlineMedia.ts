import { mapStrings } from './bugReportText'

const INLINE_MEDIA_PATTERN = /^data:(?:image|audio|video)\/[^;,]+;base64,/i
const INLINE_MEDIA_PLACEHOLDER = '[inline media removed]'

export function stripInlineMedia(value: unknown): unknown {
  return mapStrings(value, (text) =>
    INLINE_MEDIA_PATTERN.test(text) ? INLINE_MEDIA_PLACEHOLDER : text,
  )
}
