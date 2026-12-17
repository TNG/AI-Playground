type ServiceStatus = { serviceName: string; status: string }

type PhisonGatedPreset = { requiresPhison?: boolean; requiresService?: string }

export type PhisonPresetContext = {
  phisonSsdDetected: boolean
  services: readonly ServiceStatus[]
  disabledBackends: readonly string[]
}

/** Hidden without a Phison SSD, or while `requiresService` is not installed or is switched off in the setup wizard. */
export function phisonPresetHidden(preset: PhisonGatedPreset, ctx: PhisonPresetContext): boolean {
  if (!preset.requiresPhison) return false
  if (!ctx.phisonSsdDetected) return true
  const service = preset.requiresService
  if (!service) return false
  if (ctx.disabledBackends.includes(service)) return true
  const info = ctx.services.find((s) => s.serviceName === service)
  return !info || info.status === 'notInstalled'
}
