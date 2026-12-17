import { describe, expect, it } from 'vitest'
import { windowsPowerShellEnv } from '../../../adapters/install/tools'

describe('windowsPowerShellEnv', () => {
  it('drops an inherited PSModulePath in any casing and keeps everything else', () => {
    const env = windowsPowerShellEnv({
      PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules',
      psmodulepath: 'C:\\other',
      Path: 'C:\\Windows\\System32',
      TEMP: 'C:\\Temp',
    })
    expect(env).toEqual({ Path: 'C:\\Windows\\System32', TEMP: 'C:\\Temp' })
  })
})
