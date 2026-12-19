import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import type { EverythingRawItem } from './everythingClient'

export interface SnapshotOptions {
  file: string
  key: Uint8Array
}
export interface NameSnapshot {
  port: number
  built: number
  items: EverythingRawItem[]
}

const MAX_BYTES = 48 * 1024 * 1024

/**
 * Authenticate a bounded worker-local snapshot before deserializing file metadata.
 * @param options Protected key and private cache location.
 * @returns Snapshot or undefined on a cold start, corruption or key change.
 */
export async function loadSnapshot(options: SnapshotOptions): Promise<NameSnapshot | undefined> {
  try {
    if ((await fs.stat(options.file)).size > MAX_BYTES) return
    const bytes = await fs.readFile(options.file)
    const cipher = createDecipheriv('aes-256-gcm', options.key, bytes.subarray(0, 12))
    cipher.setAuthTag(bytes.subarray(12, 28))
    const data = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()])
    return JSON.parse(data.toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * Replace a complete snapshot atomically. Cache failures must never break live searches.
 * @param options Private cache destination and user-protected key.
 * @param snapshot Raw indexed names only, without search terms, credentials or pinyin.
 * @returns Completes when written or skipped.
 */
export async function saveSnapshot(
  options: SnapshotOptions,
  snapshot: NameSnapshot
): Promise<void> {
  const temporary = options.file + '.tmp'
  try {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', options.key, iv)
    const body = cipher.update(JSON.stringify(snapshot), 'utf8')
    const tail = cipher.final()
    if (body.length + tail.length + 28 > MAX_BYTES) return
    await fs.writeFile(temporary, Buffer.concat([iv, cipher.getAuthTag(), body, tail]))
    await fs.rename(temporary, options.file)
  } catch {
    await fs.unlink(temporary).catch(() => {})
  }
}
