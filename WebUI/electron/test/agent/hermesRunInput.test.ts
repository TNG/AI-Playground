import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hermesRunInput } from '../../agent/hermes/hermesRunInput'
import { staleGatewayReason } from '../../adapters/backends/hermesConfig'

describe('the input of a Hermes run', () => {
  let dir: string
  let realDir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-hermes-input-'))
    realDir = path.resolve(dir) + path.sep
    fs.writeFileSync(path.join(dir, 'photo.png'), 'png')
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'text')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const sessionAttachments = () => ({ dir, reference: '/attachments' })

  it("names a Session's attachments by their real, native path, which Hermes can open", () => {
    const input = hermesRunInput('Look at @/attachments/photo.png', sessionAttachments(), false)
    expect(input).toBe(`Look at @${realDir}photo.png`)
  })

  it('lists the Session documents, by real path, when document search is on', () => {
    const input = hermesRunInput('What is in my notes?', sessionAttachments(), true)
    expect(input).toBe(
      'What is in my notes?\n\n' +
        `Documents attached to this Session (search them with the rag tool): ${realDir}notes.txt`,
    )
  })

  it('leaves a game folder, whose attachments live in the Workspace, as it is', () => {
    const folder = { dir, reference: 'attachments' }
    expect(hermesRunInput('Use @attachments/photo.png', folder, false)).toBe(
      'Use @attachments/photo.png',
    )
  })

  describe('in the tool container', () => {
    const mount = '/attachments/session-1'

    it("names a Session's attachments where the container mounts them", () => {
      expect(
        hermesRunInput('Look at @/attachments/photo.png', sessionAttachments(), false, mount),
      ).toBe('Look at @/attachments/session-1/photo.png')
    })

    it('lists the Session documents by their container path', () => {
      expect(hermesRunInput('Notes?', sessionAttachments(), true, mount)).toBe(
        'Notes?\n\n' +
          'Documents attached to this Session (search them with the rag tool): ' +
          '/attachments/session-1/notes.txt',
      )
    })

    it('leaves a game folder, which the container sees inside the Workspace, as it is', () => {
      const folder = { dir, reference: 'attachments' }
      expect(hermesRunInput('Use @attachments/photo.png', folder, false, mount)).toBe(
        'Use @attachments/photo.png',
      )
    })
  })
})

describe('when a running Hermes gateway is restarted', () => {
  const running = { toolCatalog: '[]', workspaceDir: 'C:/sessions/one', sandbox: null }
  const next = { toolCatalog: '[]', workspaceDir: 'C:/sessions/one', sandbox: null }

  it('keeps a gateway that serves the same tools in the same folder', () => {
    expect(staleGatewayReason(running, next)).toBe(null)
  })

  it('restarts for another folder, since Hermes reads terminal.cwd only at startup', () => {
    expect(staleGatewayReason(running, { ...next, workspaceDir: 'C:/sessions/two' })).toBe(
      'workspace folder',
    )
  })

  it('restarts for another tool set, since Hermes lists MCP tools only at startup', () => {
    expect(staleGatewayReason(running, { ...next, toolCatalog: '[["rag"]]' })).toBe('AIPG tool set')
  })

  it('restarts when tool search is switched, since Hermes reads its config only at startup', () => {
    expect(
      staleGatewayReason({ ...running, toolSearch: true }, { ...next, toolSearch: false }),
    ).toBe('tool search setting')
  })

  it('restarts when the tool sandbox is switched on or off', () => {
    expect(staleGatewayReason(running, { ...next, sandbox: 'abc' })).toBe('tool sandbox')
    expect(staleGatewayReason({ ...running, sandbox: 'abc' }, next)).toBe('tool sandbox')
  })

  it("restarts when the container's mounts change, since Docker fixes them at creation", () => {
    const boxed = { ...running, sandbox: 'abc' }
    expect(staleGatewayReason(boxed, { ...next, sandbox: 'def' })).toBe('tool sandbox')
    expect(staleGatewayReason(boxed, { ...next, sandbox: 'abc' })).toBe(null)
  })
})
