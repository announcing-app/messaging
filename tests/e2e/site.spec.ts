import { expect, test } from './support/fixtures.ts'
import { horizontalOverflow } from './support/flows.ts'
import { DEPLOYED, site } from './support/site.ts'

test.describe('pages', () => {
  test('the base domain shows the base page', DEPLOYED, async ({ page }) => {
    await page.goto(site.base)
    await expect(page.getByTestId('base')).toBeVisible()
    await expect(page.getByTestId('base')).toContainText('Private group chat')
    await expect(page.getByTestId('open-room')).toBeEnabled()
    await expect(page.getByTestId('create-room')).toBeDisabled()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('a subdomain without a room shows nothing', DEPLOYED, async ({ page }) => {
    await page.goto(site.room('k7m2p9xq'))
    await expect(page.getByTestId('not-found')).toBeVisible()
  })

  test('two subdomains are separate sites', DEPLOYED, async ({ page }) => {
    await page.goto(site.room('k7m2p9xq'))
    await page.evaluate(() => localStorage.setItem('marker', 'first room'))
    await page.goto(site.room('w3e5r7t9'))
    await expect(page.getByTestId('not-found')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('marker'))).toBeNull()
  })

  test('a deep link still loads the app', DEPLOYED, async ({ page }) => {
    await page.goto(`${site.base}/some/deep/link`)
    await expect(page.getByTestId('base')).toBeVisible()
  })

  test('a page that could not be loaded says why, and can be loaded again', async ({ page }) => {
    const trouble = page.getByTestId('load-failed')
    await page.route('**/api/site', route => route.abort())
    await page.goto(site.base)
    await expect(trouble).toHaveText('Could not load this page. Check your connection and try again.')
    await page.unroute('**/api/site')
    await page.route('**/api/site', route => route.fulfill({
      status: 503,
      json: { error: 'unavailable' },
    }))
    await page.getByTestId('load-again').click()
    await expect(trouble).toHaveText('This service is not available right now. Try again later.')
    await page.unroute('**/api/site')
    await page.getByTestId('load-again').click()
    await expect(page.getByTestId('base')).toBeVisible()
  })

  test('a page that could not be loaded loads by itself once the connection is back', async ({ page }) => {
    await page.route('**/api/site', route => route.abort())
    await page.goto(site.base)
    await expect(page.getByTestId('load-failed')).toBeVisible()
    await page.unroute('**/api/site')
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await expect(page.getByTestId('base')).toBeVisible()
  })

  test.describe('when a file of the app is not there', () => {
    const PAGE = { status: 200, contentType: 'text/html', body: '<!doctype html><title>Messaging</title>' }
    const MINUTE = 60_000

    test('the app loads by itself once it is', async ({ page }) => {
      await page.clock.install()
      let missing = 2
      await page.route(/\/assets\/.*\.js$/, route => missing-- > 0
        ? route.fulfill(PAGE)
        : route.continue())
      await page.goto(site.base)
      await page.clock.runFor(1000)
      await expect.poll(() => missing).toBe(0)
      await page.waitForLoadState('load')
      await expect(page.getByTestId('base')).toHaveCount(0)
      await page.clock.runFor(3000)
      await expect(page.getByTestId('base')).toBeVisible()
      expect(await page.evaluate(() => sessionStorage.length)).toBe(1)
      await page.clock.runFor(MINUTE)
      expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
    })

    test('the app stops reloading after three attempts', async ({ page }) => {
      await page.clock.install()
      let loads = 0
      page.on('load', () => loads++)
      await page.route(/\/assets\/.*\.css$/, route => route.fulfill(PAGE))
      await page.goto(site.base)
      for (const expected of [2, 3, 4]) {
        await page.clock.runFor(10_000)
        await expect.poll(() => loads).toBe(expected)
      }
      await expect(page.getByTestId('base')).toBeVisible()
      await page.clock.runFor(2 * MINUTE)
      await expect(page.getByTestId('base')).toBeVisible()
      expect(loads).toBe(4)
    })

    test('nothing reloads because of a script from elsewhere', async ({ page }) => {
      await page.clock.install()
      let loads = 0
      page.on('load', () => loads++)
      await page.goto(site.base)
      await expect(page.getByTestId('base')).toBeVisible()
      await page.evaluate(() => new Promise((resolve) => {
        const script = document.createElement('script')
        script.onerror = resolve
        script.src = 'https://blocked.invalid/beacon.js'
        document.head.append(script)
      }))
      await page.clock.runFor(MINUTE)
      await expect(page.getByTestId('base')).toBeVisible()
      expect(loads).toBe(1)
    })
  })

  test('a host below a room is not a site', DEPLOYED, async ({ page }) => {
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
