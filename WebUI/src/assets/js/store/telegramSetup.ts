import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useChannels } from './channels'
import { useErrors } from './errors'

const DETECT_POLL_INTERVAL_MS = 2000
const DETECT_TIMEOUT_MS = 5000

// Deliberately not persisted: a pasted-but-unsaved token should survive the
// Component Manager unmounting when App Settings closes, but only in memory —
// a saved token lives in safeStorage, never in a persisted store.
export const useTelegramSetup = defineStore('telegramSetup', () => {
  const channelStore = useChannels()
  const errors = useErrors()

  const tokenInput = ref('')
  const showToken = ref(false)
  const detectedChatId = ref('')
  const detectStatus = ref<'idle' | 'loading' | 'error'>('idle')
  const detectError = ref('')
  const verifyStatus = ref<'idle' | 'loading' | 'success' | 'error'>('idle')
  const verifyError = ref('')

  const isAlreadyConfigured = computed(
    () => !!(channelStore.channels.telegram.config as { token?: string }).token,
  )

  // A valid token is <digits>:<35 alphanumeric chars>, total ≥ 40 chars with a colon.
  const tokenFormatOk = computed(() => {
    const t = tokenInput.value.trim()
    return t.includes(':') && t.split(':')[0].length > 0 && t.length >= 40
  })

  const hasAnyToken = computed(() => !!tokenInput.value || isAlreadyConfigured.value)
  const hasAnyChatId = computed(() => !!detectedChatId.value || isAlreadyConfigured.value)

  const canVerify = computed(() => hasAnyToken.value && hasAnyChatId.value)

  function currentSavedToken(): string {
    return (channelStore.channels.telegram.config as { token?: string }).token?.trim() ?? ''
  }

  async function pollForChatId(token: string): Promise<{ chatId: string } | { error: string }> {
    try {
      const quick = await window.electronAPI.channels.detectIdentity('telegram', { token })
      if ('identity' in quick) return { chatId: quick.identity }
    } catch (e) {
      console.error('pollForChatId initial detectIdentity failed:', e)
      detectError.value = 'Failed to contact the Channels service. Is it running?'
      return { error: detectError.value }
    }

    detectError.value = 'Waiting for a message… Open your bot in Telegram and send any message.'
    const deadline = Date.now() + DETECT_TIMEOUT_MS
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, DETECT_POLL_INTERVAL_MS))
      try {
        const r = await window.electronAPI.channels.detectIdentity('telegram', { token })
        if ('identity' in r) {
          detectError.value = ''
          return { chatId: r.identity }
        }
      } catch (e) {
        console.error('pollForChatId poll detectIdentity failed:', e)
        detectError.value = 'Failed to contact the Channels service. Is it running?'
        return { error: detectError.value }
      }
    }
    return {
      error:
        'Timed out waiting for a message. Make sure the bot is running and send any message to it, then click Detect again.',
    }
  }

  async function runDetectChatId() {
    detectStatus.value = 'loading'
    detectError.value = ''
    try {
      let result: { chatId: string } | { error: string }
      const trimmedToken = tokenInput.value.trim()
      if (trimmedToken) {
        try {
          await window.electronAPI.channels.inject('telegram', { token: trimmedToken })
        } catch (e) {
          console.error('runDetectChatId: inject(telegram) failed:', e)
        }
        result = await pollForChatId(trimmedToken)
      } else {
        const r = await window.electronAPI.channels.detectIdentityFromSaved('telegram')
        result = 'identity' in r ? { chatId: r.identity } : { error: r.error }
      }
      if ('chatId' in result) {
        detectedChatId.value = result.chatId
        detectStatus.value = 'idle'
        const tok = tokenInput.value.trim() || currentSavedToken()
        if (tok) {
          try {
            await window.electronAPI.channels.inject('telegram', {
              token: tok,
              chatId: result.chatId,
            })
          } catch (e) {
            console.error('runDetectChatId: inject(telegram) with chatId failed:', e)
          }
        }
        try {
          await window.electronAPI.channels.flushPending('telegram')
        } catch (e) {
          console.error('runDetectChatId: flushPending(telegram) failed:', e)
        }
      } else {
        detectStatus.value = 'error'
        detectError.value = result.error
      }
    } catch (e) {
      console.error('runDetectChatId failed:', e)
      detectStatus.value = 'error'
      detectError.value = e instanceof Error ? e.message : String(e)
    }
  }

  async function verify() {
    const token = tokenInput.value.trim()
    const chatId = detectedChatId.value || channelStore.telegramChatId
    verifyStatus.value = 'loading'
    verifyError.value = ''
    try {
      if (token && chatId) {
        const saveResult = await channelStore.saveChannelConfig('telegram', {
          kind: 'telegram',
          token,
          chatId,
        })
        if (!saveResult.success) {
          verifyStatus.value = 'error'
          verifyError.value = saveResult.error ?? 'Failed to save config'
          return
        }
      }
      if (!chatId) {
        verifyStatus.value = 'error'
        verifyError.value = 'No chat ID — complete Step 2 (Detect) first.'
        return
      }
      const result = await window.electronAPI.channels.test('telegram')
      if (result.success) {
        channelStore.setVerified('telegram')
        verifyStatus.value = 'success'
        const tokForInject = token || currentSavedToken()
        if (tokForInject && chatId) {
          try {
            await window.electronAPI.channels.inject('telegram', {
              token: tokForInject,
              chatId,
            })
          } catch (e) {
            console.error('verify: inject(telegram) failed:', e)
          }
        }
      } else {
        verifyStatus.value = 'error'
        verifyError.value = result.error ?? 'Unknown error'
      }
    } catch (e) {
      console.error('verify: test(telegram) failed:', e)
      verifyStatus.value = 'error'
      verifyError.value = e instanceof Error ? e.message : 'Verification failed'
    }
  }

  function syncSetupFieldsFromStore() {
    if (!detectedChatId.value && channelStore.telegramChatId) {
      detectedChatId.value = channelStore.telegramChatId
    }
  }

  async function clearConfig() {
    try {
      await channelStore.clearChannelConfig('telegram')
    } catch (e) {
      errors.report(e, {
        surface: 'silent',
        technicalMessage: 'clearConfig: failed to clear the Telegram config',
      })
    } finally {
      tokenInput.value = ''
      detectedChatId.value = ''
      detectStatus.value = 'idle'
      detectError.value = ''
      verifyStatus.value = 'idle'
      verifyError.value = ''
    }
  }

  return {
    tokenInput,
    showToken,
    detectedChatId,
    detectStatus,
    detectError,
    verifyStatus,
    verifyError,
    isAlreadyConfigured,
    tokenFormatOk,
    canVerify,
    runDetectChatId,
    verify,
    clearConfig,
    syncSetupFieldsFromStore,
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useTelegramSetup, import.meta.hot))
}
