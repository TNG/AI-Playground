import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref, computed, toRaw } from 'vue'
import {
  allBackendServiceNames,
  useBackendServices,
  type BackendServiceName,
} from './backendServices'
import { useProductMode } from './productMode'
import { useGlobalSetup } from './globalSetup'
import { useUIStore } from './ui'
import { usePresets, type ChatPreset } from './presets'
import { backendToService } from './textInference'
import { usePresetSwitching } from './presetSwitching'
import { useSpeechToText } from './speechToText'
import { useTextToSpeech } from './textToSpeech'
import { useDemoMode, type DemoModeSetup } from './demoMode'
import { useChannels } from './channels'
import { normalizeSharedUseOptions, type SharedUseOptions } from '@/lib/sharedUsePolicy'
import { useCloudMode } from './cloudMode'
import { CHANNELS } from './channels/channelRegistry'
import { mapServiceNameToDisplayName, mapStatusToColor, mapToDisplayStatus } from '@/lib/utils'
import { isOnDemandBackend } from '@/lib/onDemandBackends'
import {
  isComponentListed,
  selectDefaultInstalls,
  selectInstallsOnModeChange,
  type SeedCandidate,
} from '@/lib/wizardInstallDefaults'
import * as toast from '@/assets/js/toast'
import { useErrors } from './errors'
import { useI18N } from './i18n'
import { updateLocalSettingsReported } from '@/lib/localSettingsUpdate'
import { extractMessage } from '../errors/appError'
import { setupProgressLabel } from '@/lib/setupProgress'
import { isComponentAvailableInMode } from '@/lib/productModeAvailability'
import { deriveComponentRows } from '@/lib/componentRows'
import {
  matchPreferredDevice,
  preferredDeviceKey,
  resolvePreferredDevice,
  setStoredPreferredDevice,
} from '@/lib/preferredDevice'
import type { DeviceChoice } from '@/types/chatIpc'
import type { ErrorDetails } from '../../../../electron/adapters/backends/service'

// Derived from the single source of truth rather than restated: a backend added
// there but forgotten here would silently never appear in the wizard.
const ALL_BACKENDS: BackendServiceName[] = [...allBackendServiceNames]

export type WizardPage = 'main' | 'channelsSetup' | 'cloudModeSetup' | 'demoModeSetup'

/** The pages `openWizard` starts on; Channels and Cloud Mode setup have their own openers. */
export type WizardStartPage = Extract<WizardPage, 'main' | 'demoModeSetup'>

export type BackendRowViewModel = {
  serviceName: BackendServiceName
  displayName: string
  isRequired: boolean
  isSetUp: boolean
  status: BackendStatus
  enabled: boolean
  availableInCurrentMode: boolean
  listed: boolean
  toggleDisabled: boolean
  isInstalling: boolean
  statusColor: string
  statusText: string
  versionDisplay: string
  errorDetails: ErrorDetails | null
  toggleTooltip: string
  installProgressText: string | null
}

/** Optional UI row when Phison SSD (EVFZ) is detected — maps to llamacpp-backend + SSD offload variant. */
export type PhisonAidaptivRowViewModel = {
  kind: 'phison-aidaptiv'
  displayName: string
  enabled: boolean
  toggleDisabled: boolean
  isInstalling: boolean
  statusColor: string
  statusText: string
  versionDisplay: string
  installProgressText: string | null
  toggleTooltip: string
}

type DemoModeDraft = DemoModeSetup & { passcodeHash?: string }

export const useSetupWizard = defineStore('setupWizard', () => {
  const backendServices = useBackendServices()
  const productModeStore = useProductMode()
  const globalSetup = useGlobalSetup()
  const presetsStore = usePresets()
  const presetSwitching = usePresetSwitching()
  const demoMode = useDemoMode()
  const speechToText = useSpeechToText()
  const textToSpeech = useTextToSpeech()
  const channelStore = useChannels()
  const cloudMode = useCloudMode()
  const ui = useUIStore()
  const errors = useErrors()
  const i18nState = useI18N().state

  const pendingProductMode = ref<ProductMode | null>(null)
  const pendingPreferredDevice = ref<PreferredDevice | null>(null)
  const installSelection = ref(new Set<BackendServiceName>())
  const disabledBackends = ref(new Set<BackendServiceName>())
  const wizardDirty = ref(false)
  const wizardPage = ref<WizardPage>('main')
  const channelsSetupOrigin = ref<'install' | 'edit'>('install')

  // Staged until Continue; null means "as currently saved".
  const demoModeDraft = ref<DemoModeDraft | null>(null)
  const demoModeSetupEnabling = ref(false)
  const demoModeView = computed<DemoModeDraft>(() => demoModeDraft.value ?? demoMode.savedSetup)
  const demoModeChanged = computed(() => demoModeDraft.value !== null)
  const demoModeHasPasscode = computed(
    () => !!demoModeDraft.value?.passcodeHash || demoMode.savedPasscodeKeepable,
  )

  const wizardActivity = ref(new Map<BackendServiceName, string>())

  // Preferred-GPU picker on the wizard's first page. Pre-install we only have
  // the raw GPU probe, so options are the detected GPUs (labeled dedicated /
  // integrated); when none are found the picker is hidden entirely. The selection
  // is persisted as a machine-wide preference and each backend maps it to its own
  // device on install.
  const DEVICE_CATEGORY_RANK: Record<DeviceCategory, number> = {
    dgpu: 4,
    igpu: 3,
    npu: 2,
    cpu: 1,
    unknown: 0,
  }

  type PreferredDeviceOption = {
    key: string
    label: string
    category: DeviceCategory
    value: PreferredDevice
  }

  const preferredDeviceOptions = computed<PreferredDeviceOption[]>(() => {
    const detected = productModeStore.hardwareRecommendation?.detectedDevices ?? []
    const gpuOptions: PreferredDeviceOption[] = detected
      .map((d) => {
        const value: PreferredDevice = {
          name: d.name,
          gpuDeviceId: d.gpuDeviceId,
          uuid: d.uuid ?? null,
          // Carry the probe's per-instance id so two identically-named GPUs
          // (e.g. dual Arc Pro B60) get distinct keys and stay independently
          // selectable even without a UUID.
          instanceId: d.device,
        }
        return {
          key: preferredDeviceKey(value)!,
          label: d.name,
          category: d.category ?? ('igpu' as DeviceCategory),
          value,
        }
      })
      .sort((a, b) => DEVICE_CATEGORY_RANK[b.category] - DEVICE_CATEGORY_RANK[a.category])
    // GPU-only picker: when no GPU is detected the list is empty and the wizard
    // hides the "Default GPU" section entirely (there is nothing to choose).
    return gpuOptions
  })

  function setPendingPreferredDevice(pref: PreferredDevice) {
    pendingPreferredDevice.value = pref
  }

  // Optional "override existing user selection": when on, committing the wizard
  // rewrites every preset's saved device pick to the chosen default device.
  // Default off; the toggle is only offered when a preset actually has a pick.
  const overrideExistingDeviceSelection = ref(false)

  /** Best device on `serviceName` matching the chosen preferred GPU:
   *  UUID first (deterministic), then name (exact → substring → first GPU).
   *  undefined if nothing detected. */
  function matchDeviceForService(
    serviceName: BackendServiceName,
    pref: PreferredDevice,
  ): InferenceDevice | undefined {
    const devices = backendServices.info.find((s) => s.serviceName === serviceName)?.devices ?? []
    return matchPreferredDevice(devices, pref)
  }

  /** Local backend service for a preset backend key ('llamaCPP'/'openVINO'/…), or null
   *  when the key has no local service (e.g. 'cloud'). */
  function backendServiceName(backendKey: string | undefined): BackendServiceName | null {
    return backendKey && backendKey in backendToService
      ? backendToService[backendKey as keyof typeof backendToService]
      : null
  }

  /** Select the preferred device on every local backend a chat preset uses, restarting
   *  the running ones so it binds immediately. The pick is machine-level and replaces
   *  any Session override on that backend (services clear it in selectDevice). */
  async function applyPreferredDevice(pref: PreferredDevice) {
    const chatPresets = presetsStore.presets.filter((p): p is ChatPreset => p.type === 'chat')

    // At wizard-commit time an installed backend may report no devices yet,
    // which would make every match below a silent no-op.
    const services = new Set<BackendServiceName>()
    for (const p of chatPresets) {
      for (const backendKey of p.backends) {
        const s = backendServiceName(backendKey)
        if (s) services.add(s)
      }
    }
    // Media runs on ComfyUI's own device list; the default GPU governs it too.
    services.add('comfyui-backend')

    for (const s of services) {
      const info = backendServices.info.find((i) => i.serviceName === s)
      if (info?.isSetUp && (info.devices?.length ?? 0) === 0) {
        try {
          await backendServices.detectDevices(s)
        } catch {
          /* best-effort; a backend still without devices keeps its own selection */
        }
      }
    }

    for (const serviceName of services) {
      const device = matchDeviceForService(serviceName, pref)
      if (!device) continue
      const info = backendServices.info.find((s) => s.serviceName === serviceName)
      if (info?.devices.find((d) => d.selected)?.id === device.id) continue
      await backendServices.selectDevice(serviceName, device.id)
      if (info?.status === 'running') {
        await backendServices.stopService(serviceName)
        await backendServices.startService(serviceName)
      }
    }
  }

  /**
   * What the override's second half runs after the machine move: every Session's
   * stored device pick — a pinned or seeded pick the machine move leaves alone —
   * is rewritten to the chosen default GPU, main-side, across every Session bag.
   */
  const afterDeviceRewrite = ref<(() => void) | null>(null)

  async function rewriteStoredDevicePicks(pref: PreferredDevice): Promise<void> {
    const picks: Record<string, DeviceChoice> = {}
    for (const serviceName of [
      'llamacpp-backend',
      'openvino-backend',
      'comfyui-backend',
    ] as const) {
      const device = matchDeviceForService(serviceName, pref)
      if (device) picks[serviceName] = { id: device.id, uuid: device.uuid ?? null }
    }
    if (Object.keys(picks).length === 0) return
    const result = await window.electronAPI.sessions.rewriteDevicePicks(picks)
    if (!result.success) {
      errors.report(new Error(result.error), {
        category: 'backend',
        code: 'sessions/device-picks-rewrite-failed',
        userMessage: 'Existing Sessions kept their device selections.',
      })
      return
    }
    afterDeviceRewrite.value?.()
  }

  async function initPendingPreferredDevice(): Promise<void> {
    let stored: PreferredDevice | null = null
    try {
      stored = (await window.electronAPI.getLocalSettings()).preferredDevice ?? null
    } catch {
      stored = null
    }
    // Keep the raw stored preference for the new-Session seed in sync too.
    setStoredPreferredDevice(stored)
    pendingPreferredDevice.value = resolvePreferredDevice(stored, preferredDeviceOptions.value)
  }

  /** Seed the picker the wizard shows. A no-op once a value exists, so an open
   *  draft wins; reading never persists, only an explicit save does. */
  async function ensurePreferredDeviceSeeded(): Promise<void> {
    if (pendingPreferredDevice.value) return
    await initPendingPreferredDevice()
  }

  const errorModalOpen = ref(false)
  const errorModalServiceName = ref<BackendServiceName | null>(null)
  const errorModalDetails = ref<ErrorDetails | null>(null)

  const comfyUiNeedsVariantSwitch = computed(() => {
    const current = productModeStore.productMode
    const pending = pendingProductMode.value
    if (!current || !pending || current === pending) return false
    const crossesNvidiaBoundary = current === 'nvidia' || pending === 'nvidia'
    if (!crossesNvidiaBoundary) return false
    const comfyInfo = backendServices.info.find((s) => s.serviceName === 'comfyui-backend')
    return comfyInfo?.isSetUp === true
  })

  const phisonAidaptivRow = computed<PhisonAidaptivRowViewModel | null>(() => {
    if (!backendServices.phisonSsdDetected) {
      return null
    }
    const info = backendServices.info.find((s) => s.serviceName === 'llamacpp-backend')
    const isSsdVariant = backendServices.llamaCppBuildVariant === 'ssd-offload'
    const status = info?.status ?? ('notInstalled' as BackendStatus)
    /** Active variant only — do not use for Phison row subtitle (standard toggled off still leaves Phison on disk). */
    const isSetUp = info?.isSetUp ?? false
    const phisonArtifactReady = info?.llamaCppPhisonArtifactReady ?? false
    /** Single IPC service — only the active build variant should show setup progress on this row. */
    const backendBusy =
      status === 'installing' ||
      status === 'starting' ||
      status === 'stopping' ||
      wizardActivity.value.has('llamacpp-backend')
    const phisonInstallActive = isSsdVariant && backendBusy
    const isInstalling = phisonInstallActive

    const activityMessage = wizardActivity.value.get('llamacpp-backend')
    let installProgressText: string | null = null
    if (phisonInstallActive) {
      const progress = backendServices.latestSetupProgress.get('llamacpp-backend')
      if (progress) {
        installProgressText = setupProgressLabel('llamacpp-backend', progress)
      } else if (activityMessage) {
        installProgressText = activityMessage
      } else if (status === 'stopping') {
        installProgressText = 'Stopping...'
      } else if (status === 'starting') {
        installProgressText = 'Starting...'
      } else {
        installProgressText = 'Preparing...'
      }
    }

    let versionDisplay = ''
    const vs = backendServices.versionState['llamacpp-backend']
    const phVer = info?.llamaCppPhisonInstalledVersion ?? (isSsdVariant ? vs.installed : undefined)
    if (phVer?.version) {
      versionDisplay = phVer.releaseTag ? `${phVer.releaseTag} / ${phVer.version}` : phVer.version
    } else if (!phisonArtifactReady) {
      versionDisplay = 'Not installed'
    } else {
      versionDisplay = mapToDisplayStatus('stopped') ?? 'Installed'
    }

    let statusColor = mapStatusToColor(status)
    let statusText = mapToDisplayStatus(status) ?? status
    if (backendBusy && !isSsdVariant) {
      statusColor = mapStatusToColor('notInstalled')
      statusText = phisonArtifactReady
        ? (mapToDisplayStatus('stopped') ?? statusText)
        : (mapToDisplayStatus('notInstalled') ?? statusText)
    } else {
      const statusIsBusy =
        status === 'failed' ||
        status === 'installationFailed' ||
        status === 'installing' ||
        status === 'starting' ||
        status === 'stopping'
      if (!statusIsBusy) {
        if (!phisonArtifactReady) {
          statusColor = mapStatusToColor('notInstalled')
          statusText = mapToDisplayStatus('notInstalled') ?? statusText
        } else if (isSsdVariant) {
          statusColor = mapStatusToColor('running')
        } else {
          statusColor = mapStatusToColor('notInstalled')
          statusText = mapToDisplayStatus('stopped') ?? statusText
        }
      }
    }

    let toggleTooltip = ''
    if (isInstalling) {
      toggleTooltip = 'Installation or startup in progress'
    } else if (isSsdVariant && isSetUp) {
      toggleTooltip =
        'Toggle off to stop using the Phison Pascari aiDAPTIV build (switches to standard Llama.cpp)'
    } else if (isSsdVariant && !isSetUp) {
      toggleTooltip = 'Toggle on to install Llama.cpp with Phison Pascari aiDAPTIV'
    } else if (!isSsdVariant && phisonArtifactReady) {
      toggleTooltip = 'Phison Pascari aiDAPTIV is installed - toggle on to use it with Llama.cpp'
    } else if (!isSsdVariant && installSelection.value.has('llamacpp-backend')) {
      toggleTooltip =
        'Turn on to switch from standard Llama.cpp GGUF to Llama.cpp with Phison Pascari aiDAPTIV'
    } else {
      toggleTooltip = 'Toggle on to enable Phison Pascari aiDAPTIV for Llama.cpp'
    }

    return {
      kind: 'phison-aidaptiv',
      displayName: 'Llama.cpp with Phison Pascari aiDAPTIV',
      enabled: isSsdVariant,
      toggleDisabled: isInstalling,
      isInstalling,
      statusColor,
      statusText,
      versionDisplay,
      installProgressText,
      toggleTooltip,
    }
  })

  function isWizardRowListed(serviceName: BackendServiceName): boolean {
    return isComponentListed(serviceName, backendServices.phisonSsdDetected)
  }

  const backendRows = computed<BackendRowViewModel[]>(() => {
    const rows = deriveComponentRows({
      serviceNames: ALL_BACKENDS,
      infoFor: (serviceName) => backendServices.info.find((s) => s.serviceName === serviceName),
      versionState: backendServices.versionState,
      mode: pendingProductMode.value,
      enabledFor: (serviceName, info) => {
        const isRequired = info?.isRequired ?? serviceName === 'ai-backend'
        if (serviceName === 'llamacpp-backend') {
          return (
            isRequired ||
            (installSelection.value.has('llamacpp-backend') &&
              backendServices.llamaCppBuildVariant === 'standard')
          )
        }
        return isRequired || installSelection.value.has(serviceName)
      },
      activity: wizardActivity.value,
      progressFor: (serviceName) => backendServices.latestSetupProgress.get(serviceName),
      phisonVariant: backendServices.llamaCppBuildVariant,
      phisonSsdDetected: backendServices.phisonSsdDetected,
      comfyVariantSwitch: {
        needed: comfyUiNeedsVariantSwitch.value,
        targetMode: pendingProductMode.value,
      },
    })

    return rows.map((row) => {
      const phisonVariantLocksLlamaRow =
        row.serviceName === 'llamacpp-backend' &&
        backendServices.llamaCppBuildVariant === 'ssd-offload'
      const toggleDisabled =
        row.isRequired ||
        !row.availableInCurrentMode ||
        row.isInstalling ||
        phisonVariantLocksLlamaRow

      let toggleTooltip = ''
      if (row.isRequired) {
        toggleTooltip = 'Required — cannot be disabled'
      } else if (!row.availableInCurrentMode) {
        toggleTooltip = 'Not available in this product mode'
      } else if (row.isInstalling) {
        toggleTooltip = 'Installation in progress'
      } else if (phisonVariantLocksLlamaRow) {
        toggleTooltip =
          'Disabled while Phison Pascari aiDAPTIV is enabled - use the Llama.cpp with Phison Pascari aiDAPTIV row below'
      } else if (row.installed && row.enabled) {
        toggleTooltip = 'Toggle off to stop this component'
      } else if (row.installed && !row.enabled) {
        toggleTooltip = 'Toggle on to start this component'
      } else if (!row.installed && row.enabled) {
        toggleTooltip = 'Toggle off to skip installation'
      } else {
        toggleTooltip = 'Toggle on to install this component'
      }

      return {
        serviceName: row.serviceName,
        // The core backend sits in the "AI Playground" group, so its row says
        // "Core Services" rather than repeating the product name.
        displayName:
          row.serviceName === 'ai-backend'
            ? 'Core Services'
            : mapServiceNameToDisplayName(row.serviceName),
        isRequired: row.isRequired,
        isSetUp: row.installed,
        status: row.status,
        enabled: row.enabled,
        availableInCurrentMode: row.availableInCurrentMode,
        listed: row.listed,
        toggleDisabled,
        isInstalling: row.isInstalling,
        statusColor: row.statusColor,
        statusText:
          row.statusOverride ?? mapToDisplayStatus(row.displayStatus) ?? row.displayStatus,
        versionDisplay: row.versionDisplay,
        errorDetails: backendServices.getServiceErrorDetails(row.serviceName),
        toggleTooltip,
        installProgressText: row.installProgressText,
      }
    })
  })

  const isBusy = computed(() => backendRows.value.some((r) => r.isInstalling))

  /** Same idea as Installation Management: Llama.cpp status is often stopped/running/notYetStarted while GGUF or Phison artifacts are still missing. */
  function llamacppWizardNeedsInstall(row: BackendRowViewModel): boolean {
    if (!installSelection.value.has('llamacpp-backend')) return false
    const info = backendServices.info.find((s) => s.serviceName === 'llamacpp-backend')
    if (!info) return false
    if (row.status === 'installing' || row.status === 'starting' || row.status === 'stopping') {
      return false
    }
    if (backendServices.llamaCppBuildVariant === 'standard') {
      const standardReady = info.llamaCppStandardArtifactReady ?? false
      if (!standardReady) return true
      return row.status === 'failed' || row.status === 'installationFailed'
    }
    const phisonReady = info.llamaCppPhisonArtifactReady ?? false
    if (!phisonReady) return true
    return row.status === 'failed' || row.status === 'installationFailed'
  }

  const rowsNeedingInstall = computed(() =>
    backendRows.value.filter((r) => {
      if (!r.availableInCurrentMode) return false
      if (r.serviceName === 'llamacpp-backend') {
        return llamacppWizardNeedsInstall(r)
      }
      const needsStatus =
        r.status === 'notInstalled' || r.status === 'failed' || r.status === 'installationFailed'
      if (!needsStatus) return false
      return r.enabled
    }),
  )

  const primaryLabel = computed(() => {
    if (isBusy.value) return 'Installing...'
    if (rowsNeedingInstall.value.length > 0) return 'Install & Continue'
    return 'Continue'
  })

  const canClose = computed(() => {
    return backendRows.value
      .filter((r) => r.availableInCurrentMode)
      .every((r) => r.status === 'running' || !r.isRequired)
  })

  const canRunPrimary = computed(() => {
    if (isBusy.value) return false
    if (!pendingProductMode.value) return false
    return true
  })

  /**
   * Load the persisted set of components the user switched off. The toggle used to
   * live only in this store, so an installed component the user had disabled was
   * auto-started again by the main process on the next launch. It is kept in
   * settings.json because the main process is what performs the boot-time
   * auto-start (see `disabledBackends` there).
   */
  async function restoreDisabledBackends() {
    try {
      const s = await window.electronAPI.getLocalSettings()
      const persisted = s.disabledBackends ?? []
      disabledBackends.value = new Set(
        persisted.filter((n): n is BackendServiceName =>
          (allBackendServiceNames as readonly string[]).includes(n),
        ),
      )
      backendServices.setUserDisabledBackends([...disabledBackends.value])
    } catch (e) {
      console.warn(`Failed to restore disabled components: ${e}`)
    }
  }

  function persistDisabledBackends() {
    backendServices.setUserDisabledBackends([...disabledBackends.value])
    void updateLocalSettingsReported({ disabledBackends: [...disabledBackends.value] }, 'silent')
  }

  function seedInstallSelection() {
    const candidates: SeedCandidate[] = []
    for (const serviceName of ALL_BACKENDS.filter(isWizardRowListed)) {
      const info = backendServices.info.find((s) => s.serviceName === serviceName)
      if (!info) continue
      candidates.push({
        serviceName,
        isRequired: info.isRequired,
        isSetUp: info.isSetUp,
        availableInProductMode: isComponentAvailableInMode(pendingProductMode.value, serviceName),
        userDisabled: disabledBackends.value.has(serviceName),
        phisonOwnsLlamaCpp:
          serviceName === 'llamacpp-backend' &&
          backendServices.phisonSsdDetected &&
          !info.isSetUp &&
          !(info.llamaCppPhisonArtifactReady ?? false) &&
          !(info.llamaCppStandardArtifactReady ?? false) &&
          backendServices.llamaCppBuildVariant !== 'ssd-offload',
      })
    }
    installSelection.value = new Set(selectDefaultInstalls(candidates))
  }

  function setBackendDisabled(serviceName: BackendServiceName, disabled: boolean) {
    if (disabled) disabledBackends.value.add(serviceName)
    else disabledBackends.value.delete(serviceName)
    disabledBackends.value = new Set(disabledBackends.value)
    persistDisabledBackends()
  }

  function isChannelsInstalledAndActive(): boolean {
    const info = backendServices.info.find((s) => s.serviceName === 'home-agent-backend')
    return info?.isSetUp === true && !disabledBackends.value.has('home-agent-backend')
  }

  async function toggleBackend(serviceName: BackendServiceName, value: boolean) {
    const info = backendServices.info.find((s) => s.serviceName === serviceName)
    if (value) {
      if (serviceName === 'llamacpp-backend') {
        backendServices.llamaCppBuildVariant = 'standard'
      }
      installSelection.value.add(serviceName)
      disabledBackends.value.delete(serviceName)
      disabledBackends.value = new Set(disabledBackends.value)
      if (
        info?.isSetUp &&
        (info.status === 'stopped' || info.status === 'notYetStarted') &&
        !isOnDemandBackend(serviceName)
      ) {
        await backendServices.startService(serviceName)
      }
    } else {
      installSelection.value.delete(serviceName)
      disabledBackends.value.add(serviceName)
      disabledBackends.value = new Set(disabledBackends.value)
      if (info?.status === 'running') {
        await backendServices.stopService(serviceName)
      }
      if (serviceName === 'llamacpp-backend') {
        backendServices.llamaCppBuildVariant = 'standard'
      }
    }
    installSelection.value = new Set(installSelection.value)
    persistDisabledBackends()
  }

  async function togglePhisonAidaptiv(enabled: boolean) {
    if (enabled) {
      backendServices.llamaCppBuildVariant = 'ssd-offload'
      installSelection.value.add('llamacpp-backend')
      disabledBackends.value.delete('llamacpp-backend')
      disabledBackends.value = new Set(disabledBackends.value)
      installSelection.value = new Set(installSelection.value)
      persistDisabledBackends()
      const info = backendServices.info.find((s) => s.serviceName === 'llamacpp-backend')
      if (info?.isSetUp && (info.status === 'stopped' || info.status === 'notYetStarted')) {
        await backendServices.startService('llamacpp-backend')
      }
    } else {
      backendServices.llamaCppBuildVariant = 'standard'
    }
  }

  function setPendingMode(mode: ProductMode) {
    pendingProductMode.value = mode
    const fromMode = productModeStore.productMode ?? pendingProductMode.value
    const candidates = ALL_BACKENDS.flatMap((sn) => {
      const info = backendServices.info.find((s) => s.serviceName === sn)
      if (!info) return []
      return [
        {
          serviceName: sn,
          isRequired: info.isRequired,
          isSetUp: info.isSetUp,
          wasAvailable: isComponentAvailableInMode(fromMode, sn),
          nowAvailable: isComponentAvailableInMode(mode, sn),
        },
      ]
    })
    for (const sn of selectInstallsOnModeChange(candidates)) {
      installSelection.value.add(sn)
    }
    installSelection.value = new Set(installSelection.value)
  }

  async function openWizard(startPage: WizardStartPage = 'main') {
    if (demoMode.lockSettings) return
    await restoreDisabledBackends()
    if (!productModeStore.hardwareRecommendation) {
      await productModeStore.detectRecommendation()
    }
    await backendServices.refreshPhisonSsdDetection()
    pendingProductMode.value =
      productModeStore.productMode ??
      productModeStore.hardwareRecommendation?.recommendedMode ??
      null
    await initPendingPreferredDevice()
    overrideExistingDeviceSelection.value = false
    seedInstallSelection()
    wizardDirty.value = false
    demoModeDraft.value = null
    demoModeSetupEnabling.value = false
    wizardPage.value = startPage
    globalSetup.loadingState = 'setupWizard'
  }

  /** Channel setup where the user is: the wizard's page while it shows, else App Settings' tab. */
  async function openChannelsSetup() {
    if (globalSetup.loadingState !== 'setupWizard') {
      ui.openChannelsSettings()
      return
    }
    if (!productModeStore.hardwareRecommendation) {
      await productModeStore.detectRecommendation()
    }
    pendingProductMode.value =
      productModeStore.productMode ??
      productModeStore.hardwareRecommendation?.recommendedMode ??
      null
    seedInstallSelection()
    wizardDirty.value = false
    channelsSetupOrigin.value = 'edit'
    wizardPage.value = 'channelsSetup'
  }

  let initialLoadingPollHandle: ReturnType<typeof setTimeout> | null = null

  function isAiBackendSettled(): boolean {
    const info = backendServices.info.find((s) => s.serviceName === 'ai-backend')
    // uninitializedStatus means the setup check is still in flight — isSetUp
    // is the constructor default, not a verdict. Wait for notInstalled /
    // notYetStarted so an installed machine is not sent to the wizard.
    return info != null && info.status !== 'uninitializedStatus'
  }

  async function initialize() {
    if (!isAiBackendSettled()) {
      // The kernel snapshot is empty until each backend publishes. A not-installed
      // ai-backend used to never publish, so this poll never exited. getServices
      // reads the registry directly and unblocks the wizard on a fresh machine
      // once the setup check has settled.
      await backendServices.hydrateFromMain()
    }
    const aiBackendReady = isAiBackendSettled()
    if (!aiBackendReady) {
      globalSetup.loadingState = 'verifyBackend'
      if (initialLoadingPollHandle !== null) {
        clearTimeout(initialLoadingPollHandle)
      }
      initialLoadingPollHandle = setTimeout(() => {
        initialLoadingPollHandle = null
        initialize().catch((e: unknown) => errors.report(e, { surface: 'silent' }))
      }, 1000)
      return
    }

    if (initialLoadingPollHandle !== null) {
      clearTimeout(initialLoadingPollHandle)
      initialLoadingPollHandle = null
    }

    // A failure here previously bubbled out as an unhandled rejection, leaving the
    // app stuck on the "verifying backends" loading bar forever. Route it to the
    // (now reachable) global failed screen and the error sink instead.
    try {
      await globalSetup.initSetup()
      await restoreDisabledBackends()
      const modeStatus = await productModeStore.ensureReady()
      await demoMode.refreshFromMainConfig()

      // Locked settings close the wizard to this account too, first run included.
      if (demoMode.lockSettings) {
        pendingProductMode.value = productModeStore.productMode
        await backendServices.refreshPhisonSsdDetection()
        seedInstallSelection()
        await dismiss()
        return
      }

      if (modeStatus === 'ready') {
        const allRequiredSetUp = backendServices.info
          .filter((s) => s.isRequired)
          .every((s) => s.isSetUp)

        const anyFailed = backendServices.info.some(
          (s) => s.status === 'failed' || s.status === 'installationFailed',
        )

        if (allRequiredSetUp && !anyFailed) {
          pendingProductMode.value = productModeStore.productMode
          await backendServices.refreshPhisonSsdDetection()
          seedInstallSelection()
          await dismiss()
          return
        }
      }

      if (!productModeStore.hardwareRecommendation) {
        await productModeStore.detectRecommendation()
      }

      pendingProductMode.value =
        productModeStore.productMode ??
        productModeStore.hardwareRecommendation?.recommendedMode ??
        null
      await backendServices.refreshPhisonSsdDetection()
      // Seed the default-device selection here too (like openWizard): the
      // first-run wizard is shown via this path, and without it the Default
      // Device radio would render with nothing selected.
      await initPendingPreferredDevice()
      overrideExistingDeviceSelection.value = false
      seedInstallSelection()
      wizardDirty.value = false
      globalSetup.loadingState = 'setupWizard'
    } catch (error) {
      globalSetup.errorMessage = extractMessage(error)
      globalSetup.loadingState = 'failed'
      errors.report(error, {
        category: 'setup',
        code: 'setup/initialize-failed',
        userMessage: 'AI Playground failed to start. See the details on screen.',
        // The failed screen already shows the message; avoid a redundant toast.
        surface: 'silent',
        severity: 'fatal',
      })
    }
  }

  async function syncPresetsForCurrentProductMode() {
    await productModeStore.syncToMain()
    await presetsStore.reloadAfterProductModeChange()
    await presetSwitching.reconcileActivePresetAfterCatalogReload()
    if (demoMode.enabled) {
      await demoMode.refreshFromMainConfig()
    }
  }

  async function commitAndInstall() {
    if (!pendingProductMode.value) return

    // Persist the preferred device BEFORE any install runs: installBackend →
    // restartBackend → detectDevices() reads it (via the shared settings object)
    // to pick each backend's matching default device.
    if (pendingPreferredDevice.value) {
      // toRaw: strip the Vue reactive proxy so the object survives Electron's
      // structured-clone IPC ("An object could not be cloned" otherwise).
      const preferredDevice = toRaw(pendingPreferredDevice.value)
      await updateLocalSettingsReported({ preferredDevice })
      setStoredPreferredDevice(preferredDevice)
      // Optionally push the chosen default onto every preset that already has
      // its own device pick, discarding the prior per-preset selections.
      if (overrideExistingDeviceSelection.value) {
        await applyPreferredDevice(preferredDevice)
        await rewriteStoredDevicePicks(preferredDevice)
      }
    }

    // Capture what needs installing BEFORE syncing mode — syncing resets the
    // variant-switch detection because current and pending modes become equal.
    const toInstall = backendRows.value.filter((r) => {
      if (!r.availableInCurrentMode) return false
      if (r.serviceName === 'llamacpp-backend') {
        return llamacppWizardNeedsInstall(r)
      }
      const needsStatus =
        r.status === 'notInstalled' || r.status === 'failed' || r.status === 'installationFailed'
      if (!needsStatus) return false
      return r.enabled
    })

    if (pendingProductMode.value !== productModeStore.productMode) {
      await productModeStore.selectMode(pendingProductMode.value)
    }

    if (toInstall.length > 0) {
      wizardDirty.value = true

      for (const row of toInstall) {
        if (row.status === 'failed' || row.status === 'installationFailed') {
          await repairBackend(row.serviceName)
        } else {
          await installBackend(row.serviceName)
        }
      }

      const anyFailed = backendRows.value.some((r) => {
        if (!r.availableInCurrentMode) return false
        if (r.status !== 'failed' && r.status !== 'installationFailed') return false
        if (r.serviceName === 'llamacpp-backend') {
          return installSelection.value.has('llamacpp-backend')
        }
        return r.enabled
      })
      if (anyFailed) return
    }

    const noChannelVerified = CHANNELS.every((c) => !channelStore.channelPrefs[c.kind].verified)
    if (noChannelVerified) {
      const channelsJustInstalled = toInstall.some((r) => r.serviceName === 'home-agent-backend')
      if (channelsJustInstalled || isChannelsInstalledAndActive()) {
        // Sync presets *before* swapping the wizard page so the Channels setup
        // step (and anything downstream of it) sees a consistent preset list
        // that reflects the just-installed backend.
        await syncPresetsForCurrentProductMode()
        channelsSetupOrigin.value = 'install'
        wizardPage.value = 'channelsSetup'
        return
      }
    }

    await closeWizard()
  }

  /**
   * Every way out of the wizard ends here: the Demo Mode draft is saved last, after any detour
   * through Channels setup, and entering Demo Mode restarts the app instead of closing.
   */
  async function closeWizard() {
    const draft = demoModeDraft.value
    if (!draft) {
      // Reported but not blocking: a standard account cannot approve the UAC prompt.
      await demoMode.publishMachineSettings()
    } else {
      const saved = await demoMode.saveConfig({
        isDemoModeEnabled: draft.enabled,
        demoModePasscode: draft.passcodeHash,
        demoModeResetInSeconds: draft.resetInSeconds,
        ...draft.options,
      })
      if (!saved) return
      demoModeDraft.value = null
      if (saved.enteredDemoMode) {
        await demoMode.restartIntoDemoMode()
        return
      }
    }
    await dismiss()
    // Reset the wizard page after the wizard is hidden (dismiss set loadingState
    // to 'running') so a setup page unmounts and its local UI state starts fresh
    // on the next open. The outer wizard uses v-show, so it would stay mounted.
    wizardPage.value = 'main'
    await syncPresetsForCurrentProductMode()
  }

  /** The Close button drops the Demo Mode draft but keeps component toggles, which save at once. */
  async function leaveWizard() {
    await demoMode.publishMachineSettings()
    await dismiss()
  }

  async function installBackend(name: BackendServiceName) {
    wizardDirty.value = true
    let result: Awaited<ReturnType<typeof backendServices.setUpService>>
    try {
      result = await backendServices.setUpService(name)
    } catch (error) {
      errors.report(error, {
        category: 'backend',
        code: 'component/setup-failed',
        userMessage: i18nState.COMPONENT_REINSTALL_FAILED,
      })
      return
    }
    if (result.success) {
      await restartBackend(name)
    } else {
      errors.report(result.errorDetails ?? new Error(`Setup of ${name} failed`), {
        category: 'backend',
        code: 'component/setup-failed',
        userMessage: i18nState.COMPONENT_REINSTALL_FAILED,
      })
    }
  }

  async function repairBackend(name: BackendServiceName) {
    // A repair is the recovery path for a broken component, so a failed stop must
    // not abort it — that used to leave the only visible affordance on a failed
    // row (Repair) doing nothing but showing a toast. The setup itself stops the
    // service again and wipes its environment before installing
    // (`prepareCleanPythonEnv`), so continuing here is safe.
    const stopStatus = await backendServices.stopService(name)
    if (stopStatus !== 'stopped') {
      console.warn(`Repair of ${name}: stop reported '${stopStatus}', continuing with reinstall`)
    }
    // Clear Channel configs on reinstall so the user must re-verify
    // each channel before turning it back on. Both Telegram and Slack credentials
    // are wiped — the backend's safeStorage files and the bot/Slack-app tokens
    // injected into the running service must not survive a reinstall.
    if (name === 'home-agent-backend') {
      for (const c of CHANNELS) {
        await channelStore.clearChannelConfig(c.kind)
      }
    }
    await installBackend(name)
  }

  /** The one reinstall path: the row's Update and the options menu's Reinstall both use it. */
  async function reinstallBackend(
    name: BackendServiceName,
    versionToInstall?: { version?: string; releaseTag?: string },
  ) {
    wizardDirty.value = true
    try {
      await backendServices.uninstallService(name)
    } catch (error) {
      errors.report(error, {
        category: 'backend',
        code: 'component/reinstall-failed',
        userMessage: i18nState.COMPONENT_REINSTALL_FAILED,
      })
      return
    }

    let result: Awaited<ReturnType<typeof backendServices.setUpService>>
    try {
      result = await backendServices.setUpService(
        name,
        versionToInstall?.version
          ? { version: versionToInstall.version, releaseTag: versionToInstall.releaseTag }
          : undefined,
      )
    } catch (error) {
      errors.report(error, {
        category: 'backend',
        code: 'component/setup-failed',
        userMessage: i18nState.COMPONENT_REINSTALL_FAILED,
      })
      return
    }
    if (!result.success) {
      errors.report(result.errorDetails ?? new Error(`Setup of ${name} failed`), {
        category: 'backend',
        code: 'component/setup-failed',
        userMessage: i18nState.COMPONENT_REINSTALL_FAILED,
      })
      return
    }

    if (isOnDemandBackend(name)) return
    try {
      const startStatus = await backendServices.startService(name)
      if (startStatus !== 'running') {
        errors.report(
          backendServices.getServiceErrorDetails(name) ?? new Error(`Start of ${name} failed`),
          {
            category: 'backend',
            code: 'component/start-failed',
            userMessage: i18nState.COMPONENT_START_FAILED,
          },
        )
      }
    } catch (error) {
      errors.report(error, {
        category: 'backend',
        code: 'component/start-failed',
        userMessage: i18nState.COMPONENT_START_FAILED,
      })
    }
  }

  /** Update to the version the row advertises: the user's override, else the pinned target. */
  async function updateBackend(name: BackendServiceName) {
    const versions = backendServices.versionState[name]
    const target = versions.uiOverride ?? versions.target
    await reinstallBackend(name, target)
  }

  async function restartBackend(name: BackendServiceName) {
    const stopStatus = await backendServices.stopService(name)
    if (stopStatus !== 'stopped') {
      toast.error('Service failed to stop')
      return
    }

    try {
      wizardActivity.value.set(name, 'Detecting devices...')
      wizardActivity.value = new Map(wizardActivity.value)
      await backendServices.detectDevices(name)

      if (isOnDemandBackend(name)) {
        return
      }

      wizardActivity.value.set(name, 'Starting...')
      wizardActivity.value = new Map(wizardActivity.value)
      const startStatus = await backendServices.startService(name)
      if (startStatus !== 'running') {
        const errorDetails = backendServices.getServiceErrorDetails(name)
        const msg =
          errorDetails?.hint ??
          (errorDetails
            ? 'Service failed to start — see error log for details'
            : 'Service failed to start')
        toast.error(msg)
      }
    } catch (error) {
      const errorDetails = backendServices.getServiceErrorDetails(name)
      const msg =
        errorDetails?.hint ??
        (errorDetails
          ? 'Service startup failed — see error log for details'
          : `Service startup failed: ${error instanceof Error ? error.message : String(error)}`)
      toast.error(msg)
    } finally {
      wizardActivity.value.delete(name)
      wizardActivity.value = new Map(wizardActivity.value)
    }
  }

  async function dismiss() {
    await globalSetup.initSetup()
    globalSetup.loadingState = 'running'

    for (const serviceName of ALL_BACKENDS) {
      const info = backendServices.info.find((s) => s.serviceName === serviceName)
      if (!info?.isSetUp) continue
      if (info.isRequired || installSelection.value.has(serviceName)) {
        if (info.status !== 'running' && !isOnDemandBackend(serviceName)) {
          backendServices.startService(serviceName)
        }
      }
    }

    speechToText.initialize()
    textToSpeech.initialize()
  }

  /** Open the Cloud Mode provider setup screen. Frontend-only — no backend
   *  install is involved, so this just swaps the wizard page. */
  async function openCloudModeSetup() {
    if (!cloudMode.isFeatureEnabled) return
    wizardPage.value = 'cloudModeSetup'
    globalSetup.loadingState = 'setupWizard'
  }

  function toggleDemoMode(value: boolean) {
    if (value && !demoModeHasPasscode.value) {
      openDemoModeSetup(true)
      return
    }
    demoModeDraft.value = { ...demoModeView.value, enabled: value }
  }

  function openDemoModeSetup(enabling = false) {
    demoModeSetupEnabling.value = enabling
    wizardPage.value = 'demoModeSetup'
  }

  function applyDemoModeSetup(values: {
    passcodeHash?: string
    resetInSeconds: number | null
    options: SharedUseOptions
  }) {
    const current = demoModeView.value
    demoModeDraft.value = {
      enabled: current.enabled || demoModeSetupEnabling.value,
      passcodeHash: values.passcodeHash ?? current.passcodeHash,
      resetInSeconds: values.resetInSeconds,
      options: normalizeSharedUseOptions(values.options),
    }
    demoModeSetupEnabling.value = false
    wizardPage.value = 'main'
  }

  function cancelDemoModeSetup() {
    demoModeSetupEnabling.value = false
    wizardPage.value = 'main'
  }

  function showErrorModal(serviceName: BackendServiceName) {
    errorModalServiceName.value = serviceName
    errorModalDetails.value = backendServices.getServiceErrorDetails(serviceName)
    errorModalOpen.value = true
  }

  function closeErrorModal() {
    errorModalOpen.value = false
    errorModalServiceName.value = null
    errorModalDetails.value = null
  }

  return {
    pendingProductMode,
    pendingPreferredDevice,
    preferredDeviceOptions,
    preferredDeviceKey,
    ensurePreferredDeviceSeeded,
    setPendingPreferredDevice,
    applyPreferredDevice,
    rewriteStoredDevicePicks,
    afterDeviceRewrite,
    overrideExistingDeviceSelection,
    installSelection,
    disabledBackends,
    setBackendDisabled,
    restoreDisabledBackends,
    comfyUiNeedsVariantSwitch,
    wizardDirty,
    wizardPage,
    channelsSetupOrigin,
    backendRows,
    isBusy,
    rowsNeedingInstall,
    primaryLabel,
    canClose,
    canRunPrimary,

    errorModalOpen,
    errorModalServiceName,
    errorModalDetails,

    initialize,
    openWizard,
    openChannelsSetup,
    setPendingMode,
    syncPresetsForCurrentProductMode,
    seedInstallSelection,
    toggleBackend,
    togglePhisonAidaptiv,
    phisonAidaptivRow,
    commitAndInstall,
    dismiss,
    finishChannelsSetup: closeWizard,
    leaveWizard,
    openCloudModeSetup,
    finishCloudModeSetup: closeWizard,
    demoModeView,
    demoModeChanged,
    demoModeHasPasscode,
    demoModeSetupEnabling,
    toggleDemoMode,
    openDemoModeSetup,
    applyDemoModeSetup,
    cancelDemoModeSetup,
    installBackend,
    repairBackend,
    reinstallBackend,
    updateBackend,
    restartBackend,
    showErrorModal,
    closeErrorModal,
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useSetupWizard, import.meta.hot))
}
