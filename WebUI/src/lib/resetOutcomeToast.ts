import * as toast from '@/assets/js/toast'

/** The toast stage holds a single toast, so the in-flight case must not fire a
 *  second one: the warning replaces the success message instead of riding above it. */
export function toastResetOutcome(inFlight: boolean, done: string, inFlightNotice: string) {
  if (inFlight) toast.warning(inFlightNotice)
  else toast.success(done)
}
