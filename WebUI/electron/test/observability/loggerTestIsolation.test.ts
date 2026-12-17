import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appLoggerInstance } from '../../observability/logger'

const appLogDirectory = path.resolve(__dirname, '../../../external')

function fileSize(filePath: string): number {
  return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0
}

describe('logger under test', () => {
  it('sends windowless log lines to a per-run directory, never the app log directory', () => {
    const fileName = `${appLoggerInstance.getDebugFileName()}.log`
    const appLogFile = path.join(appLogDirectory, fileName)
    const sizeBefore = fileSize(appLogFile)

    appLoggerInstance.error('test isolation probe', 'loggerTestIsolation')

    expect(fileSize(appLogFile)).toBe(sizeBefore)
    expect(path.resolve(appLoggerInstance.pathToLogFiles)).not.toBe(appLogDirectory)
    expect(
      fs.readFileSync(path.join(appLoggerInstance.pathToLogFiles, fileName), 'utf8'),
    ).toContain('test isolation probe')
  })
})
