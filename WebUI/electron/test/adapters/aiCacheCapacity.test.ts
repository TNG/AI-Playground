import { describe, expect, it } from 'vitest'
import {
  capacityDeleteArgs,
  parseCapacityDelete,
  parseCapacityInfo,
  selectCapacityEntries,
  toAiCacheEntry,
  type CapacityEntry,
  type CapacityTool,
} from '../../adapters/aiCacheCapacity'

const LLM: CapacityTool = { engine: 'llm', exe: 'llama-server.exe', debugLogPath: 'logs' }
const DIT: CapacityTool = { engine: 'dit', exe: 'sd-server.exe' }
const DIT_MOVED: CapacityTool = { ...DIT, offloadPath: 'D:\\weights' }

// Output captured from NXWXB309's `llama-server capacity`, middleware log lines included.
const LOG = [
  '[MDW][Info][Runtime] Start Synchronizing',
  '[MDW][Info][Runtime] Finish Synchronizing',
  '[MDW][Info][Runtime] Powered by Phison aiDAPTIV',
].join('\r\n')
const INFO = `${LOG}\r\n{"status":[{"file":"","status":0}],"info_list":[{"type":"kv_cache","info":[{"model":"698d852223ba571b+Qwen3-0.6B-Q8_0","capacity":4,"deletable":false,"partial":false,"static":false,"folder_name":""},{"model":"e6ed9e864ca66f17+unknown","capacity":19,"deletable":true,"partial":false,"static":true,"folder_name":"docs1"}]}]}\r\n`
// The file NXWIH602T2's `sd-server GetCapacityInfo --output` writes.
const DIT_INFO =
  '{"status":[{"file":"","status":0}],"info_list":[{"type":"weight","info":[{"model":"z_image_turbo-Q4_K_M-745ec270","capacity":12743,"deletable":false,"partial":false,"static":false}]}]}'

const DYNAMIC: CapacityEntry = {
  tool: LLM,
  type: 'kv_cache',
  model: '698d852223ba571b+Qwen3-0.6B-Q8_0',
  folderName: '',
  locked: false,
  megabytes: 4,
  deletable: false,
}
const LOCKED: CapacityEntry = {
  tool: LLM,
  type: 'kv_cache',
  model: 'e6ed9e864ca66f17+unknown',
  folderName: 'docs1',
  locked: true,
  megabytes: 19,
  deletable: true,
}
const IMAGE: CapacityEntry = {
  tool: DIT,
  type: 'weight',
  model: 'z_image_turbo-Q4_K_M-745ec270',
  folderName: '',
  locked: false,
  megabytes: 12743,
  deletable: false,
}

describe('capacity info', () => {
  it('reads the listing out from under the middleware log lines', () => {
    expect(parseCapacityInfo(INFO, LLM)).toEqual([DYNAMIC, LOCKED])
  })

  it("reads sd-server's listing, which names no lock folder", () => {
    expect(parseCapacityInfo(DIT_INFO, DIT)).toEqual([IMAGE])
  })

  it('reads an empty store as empty, not as a failure', () => {
    expect(
      parseCapacityInfo(`${LOG}\n{"status":[{"file":"","status":0}],"info_list":[]}`, LLM),
    ).toEqual([])
  })

  it('reports no listing for a build without the tool or a failed run', () => {
    expect(parseCapacityInfo('error: invalid argument: capacity', LLM)).toBeNull()
    expect(parseCapacityInfo('', DIT)).toBeNull()
    expect(parseCapacityInfo('{"status":[{"file":"","status":8}],"info_list":[]}', LLM)).toBeNull()
    expect(parseCapacityInfo('{"status":[{"file":"","status":1}],"info_list":[]}', DIT)).toBeNull()
  })

  it('names an entry by its model file, or by its hash when it carries no name', () => {
    expect(toAiCacheEntry(DYNAMIC)).toMatchObject({
      engine: 'llm',
      type: 'kv_cache',
      modelName: 'Qwen3-0.6B-Q8_0',
      folderName: '',
      locked: false,
      bytes: 4 * 1024 * 1024,
      deletable: false,
      legacy: false,
    })
    expect(toAiCacheEntry(LOCKED)).toMatchObject({ modelName: 'e6ed9e864ca66f17', locked: true })
    expect(toAiCacheEntry({ ...DYNAMIC, model: 'abc+a+b' }).modelName).toBe('a+b')
  })

  it("shows sd-server's model name as it is", () => {
    expect(toAiCacheEntry(IMAGE)).toMatchObject({
      engine: 'dit',
      type: 'weight',
      modelName: 'z_image_turbo-Q4_K_M-745ec270',
      bytes: 12743 * 1024 * 1024,
    })
    expect(toAiCacheEntry({ ...IMAGE, model: 'flux+dev' }).modelName).toBe('flux+dev')
  })
})

describe('capacity delete', () => {
  it('names a lock folder and forces it, which llama-server requires', () => {
    expect(capacityDeleteArgs(DYNAMIC)).toEqual([
      'capacity',
      'delete',
      '--type',
      'kv_cache',
      '--model',
      '698d852223ba571b+Qwen3-0.6B-Q8_0',
    ])
    expect(capacityDeleteArgs(LOCKED).slice(6)).toEqual([
      '--folder-name',
      'docs1',
      '--force-delete',
    ])
  })

  it("uses sd-server's own command, which takes no lock folder", () => {
    expect(capacityDeleteArgs({ ...IMAGE, locked: true, folderName: 'docs1' })).toEqual([
      'DeleteCapacity',
      '--type',
      'weight',
      '--model',
      'z_image_turbo-Q4_K_M-745ec270',
    ])
  })

  it('tells a deletion from a refusal and from files a server still holds', () => {
    expect(
      parseCapacityDelete(`${LOG}\n{"status":[{"file":"","status":0}],"deleted_size":844}`),
    ).toEqual({ deleted: true, inUse: false, megabytes: 844 })
    expect(
      parseCapacityDelete(
        '{"status":[{"file":"kv_cache_698d852223ba571b.bin","status":3},{"file":"model_info_698d852223ba571b.bin","status":3}],"deleted_size":0}',
      ),
    ).toEqual({ deleted: false, inUse: true, megabytes: 0 })
    expect(parseCapacityDelete('{"status":[{"file":"","status":6}],"deleted_size":0}')).toEqual({
      deleted: false,
      inUse: false,
      megabytes: 0,
    })
    expect(parseCapacityDelete('garbage')).toEqual({ deleted: false, inUse: false, megabytes: 0 })
  })

  it('selects only entries that are listed, by the id the renderer was given', () => {
    const entries = [DYNAMIC, LOCKED, IMAGE]
    const lockedId = toAiCacheEntry(LOCKED).id
    expect(selectCapacityEntries(entries, [lockedId, 'made-up', '--force-delete'])).toEqual([
      LOCKED,
    ])
    expect(selectCapacityEntries(entries, [])).toEqual([])
  })

  it('keeps the same model in two stores apart', () => {
    const moved = { ...IMAGE, tool: DIT_MOVED }
    const llmWeights = { ...IMAGE, tool: LLM }
    const ids = [IMAGE, moved, llmWeights].map((entry) => toAiCacheEntry(entry).id)
    expect(new Set(ids).size).toBe(3)
    expect(selectCapacityEntries([IMAGE, moved, llmWeights], [ids[1]])).toEqual([moved])
  })
})
