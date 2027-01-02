import { expect, test } from '../support/fixtures.ts'
import { createRoom, openRoom } from '../support/flows.ts'
import { operator, startUnanswered, waitingCommands } from '../support/operator.ts'
import { site } from '../support/site.ts'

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
