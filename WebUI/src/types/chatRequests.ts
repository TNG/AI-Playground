import type { ChannelKind } from '@/assets/js/store/channels/types'

/**
 * Main → renderer questions a chat tool needs answered.
 *
 * Chat tool bodies run in main. A handful of things genuinely belong to the
 * window, and this is how main asks for them rather than handing the whole tool
 * back: the speech engine seam (`speechIO`), where a missing voice model opens
 * the download prompt; Chromium's audio decoder, which turns a non-WAV
 * attachment into something an STT server takes; a Channel's spoken reply; and a
 * screenshot of a 3D model for a channel, which needs a WebGL `<model-viewer>`.
 *
 * The wire shape is `artifact:request`'s: main sends, the current window
 * replies by `requestId`, and `{ progress: true }` reports a phase without
 * settling.
 */

export type SpeechVoiceSelection = {
  /** Preset speaker id (Qwen3 `custom_voice`). */
  speaker?: string
  language?: string
  mode?: 'custom_voice' | 'voice_design'
  /** Speaking-style hint, or the description a `voice_design` voice is built from. */
  instruct?: string
  /** One of the user's saved voices, by name; overrides speaker/mode/instruct. */
  voiceName?: string
  /** Persist speaker/language/mode as the user's default (Qwen3 only). */
  rememberAsDefault?: boolean
}

/** A synthesized clip as the engine seam hands it back. */
export type SpeechClipPayload = {
  audioBase64: string
  mediaType: string
  /** The voice actually used — an external engine may override the selection. */
  voice: string
  engine: 'qwen3' | 'kokoro' | 'external'
  /** Qwen3 only: the mode that ran, which includes `voice_clone` for a saved voice. */
  mode?: 'custom_voice' | 'voice_design' | 'voice_clone'
  /** Qwen3 only: the language the sidecar reports. */
  language?: string
}

export type ChatAskBody =
  | { kind: 'speech-synthesize'; text: string; voice: SpeechVoiceSelection }
  | { kind: 'speech-transcribe'; audioBase64: string; mediaType?: string }
  /** A Channel reply read aloud; null when none could be made. Its model download is asked on `channel`. */
  | { kind: 'channel-voice-reply'; channel: ChannelKind; text: string; replyTo?: string }
  /** The `.glb` travels as bytes: a workspace file is under no root the window can load. */
  | { kind: 'render-3d-thumbnail'; modelBase64: string }
  /**
   * An in-chat media run would move to a GPU the session's selected GPU can't
   * serve (ComfyUI has no device for it). The card asks before the run starts;
   * `remember` (per app run) suppresses further asks for the same device pair.
   */
  | { kind: 'confirm-media-device'; sessionDeviceName: string; mediaDeviceName: string }

/** The `confirm-media-device` answer: proceed, and whether to stop asking for this pair. */
export type MediaDeviceConsentAnswer = { proceed: boolean; remember?: boolean }

/** A rendered 3D screenshot: JPEG bytes, base64 without a data-URI prefix. */
export type Render3dThumbnailResult = { base64: string; mime: 'image/jpeg' }

/** `conversationKey` names the asking turn, so a remote kernel asks the renderer that started it. */
export type ChatAskPayload = ChatAskBody & { requestId: string; conversationKey?: string }

/** Phases a long request reports while it runs, for the tool's activity. */
export type ChatAskPhase = 'loading-model' | 'generating'

export type ChatAnswerPayload =
  | { requestId: string; progress: true; phase?: ChatAskPhase }
  | { requestId: string; result: unknown }
  /** `declined`: the user declined the model download the answer needed. */
  | { requestId: string; error: string; declined?: true }
