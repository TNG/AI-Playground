import type { ProductMode } from './localSettings'

let read: () => ProductMode | undefined = () => undefined

/**
 * Registered by the composition root so free-function modules (turn settlement,
 * Overview Summary recovery) can read the machine's product mode without importing
 * main.ts. Unset reads as "not chosen yet": every feature offered, like a
 * half-hydrated boot.
 */
export function setProductModeReader(next: () => ProductMode | undefined): void {
  read = next
}

export function currentProductMode(): ProductMode | null {
  return read() ?? null
}
