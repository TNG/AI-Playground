import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// BUILTIN\Users. The SID avoids a locale-specific group name.
const usersSid = 'S-1-5-32-545'
// FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | DELETE, i.e. icacls "M".
const modifyMask = 0x301bf

// (OI)(CI) is inherited by a file created in the folder. Shared installs keep uv's
// cache inside the shared tree, so the files uv hardlinks from it carry the grant too.
// No /T: changing the folder's DACL already propagates the grant to existing files,
// and a /T walk over a venv takes minutes and overflows spawnSync's output buffer.
export function usersModifyIcaclsArgs(dir: string): string[] {
  return [dir, '/grant', `*${usersSid}:(OI)(CI)M`, '/C']
}

/** Whether an SDDL string has an allow ACE giving BUILTIN\Users inheritable Modify. */
export function sddlGrantsInheritableUsersModify(sddl: string): boolean {
  for (const [, ace] of sddl.matchAll(/\(([^()]*)\)/g)) {
    const [type, flags, rights, , , sid] = ace.split(';')
    if (type !== 'A' || (sid !== 'BU' && sid !== usersSid)) continue
    if (!flags?.includes('OI') || !flags.includes('CI')) continue
    if (rights === 'FA' || rights === 'GA') return true
    if (/^0x[0-9a-f]+$/i.test(rights ?? '') && (parseInt(rights, 16) & modifyMask) === modifyMask) {
      return true
    }
  }
  return false
}

/** The folder's own DACL as SDDL, or null when it cannot be read. */
function readDirSddl(dir: string): string | null {
  let tmp: string | undefined
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-acl-'))
    const saved = path.join(tmp, 'acl.txt')
    const result = spawnSync('icacls', [dir, '/save', saved], { windowsHide: true })
    if (result.error || result.status !== 0) return null
    return fs.readFileSync(saved, 'utf16le')
  } catch {
    return null
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  }
}

/**
 * Best-effort. Used while seeding, before the logger exists. No-op off Windows, and
 * when the folder already carries (usually inherits) the grant.
 */
export function ensureUsersModifySync(dir: string): boolean {
  if (process.platform !== 'win32') return true
  const sddl = readDirSddl(dir)
  if (sddl !== null && sddlGrantsInheritableUsersModify(sddl)) return true
  const result = spawnSync('icacls', usersModifyIcaclsArgs(dir), { windowsHide: true })
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return true
  if (result.error || result.status !== 0) {
    const detail =
      result.error?.message ?? result.stderr?.toString().trim() ?? `exit ${result.status}`
    console.error(`[aipg] could not grant all users write access on ${dir}: ${detail}`)
    return false
  }
  return true
}
