import { describe, it, expect, vi } from 'vitest'
import { divertRoutineOutput } from '../../../adapters/backends/routineOutput'

const OVMS_STATS =
  '[2026-12-02 07:14:12.900][24488][llm_executor][info][llm_executor.hpp:105] All requests: 1; Scheduled requests: 1; Cache type: dynamic, cache usage: 99.7% of 5.7 GB;'

describe('divertRoutineOutput', () => {
  it('sends OVMS scheduler stats to debug and leaves nothing to log', () => {
    const logger = { debug: vi.fn() }
    expect(divertRoutineOutput(`${OVMS_STATS}\n`, logger, 'openvino-backend')).toBe('')
    expect(logger.debug).toHaveBeenCalledWith(OVMS_STATS, 'openvino-backend')
  })

  it('diverts ComfyUI-Manager registry fetches and keeps the other lines', () => {
    const logger = { debug: vi.fn() }
    const chunk = [
      'FETCH ComfyRegistry Data: 10/108',
      '[ComfyUI-Manager] default cache updated: https://api.comfy.org/nodes',
      'Prompt executed in 3.2 seconds',
      'FETCH DATA from: https://raw.githubusercontent.com/ltdrdata/ComfyUI-Manager/main/custom-node-list.json [DONE]',
    ].join('\n')
    expect(divertRoutineOutput(chunk, logger, 'comfyui-backend')).toBe(
      'Prompt executed in 3.2 seconds',
    )
    expect(logger.debug).toHaveBeenCalledTimes(3)
  })

  it('returns an ordinary chunk untouched', () => {
    const logger = { debug: vi.fn() }
    const chunk = 'INFO: model loaded\r\n'
    expect(divertRoutineOutput(chunk, logger, 'ai-backend')).toBe(chunk)
    expect(logger.debug).not.toHaveBeenCalled()
  })
})
