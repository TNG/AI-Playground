import { describe, expect, it } from 'vitest'
import { withSharedUvCache } from '../../../adapters/install/uvBasedBackends/uvSharedCache.ts'

describe('withSharedUvCache', () => {
  it('hardlinks from the shared cache, over any caller cache or link mode', () => {
    expect(
      withSharedUvCache(
        { UV_CACHE_DIR: 'C:\\Users\\a\\uv', UV_LINK_MODE: 'symlink', UV_NO_CONFIG: '1' },
        'D:\\Shared\\uv-cache',
      ),
    ).toEqual({ UV_CACHE_DIR: 'D:\\Shared\\uv-cache', UV_LINK_MODE: 'hardlink', UV_NO_CONFIG: '1' })
  })

  it('copies for --no-cache runs and uv started by a backend process', () => {
    expect(withSharedUvCache({}, 'D:\\Shared\\uv-cache', true)).toEqual({
      UV_CACHE_DIR: 'D:\\Shared\\uv-cache',
      UV_LINK_MODE: 'copy',
    })
  })

  it('leaves a per-user install on the caller cache and link mode', () => {
    expect(withSharedUvCache({ UV_LINK_MODE: 'clone' }, undefined, true)).toEqual({
      UV_LINK_MODE: 'clone',
    })
  })
})
