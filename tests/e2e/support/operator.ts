import { execFile } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'
import { LOCAL_PORT } from './site.ts'

const run = promisify(execFile)

export async function operator(...args: string[]): Promise<string> {
  const { stdout } = await run('node', [
    'scripts/operator.ts',
    '--mode',
    'local',
    ...args,
  ], {
    env: {
      ...process.env,
      LOCAL_PORT: String(LOCAL_PORT),
    },
  })
  return stdout.trim()
}
