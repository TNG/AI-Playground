import { describe, expect, expectTypeOf, it } from 'vitest'
import type {
  ConversationsInvokeName,
  InvokeHandlerMap,
  MainInvokeChannelName,
  SessionsInvokeName,
} from '../../kernel/ipcRegistries'
import type { buildConversationsRegistry } from '../../kernel/registries/conversations'
import type { buildSessionsRegistry } from '../../kernel/registries/sessions'

// Compile-time registry proofs (#301 batch A): vue-tsc enforces every
// assertion here (an expectTypeOf mismatch is a type error), while vitest
// runs the blocks as trivially green. `import type` only — these modules
// pull in 'electron', which does not exist in the vitest node environment.

describe('per-owner handler registries', () => {
  it('extracts exactly the five conversations channels from the manifest', () => {
    expectTypeOf<ConversationsInvokeName>().toEqualTypeOf<
      | 'conversations:bootstrap'
      | 'conversations:migrate'
      | 'conversations:save'
      | 'conversations:delete'
      | 'conversations:saveLastMainKey'
    >()
  })

  it('extracts exactly the sessions channels and builds a registry for them', () => {
    expectTypeOf<SessionsInvokeName>().toEqualTypeOf<
      | 'sessions:list'
      | 'sessions:create'
      | 'sessions:open'
      | 'sessions:missingArtifacts'
      | 'sessions:rename'
      | 'sessions:setReachable'
      | 'sessions:migrateHomeAgentThreads'
      | 'sessions:setRealShellFolders'
      | 'sessions:addFolder'
      | 'sessions:removeFolder'
      | 'sessions:setFolderAccess'
      | 'sessions:starFolder'
      | 'sessions:missingWorkspace'
      | 'sessions:locateWorkspace'
      | 'sessions:startNewWorkspace'
      | 'sessions:openFolder'
      | 'sessions:pin'
      | 'sessions:setIncludedInOverviews'
      | 'sessions:refreshOverviewSummary'
      | 'sessions:retryOverviewUpdate'
      | 'sessions:resumePendingOverviewUpdates'
      | 'sessions:overviewUpdates'
      | 'sessions:pickAgent'
      | 'sessions:createGroup'
      | 'sessions:moveToGroup'
      | 'sessions:renameGroup'
      | 'sessions:deleteGroup'
      | 'sessions:setGroupExpanded'
      | 'sessions:setShowMore'
      | 'sessions:delete'
      | 'sessions:deletePreview'
      | 'sessions:saveBugReport'
      | 'sessions:revealBugReport'
      | 'sessions:harnessSession'
      | 'sessions:taskRunHarness'
      | 'sessions:saveTimelineMessages'
      | 'sessions:removeTimelineMessages'
      | 'sessions:addHiddenMessages'
      | 'sessions:clearHiddenMessages'
      | 'sessions:clearAllHiddenMessages'
      | 'sessions:saveChatTranscript'
      | 'sessions:recordAudioTurn'
      | 'sessions:listArtifacts'
      | 'sessions:listCreatedFiles'
      | 'sessions:deleteArtifact'
      | 'sessions:openArtifact'
      | 'sessions:readSettings'
      | 'sessions:writePresetSettings'
      | 'sessions:writeSelectedPreset'
      | 'sessions:rewriteDevicePicks'
      | 'sessions:beginTurn'
      | 'sessions:endTurn'
      | 'sessions:newestArtifact'
    >()
    expectTypeOf<
      keyof ReturnType<typeof buildSessionsRegistry>
    >().toEqualTypeOf<SessionsInvokeName>()
  })

  it('keeps channels-owned rows out of the main-side names', () => {
    expectTypeOf<
      Extract<MainInvokeChannelName, `channel:${string}` | `channels:${string}`>
    >().toBeNever()
  })

  it('builds a registry keyed by exactly the conversations domain', () => {
    expectTypeOf<
      keyof ReturnType<typeof buildConversationsRegistry>
    >().toEqualTypeOf<ConversationsInvokeName>()
  })

  it('rejects a registry literal that misses a channel (planted omission)', () => {
    const incomplete = {
      'conversations:bootstrap': async () => ({ status: 'error' as const, error: '' }),
      'conversations:migrate': async () => ({ status: 'error' as const, error: '' }),
      'conversations:save': async () => ({ success: false as const, error: '' }),
      'conversations:delete': async () => ({ success: false as const, error: '' }),
      // @ts-expect-error satisfies must reject the missing 'conversations:saveLastMainKey'
    } satisfies InvokeHandlerMap<ConversationsInvokeName>
    expect(Object.keys(incomplete)).not.toContain('conversations:saveLastMainKey')
  })
})
