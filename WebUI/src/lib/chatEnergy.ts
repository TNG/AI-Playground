import type { ComputeSnapshot } from '@/types/computeMetrics'
import { pickPrimaryGpu } from '@/lib/computeMetricsWindow'

export const CHAT_ENERGY_ESTIMATES_ENABLED = true

export type ChatTurnEnergy = {
  wattHours: number
  outputTokens: number
}

export function integrateGpuEnergyWh(
  snapshots: ComputeSnapshot[],
  startMs: number,
  endMs: number,
  gpuHint?: string,
): number | undefined {
  if (endMs <= startMs) return undefined
  const ordered = [...snapshots].sort((a, b) => a.ts - b.ts)
  let cursorMs = startMs
  let heldPowerW: number | undefined
  let energyWattMs = 0
  let measuredMs = 0

  for (const snapshot of ordered) {
    if (snapshot.ts > endMs) break
    const powerW = pickPrimaryGpu(snapshot.gpus, gpuHint)?.powerW
    if (snapshot.ts <= startMs) {
      heldPowerW = validPower(powerW)
      continue
    }
    if (heldPowerW !== undefined) {
      const durationMs = snapshot.ts - cursorMs
      energyWattMs += heldPowerW * durationMs
      measuredMs += durationMs
    }
    cursorMs = snapshot.ts
    heldPowerW = validPower(powerW)
  }

  if (heldPowerW !== undefined && cursorMs < endMs) {
    const durationMs = endMs - cursorMs
    energyWattMs += heldPowerW * durationMs
    measuredMs += durationMs
  }
  return measuredMs > 0 ? energyWattMs / 3_600_000 : undefined
}

function validPower(powerW: number | undefined): number | undefined {
  return powerW !== undefined && Number.isFinite(powerW) && powerW >= 0 ? powerW : undefined
}
