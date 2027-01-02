import type { Request } from '@playwright/test'
import { decodeUserHandle } from '../../src/shared/handle.ts'
import { expect, test } from './support/fixtures.ts'
import { answerPassphrase, createRoom, horizontalOverflow, inviteMember, join, openAdmin, openMember, openRoom, openRoomWithPassphrase, reinvite, setPassphrase } from './support/flows.ts'
import { DEPLOYED, site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'

function secretOf(link: string): string {
  return new URL(link).hash.slice('#invite='.length)
}

function record(requests: Request[], device: { page: { on: (event: 'request', listener: (request: Request) => void) => unknown } }): void {
  device.page.on('request', request => requests.push(request))
}

function mentions(requests: Request[], text: string): boolean {
  return requests.some(request => request.url().includes(text) || request.postData()?.includes(text))
}

test.describe('inviting a member', () => {
  test('an admin invites a person, who joins with the passphrase and a new passkey', DEPLOYED, async ({ device }) => {
    const admin = await device()
    await admin.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const sent: Request[] = []
    record(sent, admin)
    const room = await openRoom(admin, 'Book club')

    await admin.page.getByTestId('open-admin').click()
    await expect(admin.page.getByTestId('admin')).toHaveAttribute('data-phase', 'locked')
    await admin.page.getByTestId('unlock-admin').click()
    await expect(admin.page.getByTestId('passphrase-unset')).toBeVisible()
    await expect(admin.page.getByTestId('create-invite')).toBeDisabled()
    await expect(admin.page.getByTestId('member-count')).toHaveText('1 of up to 50')
    await expect(admin.page.getByTestId('member')).toContainText(['Owner'])
    expect(await horizontalOverflow(admin.page)).toBe(0)

    await admin.page.getByTestId('passphrase-input').fill('short')
    await admin.page.getByTestId('save-passphrase').click()
    await expect(admin.page.getByTestId('notice')).toContainText('at least 8 characters')
    await setPassphrase(admin.page, `  ${PASSPHRASE} `)
    await expect(admin.page.getByTestId('passphrase-current')).toHaveText(PASSPHRASE)

    await admin.page.getByTestId('member-name').fill('Hanako')
    await admin.page.getByTestId('create-invite').click()
    await expect(admin.page.getByTestId('invite-created')).toContainText('Invitation link for Hanako')
    const link = (await admin.page.getByTestId('invite-link').textContent())!
    expect(link.startsWith(`${room.url}/?openExternalBrowser=1#invite=`)).toBe(true)
    const secret = secretOf(link)
    expect(secret).toMatch(/^[\w-]{43}$/)
    await admin.page.getByTestId('copy-invite').click()
    await expect(admin.page.getByTestId('invite-copied')).toBeVisible()
    expect(await admin.page.evaluate(() => navigator.clipboard.readText())).toBe(link)
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('invite-done').click()
    await expect(admin.page.getByTestId('invite-link')).toHaveCount(0)
    await expect(admin.page.getByTestId('member')).toHaveCount(2)
    await expect(admin.page.getByTestId('member').nth(1)).toContainText('Hanako')
    await expect(admin.page.getByTestId('member').nth(1)).toContainText('Invited, not joined yet')
    expect(await horizontalOverflow(admin.page)).toBe(0)

    const created = sent.find(request => request.url().endsWith('/api/room/admin/invites'))!
    const invitation = created.postDataJSON() as Record<string, unknown>
    expect(Object.keys(invitation).sort()).toEqual([
      'inviteId',
      'name',
      'userId',
      'verifier',
      'wrappedKey',
    ])
    expect(invitation.name).toMatch(/^[\w-]{254}$/)
    expect(mentions(sent, PASSPHRASE)).toBe(false)
    expect(mentions(sent, 'Hanako')).toBe(false)
    expect(mentions(sent, secret)).toBe(false)

    const guest = await device()
    const received: Request[] = []
    record(received, guest)
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')
    await expect(guest.page.getByTestId('room-name')).toHaveText('Book club')
    expect(await horizontalOverflow(guest.page)).toBe(0)

    await answerPassphrase(guest.page, 'short')
    await expect(guest.page.getByTestId('notice')).toContainText('at least 8 characters')
    await answerPassphrase(guest.page, 'incorrect horse')
    await expect(guest.page.getByTestId('notice')).toContainText('Attempts left: 9')
    expect(guest.authenticator.operations).toEqual([])

    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passkey')
    await expect(guest.page.getByTestId('join')).toContainText('ask an admin of the room to invite you again')
    expect(await horizontalOverflow(guest.page)).toBe(0)
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
    await expect(guest.page.getByTestId('room-name')).toHaveText('Book club')
    await expect(guest.page.getByTestId('open-admin')).toHaveCount(0)
    expect(guest.page.url()).toBe(`${room.url}/`)
    expect(guest.authenticator.operations).toEqual(['create'])

    const [passkey] = guest.authenticator.credentials()
    expect(passkey).toMatchObject({ rpId: site.rpId, userName: 'Book club' })
    expect(decodeUserHandle(passkey!.userHandle)).toEqual({ roomId: room.id, userId: invitation.userId })
    expect(passkey!.userHandle).not.toBe(admin.authenticator.credentials()[0]!.userHandle)

    const finish = received.find(request => request.url().endsWith('/api/room/invite/finish'))!
    const body = finish.postDataJSON() as { credential: Record<string, unknown>, wrappedKey: { data: string } }
    expect(Object.keys(body).sort()).toEqual([
      'credential',
      'inviteId',
      'verifier',
      'wrappedKey',
    ])
    expect(Object.keys(body.credential.response as object).sort()).toEqual(['attestationObject', 'clientDataJSON', 'transports'])
    expect(body.wrappedKey.data).not.toBe((invitation.wrappedKey as { data: string }).data)
    expect(mentions(received, PASSPHRASE)).toBe(false)
    expect(mentions(received, 'incorrect horse')).toBe(false)
    expect(mentions(received, secret)).toBe(false)
    expect(received.every(request => !request.postData()?.includes('"prf'))).toBe(true)

    await guest.page.reload()
    await expect(guest.page.getByTestId('home')).toBeVisible()
    const later = await device({ authenticator: guest.authenticator })
    await later.page.goto(room.url)
    await later.page.getByTestId('enter-room').click()
    await expect(later.page.getByTestId('room-name')).toHaveText('Book club')

    await admin.page.getByTestId('admin-back').click()
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('member').nth(1)).toHaveAttribute('data-status', 'active')
    await expect(admin.page.getByTestId('member').nth(1)).not.toContainText('Invited')
    await expect(admin.page.getByTestId('passphrase-current')).toHaveText(PASSPHRASE)
  })

  test('a link works once, and a made-up link shows nothing about the room', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'One time', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Taro')
    await join(await device(), link, PASSPHRASE)

    const late = await device()
    await late.page.goto(link)
    await expect(late.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')
    await expect(late.page.getByTestId('notice')).toContainText('This invitation can no longer be used')
    await expect(late.page.getByTestId('join')).not.toContainText('One time')

    const stranger = await device()
    await stranger.page.goto(`${room.url}/#invite=${'A'.repeat(43)}`)
    await expect(stranger.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')
    await expect(stranger.page.locator('body')).not.toContainText('One time')
    await stranger.page.goto(`${room.url}/#invite=short`)
    await expect(stranger.page.getByTestId('enter')).toBeVisible()
    await expect(stranger.page.locator('body')).not.toContainText('One time')
  })

  test('a store that returns no key material at creation asks once more', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Galaxy guests', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Jiro')
    const galaxy = await device({
      authenticator: { prf: 'get-only' },
    })
    await galaxy.page.goto(link)
    await answerPassphrase(galaxy.page, PASSPHRASE)
    galaxy.authenticator.failNext('NotAllowedError', 'get')
    await galaxy.page.getByTestId('create-passkey').click()
    await expect(galaxy.page.getByTestId('join')).toHaveAttribute('data-phase', 'confirm')
    await expect(galaxy.page.getByTestId('notice')).toContainText('The passkey was not used')
    await galaxy.page.getByTestId('confirm-passkey').click()
    await expect(galaxy.page.getByTestId('home')).toBeVisible()
    expect(galaxy.authenticator.operations).toEqual(['create', 'get'])

    const later = await device({ authenticator: galaxy.authenticator })
    await later.page.goto(room.url)
    await later.page.getByTestId('enter-room').click()
    await expect(later.page.getByTestId('home')).toBeVisible()
  })

  test('a store without key material is refused, and the invitation stays open', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Old phones', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Saburo')
    const guest = await device({
      authenticator: { prf: 'none' },
    })
    await guest.page.goto(link)
    await answerPassphrase(guest.page, PASSPHRASE)
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('notice')).toContainText('cannot protect the room\'s encryption key')
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passkey')

    guest.authenticator.failNext('NotAllowedError', 'create')
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('notice')).toContainText('The passkey was not used')

    guest.authenticator.prf = 'full'
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
    expect(guest.authenticator.credentials()).toHaveLength(1)
  })
})

test.describe('what an admin action does', () => {
  test('a lost answer costs neither the invitation nor the new passkey', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Bad reception', PASSPHRASE)
    for (const arrives of [true, false]) {
      const link = await inviteMember(admin.page, `Hana ${arrives}`)
      const guest = await device()
      await guest.page.route('**/api/room/invite/finish', async (route) => {
        if (arrives)
          await route.fetch()
        await route.abort()
      })
      await guest.page.goto(link)
      await answerPassphrase(guest.page, PASSPHRASE)
      await guest.page.getByTestId('create-passkey').click()
      await expect(guest.page.getByTestId('enter')).toContainText('The connection was lost')
      expect(guest.authenticator.credentials()).toHaveLength(1)
      await guest.page.unroute('**/api/room/invite/finish')

      await guest.page.getByTestId('enter-room').click()
      if (!arrives) {
        await expect(guest.page.getByTestId('notice')).toContainText('not valid for this room')
        await guest.page.getByTestId('link-again').click()
        await answerPassphrase(guest.page, PASSPHRASE)
        await guest.page.getByTestId('create-passkey').click()
      }
      await expect(guest.page.getByTestId('home')).toBeVisible()
      expect(guest.authenticator.credentials()).toHaveLength(1)
      expect(new URL(guest.page.url()).hash).toBe('')
    }
  })

  test('a link that could not be looked up is not called used', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'No reception', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const { page } = await device()
    await page.route('**/api/room/invite/peek', route => route.abort())
    await page.goto(link)
    await expect(page.getByTestId('notice')).toContainText('Check your connection and try again.')
    await page.unroute('**/api/room/invite/peek')
    await page.getByTestId('join-again').click()
    await expect(page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')
  })

  test('inviting a member again shuts their devices out until they register again', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Lost phone', PASSPHRASE)
    const first = await inviteMember(admin.page, 'Hanako')
    const guest = await device()
    await join(guest, first, PASSPHRASE)

    const member = admin.page.getByTestId('member').filter({ hasText: 'Hanako' })
    await openMember(admin.page, 'Hanako')
    await expect(admin.page.getByTestId('member-state')).toContainText('They are in the room')
    await admin.page.getByTestId('reinvite').click()
    await expect(admin.page.getByTestId('reinvite-confirm')).toContainText('Every passkey and signed-in device of Hanako stops working')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('reinvite-no').click()
    await expect(admin.page.getByTestId('reinvite-confirm')).toHaveCount(0)
    await admin.page.getByTestId('member-back').click()
    await guest.page.reload()
    await expect(guest.page.getByTestId('home')).toBeVisible()

    const second = await reinvite(admin.page, 'Hanako')
    expect(second).not.toBe(first)
    await expect(admin.page.getByTestId('member')).toHaveCount(2)
    await expect(member).toHaveAttribute('data-status', 'invited')

    await guest.page.reload()
    await expect(guest.page.getByTestId('enter')).toBeVisible()
    await guest.page.getByTestId('enter-room').click()
    await expect(guest.page.getByTestId('notice')).toContainText('not valid for this room')
    expect(guest.authenticator.signals).toHaveLength(1)
    expect(guest.authenticator.credentials()).toEqual([])

    const old = await device()
    await old.page.goto(first)
    await expect(old.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')

    await join(guest, second, PASSPHRASE)
    await expect(guest.page.getByTestId('room-name')).toHaveText('Lost phone')
    expect(guest.authenticator.credentials().filter(credential => credential.rpId === site.rpId)).toHaveLength(1)
    await guest.page.goto(room.url)
    await expect(guest.page.getByTestId('home')).toBeVisible()
    await admin.page.reload()
    await expect(admin.page.getByTestId('home')).toBeVisible()
  })

  test('a new link for someone who has not joined closes the old link', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Lost link', PASSPHRASE)
    const first = await inviteMember(admin.page, 'Taro')
    await openMember(admin.page, 'Taro')
    await expect(admin.page.getByTestId('member-state')).toContainText('Wrong passphrases so far: 0')
    await admin.page.getByTestId('reinvite').click()
    await expect(admin.page.getByTestId('reinvite-confirm')).toContainText('The link made earlier for Taro stops working')
    await admin.page.getByTestId('reinvite-yes').click()
    const second = (await admin.page.getByTestId('invite-link').textContent())!

    const guest = await device()
    await guest.page.goto(first)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')
    await guest.page.evaluate((link) => {
      location.href = link
    }, second)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')
    await answerPassphrase(guest.page, PASSPHRASE)
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
  })

  test('changing the passphrase closes unused invitations and leaves members in', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'New word', PASSPHRASE)
    const joined = await device()
    await join(joined, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    const pending = await inviteMember(admin.page, 'Taro')

    await setPassphrase(admin.page, 'another passphrase')
    await expect(admin.page.getByTestId('passphrase-current')).toHaveText('another passphrase')
    const taro = admin.page.getByTestId('member').filter({ hasText: 'Taro' })
    await expect(taro).toContainText('Invitation closed')
    await expect(admin.page.getByTestId('member').filter({ hasText: 'Hanako' })).toHaveAttribute('data-status', 'active')

    const guest = await device()
    await guest.page.goto(pending)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')
    await joined.page.reload()
    await expect(joined.page.getByTestId('home')).toBeVisible()

    const renewed = await reinvite(admin.page, 'Taro')
    await guest.page.goto(renewed)
    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page.getByTestId('notice')).toContainText('Attempts left: 9')
    await answerPassphrase(guest.page, 'another passphrase')
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
  })

  test('ten wrong passphrases close the invitation', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Guessing', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Taro')
    const guest = await device()
    await guest.page.goto(link)
    for (let remaining = 9; remaining >= 1; remaining--) {
      await answerPassphrase(guest.page, `wrong guess ${remaining}`)
      await expect(guest.page.getByTestId('notice')).toContainText(`Attempts left: ${remaining}`)
    }
    await answerPassphrase(guest.page, 'wrong guess 0')
    await expect(guest.page.getByTestId('notice')).toContainText('Attempts left: 0')
    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')
  })
})

test.describe('the admin area', () => {
  test('asks for the passkey on every visit and keeps nothing when it is dismissed', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Careful', PASSPHRASE)
    await admin.page.getByTestId('admin-back').click()
    await admin.page.getByTestId('open-admin').click()
    await expect(admin.page.getByTestId('admin')).toHaveAttribute('data-phase', 'locked')
    await expect(admin.page.getByTestId('admin')).not.toContainText(PASSPHRASE)

    admin.authenticator.failNext('NotAllowedError', 'get')
    await admin.page.getByTestId('unlock-admin').click()
    await expect(admin.page.getByTestId('notice')).toContainText('The passkey was not used')
    await expect(admin.page.getByTestId('admin')).not.toContainText(PASSPHRASE)

    await admin.page.getByTestId('unlock-admin').click()
    await expect(admin.page.getByTestId('passphrase-current')).toHaveText(PASSPHRASE)
    await admin.page.getByTestId('member-name').fill('   ')
    await admin.page.getByTestId('create-invite').click()
    await expect(admin.page.getByTestId('notice')).toContainText('Enter a username of up to 40 characters')
  })
})

test.describe('Japanese', () => {
  test('inviting and joining are shown in Japanese', async ({ device }) => {
    const admin = await device({ locale: 'ja-JP' })
    await createRoom(admin.page, '山の会')
    await admin.page.getByTestId('create-passkey').click()
    await admin.page.getByTestId('open-admin').click()
    await expect(admin.page.getByTestId('admin')).toContainText('Room を管理するには、パスキーで確認してください')
    await admin.page.getByTestId('unlock-admin').click()
    await expect(admin.page.getByTestId('passphrase-unset')).toHaveText('招待する前に、合言葉を決めてください。')
    await setPassphrase(admin.page, 'やまのぼり12345')
    await expect(admin.page.getByTestId('admin')).toContainText('合言葉を保存しました')
    expect(await horizontalOverflow(admin.page)).toBe(0)

    await admin.page.getByTestId('member-name').fill('山田 花子')
    await admin.page.getByTestId('create-invite').click()
    await expect(admin.page.getByTestId('invite-created')).toContainText('山田 花子 さんの招待リンク')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    const link = (await admin.page.getByTestId('invite-link').textContent())!
    await admin.page.getByTestId('invite-done').click()
    await expect(admin.page.getByTestId('member').nth(1)).toContainText('招待中(未参加)')
    await expect(admin.page.getByTestId('member-count')).toHaveText('2 人(上限 50 人)')
    expect(await horizontalOverflow(admin.page)).toBe(0)

    const guest = await device({ locale: 'ja-JP' })
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('join')).toContainText('次の Room に招待されています')
    await expect(guest.page.getByTestId('room-name')).toHaveText('山の会')
    await answerPassphrase(guest.page, 'やまのぼり99999')
    await expect(guest.page.getByTestId('notice')).toHaveText('合言葉が違います。あと 9 回試せます。')
    expect(await horizontalOverflow(guest.page)).toBe(0)
    await answerPassphrase(guest.page, 'やまのぼり１２３４５')
    await expect(guest.page.getByTestId('join')).toContainText('Room の管理者にもう一度招待してもらってください')
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('system-message')).toHaveText('山田 花子 が入室しました。')
  })
})
