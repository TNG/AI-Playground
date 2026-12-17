import { nativeImage } from 'electron'
import { PRESET_THUMBNAIL_MAX_PX } from '@/lib/presetThumbnail.mts'

const JPEG_QUALITY = 85

const thumbnails = new Map<string, string>()

function dataUri(mimeType: string, buffer: Buffer): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`
}

function hasTransparency(bitmap: Buffer): boolean {
  for (let alpha = 3; alpha < bitmap.length; alpha += 4) {
    if (bitmap[alpha] !== 255) return true
  }
  return false
}

function shrink(buffer: Buffer, mimeType: string): string {
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) return dataUri(mimeType, buffer)
  const { width, height } = image.getSize()
  const longest = Math.max(width, height)
  if (longest <= PRESET_THUMBNAIL_MAX_PX) return dataUri(mimeType, buffer)
  const scale = PRESET_THUMBNAIL_MAX_PX / longest
  const resized = image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'best',
  })
  return hasTransparency(resized.toBitmap())
    ? dataUri('image/png', resized.toPNG())
    : dataUri('image/jpeg', resized.toJPEG(JPEG_QUALITY))
}

/**
 * A preset image as a data URI no larger than a thumbnail. The build shrinks the bundled presets
 * already; this covers the ones it never sees: the preset updater's checkout, user presets and the
 * dev tree. Every preset reload ships these to the renderer, so the original sizes cost there too.
 */
export function presetImageDataUri(buffer: Buffer, mimeType: string, cacheKey: string): string {
  const cached = thumbnails.get(cacheKey)
  if (cached) return cached
  const uri = shrink(buffer, mimeType)
  thumbnails.set(cacheKey, uri)
  return uri
}
