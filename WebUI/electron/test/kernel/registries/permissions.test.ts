import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

const { buildPermissionsRegistry } = await import('../../../kernel/registries/permissions')
import type { requestDownloadConsent as consentFn } from '../../../permissions/permissionsService'

// A panel download says `conversationKey: null`: forwarded as null it is
// attributed to no turn; dropped like an unnamed key it would inherit the
// owner of whatever turn happens to be waiting on the user.

const requestDownloadConsent = vi.fn<typeof consentFn>(async () => {})
const registry = buildPermissionsRegistry({
  requestDownloadConsent,
  requestVramWarningConsent: vi.fn(),
  listGrants: vi.fn(),
  grantPermission: vi.fn(),
  revokePermission: vi.fn(),
  restorePermission: vi.fn(),
  migrateGrants: vi.fn(),
  handlePermissionsPromptResponse: vi.fn(),
})

const models = [{ repo_id: 'some/model', type: 'tts', backend: 'openvino' }]

beforeEach(() => {
  requestDownloadConsent.mockClear()
})

describe('permissions:requestDownload owner scoping', () => {
  it('forwards an explicit null so a panel download is attributed to no turn', async () => {
    const result = await registry['permissions:requestDownload']({} as never, models, {
      conversationKey: null,
    })
    expect(result).toEqual({ success: true })
    expect(requestDownloadConsent).toHaveBeenCalledWith(
      models,
      expect.objectContaining({ conversationKey: null }),
    )
  })

  it('keeps owner inference for a download that names no owner', async () => {
    await registry['permissions:requestDownload']({} as never, models, undefined)
    expect(requestDownloadConsent).toHaveBeenCalledTimes(1)
    const [, options] = requestDownloadConsent.mock.calls[0]
    expect('conversationKey' in (options ?? {})).toBe(false)
  })

  it('forwards a turn conversation key', async () => {
    await registry['permissions:requestDownload']({} as never, models, {
      conversationKey: 'session-1',
    })
    expect(requestDownloadConsent).toHaveBeenCalledWith(
      models,
      expect.objectContaining({ conversationKey: 'session-1' }),
    )
  })

  it('drops an empty conversation key as if unnamed', async () => {
    await registry['permissions:requestDownload']({} as never, models, { conversationKey: '' })
    expect(requestDownloadConsent).toHaveBeenCalledTimes(1)
    const [, options] = requestDownloadConsent.mock.calls[0]
    expect('conversationKey' in (options ?? {})).toBe(false)
  })
})
