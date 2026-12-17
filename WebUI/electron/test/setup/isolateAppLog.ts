import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { LOG_DIRECTORY_ENV } from '../../observability/appLogFiles'

// Without a window the logger writes every line to disk, which would land in the dev app's log.
const logDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-test-logs-'))
process.env[LOG_DIRECTORY_ENV] = logDirectory

afterAll(() => fs.rmSync(logDirectory, { recursive: true, force: true }))
