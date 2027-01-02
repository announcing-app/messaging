import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './support/fixtures.ts'
import { answerPassphrase, backToChat, createRoom, inviteMember, join, openAdmin, openCreation, openMember, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { picture, sendPictures } from './support/pictures.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'
const SCHEMES = ['light', 'dark'] as const

test.describe('everybody can use', () => {
  let problems: string[]

  test.beforeEach(() => {
    problems = []
  })

  async function look(page: Page, screen: string): Promise<void> {
    for (const colorScheme of SCHEMES) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      const { violations } = await new AxeBuilder({ page }).analyze()
      for (const { id, nodes } of violations)
        problems.push(...nodes.map(node => `${screen} (${colorScheme}): ${id} at ${node.target.join(' ')}: ${node.failureSummary?.split('\n').slice(1).join(' ').trim()}`))
    }
  }

  test('the pages that lead into a room', async ({ device }) => {
    const owner = await device()
    await openCreation(owner.page)
    await expect(owner.page.getByTestId('base')).toBeVisible()
    await look(owner.page, 'base')
    await createRoom(owner.page, 'Everybody')
    await look(owner.page, 'setup')
    await owner.page.getByTestId('create-passkey').click()
    await expect(owner.page.getByTestId('home')).toBeVisible()
    await look(owner.page, 'empty room')
    await owner.page.getByTestId('open-admin').click()
    await expect(owner.page.getByTestId('unlock-admin')).toBeVisible()
    await look(owner.page, 'locked admin area')
    await openAdminAgain(owner.page)
    await look(owner.page, 'admin area without a passphrase')
    await owner.page.getByTestId('passphrase-input').fill(PASSPHRASE)
    await owner.page.getByTestId('save-passphrase').click()
    await expect(owner.page.getByTestId('passphrase-saved')).toBeVisible()
    await owner.page.getByTestId('member-name').fill('Hanako')
    await owner.page.getByTestId('create-invite').click()
    await expect(owner.page.getByTestId('invite-link')).toBeVisible()
    await look(owner.page, 'invitation link')
    const link = (await owner.page.getByTestId('invite-link').textContent())!

    const guest = await device()
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('passphrase')).toBeVisible()
    await look(guest.page, 'invitation')
    await answerPassphrase(guest.page, 'not the passphrase')
    await expect(guest.page.getByRole('alert')).toBeVisible()
    await look(guest.page, 'invitation with a wrong passphrase')
    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page.getByTestId('create-passkey')).toBeVisible()
    await look(guest.page, 'creating a passkey')

    const stranger = await device()
    await stranger.page.goto(new URL(link).origin)
    await expect(stranger.page.getByTestId('enter')).toBeVisible()
    await look(stranger.page, 'entrance')
    await stranger.page.goto(`${new URL(link).origin}/#invite=${'x'.repeat(43)}`)
    await expect(stranger.page.getByTestId('link-used')).toBeVisible()
    await look(stranger.page, 'used invitation')
    await stranger.page.goto('about:blank')
    await stranger.page.goto(`${new URL(link).origin}/#setup=${'x'.repeat(43)}`)
    await expect(stranger.page.getByTestId('link-used')).toBeVisible()
    await look(stranger.page, 'used setup link')
    await owner.page.getByTestId('invite-done').click()
    await owner.page.getByTestId('pause-joining').click()
    await expect(owner.page.getByTestId('resume-joining')).toBeVisible()
    await stranger.page.goto('about:blank')
    await stranger.page.goto(link)
    await expect(stranger.page.getByTestId('join')).toHaveAttribute('data-phase', 'paused')
    await look(stranger.page, 'paused invitation')
    await stranger.page.goto(site.room('k7m2p9xq'))
    await expect(stranger.page.getByTestId('not-found')).toBeVisible()
    await look(stranger.page, 'no such room')
    await stranger.page.route('**/api/site', route => route.abort())
    await stranger.page.reload()
    await expect(stranger.page.getByTestId('load-failed')).toBeVisible()
    await look(stranger.page, 'page that could not be loaded')
    expect(problems).toEqual([])
  })

  async function openAdminAgain(page: Page): Promise<void> {
    await page.getByTestId('unlock-admin').click()
    await expect(page.getByTestId('admin')).toHaveAttribute('data-phase', 'ready')
  }

  test('a room', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Everybody', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hanako')
    const other = await inviteMember(admin.page, 'Ben')
    await look(admin.page, 'admin area')
    await admin.page.getByTestId('delete-room-ask').click()
    await look(admin.page, 'deleting the room')
    await admin.page.getByTestId('delete-room-no').click()
    await openMember(admin.page, 'Hanako')
    await look(admin.page, 'invited member')
    await admin.page.getByTestId('member-back').click()
    await backToChat(admin.page)
    const member = await device()
    await join(member, link, PASSPHRASE)
    await sendMessage(member.page, 'See https://example.com/ for the plan')
    await sendMessage(admin.page, 'Thanks!')
    await sendPictures(member.page, [await picture(member.page)])
    await expect(admin.page.getByTestId('thumbnail')).toBeVisible()
    await look(admin.page, 'conversation')
    await look(member.page, 'conversation of the member')

    await admin.page.getByTestId('message').filter({ hasText: 'the plan' }).getByTestId('message-menu').click()
    await expect(admin.page.getByTestId('react').first()).toBeVisible()
    await look(admin.page, 'actions of a message')
    await admin.page.getByTestId('react').first().click()
    await expect(admin.page.getByTestId('reaction')).toBeVisible()
    await look(admin.page, 'reaction')
    await admin.page.getByTestId('message').filter({ hasText: 'the plan' }).getByTestId('message-menu').click()
    await admin.page.getByTestId('delete-message').click()
    await expect(admin.page.getByTestId('message-confirm')).toBeVisible()
    await look(admin.page, 'deleting a message')
    await admin.page.getByTestId('delete-no').click()

    await admin.page.getByTestId('message-image').click()
    await expect(admin.page.getByTestId('viewer')).toHaveAttribute('data-full', 'true')
    await look(admin.page, 'large image')
    await admin.page.keyboard.press('Escape')
    await admin.page.getByTestId('open-images').click()
    await expect(admin.page.getByTestId('images')).toBeVisible()
    await look(admin.page, 'images')
    await admin.page.getByTestId('select-images').click()
    await look(admin.page, 'selecting images')
    await admin.page.reload()

    await expect(admin.page.getByTestId('home')).toBeVisible()
    await admin.page.getByTestId('open-settings').click()
    await expect(admin.page.getByTestId('notifications')).toBeVisible()
    await look(admin.page, 'settings')
    await admin.page.getByTestId('leave-room').click()
    await look(admin.page, 'leaving')
    await admin.page.getByTestId('settings-back').click()
    await openAdmin(admin.page)
    await openMember(admin.page, 'Hanako')
    await look(admin.page, 'member')

    await member.page.goto('about:blank')
    await member.page.goto(other)
    await expect(member.page.getByTestId('clash')).toBeVisible()
    await look(member.page, 'invitation for somebody else')
    await member.page.getByTestId('clash-stay').click()
    await member.page.getByTestId('open-settings').click()
    await member.page.getByTestId('sign-out-here').click()
    await expect(member.page.getByTestId('enter')).toBeVisible()
    await look(member.page, 'signed out')
    expect(problems).toEqual([])
  })
})
