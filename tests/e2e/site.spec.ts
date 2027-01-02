import { expect, test } from './support/fixtures.ts'
import { horizontalOverflow } from './support/flows.ts'
import { site } from './support/site.ts'

test.describe('pages', () => {
  test('the base domain shows the base page', async ({ page }) => {
    await page.goto(site.base)
    await expect(page.getByTestId('base')).toBeVisible()
    await expect(page.getByTestId('base')).toContainText('Private group chat')
    await expect(page.getByTestId('open-room')).toBeEnabled()
    await expect(page.getByTestId('create-room')).toBeDisabled()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('a subdomain without a room shows nothing', async ({ page }) => {
    await page.goto(site.room('k7m2p9xq'))
    await expect(page.getByTestId('not-found')).toBeVisible()
  })

  test('two subdomains are separate sites', async ({ page }) => {
    await page.goto(site.room('k7m2p9xq'))
    await page.evaluate(() => localStorage.setItem('marker', 'first room'))
    await page.goto(site.room('w3e5r7t9'))
    await expect(page.getByTestId('not-found')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('marker'))).toBeNull()
  })

  test('a deep link still loads the app', async ({ page }) => {
    await page.goto(`${site.base}/some/deep/link`)
    await expect(page.getByTestId('base')).toBeVisible()
  })

  test('the app loads by itself once its files are there, when they were not at first', async ({ page }) => {
    let missing = 2
    await page.route(/\/assets\/.*\.js$/, async (route) => {
      if (missing-- > 0)
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Messaging</title>' })
      else
        await route.continue()
    })
    await page.goto(site.base)
    await expect(page.getByTestId('base')).toBeVisible({ timeout: 10_000 })
    expect(missing).toBe(-1)
    await expect.poll(() => page.evaluate(() => sessionStorage.length)).toBe(0)
  })

  test('the app does not reload for ever when a file stays away', async ({ page }) => {
    await page.clock.install()
    let loads = 0
    page.on('load', () => loads++)
    await page.route(/\/assets\/.*\.css$/, route => route.fulfill({ status: 200, contentType: 'text/html', body: '' }))
    await page.goto(site.base)
    for (const expected of [2, 3, 4]) {
      await page.clock.runFor(10_000)
      await expect.poll(() => loads).toBe(expected)
    }
    await page.clock.runFor(60_000)
    await expect(page.getByTestId('base')).toBeVisible()
    expect(loads).toBe(4)
  })

  test('a host below a room is not a site', async ({ page }) => {
    test.skip(site.external, 'needs a wildcard for a second level of subdomains')
    await page.goto(site.room('deeper.k7m2p9xq'))
    await expect(page.getByTestId('not-found')).toBeVisible()
  })

  test('the layout fits a phone screen', async ({ page }) => {
    await page.goto(site.base)
    await expect(page.getByTestId('base')).toBeVisible()
    expect(await horizontalOverflow(page)).toBe(0)
    expect(page.viewportSize()!.width).toBeLessThan(500)
  })
})

test.describe('Japanese', () => {
  test.use({ locale: 'ja-JP' })

  test('the base page is shown in Japanese', async ({ page }) => {
    await page.goto(site.base)
    await expect(page.getByTestId('base')).toContainText('グループのためのチャット')
    await expect(page.getByTestId('create-room')).toHaveText('Room を作る')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja')
  })

  test('a missing room is reported in Japanese', async ({ page }) => {
    await page.goto(site.room('k7m2p9xq'))
    await expect(page.getByTestId('not-found')).toContainText('何もありません')
  })
})
