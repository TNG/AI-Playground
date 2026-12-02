import fs from 'node:fs'
import path from 'node:path'

export type SecretCipher = {
  available: () => boolean
  encrypt: (plain: string) => Buffer
  decrypt: (data: Buffer) => string
}

type StoredValue = { encoding: 'safeStorage' | 'plain'; data: string }

export type ProtectedJsonFile<T> = {
  /** Null only when the file does not exist; a file that cannot be decrypted or parsed throws. */
  read: () => T | null
  write: (value: T) => void
  remove: () => void
}

/**
 * One JSON value in userData, encrypted with safeStorage when the OS offers it; on a Linux box
 * with no keyring it falls back to an owner-only plaintext file. Remote-kernel state uses one
 * file per concern: the workstation's TLS key, its paired devices, the client's paired host.
 */
export function createProtectedJsonFile<T>(
  filePath: () => string,
  cipher: SecretCipher,
): ProtectedJsonFile<T> {
  return {
    read: () => {
      let raw: string
      try {
        raw = fs.readFileSync(filePath(), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
      // Unreadable is not absent: a locked keyring must not read as "no certificate, no devices".
      const stored = JSON.parse(raw) as StoredValue
      const text =
        stored.encoding === 'safeStorage'
          ? cipher.decrypt(Buffer.from(stored.data, 'base64'))
          : stored.data
      return JSON.parse(text) as T
    },
    write: (value) => {
      const text = JSON.stringify(value)
      const stored: StoredValue = cipher.available()
        ? { encoding: 'safeStorage', data: cipher.encrypt(text).toString('base64') }
        : { encoding: 'plain', data: text }
      const target = filePath()
      const temp = `${target}.${process.pid}.tmp`
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(temp, JSON.stringify(stored), { encoding: 'utf8', mode: 0o600 })
      fs.chmodSync(temp, 0o600)
      fs.renameSync(temp, target)
    },
    remove: () => fs.rmSync(filePath(), { force: true }),
  }
}
