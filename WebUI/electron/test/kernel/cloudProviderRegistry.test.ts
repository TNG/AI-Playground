import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({
  safeStorage: {
    encryptString: vi.fn((raw: string) => Buffer.from(`enc:${raw}`)),
    decryptString: vi.fn((blob: Buffer) => blob.toString().replace(/^enc:/, '')),
  },
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const fetchCloudUpstreamMock = vi.fn()
vi.mock('../../adapters/cloudUpstream', () => ({
  fetchCloudUpstream: (request: unknown) => fetchCloudUpstreamMock(request),
}))

import { appLoggerInstance } from '../../observability/logger.ts'
import { buildCloudProviderRegistry } from '../../kernel/registries/cloudProvider.ts'

const event = {} as Electron.IpcMainInvokeEvent

let tmpDir: string

function registryWith(key: string | null) {
  return buildCloudProviderRegistry({
    cloudProviderKeyPath: (providerId: string) =>
      path.join(tmpDir, `cloud-provider-${providerId}.json`),
    readCloudProviderKey: () => key,
  })
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-provider-registry-'))
  vi.clearAllMocks()
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('cloudProvider:listModels', () => {
  it('reports a missing key instead of fetching header-less', async () => {
    const registry = registryWith(null)
    const listModels = registry['cloudProvider:listModels']
    const result = await listModels(event, 'p1', 'https://example.test', 'bearer')
    expect(result).toEqual({ success: false, error: 'missing-key', missingKey: true })
    expect(fetchCloudUpstreamMock).not.toHaveBeenCalled()
  })

  it('passes the upstream model list through', async () => {
    fetchCloudUpstreamMock.mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 }),
    )
    const registry = registryWith('stored-key')
    const result = await registry['cloudProvider:listModels'](
      event,
      'p1',
      'https://example.test',
      'bearer',
    )
    expect(result).toEqual({ success: true, data: [{ id: 'm1' }] })
    expect(fetchCloudUpstreamMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'p1', url: '/v1/models' }),
    )
  })
})

describe('cloudProvider:saveKey', () => {
  it('stores the encrypted key file', async () => {
    const registry = registryWith(null)
    const result = await registry['cloudProvider:saveKey'](event, 'p1', 'sk-secret')
    expect(result).toEqual({ success: true })
    expect(fs.existsSync(path.join(tmpDir, 'cloud-provider-p1.json'))).toBe(true)
  })

  it('reports and logs an unwritable key path', async () => {
    const registry = buildCloudProviderRegistry({
      cloudProviderKeyPath: (providerId: string) =>
        path.join(tmpDir, 'no-such-dir', `${providerId}.json`),
      readCloudProviderKey: () => null,
    })
    const result = await registry['cloudProvider:saveKey'](event, 'p1', 'sk-secret')
    expect(result.success).toBe(false)
    expect('error' in result && result.error).toBeTruthy()
    expect(appLoggerInstance.error).toHaveBeenCalledWith(
      expect.stringContaining('saveKey(p1) failed'),
      'cloud-upstream',
    )
  })

  it('clears the stored key when handed an empty string', async () => {
    const registry = registryWith(null)
    await registry['cloudProvider:saveKey'](event, 'p1', 'sk-secret')
    const result = await registry['cloudProvider:saveKey'](event, 'p1', '')
    expect(result).toEqual({ success: true })
    expect(fs.existsSync(path.join(tmpDir, 'cloud-provider-p1.json'))).toBe(false)
  })
})
