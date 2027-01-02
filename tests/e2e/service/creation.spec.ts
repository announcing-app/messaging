import type { Page } from '@playwright/test'
import { createServer } from 'node:http'
import { LOCAL_TURNSTILE_URL } from '../../../src/shared/local.ts'
import { expect, test } from '../support/fixtures.ts'
import { createRoom, horizontalOverflow, openRoom, submitRoom } from '../support/flows.ts'
import { operator } from '../support/operator.ts'
import { site } from '../support/site.ts'

test.skip(site.external, 'These tests change the settings of the whole service')
test.describe.configure({ mode: 'serial' })

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface Checked {
  secret: string
  response: string
}

async function issueCode(...options: string[]): Promise<{ id: number, code: string, link: string }> {
  return JSON.parse(await operator('code', '--json', ...options)) as { id: number, code: string, link: string }
}

test.describe('creating a room with a code', () => {
  test.beforeAll(() => operator('creation', 'code'))
  test.afterAll(() => operator('creation', 'open'))

  test('is the only way when the operator says so', async ({ device }) => {
    const { page } = await device()
    await page.goto(site.base)
    await page.getByLabel('Room name').fill('Club')
    await expect(page.getByTestId('base')).toContainText('only people who got a code from the operator')
    await expect(page.getByTestId('create-room')).toBeDisabled()
    expect(await horizontalOverflow(page)).toBe(0)
    await page.getByTestId('creation-code').fill('not-a-code')
    await page.getByTestId('create-room').click()
    await expect(page.getByTestId('notice')).toContainText('This code does not work')

    const { code } = await issueCode('--note', 'for the club')
    expect(await operator('codes')).toContain('for the club')
    await page.getByTestId('creation-code').fill(`  ${code} `)
    await submitRoom(page, 'Club')
  })

  test('works from a link, once', async ({ device }) => {
    const first = await device()
    const { link } = await issueCode()
    await first.page.goto(link)
    await submitRoom(first.page, 'From a link')
    const second = await device()
    await second.page.goto(link)
    await second.page.getByLabel('Room name').fill('Again')
    await second.page.getByTestId('create-room').click()
    await expect(second.page.getByTestId('notice')).toContainText('has expired or has been used up')
  })

  test('is asked for on a page that was open before', async ({ device }) => {
    await operator('creation', 'open')
    const { page } = await device()
    await page.goto(site.base)
    await page.getByLabel('Room name').fill('Too late')
    await operator('creation', 'code')
    await page.getByTestId('create-room').click()
    await expect(page.getByTestId('notice')).toContainText('only people who got a code')
    await expect(page.getByTestId('creation-code')).toBeVisible()
    await expect(page.getByTestId('create-room')).toBeDisabled()
  })
})

test.describe('creating a room without a code', () => {
  const checked: Checked[] = []
  let passes = true
  const server = createServer((request, response) => {
    let text = ''
    request.on('data', chunk => text += String(chunk))
    request.on('end', () => {
      checked.push(JSON.parse(text) as Checked)
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ success: passes }))
    })
  })

  async function fakeTurnstile(page: Page, script = true): Promise<void> {
    await page.route(SCRIPT, route => script
      ? route.fulfill({
          contentType: 'text/javascript',
          body: `
            let count = 0
            let current
            window.turnstile = {
              render(container, options) {
                current = options
                container.textContent = 'Turnstile for ' + options.sitekey
                window.solve = () => current.callback('token ' + ++count)
                return 'widget'
              },
              reset: () => window.resets = (window.resets ?? 0) + 1,
              remove: () => {},
            }
          `,
        })
      : route.abort())
  }

  test.beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(Number(new URL(LOCAL_TURNSTILE_URL).port), '127.0.0.1', resolve))
    await operator('turnstile', 'site-key', 'secret-key')
  })

  test.afterAll(async () => {
    await operator('turnstile', '--remove')
    await operator('limits', '--day', '100', '--network', '10')
    await new Promise(resolve => server.close(resolve))
  })

  test('takes passing Turnstile first', async ({ device }) => {
    const { page } = await device()
    await fakeTurnstile(page)
    await page.goto(site.base)
    await expect(page.getByTestId('challenge')).toHaveText('Turnstile for site-key')
    await page.getByLabel('Room name').fill('Checked')
    await expect(page.getByTestId('create-room')).toBeDisabled()

    passes = false
    await page.evaluate('solve()')
    await page.getByTestId('create-room').click()
    await expect(page.getByTestId('notice')).toContainText('could not confirm that you are a person')
    await expect(page.getByTestId('create-room')).toBeDisabled()
    await expect.poll(() => page.evaluate('window.resets')).toBe(1)

    passes = true
    await page.evaluate('solve()')
    await submitRoom(page, 'Checked')
    expect(checked).toMatchObject([
      { secret: 'secret-key', response: 'token 1' },
      { secret: 'secret-key', response: 'token 2' },
    ])
  })

  test('takes passing Turnstile even when the page was open before it was needed', async ({ device }) => {
    await operator('turnstile', '--remove')
    const { page } = await device()
    await fakeTurnstile(page)
    await page.goto(site.base)
    await page.getByLabel('Room name').fill('Still open')
    await expect(page.getByTestId('challenge')).toHaveCount(0)
    await operator('turnstile', 'site-key', 'secret-key')
    await page.getByTestId('create-room').click()
    await expect(page.getByTestId('notice')).toContainText('could not confirm that you are a person')
    await expect(page.getByTestId('challenge')).toHaveText('Turnstile for site-key')
    await expect(page.getByTestId('create-room')).toBeDisabled()
    await page.evaluate('solve()')
    await submitRoom(page, 'Still open')
  })

  test('says so when Turnstile cannot be loaded', async ({ device }) => {
    const { page } = await device()
    await fakeTurnstile(page, false)
    await page.goto(site.base)
    await page.getByLabel('Room name').fill('Blocked')
    await expect(page.getByTestId('notice')).toContainText('could not be loaded')
    await expect(page.getByTestId('create-room')).toBeDisabled()
  })

  test('loads nothing from elsewhere with a code or inside a room', async ({ device }) => {
    const owner = await device()
    const foreign: string[] = []
    owner.page.on('request', (request) => {
      if (!new URL(request.url()).hostname.endsWith(site.rpId))
        foreign.push(request.url())
    })
    await openRoom(owner, 'Quiet')
    await owner.page.reload()
    await expect(owner.page.getByTestId('home')).toBeVisible()
    expect(foreign).toEqual([])
  })

  test('ends at the limit of the day', async ({ device }) => {
    await operator('turnstile', '--remove')
    const { today } = JSON.parse(await operator('status', '--json')) as { today: number }
    await operator('limits', '--day', String(today + 1), '--network', '1000')
    const first = await device()
    await first.page.goto(site.base)
    await submitRoom(first.page, 'Last one')
    const second = await device()
    await second.page.goto(site.base)
    await second.page.getByLabel('Room name').fill('One too many')
    await second.page.getByTestId('create-room').click()
    await expect(second.page.getByTestId('notice')).toContainText('No more rooms can be created today')
    await createRoom(second.page, 'With a code')
    expect(await operator('status')).toContain(`${today + 1} of ${today + 1}`)
  })
})
