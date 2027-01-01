import { execFileSync } from 'node:child_process'
import process from 'node:process'

const [name] = process.argv.slice(2)
if (!name) {
  console.error('Usage: node scripts/migrate-remote-d1.mjs <database-name>')
  process.exit(1)
}

function cf(...args) {
  return execFileSync('pnpm', ['exec', 'cf', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

function findDatabase() {
  const databases = JSON.parse(cf('d1', 'list', '--quiet', '--name', name))
  return databases.find(database => database.name === name)?.uuid
}

function createDatabase() {
  const args = [
    'd1',
    'create',
    '--quiet',
    '--name',
    name,
  ]
  const hint = process.env.D1_LOCATION_HINT
  if (hint)
    args.push('--primary-location-hint', hint)
  const created = JSON.parse(cf(...args))
  const id = created.uuid ?? created.result?.uuid
  if (!id)
    throw new Error(`Could not read the ID of the new database "${name}"`)
  console.log(`Created D1 database "${name}"`)
  return id
}

const id = findDatabase() ?? createDatabase()
execFileSync('pnpm', [
  'exec',
  'cf',
  'd1',
  'migrations',
  'apply',
  id,
], { stdio: 'inherit' })
