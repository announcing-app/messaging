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
