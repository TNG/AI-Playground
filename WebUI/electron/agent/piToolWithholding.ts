import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

type RequestBody = Record<string, unknown>

/** A chat request body that offers the model no tools. */
export function withoutTools(payload: RequestBody): RequestBody {
  const { tools: _tools, tool_choice: _choice, parallel_tool_calls: _parallel, ...body } = payload
  return body
}

/** Strips the tools from every request while `withheld()` holds (Shared Use without tool calling). */
export function createToolWithholdingExtension(withheld: () => boolean): ExtensionFactory {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      const payload = event.payload as RequestBody | null
      if (!withheld() || !payload) return
      return withoutTools(payload)
    })
  }
}
