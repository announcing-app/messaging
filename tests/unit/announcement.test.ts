import type { ContentPush } from '../../src/shared/push.ts'
import { describe, expect, it, vi } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { sealPreview } from '../../src/client/crypto/preview.ts'
import { sealDisplayName } from '../../src/client/crypto/profile.ts'
import { sealText } from '../../src/client/crypto/sealed.ts'
import { announcementOf } from '../../src/client/lib/announcement.ts'

vi.mock('../../src/client/paraglide/messages.js', () => ({
  m: {
    chat_a_member: () => 'A member',
    chat_written: ({ date }: { date: string }) => `Written ${date}`,
    member_unnamed: () => 'No username',
    push_image: ({ name }: { name: string }) => `${name} sent an image.`,
    push_text: ({ name, text }: { name: string, text: string }) => `${name}: ${text}`,
    push_unread: ({ count }: { count: number }) => `${count} unread`,
  },
}))

const roomId = 'k7m2p9xq'
const userId = 'AAECAwQFBgcICQoLDA0ODw'
const id = 'EBESExQVFhcYGRobHB0eHw'

async function sealedPreview(text: string, at = Date.now()): Promise<string> {
  const key = await importMasterKey(Uint8Array.from({ length: 32 }, (_, i) => i))
  return await sealPreview(key, { roomId, sender: userId, id }, { text, at })
}

async function announced(change: Partial<ContentPush> = {}, names: { name?: string, displayName?: string } = { name: 'Hana' }) {
  const key = await importMasterKey(Uint8Array.from({ length: 32 }, (_, i) => i))
  return await announcementOf(key, {
    roomId,
    id,
    kind: 'text',
    sentAt: 0,
    preview: await sealedPreview('Dinner at 7'),
    sender: {
      userId,
      name: names.name === undefined
        ? 'x'.repeat(254)
        : await sealText(key, { purpose: 'username', roomId, id: userId }, names.name),
      displayName: names.displayName === undefined
        ? null
        : await sealDisplayName(key, { roomId, userId }, names.displayName),
    },
    unread: 1,
    ...change,
  })
}

describe('what a notification says', () => {
  it('names the sender the way the conversation does', async () => {
    expect(await announced()).toBe('Hana: Dinner at 7')
    expect(await announced({}, { name: 'Hana', displayName: 'Hana' })).toBe('Hana: Dinner at 7')
    expect(await announced({}, { name: 'Hana', displayName: 'Flower' })).toBe('Flower (Hana): Dinner at 7')
    expect(await announced({}, {})).toBe('A member: Dinner at 7')
    expect(await announced({}, { displayName: 'Flower' })).toBe('Flower (No username): Dinner at 7')
  })

  it('falls back to the username when the display name cannot be opened', async () => {
    const key = await importMasterKey(Uint8Array.from({ length: 32 }, (_, i) => i))
    const name = await sealText(key, { purpose: 'username', roomId, id: userId }, 'Hana')
    expect(await announced({
      sender: {
        userId,
        name,
        displayName: 'x'.repeat(254),
      },
    })).toBe('Hana: Dinner at 7')
  })

  it('counts what else is unread', async () => {
    expect(await announced({ unread: 3 })).toBe('Hana: Dinner at 7\n3 unread')
    expect(await announced({ kind: 'image', preview: await sealedPreview(''), unread: 2 })).toBe('Hana sent an image.\n2 unread')
  })

  it('says when the message was written, unless that was just now', async () => {
    const minute = 60_000
    expect(await announced({ preview: await sealedPreview('Dinner at 7', Date.now() - 9 * minute) })).toBe('Hana: Dinner at 7')
    expect(await announced({ preview: await sealedPreview('Dinner at 7', Date.UTC(2026, 0, 2, 12)), unread: 2 }))
      .toMatch(/^Hana: Dinner at 7\nWritten Jan \d, 2026, \d+:00\s[AP]M\n2 unread$/)
    expect(await announced({ preview: await sealedPreview('Dinner at 7', Date.now() + 60 * minute) })).toMatch(/\nWritten /)
  })

  it('has nothing to say about what it cannot read or does not know', async () => {
    await expect(announced({ preview: null })).rejects.toThrow(TypeError)
    await expect(announced({
      preview: 'x'.repeat(584),
    })).rejects.toThrow()
    await expect(announced({ id: 'FBESExQVFhcYGRobHB0eHw' })).rejects.toThrow()
    await expect(announced({ kind: 'sticker' as 'text' })).rejects.toThrow(TypeError)
    await expect(announced({ kind: 'image' })).rejects.toThrow(TypeError)
    await expect(announced({ kind: 'image', preview: null })).rejects.toThrow(TypeError)
    await expect(announced({ preview: await sealedPreview('') })).rejects.toThrow(TypeError)
  })
})
