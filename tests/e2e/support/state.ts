import type { Buffer } from 'node:buffer'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

export interface StoredFile {
  path: string
  data: Buffer
}

function read(path: string): StoredFile | undefined {
  try {
    return {
      path,
      data: readFileSync(path),
    }
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw error
  }
}

export function storedFiles(): StoredFile[] {
  return readdirSync(process.env.LOCAL_STATE_DIR!, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile())
    .flatMap(entry => read(join(entry.parentPath, entry.name)) ?? [])
}
