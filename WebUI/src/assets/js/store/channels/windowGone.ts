/** The app window holding the Sessions could not be reached; what failed is retried, not dropped. */
export type WindowGoneError = Error & { windowGone: true }

export function windowGoneError(message: string): WindowGoneError {
  return Object.assign(new Error(message), { windowGone: true as const })
}

export function isWindowGone(error: unknown): error is WindowGoneError {
  return error instanceof Error && (error as Partial<WindowGoneError>).windowGone === true
}
