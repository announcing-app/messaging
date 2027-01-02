import { expect, test } from './support/fixtures.ts'
import { answerPassphrase, createRoom, hasRoomKey, horizontalOverflow, inviteMember, join, openAdmin, openMember, openRoomWithPassphrase, reinvite } from './support/flows.ts'
import { DEPLOYED, site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'

test.describe('managing members', () => {
  test('the member list follows the room while it is open', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Live list', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const row = admin.page.getByTestId('member').nth(1)
    await expect(row).toHaveAttribute('data-status', 'invited')
    await expect(row).toContainText('Invited, not joined yet')

    await join(await device(), link, PASSPHRASE)
    await expect(row).toHaveAttribute('data-status', 'active')
    await expect(row).not.toContainText('Invited')
    await expect(admin.page.getByTestId('member-count')).toContainText('2')
    await expect(admin.page.getByTestId('notice')).toHaveCount(0)
  })

  test('an admin renames members, including themselves', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Names', PASSPHRASE)
    await join(await device(), await inviteMember(admin.page, 'Hanako'), PASSPHRASE)

    await openMember(admin.page, 'Hanako')
    await admin.page.getByTestId('rename-input').fill('   ')
    await admin.page.getByTestId('rename-save').click()
    await expect(admin.page.getByTestId('notice')).toContainText('Enter a username of up to 40 characters')
    await admin.page.getByTestId('rename-input').fill('  Hanako   Yamada ')
    await admin.page.getByTestId('rename-save').click()
    await expect(admin.page.getByTestId('rename-saved')).toBeVisible()
    await expect(admin.page.getByTestId('member-title')).toHaveText('Hanako Yamada')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('member-back').click()

    await openMember(admin.page, 'Owner')
    await expect(admin.page.getByTestId('reinvite')).toHaveCount(0)
    await expect(admin.page.getByTestId('suspend')).toHaveCount(0)
    await admin.page.getByTestId('rename-input').fill('Kenji')
    await admin.page.getByTestId('rename-save').click()
    await expect(admin.page.getByTestId('member-title')).toHaveText('Kenji')
    await admin.page.getByTestId('member-back').click()
    await expect(admin.page.getByTestId('member')).toContainText(['Kenji', 'Hanako Yamada'])

    await admin.page.getByTestId('admin-back').click()
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('member')).toContainText(['Kenji', 'Hanako Yamada'])
  })

  test('suspending a member shuts them out, removes their passkey, and a new invitation brings them back', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Suspension', PASSPHRASE)
    const guest = await device()
    await join(guest, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    const handle = guest.authenticator.credentials()[0]!.userHandle

    await openMember(admin.page, 'Hanako')
    await admin.page.getByTestId('suspend').click()
    await expect(admin.page.getByTestId('suspend-confirm')).toContainText('Every passkey and signed-in device of Hanako stops working')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('suspend-no').click()
    await admin.page.getByTestId('suspend').click()
    await admin.page.getByTestId('suspend-yes').click()
    const row = admin.page.getByTestId('member').filter({ hasText: 'Hanako' })
    await expect(row).toHaveAttribute('data-status', 'suspended')
    await expect(row).toContainText('Suspended')

    await expect(guest.page.getByTestId('enter')).toBeVisible()
    expect(await hasRoomKey(guest.page)).toBe(false)
    await guest.page.reload()
    await expect(guest.page.getByTestId('enter')).toBeVisible()
    await guest.page.getByTestId('enter-room').click()
    await expect(guest.page.getByTestId('notice')).toContainText('not valid for this room')
    expect(guest.authenticator.credentials()).toEqual([])

    await openMember(admin.page, 'Hanako')
    await expect(admin.page.getByTestId('member-state')).toContainText('They are suspended')
    await expect(admin.page.getByTestId('suspend')).toHaveCount(0)
    await expect(admin.page.getByTestId('make-admin')).toHaveCount(0)
    await admin.page.getByTestId('reinvite').click()
    await expect(admin.page.getByTestId('reinvite-confirm')).toContainText('Hanako comes back as the same member')
    await admin.page.getByTestId('reinvite-no').click()
    await admin.page.getByTestId('member-back').click()
    const link = await reinvite(admin.page, 'Hanako')
    await join(guest, link, PASSPHRASE)
    expect(guest.authenticator.credentials()[0]!.userHandle).toBe(handle)
    await guest.page.goto(room.url)
    await expect(guest.page.getByTestId('home')).toBeVisible()
    await expect(admin.page.getByTestId('member')).toHaveCount(2)
  })

  test('an admin hands the room over to another member', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Handover', PASSPHRASE)
    const guest = await device()
    await join(guest, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    await expect(admin.page.getByTestId('lone-admin')).toContainText('You are the only admin')

    await openMember(admin.page, 'Owner')
    await admin.page.getByTestId('remove-admin').click()
    await expect(admin.page.getByTestId('notice')).toContainText('A room needs at least one admin')
    await admin.page.getByTestId('member-back').click()

    await openMember(admin.page, 'Hanako')
    await admin.page.getByTestId('make-admin').click()
    await expect(admin.page.getByTestId('remove-admin')).toBeVisible()
    await admin.page.getByTestId('member-back').click()
    await expect(admin.page.getByTestId('lone-admin')).toHaveCount(0)
    await expect(admin.page.getByTestId('member').filter({ hasText: 'Hanako' })).toContainText('Admin')

    await openMember(admin.page, 'Owner')
    await admin.page.getByTestId('remove-admin').click()
    await expect(admin.page.getByTestId('home')).toBeVisible()
    await expect(admin.page.getByTestId('open-admin')).toHaveCount(0)
    await admin.page.reload()
    await expect(admin.page.getByTestId('home')).toBeVisible()
    await expect(admin.page.getByTestId('open-admin')).toHaveCount(0)

    await guest.page.reload()
    await openAdmin(guest.page)
    await expect(guest.page.getByTestId('passphrase-current')).toHaveText(PASSPHRASE)
    await expect(guest.page.getByTestId('member').filter({ hasText: 'Hanako' })).toContainText('You')
    const link = await inviteMember(guest.page, 'Taro')
    await join(await device(), link, PASSPHRASE)
  })

  test('an invitation can be closed without inviting again', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Second thoughts', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Taro')
    await openMember(admin.page, 'Taro')
    await expect(admin.page.getByTestId('make-admin')).toHaveCount(0)
    await admin.page.getByTestId('revoke-invite').click()
    await expect(admin.page.getByTestId('member-state')).toContainText('Their invitation is closed')
    await expect(admin.page.getByTestId('revoke-invite')).toHaveCount(0)

    const guest = await device()
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'unavailable')
  })
})

test.describe('pausing entry', () => {
  test('invitation links stop working until entry is resumed, and members stay in', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Quiet hours', PASSPHRASE)
    const member = await device()
    await join(member, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    const link = await inviteMember(admin.page, 'Taro')

    await expect(admin.page.getByTestId('joining-state')).toHaveText('Invitation links can be used.')
    await admin.page.getByTestId('pause-joining').click()
    await expect(admin.page.getByTestId('joining-state')).toContainText('Entry is paused')
    expect(await horizontalOverflow(admin.page)).toBe(0)

    const guest = await device()
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'paused')
    await expect(guest.page.getByTestId('notice')).toContainText('not letting new members in right now')
    await expect(guest.page.locator('body')).not.toContainText('Quiet hours')
    await member.page.reload()
    await expect(member.page.getByTestId('home')).toBeVisible()
    const again = await device({ authenticator: member.authenticator })
    await again.page.goto(room.url)
    await again.page.getByTestId('enter-room').click()
    await expect(again.page.getByTestId('home')).toBeVisible()

    await admin.page.getByTestId('resume-joining').click()
    await expect(admin.page.getByTestId('joining-state')).toHaveText('Invitation links can be used.')
    await guest.page.reload()
    await answerPassphrase(guest.page, PASSPHRASE)
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
  })

  test('entry paused while someone is typing the passphrase is reported without counting a failure', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Mid way', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Taro')
    const guest = await device()
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')

    await admin.page.getByTestId('pause-joining').click()
    await expect(admin.page.getByTestId('resume-joining')).toBeVisible()
    await answerPassphrase(guest.page, 'wrong passphrase')
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'paused')

    await admin.page.getByTestId('resume-joining').click()
    await expect(admin.page.getByTestId('pause-joining')).toBeVisible()
    await openMember(admin.page, 'Taro')
    await expect(admin.page.getByTestId('member-state')).toContainText('Wrong passphrases so far: 0')
  })
})

test.describe('the name of the room', () => {
  test('is changed by an admin, on every screen and on the passkeys', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Luhcn', PASSPHRASE)
    const guest = await device()
    await join(guest, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    const away = await device({ authenticator: guest.authenticator })
    await guest.page.getByTestId('open-settings').click()

    await expect(admin.page.getByTestId('room-name-input')).toHaveValue('Luhcn')
    await admin.page.getByTestId('room-name-input').fill(' ')
    await admin.page.getByTestId('save-room-name').click()
    await expect(admin.page.getByTestId('notice')).toContainText('up to 40 characters')
    await admin.page.getByTestId('room-name-input').fill('Lunch')
    await admin.page.getByTestId('save-room-name').click()
    await expect(admin.page.getByTestId('room-name-saved')).toBeVisible()
    expect(await horizontalOverflow(admin.page)).toBe(0)

    await guest.page.getByTestId('settings-back').click()
    for (const { page, authenticator } of [admin, guest]) {
      await expect(page.getByTestId('room-name')).toHaveText('Lunch')
      await expect(page).toHaveTitle(/Lunch$/)
      await expect.poll(() => authenticator.credentials()).toMatchObject([
        { userName: 'Lunch', userDisplayName: 'Lunch' },
      ])
    }
    await expect(guest.page.getByTestId('system-message').last()).toHaveText('Owner renamed this room.')

    guest.authenticator.signalUserDetails(site.rpId, guest.authenticator.credentials()[0]!.userHandle, 'Luhcn', 'Luhcn')
    await away.page.goto(room.url)
    await away.page.getByTestId('enter-room').click()
    await expect(away.page.getByTestId('room-name')).toHaveText('Lunch')
    await expect.poll(() => away.authenticator.credentials()).toMatchObject([
      { userName: 'Lunch' },
    ])
  })
})

test.describe('signed-in devices', () => {
  test('a member signs out another device, and an admin signs out a member\'s device', DEPLOYED, async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Devices', PASSPHRASE)
    const phone = await device()
    await join(phone, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    const tablet = await device({ authenticator: phone.authenticator })
    await tablet.page.goto(room.url)
    await tablet.page.getByTestId('enter-room').click()
    await expect(tablet.page.getByTestId('home')).toBeVisible()

    await phone.page.getByTestId('open-settings').click()
    const devices = phone.page.getByTestId('device')
    await expect(devices).toHaveCount(2)
    await expect(devices.filter({ hasText: 'This device' })).toHaveCount(1)
    await expect(devices.first()).toContainText('Android · Chrome')
    await expect(devices.first()).toContainText('Last used')
    await expect(devices.filter({ hasText: 'This device' }).getByTestId('sign-out-device')).toHaveCount(0)
    expect(await horizontalOverflow(phone.page)).toBe(0)
    await phone.page.getByTestId('sign-out-device').click()
    await expect(devices).toHaveCount(1)

    await tablet.page.reload()
    await expect(tablet.page.getByTestId('enter')).toBeVisible()
    await phone.page.reload()
    await expect(phone.page.getByTestId('home')).toBeVisible()

    await openMember(admin.page, 'Hanako')
    await expect(admin.page.getByTestId('device')).toHaveCount(1)
    await admin.page.getByTestId('sign-out-device').click()
    await expect(admin.page.getByTestId('no-devices')).toBeVisible()
    await phone.page.reload()
    await expect(phone.page.getByTestId('enter')).toBeVisible()
    await phone.page.getByTestId('enter-room').click()
    await expect(phone.page.getByTestId('home')).toBeVisible()
    expect(phone.authenticator.signals).toEqual([])

    await admin.page.getByTestId('member-back').click()
    await openMember(admin.page, 'Owner')
    await expect(admin.page.getByTestId('device')).toHaveCount(1)
    await expect(admin.page.getByTestId('device')).toContainText('This device')
  })
})

test.describe('leaving', () => {
  test('a member leaves after confirming with a passkey', DEPLOYED, async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Goodbye', PASSPHRASE)
    const guest = await device({
      authenticator: { honorsSignals: false },
    })
    await join(guest, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)

    await guest.page.getByTestId('open-settings').click()
    await guest.page.getByTestId('leave-room').click()
    await expect(guest.page.getByTestId('leave')).toContainText('To come back, an admin has to invite you again')
    await guest.page.getByTestId('leave-no').click()
    await guest.page.getByTestId('leave-room').click()
    guest.authenticator.failNext('NotAllowedError', 'get')
    await guest.page.getByTestId('leave-yes').click()
    await expect(guest.page.getByTestId('notice')).toContainText('The passkey was not used')
    await guest.page.getByTestId('leave-yes').click()
    await expect(guest.page.getByTestId('left')).toHaveText('You have left this room.')
    expect(await hasRoomKey(guest.page)).toBe(false)
    expect(await guest.context.cookies(room.url)).toEqual([])
    const [passkey] = guest.authenticator.credentials()
    await expect.poll(() => guest.authenticator.signals).toEqual([passkey!.id])

    await guest.page.reload()
    await expect(guest.page.getByTestId('enter')).toBeVisible()
    await guest.page.getByTestId('enter-room').click()
    await expect(guest.page.getByTestId('notice')).toContainText('not valid for this room')

    await admin.page.getByTestId('admin-back').click()
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('member').filter({ hasText: 'Hanako' })).toHaveAttribute('data-status', 'suspended')
  })

  test('the only admin is told to hand over first', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Captain', PASSPHRASE)
    await admin.page.getByTestId('admin-back').click()
    await admin.page.getByTestId('open-settings').click()
    await admin.page.getByTestId('leave-room').click()
    await admin.page.getByTestId('leave-yes').click()
    await expect(admin.page.getByTestId('notice')).toContainText('A room needs at least one admin')
    await admin.page.reload()
    await expect(admin.page.getByTestId('home')).toBeVisible()
  })
})

test.describe('Japanese', () => {
  test('managing a member, devices and leaving are shown in Japanese', async ({ device }) => {
    const admin = await device({ locale: 'ja-JP' })
    await createRoom(admin.page, '山の会')
    await admin.page.getByTestId('create-passkey').click()
    await admin.page.getByTestId('open-admin').click()
    await admin.page.getByTestId('unlock-admin').click()
    await admin.page.getByTestId('passphrase-input').fill('やまのぼり12345')
    await admin.page.getByTestId('save-passphrase').click()
    await expect(admin.page.getByTestId('lone-admin')).toContainText('管理者はあなただけです')
    await expect(admin.page.getByTestId('joining-state')).toHaveText('招待リンクを使えます。')
    const guest = await device({ locale: 'ja-JP' })
    await join(guest, await inviteMember(admin.page, '山田 花子'), 'やまのぼり12345')

    await openMember(admin.page, '山田 花子')
    await expect(admin.page.getByTestId('member-state')).toContainText('入室済みです')
    await expect(admin.page.getByTestId('device')).toContainText('最終利用')
    await admin.page.getByTestId('suspend').click()
    await expect(admin.page.getByTestId('suspend-confirm')).toContainText('山田 花子 さんのパスキーと入室中の端末がすべて使えなくなり')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('suspend-no').click()
    await admin.page.getByTestId('member-back').click()
    await admin.page.getByTestId('pause-joining').click()
    await expect(admin.page.getByTestId('joining-state')).toContainText('入室を止めています')

    await guest.page.getByTestId('open-settings').click()
    await expect(guest.page.getByTestId('device')).toContainText('この端末')
    await expect(guest.page.getByTestId('leave')).toContainText('この Room から退室する')
    expect(await horizontalOverflow(guest.page)).toBe(0)
    await guest.page.getByTestId('leave-room').click()
    await guest.page.getByTestId('leave-yes').click()
    await expect(guest.page.getByTestId('left')).toHaveText('この Room から退室しました。')
  })
})
