import { expect, test } from './fixtures'

// Assistant as a chat: plain text, reasoning, and a Session document the answer must come
// from. aiDAPTIV™ is left out; media and speech have their own specs.

type ChatCase = {
  preset: string
  prompt: string
  attach?: 'image' | 'document'
  doc?: 'txt' | 'pdf'
  /** Appended to the test title to distinguish same-preset variants (e.g. txt vs pdf). */
  label?: string
  /** Click the answer's code-block Copy button and check the clipboard holds that code. */
  copiesCode?: boolean
}

const CHAT_PRESETS: ChatCase[] = [
  {
    preset: 'Assistant',
    prompt: 'In one short sentence, what is a large language model?',
    label: 'plain text',
  },
  {
    preset: 'Assistant',
    prompt: 'What is 17 multiplied by 23? Reply with just the number.',
    label: 'reasoning',
  },
  {
    preset: 'Assistant',
    prompt:
      'Write a Python function that adds two numbers. Do not create any files: reply in ' +
      'this chat with exactly one fenced Python code block.',
    label: 'code block copy',
    copiesCode: true,
  },
  // NOTE: A vision case is intentionally omitted here. Attaching an image is gated
  // on the selected model supporting vision (PromptArea.vue `canAttachImages`), and
  // Assistant's default model is text-only. Exercising vision now requires selecting
  // a vision-capable model in the picker, which `runChatPreset` doesn't do.
  {
    preset: 'Assistant',
    prompt:
      'According to the attached document, what is the secret passphrase for the AI Playground e2e suite?',
    attach: 'document',
    doc: 'txt',
    label: 'RAG txt source',
  },
  {
    preset: 'Assistant',
    prompt:
      'According to the attached document, what is the secret passphrase for the AI Playground e2e suite?',
    attach: 'document',
    doc: 'pdf',
    label: 'RAG pdf source',
  },
]

test.describe('Chat presets', () => {
  for (const { preset, prompt, attach, doc, label, copiesCode } of CHAT_PRESETS) {
    const title = label
      ? `"${preset}" preset replies to a prompt (${label})`
      : `"${preset}" preset replies to a prompt`
    test(title, async ({ app, electronApp }) => {
      test.setTimeout(40 * 60_000)
      await app.installAllBackends()
      await app.runChatPreset({ preset, prompt, attach, doc })
      if (!copiesCode) return
      await test.step('Copy the code block to the clipboard', async () => {
        const readClipboard = () => electronApp.evaluate(({ clipboard }) => clipboard.readText())
        const sentinel = `aipg-e2e-${Date.now()}`
        await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), sentinel)
        // A locked or disconnected Windows session refuses every clipboard call, not just ours.
        test.skip(
          (await readClipboard()) !== sentinel,
          'The system clipboard is unavailable in this desktop session',
        )
        // The rendered answer drops the trailing spaces models leave on blank lines.
        const squash = (text: string) => text.replace(/\s+/g, ' ').trim()
        const answer = squash(await app.main.lastAssistantText())
        // Windows drops a clipboard write while a clipboard watcher (KeePassXC, RDP) holds it.
        await expect(async () => {
          await app.main.copyFirstCodeBlock()
          const copied = squash(await readClipboard())
          expect(copied, 'Copy should put the code on the clipboard').not.toEqual('')
          expect(copied).not.toEqual(sentinel)
          expect(answer).toContain(copied)
        }).toPass({ timeout: 30_000 })
      })
    })
  }
})
