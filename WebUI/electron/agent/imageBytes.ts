// Names the image format a file holds from its leading bytes, never from its name or header.

export type ImageType = { mimeType: string; ext: string }

const JPEG: ImageType = { mimeType: 'image/jpeg', ext: 'jpg' }
const PNG: ImageType = { mimeType: 'image/png', ext: 'png' }
const GIF: ImageType = { mimeType: 'image/gif', ext: 'gif' }
const WEBP: ImageType = { mimeType: 'image/webp', ext: 'webp' }
const BMP: ImageType = { mimeType: 'image/bmp', ext: 'bmp' }
const AVIF: ImageType = { mimeType: 'image/avif', ext: 'avif' }

const startsWith = (bytes: Buffer, magic: string, at = 0) =>
  bytes.length >= at + magic.length && bytes.toString('latin1', at, at + magic.length) === magic

function isAvif(bytes: Buffer): boolean {
  if (bytes.length < 12 || !startsWith(bytes, 'ftyp', 4)) return false
  const boxEnd = Math.min(bytes.readUInt32BE(0), bytes.length)
  for (let at = 8; at + 4 <= boxEnd; at += 4) {
    if (at === 12) continue
    if (startsWith(bytes, 'avif', at) || startsWith(bytes, 'avis', at)) return true
  }
  return false
}

export function imageTypeOf(bytes: Buffer): ImageType | undefined {
  if (startsWith(bytes, '\xff\xd8\xff')) return JPEG
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return PNG
  if (startsWith(bytes, 'GIF')) return GIF
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return WEBP
  if (startsWith(bytes, 'BM')) return BMP
  if (isAvif(bytes)) return AVIF
  return undefined
}
