import { expect, test } from '../support/fixtures.ts'
import { answerPassphrase, createRoom, inviteMember, openRoom, openRoomWithPassphrase } from '../support/flows.ts'
import { operator, startUnanswered, waitingCommands } from '../support/operator.ts'
import { site } from '../support/site.ts'

const PASSPHRASE = 'correct horse battery'

test.skip(site.external, 'The commands of the operator need access to the database')

test.describe('the operator', () => {
  test('deletes many rooms with one command, and only after a second thought', async ({ device }) => {
    const { page } = await device()
    const rooms: string[] = []
    for (let i = 0; i < 10; i++)
      rooms.push((await createRoom(page, `Room ${i}`)).id)
    await expect(operator('delete', ...rooms)).rejects.toThrow('cannot be undone')
    await page.goto(site.room(rooms[0]!))
    await expect(page.getByTestId('enter')).toBeVisible()

    const lines = (await operator('delete', ...rooms, 'nowhere', '--yes')).split('\n')
    expect(lines).toEqual([
      ...rooms.map(id => `${id}: deleted`),
      'nowhere: There is no such room.',
    ])
    await page.reload()
    await expect(page.getByTestId('not-found')).toBeVisible()
  })

  test('takes a command back by interrupting it', async ({ device }) => {
    const owner = await device()
    const room = await openRoom(owner, 'Spared')
    const { child, ended } = startUnanswered('delete', room.id, '--yes')
    await expect.poll(() => waitingCommands(room.id)).toBe(1)
    child.kill('SIGINT')
    expect(await ended).toBe(130)
    expect(await waitingCommands(room.id)).toBe(0)
    await operator('status')
    await owner.page.reload()
    await expect(owner.page.getByTestId('home')).toBeVisible()
  })

  test('links to the terms of use and the privacy policy', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Legal', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const guest = await device()
    await guest.page.goto(`${site.base}/`)
    await expect(guest.page.getByTestId('base')).toBeVisible()
    await expect(guest.page.getByTestId('legal')).toHaveCount(0)
    await expect(guest.page.getByTestId('accept-terms')).toHaveCount(0)

    await operator('legal', '--terms', 'https://example.org/terms', '--privacy', 'https://example.org/privacy')
    await guest.page.reload()
    const links = guest.page.getByTestId('legal').getByRole('link')
    await expect(links).toHaveText(['Terms of use', 'Privacy policy'])
    await expect(links.first()).toHaveAttribute('href', 'https://example.org/terms')
    await expect(guest.page.getByTestId('accept-terms')).toHaveText('By creating a room, you accept the terms of use.')
    await guest.page.goto(link)
    await expect(links).toHaveCount(2)
    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page.getByTestId('accept-terms')).toHaveText('By joining, you accept the terms of use.')
    await guest.page.getByTestId('create-passkey').click()
    await guest.page.getByTestId('open-settings').click()
    await expect(links).toHaveCount(2)

    await operator('legal', '--privacy', 'https://example.org/privacy')
    await guest.page.goto(`${site.base}/`)
    await expect(links).toHaveText(['Privacy policy'])
    await expect(guest.page.getByTestId('accept-terms')).toHaveCount(0)
    await expect(operator('legal')).rejects.toThrow('Usage')
    await operator('legal', '--remove')
  })

  test('reads about a room in the terminal', async ({ device }) => {
    const admin = await device()
    const room = await openRoom(admin, 'Overview')
    const report = await operator('room', room.id)
    expect(report).toMatch(/^Members\s+1 active, 0 invited, 0 suspended$/m)
    expect(report).toMatch(/^Storage\s+0\.0 MB of 50\.0 MB, grows by itself$/m)
    expect(report).toMatch(/^To be warned\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m)
    expect(await operator('capacity', room.id, '80')).toBe('0.0 MB of 80.0 MB are in use.')
    await expect(operator('room', 'nowhere')).rejects.toThrow('There is no such room.')
  })
})
