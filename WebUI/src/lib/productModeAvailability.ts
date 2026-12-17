import type { BackendServiceName } from '@/assets/js/store/backendServices'

/** Whether a Component can run in `mode` — the wizard and the live manager share this. */
export function isComponentAvailableInMode(
  mode: ProductMode | null,
  serviceName: BackendServiceName,
): boolean {
  if (mode === 'nvidia' && serviceName === 'openvino-backend') return false
  // The Phison sd-server shipment's only GPU add-on so far is SYCL.
  if (mode === 'nvidia' && serviceName === 'sdcpp-backend') return false
  // The Hermes Agent harness belongs to the full agent modes only.
  if (serviceName === 'hermes-backend' && (mode === 'essentials' || mode === 'studio')) return false
  return true
}

/** Whether a Component's row is listed at all; the reduced modes leave the Hermes Agent harness out entirely. */
export function isComponentListedInMode(
  mode: ProductMode | null,
  serviceName: BackendServiceName,
): boolean {
  return serviceName !== 'hermes-backend' || isComponentAvailableInMode(mode, serviceName)
}
