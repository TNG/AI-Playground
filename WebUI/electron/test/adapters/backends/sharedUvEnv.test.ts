import { describe, expect, it } from 'vitest'
import { withSharedUvEnv } from '../../../adapters/install/uvBasedBackends/sharedUvEnv.ts'

describe('withSharedUvEnv', () => {
  it('forces copy and the managed interpreter on a shared install, after any caller value', () => {
    expect(
      withSharedUvEnv(
        { UV_LINK_MODE: 'hardlink', UV_PYTHON_PREFERENCE: 'system', UV_NO_CONFIG: '1' },
        true,
      ),
    ).toEqual({
      UV_LINK_MODE: 'copy',
      UV_PYTHON_PREFERENCE: 'only-managed',
      UV_NO_CONFIG: '1',
    })
  })

  it('leaves a per-user install on the caller settings', () => {
    expect(withSharedUvEnv({ UV_LINK_MODE: 'clone' }, false)).toEqual({
      UV_LINK_MODE: 'clone',
    })
  })
})
