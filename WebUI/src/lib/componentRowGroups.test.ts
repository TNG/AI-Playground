import { describe, expect, it } from 'vitest'
import type { BackendServiceName } from '@/assets/js/store/backendServices'
import { groupComponentRows } from './componentRowGroups'

const rows = (...names: BackendServiceName[]) => names.map((serviceName) => ({ serviceName }))

describe('groupComponentRows', () => {
  it('splits rows into core, its nested sidecars, the rest of the group and everything else', () => {
    const groups = groupComponentRows(
      rows(
        'comfyui-backend',
        'whisper-backend',
        'ai-backend',
        'home-agent-backend',
        'llamacpp-backend',
        'qwen3-tts-backend',
      ),
    )

    expect(groups.core).toEqual({ serviceName: 'ai-backend' })
    expect(groups.coreDependents).toEqual(rows('whisper-backend', 'qwen3-tts-backend'))
    expect(groups.aiPlaygroundOptional).toEqual(rows('home-agent-backend'))
    expect(groups.ungrouped).toEqual(rows('comfyui-backend', 'llamacpp-backend'))
  })

  it('has no core row when Core Services is not listed', () => {
    expect(groupComponentRows(rows('comfyui-backend')).core).toBeNull()
  })
})
