import { expect, test } from './support/fixtures.ts'
import { createRoom, forgetKey } from './support/flows.ts'
import { DEPLOYED } from './support/site.ts'

test('the browser\'s own WebAuthn path creates a room and enters it again', DEPLOYED, async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  })

  await createRoom(page, 'Real browser path')
  await page.getByTestId('create-passkey').click()
  await expect(page.getByTestId('home')).toBeVisible()
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId })
  expect(credentials).toHaveLength(1)
  expect(credentials[0]!.isResidentCredential).toBe(true)

  await page.context().clearCookies()
  await forgetKey(page)
  await page.reload()
  await expect(page.getByTestId('enter')).toBeVisible()
  await page.getByTestId('enter-room').click()
  await expect(page.getByTestId('home')).toBeVisible()
  await expect(page.getByTestId('room-name')).toHaveText('Real browser path')
})
