import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** The label a prepared aiDAPTIV cache volume carries; it usually has no drive letter. */
export const AI_CACHE_VOLUME_LABEL = 'AI cache'

const PHISON_AI_CACHE_FIRMWARE_PREFIXES = ['EVFZ', 'EIFZ', 'ELFI0Z']
// The cache partition is typed as a Recovery partition, which is how the middleware finds it.
const RECOVERY_PARTITION_GPT_TYPE = '{de94bba4-06d1-4d40-a16a-bfd50179d6ac}'
// Windows' own recovery partition has the same type and can sit on the same disk; it tops out around 2 GB.
const MIN_UNLABELLED_CACHE_BYTES = 4 * 1024 ** 3

export function isPhisonAiCacheFirmware(firmware: unknown): boolean {
  if (typeof firmware !== 'string') return false
  const normalized = firmware.trim().toUpperCase()
  return PHISON_AI_CACHE_FIRMWARE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

export type AiCacheVolume = { root: string; totalBytes: number; freeBytes: number }

type VolumeRow = {
  Path?: string | null
  Label?: string | null
  Size?: number | null
  SizeRemaining?: number | null
  DiskNumber?: number | null
  GptType?: string | null
  IsBoot?: boolean | null
  IsSystem?: boolean | null
}
type DiskRow = { DeviceId?: string | number | null; FirmwareVersion?: string | null }

const asArray = <T>(value: T | T[] | null | undefined): T[] =>
  value == null ? [] : Array.isArray(value) ? value : [value]

/**
 * The labelled volume when there is one. Otherwise the largest Recovery-type partition on
 * a disk with aiDAPTIV firmware, for a machine whose volume was never given the label.
 */
export function pickAiCacheVolume(stdout: string): AiCacheVolume | null {
  let parsed: { volumes?: VolumeRow | VolumeRow[]; disks?: DiskRow | DiskRow[] }
  try {
    parsed = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  const volumes = asArray(parsed?.volumes).filter((row) => row.Path)
  const phisonDisks = new Set(
    asArray(parsed?.disks)
      .filter((disk) => isPhisonAiCacheFirmware(disk.FirmwareVersion))
      .map((disk) => Number(disk.DeviceId)),
  )
  const labelled = volumes.filter((row) => row.Label === AI_CACHE_VOLUME_LABEL)
  const unlabelled = volumes.filter(
    (row) =>
      row.GptType?.toLowerCase() === RECOVERY_PARTITION_GPT_TYPE &&
      !row.IsBoot &&
      !row.IsSystem &&
      (row.Size ?? 0) >= MIN_UNLABELLED_CACHE_BYTES &&
      phisonDisks.has(Number(row.DiskNumber)),
  )
  const candidates = labelled.length > 0 ? labelled : unlabelled
  const row = candidates.sort((a, b) => (b.Size ?? 0) - (a.Size ?? 0))[0]
  if (!row?.Path) return null
  return {
    root: row.Path.endsWith('\\') ? row.Path : `${row.Path}\\`,
    totalBytes: row.Size ?? 0,
    freeBytes: row.SizeRemaining ?? 0,
  }
}

// Get-Volume also sees a cache namespace shipped as a dynamic disk, which Get-Partition does not.
const FIND_VOLUME_SCRIPT = [
  `$ErrorActionPreference = 'SilentlyContinue'`,
  `$ProgressPreference = 'SilentlyContinue'`,
  `$volumes = @(Get-Volume | Where-Object { $_.FileSystemLabel -eq '${AI_CACHE_VOLUME_LABEL}' } | ForEach-Object { [pscustomobject]@{ Path = $_.Path; Label = $_.FileSystemLabel; Size = $_.Size; SizeRemaining = $_.SizeRemaining } })`,
  `$disks = @()`,
  `if ($volumes.Count -eq 0) {`,
  `  $disks = @(Get-PhysicalDisk | Select-Object DeviceId, FirmwareVersion)`,
  `  $volumes = @(Get-Partition | ForEach-Object { $p = $_; $v = $p | Get-Volume; if ($v) { [pscustomobject]@{ Path = $v.Path; Label = $v.FileSystemLabel; Size = $v.Size; SizeRemaining = $v.SizeRemaining; DiskNumber = $p.DiskNumber; GptType = $p.GptType; IsBoot = $p.IsBoot; IsSystem = $p.IsSystem } } })`,
  `}`,
  `[pscustomobject]@{ volumes = $volumes; disks = $disks } | ConvertTo-Json -Compress -Depth 4`,
].join('\n')

// Node cannot statfs the root of a volume addressed by GUID, only a folder inside it.
async function readVolumeSizes(root: string): Promise<Omit<AiCacheVolume, 'root'> | null> {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('$')) continue
      const stat = await fs.statfs(path.join(root, entry.name)).catch(() => null)
      if (stat) return { totalBytes: stat.blocks * stat.bsize, freeBytes: stat.bavail * stat.bsize }
    }
  } catch {
    // The volume went away; fall through to a fresh lookup.
  }
  return null
}

let knownVolume: AiCacheVolume | null = null

/** The lookup costs a PowerShell start, so the volume is found once and only re-measured after. */
export async function findAiCacheVolume(): Promise<AiCacheVolume | null> {
  if (process.platform !== 'win32') return null
  if (knownVolume) {
    const sizes = await readVolumeSizes(knownVolume.root)
    if (sizes) return (knownVolume = { ...knownVolume, ...sizes })
  }
  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(FIND_VOLUME_SCRIPT, 'utf16le').toString('base64'),
    ],
    { timeout: 30000, windowsHide: true },
  )
  return (knownVolume = pickAiCacheVolume(stdout))
}
