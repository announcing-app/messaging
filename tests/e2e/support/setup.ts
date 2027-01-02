import process from 'node:process'
import { operator } from './operator.ts'
import { site } from './site.ts'

export default async function prepare(): Promise<void> {
  if (site.external)
    return
  const issued = JSON.parse(await operator('code', '--uses', '10000', '--days', '1', '--note', 'tests', '--json')) as { code: string }
  process.env.E2E_ROOM_CODE = issued.code
}
