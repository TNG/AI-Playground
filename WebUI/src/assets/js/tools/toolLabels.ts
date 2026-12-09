// Friendly, user-facing labels for tool calls. Shared by the desktop chat tool
// card (ChatToolDisplay.vue) and the remote channel markers (channel adapters)
// so a tool reads the same on every surface.

const FRIENDLY_LABELS: Record<string, string> = {
  captureScreenshot: 'Capture screenshot',
  synthesizeTextToSpeech: 'Synthesize speech',
  transcribeAudio: 'Transcribe audio',
  comfyUI: 'Generate media',
  comfyUiImageEdit: 'Transform image',
  visualizeObjectDetections: 'Visualize detections',
}

const SESSION_SETTINGS_LABELS: Record<string, string> = {
  synthesizeTextToSpeech: 'Text To Speech',
  transcribeAudio: 'Speech To Text',
}

/** A Tool's name as Session Settings lists it. */
export function toolSettingsLabel(name: string): string {
  return SESSION_SETTINGS_LABELS[name] ?? toolDisplayLabel(name)
}

/**
 * Turn a raw tool name (a static tool name, a `tool-*` part type, or an MCP
 * `mcp__<server>__<tool>` dynamic name) into a concise human-readable label.
 */
export function toolDisplayLabel(rawName: string): string {
  // Tolerate being handed a part type like `tool-comfyUI`.
  const name = rawName.startsWith('tool-') ? rawName.slice('tool-'.length) : rawName

  if (name.startsWith('mcp__')) {
    const parts = name.split('__')
    if (parts.length >= 3) {
      const serverId = parts[1]
      const toolName = parts.slice(2).join('__')
      return `${serverId} - ${toolName}`
    }
    return name
  }

  return FRIENDLY_LABELS[name] ?? name
}
