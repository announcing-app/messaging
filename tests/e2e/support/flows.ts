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
