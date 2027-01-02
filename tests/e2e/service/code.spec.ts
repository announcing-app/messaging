import { expect, test } from '../support/fixtures.ts'
import { horizontalOverflow, submitRoom } from '../support/flows.ts'
import { operator } from '../support/operator.ts'
import { site } from '../support/site.ts'

test.skip(site.external, 'These tests change the settings of the whole service')
test.describe.configure({ mode: 'serial' })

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
