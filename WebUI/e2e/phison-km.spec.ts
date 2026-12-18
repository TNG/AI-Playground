import { test } from './fixtures'
import { LLAMACPP_ONLY_TAG } from './chatBackend'

// aiDAPTIV's Phison KM retrieval without Phison hardware: the developer test preset runs it on
// the standard llama.cpp build with a small model, on the Pi agent harness like aiDAPTIV itself.
// What it cannot show is aiDAPTIV's own build, its SSD offload, or its speed.

test.describe('Phison KM', () => {
  test(
    'pre-reads an uploaded document and answers from it out of the KV cache',
    { tag: [LLAMACPP_ONLY_TAG] },
    async ({ app }) => {
      test.setTimeout(40 * 60_000)
      await app.installAllBackends()
      await app.runPhisonKmPreset({
        question:
          'According to the document, what is the secret passphrase for the AI Playground e2e suite?',
        answer: 'opalescent-narwhal-4271',
        minCachedTokens: 2000,
      })
    },
  )
})
