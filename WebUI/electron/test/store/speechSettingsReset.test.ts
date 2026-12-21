import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// App Settings → Speech owns the speech reset: resetAllSpeechSettings snaps
// both sides with no audio preset active. Created voices and the external
// endpoint credentials are user data (ADR-0004) and must survive it. A
// recording or transcription in flight keeps the engine it prepared.

const audioRecorderApi = vi.hoisted(() => ({ isRecording: false, isTranscribing: false }))

vi.mock('@/assets/js/store/audioRecorder', () => ({
  useAudioRecorder: () => audioRecorderApi,
}))

vi.mock('@/assets/js/speech/speechIO', () => ({ stopSpeaking: vi.fn() }))

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => ({ activePresetWithVariant: null }),
}))

vi.mock('@/assets/js/store/backendServices', () => ({
  useBackendServices: () => ({
    info: [{ serviceName: 'openvino-backend', isSetUp: true, status: 'running' }],
    startTranscriptionServer: vi.fn(),
    startSpeechServer: vi.fn(),
    getTranscriptionServerUrl: vi.fn(async () => null),
    getSpeechServerUrl: vi.fn(async () => null),
  }),
}))

vi.mock('@/assets/js/store/models', () => ({
  useModels: () => ({
    checkTranscriptionModelExists: vi.fn(async () => false),
    checkSpeechModelExists: vi.fn(async () => false),
    getMissingTranscriptionModel: vi.fn(async () => []),
    getMissingSpeechModel: vi.fn(async () => []),
    getMissingQwenTtsModels: vi.fn(async () => []),
  }),
}))

vi.mock('@/assets/js/permissions/permissions', () => ({
  requestDownload: vi.fn(),
  notify: vi.fn(),
  requestVramWarning: vi.fn(),
  REMOTE_DOWNLOAD_GRANT: 'download:remote-turns',
  vramWarningGrantKey: (presetName: string) => `vram-warning:${presetName}`,
}))

vi.mock('@/assets/js/store/textInference', () => ({
  useTextInference: () => ({ sessionDeviceChoice: () => undefined }),
}))

vi.mock('@/assets/js/store/setupWizard', () => ({
  useSetupWizard: () => ({ openWizard: vi.fn() }),
}))

vi.mock('@/assets/js/store/productMode', () => ({
  useProductMode: () => ({ isNvidiaModeSelected: false }),
}))

vi.mock('@/assets/js/toast', () => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}))

vi.mock('@/assets/js/demoAwareStorage', () => ({
  demoAwareStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}))

const { useTextToSpeech } = await import('@/assets/js/store/textToSpeech')
const { useSpeechToText } = await import('@/assets/js/store/speechToText')
const { useQwen3TextToSpeech } = await import('@/assets/js/store/qwen3TextToSpeech')
const { useSpeechSettingsReset } = await import('@/assets/js/activeAudioPreset')
const { stopSpeaking } = await import('@/assets/js/speech/speechIO')
const { DEFAULT_WHISPER_OVMS_MODEL, DEFAULT_WHISPER_STANDALONE_MODEL } =
  await import('@/assets/js/whisperConstants')

const TTS_FALLBACK = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:8080/v1',
  model: 'm',
  voice: 'alloy',
  apiKey: 'k',
}
const STT_FALLBACK = { enabled: true, baseUrl: 'http://127.0.0.1:2022/v1', model: 'm', apiKey: 'k' }

function driftEverything(): void {
  const textToSpeech = useTextToSpeech()
  const qwen3Tts = useQwen3TextToSpeech()
  const speechToText = useSpeechToText()

  textToSpeech.selectedEngine = 'kokoro'
  textToSpeech.selectedKokoroVoice = 'am_michael'
  textToSpeech.fallback = { ...TTS_FALLBACK }

  qwen3Tts.defaultMode = 'voice_design'
  qwen3Tts.defaultInstruct = 'A calm voice'
  qwen3Tts.defaultVoiceName = 'Tammy'
  qwen3Tts.savedVoices.push({
    name: 'Tammy',
    instruct: 'A calm voice',
    language: 'Auto',
    seed: 7,
    previewFilePath: 'voices/tammy.wav',
  })
  qwen3Tts.voiceDraft = {
    name: 'Tammy',
    instruct: 'A calm voice',
    language: 'English',
    seed: 7,
    seedTouched: true,
    editingName: 'Tammy',
  }

  speechToText.selectedSttEngine = 'external'
  speechToText.selectedOvmsModel = 'OpenVINO/whisper-small-int8-ov'
  speechToText.selectedStandaloneModel = 'openai/whisper-small'
  speechToText.fallback = { ...STT_FALLBACK }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.mocked(stopSpeaking).mockClear()
  audioRecorderApi.isRecording = false
  audioRecorderApi.isTranscribing = false
})

describe('useSpeechSettingsReset', () => {
  it('resetAllSpeechSettings snaps both sides with no audio preset active', () => {
    driftEverything()

    useSpeechSettingsReset().resetAllSpeechSettings()

    const textToSpeech = useTextToSpeech()
    const qwen3Tts = useQwen3TextToSpeech()
    const speechToText = useSpeechToText()

    expect(stopSpeaking).toHaveBeenCalled()

    expect(textToSpeech.selectedEngine).toBe('qwen3')
    expect(textToSpeech.selectedKokoroVoice).toBe('af_heart')

    expect(qwen3Tts.defaultMode).toBe('custom_voice')
    expect(qwen3Tts.defaultInstruct).toBe('')
    expect(qwen3Tts.defaultVoiceName).toBe('')
    expect(qwen3Tts.savedVoices.map((v) => v.name)).toEqual(['Tammy'])
    expect(qwen3Tts.voiceDraft).toMatchObject({
      name: '',
      instruct: '',
      language: 'Auto',
      seedTouched: false,
      editingName: '',
    })

    expect(speechToText.selectedSttEngine).toBe('whisper')
    expect(speechToText.selectedOvmsModel).toBe(DEFAULT_WHISPER_OVMS_MODEL)
    expect(speechToText.selectedStandaloneModel).toBe(DEFAULT_WHISPER_STANDALONE_MODEL)
  })

  it('keeps the endpoint credentials the user entered once', () => {
    driftEverything()

    useSpeechSettingsReset().resetAllSpeechSettings()

    expect(useTextToSpeech().fallback).toEqual(TTS_FALLBACK)
    expect(useSpeechToText().fallback).toEqual(STT_FALLBACK)
  })

  it('refuses the reset while a recording or transcription is in flight', () => {
    driftEverything()

    audioRecorderApi.isRecording = true
    expect(useSpeechSettingsReset().resetAllSpeechSettings()).toBe(false)
    audioRecorderApi.isRecording = false
    audioRecorderApi.isTranscribing = true
    expect(useSpeechSettingsReset().resetAllSpeechSettings()).toBe(false)
    audioRecorderApi.isTranscribing = false

    expect(stopSpeaking).not.toHaveBeenCalled()
    expect(useTextToSpeech().selectedEngine).toBe('kokoro')
    expect(useSpeechToText().selectedSttEngine).toBe('external')
  })

  it('resets once the recorder is idle again', () => {
    driftEverything()

    audioRecorderApi.isTranscribing = true
    expect(useSpeechSettingsReset().resetAllSpeechSettings()).toBe(false)
    audioRecorderApi.isTranscribing = false
    expect(useSpeechSettingsReset().resetAllSpeechSettings()).toBe(true)

    expect(useSpeechToText().selectedSttEngine).toBe('whisper')
  })
})
