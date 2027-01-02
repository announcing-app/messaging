import type { Page } from '@playwright/test'
import type { Device } from './fixtures.ts'
import { appendFileSync, mkdirSync } from 'node:fs'
import process from 'node:process'
import { expect } from '@playwright/test'
import { site } from './site.ts'

export interface CreatedRoom {
  id: string
  url: string
  setupUrl: string
}

function noteRoom(id: string): void {
  if (!site.external)
    return
  mkdirSync('test-results', { recursive: true })
  appendFileSync('test-results/rooms.txt', `${id}\n`)
}

export async function openCreation(page: Page): Promise<void> {
  const code = process.env.E2E_ROOM_CODE
  await page.goto(code
    ? `${site.base}/#code=${code}`
    : site.base)
}

export async function submitRoom(page: Page, name: string): Promise<CreatedRoom> {
  await page.getByLabel(/^Room (?:name|名)$/).fill(name)
  await page.getByTestId('create-room').click()
  await expect(page.getByTestId('setup')).toHaveAttribute('data-phase', 'ready')
  await page.getByTestId('own-name').fill('Owner')
  const setupUrl = page.url()
  const id = new URL(setupUrl).hostname.split('.')[0]!
  noteRoom(id)
  return {
    id,
    url: site.room(id),
    setupUrl,
  }
}

export async function createRoom(page: Page, name: string): Promise<CreatedRoom> {
  await openCreation(page)
  return await submitRoom(page, name)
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

export async function openMember(page: Page, name: string): Promise<void> {
  await page.getByTestId('member').filter({ hasText: name }).getByTestId('open-member').click()
  await expect(page.getByTestId('member-title')).toHaveText(name)
}

export async function hasRoomKey(page: Page): Promise<boolean> {
  return await page.evaluate(() => new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.open('messaging', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('keys')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const read = database.transaction('keys', 'readonly').objectStore('keys').get('master')
      read.onerror = () => reject(read.error)
      read.onsuccess = () => {
        database.close()
        resolve(read.result !== undefined)
      }
    }
  }))
}

export async function reinvite(page: Page, name: string): Promise<string> {
  await openMember(page, name)
  await page.getByTestId('reinvite').click()
  await page.getByTestId('reinvite-yes').click()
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

export async function backToChat(page: Page): Promise<void> {
  await page.getByTestId('admin-back').click()
  await expect(page.getByTestId('home')).toBeVisible()
}

export async function sendMessage(page: Page, text: string): Promise<void> {
  await page.getByTestId('message-input').fill(text)
  await page.getByTestId('send').click()
  await expect(page.getByTestId('message').filter({
    has: page.getByText(text, { exact: true }),
  }).last()).toHaveAttribute('data-state', 'sent')
}

export async function sendMessages(page: Page, texts: string[]): Promise<void> {
  for (const text of texts) {
    await page.getByTestId('message-input').fill(text)
    await page.getByTestId('send').click()
  }
  await expect(page.getByTestId('message').last()).toContainText(texts.at(-1)!)
  await expect(page.locator('[data-testid="message"][data-state="sending"]')).toHaveCount(0)
}
