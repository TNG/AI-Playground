import { describe, expect, it } from 'vitest'
import { withSharedUvEnv } from '../../../adapters/install/uvBasedBackends/sharedUvEnv.ts'

describe('withSharedUvEnv', () => {
  it('hardlinks from the shared cache on the managed interpreter, over any caller value', () => {
    expect(
      withSharedUvEnv(
        {
          UV_CACHE_DIR: 'C:\\Users\\a\\uv',
          UV_LINK_MODE: 'symlink',
          UV_PYTHON_PREFERENCE: 'system',
          UV_NO_CONFIG: '1',
        },
        'D:\\Shared\\uv-cache',
      ),
    ).toEqual({
      UV_CACHE_DIR: 'D:\\Shared\\uv-cache',
      UV_LINK_MODE: 'hardlink',
      UV_PYTHON_PREFERENCE: 'only-managed',
      UV_NO_CONFIG: '1',
    })
  })

  it('copies for --no-cache runs and uv started by a backend process', () => {
    expect(withSharedUvEnv({}, 'D:\\Shared\\uv-cache', true)).toEqual({
      UV_CACHE_DIR: 'D:\\Shared\\uv-cache',
      UV_LINK_MODE: 'copy',
      UV_PYTHON_PREFERENCE: 'only-managed',
    })
  })

  it('leaves a per-user install on the caller settings', () => {
    expect(withSharedUvEnv({ UV_LINK_MODE: 'clone' }, undefined, true)).toEqual({
      UV_LINK_MODE: 'clone',
    })
  })
})
