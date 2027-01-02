import type { ChildProcess } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'
import { LOCAL_DATABASE_ID } from '../../../src/shared/local.ts'
import { LOCAL_PORT } from './site.ts'

const run = promisify(execFile)
const COMMAND = ['scripts/operator.ts', '--mode', 'local']

export async function operator(...args: string[]): Promise<string> {
  const { stdout } = await run('node', [
    ...COMMAND,
    ...args,
  ], {
    env: {
      ...process.env,
      LOCAL_PORT: String(LOCAL_PORT),
    },
  })
  return stdout.trim()
}

export function startUnanswered(...args: string[]): { child: ChildProcess, ended: Promise<number | null> } {
  const child = spawn('node', [
    ...COMMAND,
    ...args,
  ], {
    env: { ...process.env, LOCAL_PORT: '9' },
    stdio: 'ignore',
  })
  return {
    child,
    ended: new Promise(resolve => child.once('exit', resolve)),
  }
}

export async function waitingCommands(room: string): Promise<number> {
  const { stdout } = await run('pnpm', [
    'exec',
    'cf',
    'd1',
    'raw',
    LOCAL_DATABASE_ID,
    '--local',
    '--persist-to',
    process.env.LOCAL_STATE_DIR!,
    '--quiet',
    '--body',
    JSON.stringify({
      sql: `SELECT COUNT(*) FROM operations WHERE command ->> 'room' = ?`,
      params: [room],
    }),
  ])
  const [reply] = JSON.parse(stdout) as { results: { rows: number[][] } }[]
  return reply!.results.rows[0]![0]!
}
