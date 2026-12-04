import { getHermesMirrorFile } from './userDataPaths.ts'
import { atomicWriteJson, makeWriteChains, readJson } from './fsJsonStore'

// `AI-Playground/hermes-mirror.json`: per Hermes harness session, the id of the last transcript
// row already in its AIPG Session, so nothing is mirrored twice.

const LOG_SCOPE = 'hermes-mirror'
const FILE_CHAIN = 'file'
const { serialize, clear: clearChains } = makeWriteChains()

type Watermarks = Record<string, number>

async function readWatermarks(): Promise<Watermarks> {
  const read = await readJson(getHermesMirrorFile(), LOG_SCOPE)
  if (read.status !== 'ok') return {}
  const marks = (read.value as { watermarks?: unknown }).watermarks
  if (!marks || typeof marks !== 'object') return {}
  return Object.fromEntries(
    Object.entries(marks).filter((entry): entry is [string, number] => Number.isInteger(entry[1])),
  )
}

/** The last mirrored row id, or undefined when this session was never mirrored. */
export async function readHermesWatermark(sessionId: string): Promise<number | undefined> {
  return (await readWatermarks())[sessionId]
}

/** Moves forward only: a slower writer can never put an older watermark back. */
export function writeHermesWatermark(sessionId: string, rowId: number): Promise<void> {
  return serialize(FILE_CHAIN, async () => {
    const marks = await readWatermarks()
    if ((marks[sessionId] ?? -1) >= rowId) return
    marks[sessionId] = rowId
    await atomicWriteJson(getHermesMirrorFile(), { schemaVersion: 1, watermarks: marks })
  })
}

export function resetHermesMirrorFileForTest(): void {
  clearChains()
}
