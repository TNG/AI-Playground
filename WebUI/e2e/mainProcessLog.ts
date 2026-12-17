// What the app's main process printed, watched for signs a test cannot recover from. The suite
// runs one app at a time, so one watcher serves the whole run; each launch resets it.

const STREAM_DROP = /agent\.stream_diag: Stream drop/

let pending = ''
let streamDrops = 0

export function resetMainProcessLog(): void {
  pending = ''
  streamDrops = 0
}

export function noteMainProcessOutput(chunk: string): void {
  const lines = (pending + chunk).split(/\r?\n/)
  pending = lines.pop() ?? ''
  streamDrops += lines.filter((line) => STREAM_DROP.test(line)).length
}

/** Hermes' model stream dropped mid-reply (a silent runaway generation hitting the proxy's timeout). */
export function hermesStreamDrops(): number {
  return streamDrops
}
