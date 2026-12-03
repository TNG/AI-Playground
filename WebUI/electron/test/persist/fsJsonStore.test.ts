import { describe, expect, it, vi } from 'vitest'

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { makeWriteChains } = await import('../../persist/fsJsonStore')

describe('makeWriteChains', () => {
  it('prunes a settled key so the map does not grow without bound', async () => {
    const chains = makeWriteChains()
    await chains.serialize('a', async () => 'ok')
    expect(chains.pendingCountForTest()).toBe(0)
  })

  it('keeps a key while a later write is still in flight, then prunes', async () => {
    const chains = makeWriteChains()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = chains.serialize('a', async () => held)
    expect(chains.pendingCountForTest()).toBe(1)
    const second = chains.serialize('a', async () => 'done')
    expect(chains.pendingCountForTest()).toBe(1)
    release()
    await first
    await second
    expect(chains.pendingCountForTest()).toBe(0)
  })

  it('prunes after a rejected run without leaving an unhandled rejection', async () => {
    const chains = makeWriteChains()
    await expect(
      chains.serialize('a', async () => {
        throw new Error('nope')
      }),
    ).rejects.toThrow('nope')
    expect(chains.pendingCountForTest()).toBe(0)
  })

  it('drains every chain with pending work, in order, and settles only after it', async () => {
    const chains = makeWriteChains()
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    void chains.serialize('a', async () => {
      await held
      order.push('a1')
    })
    void chains.serialize('b', async () => {
      order.push('b1')
    })
    void chains.serialize('a', async () => {
      order.push('a2')
    })

    let drained = false
    const draining = chains.drainAll().then(() => {
      drained = true
    })
    expect(drained).toBe(false)

    release()
    await draining
    expect(order).toEqual(['b1', 'a1', 'a2'])
    expect(drained).toBe(true)
    expect(chains.pendingCountForTest()).toBe(0)
  })
})
