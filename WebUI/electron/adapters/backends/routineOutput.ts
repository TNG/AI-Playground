const ROUTINE_PATTERNS: RegExp[] = [
  // OVMS prints scheduler/KV-cache stats on every generation step.
  /All requests: \d+; Scheduled requests:/,
  // ComfyUI-Manager polling the node registry and its channel lists.
  /FETCH ComfyRegistry Data/,
  /FETCH DATA from:/,
  /\[ComfyUI-Manager\] default cache updated:/,
]

export function isRoutineOutputLine(line: string): boolean {
  return ROUTINE_PATTERNS.some((pattern) => pattern.test(line))
}

/** Logs routine lines at debug and hands back the rest of the chunk ('' when nothing is left). */
export function divertRoutineOutput(
  chunk: string,
  logger: { debug: (message: string, source: string) => void },
  source: string,
): string {
  const lines = chunk.split(/\r?\n/)
  const routine = lines.filter((line) => line.trim() && isRoutineOutputLine(line))
  if (routine.length === 0) return chunk
  routine.forEach((line) => logger.debug(line, source))
  return lines
    .filter((line) => !isRoutineOutputLine(line))
    .join('\n')
    .trim()
}
