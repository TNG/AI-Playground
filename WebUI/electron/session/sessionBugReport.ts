import fs from 'node:fs/promises'
import path from 'node:path'
import AdmZip from 'adm-zip'
import type { SessionFile } from '@/types/sessionIpc'
import { readHistoryFile, readSessionFile, readSessionFileText } from '../persist/sessionFiles'

/**
 * The Bug Report archive: one zip with the Session's record and history ledger
 * exactly as stored, plus a README. It only reads the Session, so collecting a
 * report can never change its state (ADR-0006 keeps media out).
 */

export type BugReportDeps = {
  now: () => Date
}

export type BugReportArchive = {
  path: string
  entries: string[]
  title: string
}

const README_ENTRY = 'README.txt'
const SESSION_ENTRY = 'session/session.json'
const HISTORY_ENTRY = 'session/session-history.jsonl'

const MAX_TITLE_LENGTH = 80

/** A filename-safe Session title; `session` when nothing usable is left. */
export function sanitizeBugReportTitle(title: string): string {
  const sanitised = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-]+/, '')
    .slice(0, MAX_TITLE_LENGTH)
    .replace(/[.\-]+$/, '')
  return sanitised || 'session'
}

export function bugReportFileName(title: string, now: Date): string {
  return `bug-report-${sanitizeBugReportTitle(title)}-${now.toISOString().slice(0, 10)}.zip`
}

function readmeFor(file: SessionFile, now: Date): string {
  return (
    [
      'AI Playground Bug Report',
      '========================',
      '',
      `Session: ${file.title || 'Untitled Session'}`,
      `Session id: ${file.id}`,
      `Created: ${new Date(file.createdAt).toISOString()}`,
      `Generated: ${now.toISOString()}`,
      '',
      'Contents',
      '--------',
      `${SESSION_ENTRY} - the Session record, unmodified.`,
      `${HISTORY_ENTRY} - the Session history ledger, unmodified.`,
      `${README_ENTRY} - this file.`,
      '',
      'Notes',
      '-----',
      "This archive includes the Session's conversation text.",
      'Attachments, the Session Workspace, generated media and Mounted Folders are never included.',
    ].join('\n') + '\n'
  )
}

export async function writeSessionBugReport(
  sessionId: string,
  destinationPath: string,
  deps: BugReportDeps,
): Promise<BugReportArchive> {
  const read = await readSessionFile(sessionId)
  if (read.status !== 'ok') throw new Error(`The Session ${sessionId} could not be read.`)

  const [record, history] = await Promise.all([
    readSessionFileText(sessionId),
    readHistoryFile(sessionId),
  ])

  const zip = new AdmZip()
  zip.addFile(SESSION_ENTRY, Buffer.from(record, 'utf8'))
  zip.addFile(HISTORY_ENTRY, Buffer.from(history, 'utf8'))
  zip.addFile(README_ENTRY, Buffer.from(readmeFor(read.file, deps.now()), 'utf8'))

  const directory = path.dirname(destinationPath)
  const temporary = path.join(
    directory,
    `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.tmp`,
  )
  try {
    await fs.mkdir(directory, { recursive: true })
    await zip.writeZipPromise(temporary)
    await fs.rename(temporary, destinationPath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }

  return {
    path: destinationPath,
    entries: [README_ENTRY, SESSION_ENTRY, HISTORY_ENTRY],
    title: read.file.title,
  }
}
