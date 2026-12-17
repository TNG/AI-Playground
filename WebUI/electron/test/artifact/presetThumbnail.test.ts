import { beforeEach, describe, expect, it, vi } from 'vitest'

type FakeImage = {
  width: number
  height: number
  alpha: number
  empty?: boolean
}

const decoded = vi.hoisted(() => ({ next: null as FakeImage | null, count: 0 }))

function fakeNativeImage(image: FakeImage) {
  return {
    isEmpty: () => image.empty === true,
    getSize: () => ({ width: image.width, height: image.height }),
    resize: ({ width, height }: { width: number; height: number }) =>
      fakeNativeImage({ ...image, width, height }),
    toBitmap: () => {
      const bitmap = Buffer.alloc(image.width * image.height * 4, 0x80)
      for (let alpha = 3; alpha < bitmap.length; alpha += 4) bitmap[alpha] = image.alpha
      return bitmap
    },
    toPNG: () => Buffer.from(`png ${image.width}x${image.height}`),
    toJPEG: (quality: number) => Buffer.from(`jpeg ${image.width}x${image.height} q${quality}`),
  }
}

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => {
      decoded.count++
      return fakeNativeImage(decoded.next!)
    },
  },
}))

import { presetImageDataUri } from '../../artifact/presetThumbnail'
import { PRESET_THUMBNAIL_MAX_PX } from '@/lib/presetThumbnail.mts'

const original = Buffer.from('original bytes')
const base64 = (text: string) => Buffer.from(text).toString('base64')

let keySeq = 0
const freshKey = () => `image-${keySeq++}`

describe('presetImageDataUri', () => {
  beforeEach(() => {
    decoded.count = 0
  })

  it('keeps an image that already fits as it is', () => {
    decoded.next = { width: PRESET_THUMBNAIL_MAX_PX, height: 200, alpha: 255 }
    expect(presetImageDataUri(original, 'image/png', freshKey())).toBe(
      `data:image/png;base64,${original.toString('base64')}`,
    )
  })

  it('shrinks an opaque image to a JPEG whose longest side is the thumbnail size', () => {
    decoded.next = { width: 2048, height: 1024, alpha: 255 }
    expect(presetImageDataUri(original, 'image/png', freshKey())).toBe(
      `data:image/jpeg;base64,${base64(`jpeg ${PRESET_THUMBNAIL_MAX_PX}x192 q85`)}`,
    )
  })

  it('keeps transparency by shrinking to PNG', () => {
    decoded.next = { width: 1000, height: 2000, alpha: 0 }
    expect(presetImageDataUri(original, 'image/png', freshKey())).toBe(
      `data:image/png;base64,${base64(`png 192x${PRESET_THUMBNAIL_MAX_PX}`)}`,
    )
  })

  it('passes through a format nativeImage cannot decode', () => {
    decoded.next = { width: 0, height: 0, alpha: 255, empty: true }
    expect(presetImageDataUri(original, 'image/webp', freshKey())).toBe(
      `data:image/webp;base64,${original.toString('base64')}`,
    )
  })

  it('decodes each image once per cache key', () => {
    decoded.next = { width: 2048, height: 2048, alpha: 255 }
    const key = freshKey()
    const first = presetImageDataUri(original, 'image/png', key)
    expect(presetImageDataUri(original, 'image/png', key)).toBe(first)
    expect(decoded.count).toBe(1)
  })
})
