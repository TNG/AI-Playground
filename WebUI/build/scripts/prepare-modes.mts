/**
 * Stages `modes/` for the installer with every preset image shrunk to a WebP thumbnail.
 *
 * The sources stay full size in git (the preset updater checks `modes/` out by tag, and the app
 * shrinks those at load time); only the installer gets the staged copy, via build-config.json.
 */

import { cpSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import sharp from 'sharp'
import { PRESET_THUMBNAIL_MAX_PX } from '../../src/lib/presetThumbnail.mts'
import { BUILD_DIR, REPO_ROOT } from './build-paths.mts'

export const MODES_SOURCE_DIR = join(REPO_ROOT, 'modes')
export const MODES_STAGING_DIR = join(BUILD_DIR, 'modes')

const PRESET_IMAGE = /\.(png|jpe?g|webp)$/i
const WEBP_QUALITY = 82

function isPresetImage(path: string): boolean {
  return basename(dirname(path)) === 'presets' && PRESET_IMAGE.test(path)
}

function presetImages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return presetImages(path)
    return isPresetImage(path) ? [path] : []
  })
}

export async function prepareModes(): Promise<void> {
  rmSync(MODES_STAGING_DIR, { recursive: true, force: true })
  cpSync(MODES_SOURCE_DIR, MODES_STAGING_DIR, {
    recursive: true,
    filter: (source) => !isPresetImage(source),
  })

  let sourceBytes = 0
  let stagedBytes = 0
  const images = presetImages(MODES_SOURCE_DIR)
  for (const source of images) {
    const relativeSource = relative(MODES_SOURCE_DIR, source)
    const target = join(
      MODES_STAGING_DIR,
      dirname(relativeSource),
      `${basename(relativeSource, extname(relativeSource))}.webp`,
    )
    mkdirSync(dirname(target), { recursive: true })
    const info = await sharp(source)
      .resize({
        width: PRESET_THUMBNAIL_MAX_PX,
        height: PRESET_THUMBNAIL_MAX_PX,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toFile(target)
    sourceBytes += statSync(source).size
    stagedBytes += info.size
  }

  const mb = (bytes: number) => (bytes / 1e6).toFixed(1)
  console.log(
    `🖼️  staged modes/ with ${images.length} preset thumbnails: ` +
      `${mb(sourceBytes)} MB → ${mb(stagedBytes)} MB (${relative(REPO_ROOT, MODES_STAGING_DIR)})`,
  )
}
