import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { captureWebsite, type WebsiteCaptureInput } from '../agentBrowser.ts'
import { jsonSchemaParameters } from '../piCustomTools.ts'
import { resolvePreviewUrl } from '../piWorkspaceRuntime.ts'
import { loadPi } from '../piRuntime.ts'
import { screenshotToolResult } from './screenshotOutput.ts'
import type { AgentCapability, CapabilityHost } from './types.ts'

// ── web-screenshot capability ────────────────────────────────────────────────
//
// The capture-only half of Web debugging: navigate to a page, save what it
// looks like. No script execution, no console reading, no play-testing — which
// is exactly why it may be on by default while Web debugging stays opt-in.

export const WEB_SCREENSHOT_TOOL = 'webScreenshot'

const SCREENSHOT_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    url: {
      type: 'string',
      description:
        'Page to capture: a full http(s) URL, or a workspace-relative path like "index.html" ' +
        '(resolved against the workspace preview server).',
    },
    width: { type: 'number', description: 'Viewport width in pixels (200–4000; default 1280).' },
    height: { type: 'number', description: 'Viewport height in pixels (200–4000; default 800).' },
  },
  required: ['url'],
}

async function buildWebScreenshotTool(host: CapabilityHost): Promise<ToolDefinition[]> {
  const pi = await loadPi()
  return [
    pi.defineTool({
      name: WEB_SCREENSHOT_TOOL,
      label: WEB_SCREENSHOT_TOOL,
      description:
        'Take a screenshot of an existing web page and save a PNG of its visible area (the ' +
        'viewport) at a chosen size into the workspace for the user to look at. It cannot ' +
        'create, generate or edit an image: the only pictures it produces are of a real page ' +
        'at a real URL. It cannot scroll below the fold or capture a single element, and it ' +
        'cannot run scripts, read the console or inspect the page. You cannot see the picture ' +
        'yourself — to read a page use the web tools instead.',
      parameters: jsonSchemaParameters(SCREENSHOT_INPUT_SCHEMA),
      execute: async (toolCallId, params, signal) => {
        const raw = (params ?? {}) as Record<string, unknown>
        const unsupported = ['text', 'selector'].filter((key) => raw[key] !== undefined)
        if (unsupported.length > 0) {
          const named = unsupported.map((key) => `"${key}"`).join(' or ')
          throw new Error(
            `webScreenshot captures the page's viewport only and does not accept ${named}.`,
          )
        }
        const { url, width, height } = raw as {
          url?: string
          width?: number
          height?: number
        }
        const resolvedUrl = resolvePreviewUrl(url)
        if (!resolvedUrl) throw new Error('webScreenshot requires a url')
        const input: WebsiteCaptureInput = {
          url: resolvedUrl,
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        }
        const result = await captureWebsite(host.sessionId, host.workspaceDir, input, signal)
        return screenshotToolResult(host, toolCallId, result)
      },
    }) as ToolDefinition,
  ]
}

export const webScreenshotCapability: AgentCapability = {
  id: 'web-screenshot',
  label: 'Website screenshots',
  summary:
    'Open a web page and save a picture of its visible area into the workspace, so the ' +
    'agent can show the user what a site looks like.',
  buildTools: buildWebScreenshotTool,
  requestable: true,
}
