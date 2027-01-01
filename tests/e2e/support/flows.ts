import type { Page } from '@playwright/test'
import type { Device } from './fixtures.ts'
import { expect } from '@playwright/test'
import { site } from './site.ts'

export interface CreatedRoom {
  id: string
  url: string
  setupUrl: string
}

export async function createRoom(page: Page, name: string): Promise<CreatedRoom> {
  await page.goto(site.base)
  await page.getByLabel('Room name').fill(name)
  await page.getByTestId('create-room').click()
  await expect(page.getByTestId('setup')).toHaveAttribute('data-phase', 'ready')
  const setupUrl = page.url()
  const id = new URL(setupUrl).hostname.split('.')[0]!
  return {
    id,
    url: site.room(id),
    setupUrl,
  }
}

export async function openRoom(device: Device, name: string): Promise<CreatedRoom> {
  const room = await createRoom(device.page, name)
  await device.page.getByTestId('create-passkey').click()
  await expect(device.page.getByTestId('home')).toBeVisible()
  return room
}

export async function forgetKey(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('messaging')
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('blocked'))
  }))
}

export async function horizontalOverflow(page: Page): Promise<number> {
  return await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

export async function openAdmin(page: Page): Promise<void> {
  await page.getByTestId('open-admin').click()
  await page.getByTestId('unlock-admin').click()
  await expect(page.getByTestId('admin')).toHaveAttribute('data-phase', 'ready')
}

export async function setPassphrase(page: Page, passphrase: string): Promise<void> {
  await page.getByTestId('passphrase-input').fill(passphrase)
  await page.getByTestId('save-passphrase').click()
  await expect(page.getByTestId('passphrase-saved')).toBeVisible()
}

export async function readInviteLink(page: Page): Promise<string> {
  const link = await page.getByTestId('invite-link').textContent()
  await page.getByTestId('invite-done').click()
  await expect(page.getByTestId('members')).toBeVisible()
  return link!
}

export async function inviteMember(page: Page, name: string): Promise<string> {
  await page.getByTestId('member-name').fill(name)
  await page.getByTestId('create-invite').click()
  return await readInviteLink(page)
}

export async function reinvite(page: Page, name: string): Promise<string> {
  const member = page.getByTestId('member').filter({ hasText: name })
  await member.getByTestId('reinvite').click()
  await member.getByTestId('reinvite-yes').click()
  return await readInviteLink(page)
}

export async function openRoomWithPassphrase(device: Device, name: string, passphrase: string): Promise<CreatedRoom> {
  const room = await openRoom(device, name)
  await openAdmin(device.page)
  await setPassphrase(device.page, passphrase)
  return room
}

export async function answerPassphrase(page: Page, passphrase: string): Promise<void> {
  await page.getByTestId('passphrase').fill(passphrase)
  await page.getByTestId('check-passphrase').click()
}

export async function join(device: Device, link: string, passphrase: string): Promise<void> {
  await device.page.goto(link)
  await answerPassphrase(device.page, passphrase)
  await device.page.getByTestId('create-passkey').click()
  await expect(device.page.getByTestId('home')).toBeVisible()
}
