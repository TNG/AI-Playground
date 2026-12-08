import os from 'os'
import path from 'path'

/**
 * The tests' own userData, with their own preferences, Sessions and media inside it: they assume
 * a fresh app, so a dev session's settings (a backend switched off, a version override, media
 * delegation off) must not reach them. Named, so it can be inspected or deleted.
 */
export const E2E_USER_DATA_DIR = path.join(
  process.platform === 'win32'
    ? (process.env.APPDATA ?? os.homedir())
    : path.join(os.homedir(), '.config'),
  'ai-playground-e2e',
)
