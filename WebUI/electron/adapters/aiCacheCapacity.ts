import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import type { AiCacheEntry, AiCacheEntryType } from '@/types/aiCacheIpc'

/**
 * Each aiDAPTIV engine's own cache tool, answering in the same JSON:
 *
 *   llama-server capacity info                                    (NXWXB309 on, on stdout)
 *   llama-server capacity delete --type weight|kv_cache --model NAME
 *                                [--folder-name NAME] [--force-delete]
 *   sd-server GetCapacityInfo --output FILE                       (NXWIH602 on, in FILE)
 *   sd-server DeleteCapacity --type weight --model NAME --output FILE
 *
 * The tool is the only thing that knows the layout of its store (`<volume>\inference`,
 * `<volume>\DiT`), which model a cache belongs to, and whether a running server holds it.
 */
export type CapacityTool = { exe: string; offloadPath?: string } & (
  { engine: 'llm'; debugLogPath: string } | { engine: 'dit' }
)

export type CapacityEntry = {
  /** The tool that listed it, and so the one that deletes it. */
  tool: CapacityTool
  type: AiCacheEntryType
  /** The exact string `--model` takes; llama-server's is `<hash>+<model file name>`. */
  model: string
  /** Empty for the default (dynamic) KV cache; otherwise the lock folder that pins it. */
  folderName: string
  locked: boolean
  megabytes: number
  deletable: boolean
}

const COMMANDS = {
  llm: { info: ['capacity', 'info'], delete: ['capacity', 'delete'] },
  dit: { info: ['GetCapacityInfo'], delete: ['DeleteCapacity'] },
}

// Per-file results of a delete: 3 means a running server holds the file.
const STATUS_OK = 0
const STATUS_IN_USE = 3

const StatusSchema = z.array(z.object({ status: z.number() }))
const InfoSchema = z.object({
  status: StatusSchema,
  info_list: z.array(
    z.object({
      type: z.string(),
      info: z.array(
        z.object({
          model: z.string(),
          capacity: z.number(),
          deletable: z.boolean().default(true),
          static: z.boolean().default(false),
          folder_name: z.string().default(''),
        }),
      ),
    }),
  ),
})
const DeleteSchema = z.object({ status: StatusSchema, deleted_size: z.number().default(0) })

/** llama-server prints its middleware log lines on stdout too; the answer is the last JSON line. */
function lastJsonLine(output: string): unknown {
  const line = output
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .findLast((candidate) => candidate.startsWith('{'))
  if (!line) return undefined
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** Null when the output is not a successful listing, e.g. from a build without the tool. */
export function parseCapacityInfo(output: string, tool: CapacityTool): CapacityEntry[] | null {
  const parsed = InfoSchema.safeParse(lastJsonLine(output))
  if (!parsed.success || parsed.data.status.some((entry) => entry.status !== STATUS_OK)) return null
  return parsed.data.info_list.flatMap(({ type, info }) =>
    type === 'kv_cache' || type === 'weight'
      ? info.map((entry) => ({
          tool,
          type,
          model: entry.model,
          folderName: entry.folder_name,
          locked: entry.static,
          megabytes: entry.capacity,
          deletable: entry.deletable,
        }))
      : [],
  )
}

export type CapacityDeleteOutcome = { deleted: boolean; inUse: boolean; megabytes: number }

export function parseCapacityDelete(output: string): CapacityDeleteOutcome {
  const parsed = DeleteSchema.safeParse(lastJsonLine(output))
  if (!parsed.success) return { deleted: false, inUse: false, megabytes: 0 }
  const statuses = parsed.data.status.map((entry) => entry.status)
  return {
    deleted: statuses.every((status) => status === STATUS_OK),
    inUse: statuses.includes(STATUS_IN_USE),
    megabytes: parsed.data.deleted_size,
  }
}

/** llama-server protects a lock folder: it refuses one without its name and `--force-delete`. */
export function capacityDeleteArgs(entry: CapacityEntry): string[] {
  return [
    ...COMMANDS[entry.tool.engine].delete,
    '--type',
    entry.type,
    '--model',
    entry.model,
    ...(entry.tool.engine === 'llm' && entry.locked
      ? ['--folder-name', entry.folderName, '--force-delete']
      : []),
  ]
}

function capacityEntryId({ tool, type, folderName, model }: CapacityEntry): string {
  return JSON.stringify([tool.engine, tool.offloadPath ?? '', type, folderName, model])
}

const MEGABYTE = 1024 * 1024

function modelName({ tool, model }: CapacityEntry): string {
  if (tool.engine !== 'llm') return model
  const [hash, ...name] = model.split('+')
  const fileName = name.join('+')
  // A cache written before the middleware recorded names reports `<hash>+unknown`.
  return fileName && fileName !== 'unknown' ? fileName : hash
}

export function toAiCacheEntry(entry: CapacityEntry): AiCacheEntry {
  return {
    id: capacityEntryId(entry),
    engine: entry.tool.engine,
    type: entry.type,
    modelName: modelName(entry),
    folderName: entry.folderName,
    locked: entry.locked,
    bytes: entry.megabytes * MEGABYTE,
    deletable: entry.deletable,
    legacy: false,
  }
}

/** The listed entries a delete request names; an id that is not listed selects nothing. */
export function selectCapacityEntries(entries: CapacityEntry[], ids: string[]): CapacityEntry[] {
  const wanted = new Set(ids)
  return entries.filter((entry) => wanted.has(capacityEntryId(entry)))
}

// The tool exits non-zero when it refuses or finds nothing, and still gives its JSON answer.
function execute(tool: CapacityTool, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      tool.exe,
      args,
      { cwd: path.dirname(tool.exe), timeout: 120000, windowsHide: true },
      (_error, stdout) => resolve(String(stdout ?? '')),
    )
  })
}

async function run(tool: CapacityTool, command: string[]): Promise<string> {
  const store = tool.offloadPath ? ['--offload-path', tool.offloadPath] : []
  if (tool.engine === 'llm') {
    return execute(tool, [...command, '--debug-log-path', tool.debugLogPath, ...store])
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-capacity-'))
  try {
    const answer = path.join(dir, 'answer.json')
    await execute(tool, [...command, ...store, '--output', answer])
    return await fs.readFile(answer, 'utf8').catch(() => '')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

export async function readCapacity(tool: CapacityTool): Promise<CapacityEntry[] | null> {
  return parseCapacityInfo(await run(tool, COMMANDS[tool.engine].info), tool)
}

export async function deleteCapacity(entry: CapacityEntry): Promise<CapacityDeleteOutcome> {
  return parseCapacityDelete(await run(entry.tool, capacityDeleteArgs(entry)))
}
