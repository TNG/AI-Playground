import { appLoggerInstance, fallbackLogDirectory } from './logger.ts'
import { createLlamaServerLog } from './llamaServerLog.ts'

/** The app's one `llama-server-YYYY-MM-DD.log` writer, beside the app log. */
export const llamaServerLog = createLlamaServerLog({
  directory: () => appLoggerInstance.pathToLogFiles,
  fallbackDirectory: fallbackLogDirectory,
})
