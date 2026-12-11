import fs from 'fs'
import path from 'path'
import { E2E_USER_DATA_DIR } from './e2eUserDataDir'

/**
 * Remove the Sessions the run created. installAllBackends() engages the default-GPU
 * override in every test, and its commit rewrites the device picks of every Session
 * on disk — so Sessions piled up from earlier runs slow the launch of every later test.
 * No test depends on a Session from an earlier run (each starts on a new one), and
 * media, games, conversations and the channel config are Session-independent and stay.
 */
export default async function globalTeardown(): Promise<void> {
  const aipgRoot = path.join(E2E_USER_DATA_DIR, 'AI-Playground')
  // On case-insensitive filesystems the last two are the same physical folder;
  // deleting the same path twice is a no-op.
  const sessionFolders = [
    path.join(E2E_USER_DATA_DIR, 'sessions'), // Session records + session-groups.json
    path.join(aipgRoot, 'sessions'), // History `files/`
    path.join(aipgRoot, 'Sessions'), // readable Workspaces
  ]
  for (const folder of sessionFolders) {
    try {
      fs.rmSync(folder, { recursive: true, force: true })
    } catch (error) {
      console.warn(`[e2e teardown] could not remove ${folder}: ${String(error)}`)
    }
  }
}
