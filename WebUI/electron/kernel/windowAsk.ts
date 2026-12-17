import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'

export type WindowAsk<T> = {
  /** Resolves with the window's answer, or `fallback` once the window crashes or goes away. */
  ask(
    webContents: WebContents,
    options: {
      fallback: T
      timeout?: { ms: number; answer: T }
      send: (requestId: string) => void
    },
  ): Promise<T>
  answer(requestId: string, value: T): void
  resetForTest(): void
}

/** One main→window question channel: answers are matched to their ask by requestId. */
export function makeWindowAsk<T>(): WindowAsk<T> {
  const pending = new Map<string, (value: T) => void>()
  return {
    ask(webContents, { fallback, timeout, send }) {
      const requestId = randomUUID()
      return new Promise<T>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const gone = () => settle(fallback)
        const settle = (value: T) => {
          clearTimeout(timer)
          pending.delete(requestId)
          webContents.removeListener('render-process-gone', gone)
          webContents.removeListener('destroyed', gone)
          resolve(value)
        }
        if (timeout) timer = setTimeout(() => settle(timeout.answer), timeout.ms)
        webContents.once('render-process-gone', gone)
        webContents.once('destroyed', gone)
        pending.set(requestId, settle)
        send(requestId)
      })
    },
    answer(requestId, value) {
      pending.get(requestId)?.(value)
    },
    resetForTest() {
      pending.clear()
    },
  }
}
