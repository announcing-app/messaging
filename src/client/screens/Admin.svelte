<script lang='ts'>
  import type { AuthOptionsResponse } from '../../shared/api.ts'
  import type { AdminView, Member } from '../lib/admin.ts'
  import type { Prepared } from '../lib/entry.ts'
  import { onDestroy, onMount, untrack } from 'svelte'
  import { MEMBER_NAME_MAX_LENGTH, normalizeMemberName, normalizeRoomName, PASSPHRASE_MIN_LENGTH, ROOM_NAME_MAX_LENGTH } from '../../shared/api.ts'
  import { EXPANDED_CAPACITY, EXPANSION_DAYS, EXPANSION_WRITERS, STORAGE_WARNING } from '../../shared/images.ts'
  import { normalizePassphrase } from '../crypto/invite.ts'
  import { clearProfile, createInvite, fetchAdmin, renameMember, renameRoom, revokeInvite, revokeMemberPass, savePassphrase, setJoining, setRole, suspendMember } from '../lib/admin.ts'
  import { ApiError } from '../lib/api.ts'
  import { deletionText } from '../lib/deletion.ts'
  import { isFresh, prepareEntry, readMasterKey } from '../lib/entry.ts'
  import { formatSize } from '../lib/format.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import AdminMember from './AdminMember.svelte'
  import DeleteRoom from './DeleteRoom.svelte'
  import Notice from './Notice.svelte'

  const { roomId, changes, onBack, onRoleLost, onImages, onDeleted }: {
    roomId: string
    changes: number
    onBack: () => void
    onRoleLost: () => void
    onImages: () => void
    onDeleted: () => void
  } = $props()

  type Phase = 'locked' | 'unlocking' | 'ready' | 'working'

  const available = passkeysAvailable()
  let phase = $state<Phase>('locked')
  let view = $state<AdminView>()
  let message = $state<string>()
  let saved = $state<'passphrase' | 'name'>()
  let newPassphrase = $state('')
  let roomName = $state('')
  let memberName = $state('')
  let selectedId = $state<string>()
  let link = $state<{ name: string, url: string }>()
  let copied = $state(false)
  let masterKey: Uint8Array<ArrayBuffer> | undefined
  let entry: Prepared<AuthOptionsResponse> | undefined
  let actions = 0
  let gone = false

  const full = $derived(view !== undefined && view.members.filter(member => member.status !== 'suspended').length >= view.memberLimit)
  const selected = $derived(view?.members.find(member => member.userId === selectedId))
  const loneAdmin = $derived(view !== undefined && view.members.filter(member => member.admin && member.status === 'active').length < 2)

  const filled = $derived(view
    ? view.storage.used / view.storage.capacity
    : 0)

  function nameOf(member: Member): string {
    return member.name ?? m.member_unnamed()
  }

  function statusOf(member: Member): string | undefined {
    if (member.status === 'suspended')
      return m.member_suspended()
    if (member.status === 'active')
      return undefined
    return member.invite
      ? m.member_invited()
      : m.member_invite_closed()
  }

  function notice(error: unknown): string {
    if (!(error instanceof ApiError))
      return m.error_generic()
    if (error.code === 'forbidden')
      return m.admin_forbidden()
    if (error.code === 'passphrase_required')
      return m.passphrase_unset()
    if (error.code === 'last_admin')
      return m.last_admin()
    if (error.code === 'member_limit')
      return m.invite_limit({ limit: view?.memberLimit ?? 0 })
    return error.code === 'unknown_credential'
      ? m.enter_unknown_passkey()
      : m.error_generic()
  }

  async function prepare(): Promise<AuthOptionsResponse> {
    if (!isFresh(entry))
      entry = await prepareEntry()
    return entry.value
  }

  function prepareQuietly() {
    prepare().catch(() => {})
  }

  function lock(reason: string | undefined) {
    masterKey?.fill(0)
    masterKey = undefined
    link = undefined
    selectedId = undefined
    message = reason
    phase = 'locked'
    prepareQuietly()
  }

  async function unlock() {
    message = undefined
    phase = 'unlocking'
    let key: Uint8Array<ArrayBuffer> | undefined
    try {
      key = await readMasterKey(roomId, await prepare())
      entry = undefined
    }
    catch (error) {
      if (error instanceof ApiError)
        entry = undefined
      return lock(error instanceof ApiError
        ? notice(error)
        : passkeyNotice(error, m.error_passkey_cancelled()))
    }
    if (gone)
      key?.fill(0)
    if (gone || !key)
      return lock(m.enter_locked())
    try {
      view = await fetchAdmin(roomId)
    }
    catch (error) {
      key.fill(0)
      return lock(notice(error))
    }
    if (gone) {
      key.fill(0)
      return
    }
    masterKey = key
    roomName = view.roomName
    phase = 'ready'
  }

  async function run(action: (key: Uint8Array<ArrayBuffer>) => Promise<void>): Promise<boolean> {
    if (!masterKey)
      return false
    message = undefined
    saved = undefined
    phase = 'working'
    actions++
    try {
      await action(masterKey)
      phase = 'ready'
      return true
    }
    catch (error) {
      if (error instanceof ApiError && (error.code === 'auth_required' || error.code === 'not_entered')) {
        lock(m.admin_confirm_again())
        return false
      }
      message = notice(error)
      phase = 'ready'
      return false
    }
  }

  async function follow() {
    const started = actions
    try {
      const latest = await fetchAdmin(roomId)
      if (phase === 'ready' && actions === started)
        view = latest
    }
    catch {}
  }

  $effect(() => {
    if (changes > 0 && untrack(() => phase) === 'ready')
      void follow()
  })

  async function update(change: () => Promise<AdminView>): Promise<boolean> {
    return await run(async () => {
      view = await change()
    })
  }

  async function changeRoomName(event: SubmitEvent) {
    event.preventDefault()
    const name = normalizeRoomName(roomName)
    if (!name) {
      saved = undefined
      message = m.room_name_invalid({ max: ROOM_NAME_MAX_LENGTH })
      return
    }
    await run(async () => {
      view = await renameRoom(roomId, name)
      roomName = view.roomName
      saved = 'name'
    })
  }

  async function changePassphrase(event: SubmitEvent) {
    event.preventDefault()
    const passphrase = normalizePassphrase(newPassphrase)
    if (!passphrase) {
      saved = undefined
      message = m.passphrase_rule({ min: PASSPHRASE_MIN_LENGTH })
      return
    }
    await run(async () => {
      view = await savePassphrase(roomId, passphrase)
      newPassphrase = ''
      saved = 'passphrase'
    })
  }

  async function invite(member: { userId: string } | { name: string }, name: string) {
    const passphrase = view?.passphrase
    if (!passphrase) {
      message = m.passphrase_unset()
      return
    }
    await run(async (key) => {
      const created = await createInvite({
        roomId,
        masterKey: key,
        passphrase,
        member,
      })
      view = created.view
      selectedId = undefined
      memberName = ''
      copied = false
      link = { name, url: created.link }
    })
  }

  async function inviteNew(event: SubmitEvent) {
    event.preventDefault()
    const name = normalizeMemberName(memberName)
    if (!name) {
      saved = undefined
      message = m.invite_name_invalid({ max: MEMBER_NAME_MAX_LENGTH })
      return
    }
    await invite({ name }, name)
  }

  async function open(userId: string) {
    if (await update(() => fetchAdmin(roomId)))
      selectedId = userId
  }

  async function changeRole(member: Member, admin: boolean) {
    const done = await update(() => setRole(roomId, member.userId, admin))
    if (done && !admin && member.userId === view?.userId)
      onRoleLost()
  }

  async function suspend(member: Member) {
    if (await update(() => suspendMember(roomId, member.userId)))
      selectedId = undefined
  }

  async function copy() {
    if (!link)
      return
    try {
      await navigator.clipboard.writeText(link.url)
      copied = true
    }
    catch {
      copied = false
    }
  }

  onMount(prepareQuietly)

  onDestroy(() => {
    gone = true
    masterKey?.fill(0)
  })
</script>

<div class='screen' data-testid='admin' data-phase={phase}>
  <header>
    <button type='button' class='secondary' data-testid='admin-back' onclick={onBack}>{m.settings_back()}</button>
    <h1>{m.admin_title()}</h1>
  </header>

  {#if !view || phase === 'locked' || phase === 'unlocking'}
    <section>
      <p>{m.admin_locked_body()}</p>
      {#if !available}
        <Notice>{m.error_passkeys_missing()}</Notice>
      {:else if message}
        <Notice>{message}</Notice>
      {/if}
      <button type='button' data-testid='unlock-admin' disabled={phase !== 'locked' || !available} onclick={unlock}>{m.enter_button()}</button>
    </section>
  {:else if link}
    <section data-testid='invite-created'>
      <h2>{m.invite_link_title({ name: link.name })}</h2>
      <p>{m.invite_link_body()}</p>
      <p class='value link' data-testid='invite-link'>{link.url}</p>
      <button type='button' data-testid='copy-invite' onclick={copy}>{m.invite_copy()}</button>
      {#if copied}
        <p class='done' role='status' data-testid='invite-copied'>{m.invite_copied()}</p>
      {/if}
      <p>{m.invite_link_once()}</p>
      <button type='button' class='secondary' data-testid='invite-done' onclick={() => link = undefined}>{m.invite_done()}</button>
    </section>
  {:else if selected}
    {#if message}
      <Notice>{message}</Notice>
    {/if}
    {#key selected.userId}
      <AdminMember
        member={selected}
        self={selected.userId === view.userId}
        busy={phase !== 'ready'}
        canInvite={view.passphrase !== undefined}
        onBack={() => {
          message = undefined
          selectedId = undefined
        }}
        onRename={name => update(() => renameMember(roomId, selected.userId, name))}
        onInvite={() => invite({ userId: selected.userId }, nameOf(selected))}
        onRevokeInvite={() => update(() => revokeInvite(roomId, selected.userId))}
        onRole={admin => changeRole(selected, admin)}
        onSuspend={() => suspend(selected)}
        onClear={() => update(() => clearProfile(roomId, selected.userId))}
        onRevokePass={passId => update(() => revokeMemberPass(roomId, selected.userId, passId))}
      />
    {/key}
  {:else}
    {#if message}
      <Notice>{message}</Notice>
    {/if}
    {#if view.deletion}
      <p class='value' data-testid='deletion'>{deletionText(view.deletion.reason, view.deletion.at)}</p>
    {/if}
    {#if filled >= STORAGE_WARNING}
      <p class='value' data-testid='storage-warning'>{m.storage_warning()}</p>
    {/if}

    <section>
      <h2>{m.passphrase_title()}</h2>
      <p>{m.passphrase_body()}</p>
      {#if view.passphrase}
        <p class='label'>{m.passphrase_current()}</p>
        <p class='value' data-testid='passphrase-current'>{view.passphrase}</p>
      {:else}
        <p class='value' data-testid='passphrase-unset'>{m.passphrase_unset()}</p>
      {/if}
      <form onsubmit={changePassphrase}>
        <label>
          <span>{view.passphrase
            ? m.passphrase_new_label()
            : m.passphrase_label()}</span>
          <input
            type='text'
            bind:value={newPassphrase}
            data-testid='passphrase-input'
            autocomplete='off'
            autocapitalize='off'
            autocorrect='off'
            spellcheck='false'
            writingsuggestions='false'
            required
          />
        </label>
        <p class='note'>
          {m.passphrase_rule({ min: PASSPHRASE_MIN_LENGTH })}
          {#if view.passphrase}
            {m.passphrase_change_note()}
          {/if}
        </p>
        <button type='submit' data-testid='save-passphrase' disabled={phase !== 'ready'}>{m.passphrase_save()}</button>
      </form>
      {#if saved === 'passphrase'}
        <p class='done' role='status' data-testid='passphrase-saved'>{m.passphrase_saved()}</p>
      {/if}
    </section>

    <section>
      <h2>{m.invite_title()}</h2>
      {#if full}
        <p data-testid='member-limit'>{m.invite_limit({ limit: view.memberLimit })}</p>
      {:else}
        <form onsubmit={inviteNew}>
          <label>
            <span>{m.invite_name_label()}</span>
            <input spellcheck='false' writingsuggestions='false' type='text' bind:value={memberName} data-testid='member-name' autocomplete='off' required />
          </label>
          <p class='note'>{m.invite_name_note({ max: MEMBER_NAME_MAX_LENGTH })}</p>
          <button type='submit' data-testid='create-invite' disabled={phase !== 'ready' || !view.passphrase}>{m.invite_button()}</button>
        </form>
      {/if}
    </section>

    <section>
      <h2>{m.members_title()}</h2>
      <p data-testid='member-count'>{m.members_count({ count: view.members.length, limit: view.memberLimit })}</p>
      {#if loneAdmin}
        <p class='value' data-testid='lone-admin'>{m.admin_lone_warning()}</p>
      {/if}
      <ul data-testid='members'>
        {#each view.members as member (member.userId)}
          <li data-testid='member' data-status={member.status}>
            <button type='button' class='row' data-testid='open-member' disabled={phase !== 'ready'} onclick={() => open(member.userId)}>
              <span class='who'>
                <span class='name'>{nameOf(member)}</span>
                <span class='tags'>
                  {#if member.displayName && member.displayName !== member.name}
                    <span data-testid='shown-as'>{m.member_shown_as({ name: member.displayName })}</span>
                  {/if}
                  {#if member.userId === view.userId}
                    <span>{m.member_you()}</span>
                  {/if}
                  {#if member.admin}
                    <span>{m.member_admin()}</span>
                  {/if}
                  {#if statusOf(member)}
                    <span>{statusOf(member)}</span>
                  {/if}
                </span>
              </span>
              <span class='more' aria-hidden='true'>›</span>
            </button>
          </li>
        {/each}
      </ul>
    </section>

    <section>
      <h2>{m.joining_title()}</h2>
      {#if view.joiningPaused}
        <p class='value' data-testid='joining-state'>{m.joining_paused_body()}</p>
        <button type='button' data-testid='resume-joining' disabled={phase !== 'ready'} onclick={() => update(() => setJoining(roomId, false))}>{m.joining_resume()}</button>
      {:else}
        <p data-testid='joining-state'>{m.joining_open_body()}</p>
        <button type='button' class='secondary' data-testid='pause-joining' disabled={phase !== 'ready'} onclick={() => update(() => setJoining(roomId, true))}>{m.joining_pause()}</button>
      {/if}
    </section>

    <section data-testid='storage'>
      <h2>{m.storage_title()}</h2>
      <p data-testid='storage-use'>{m.storage_use({
        used: formatSize(view.storage.used),
        capacity: formatSize(view.storage.capacity),
      })}</p>
      <div class={[
        'meter',
        { low: filled >= STORAGE_WARNING },
      ]} aria-hidden='true'>
        <span style:width='{Math.min(filled, 1) * 100}%'></span>
      </div>
      {#if view.storage.expands}
        <p class='note' data-testid='storage-expands'>{m.storage_expands({
          days: EXPANSION_DAYS,
          writers: EXPANSION_WRITERS,
          capacity: formatSize(EXPANDED_CAPACITY),
        })}</p>
      {/if}
      <button type='button' class='secondary' data-testid='admin-images' onclick={onImages}>{m.storage_images()}</button>
    </section>

    <section>
      <h2>{m.room_name_title()}</h2>
      <form onsubmit={changeRoomName}>
        <label>
          <span>{m.base_create_name()}</span>
          <input spellcheck='false' writingsuggestions='false' type='text' bind:value={roomName} data-testid='room-name-input' autocomplete='off' required />
        </label>
        <p class='note'>{m.room_name_note()}</p>
        <button type='submit' class='secondary' data-testid='save-room-name' disabled={phase !== 'ready'}>{m.room_name_save()}</button>
      </form>
      {#if saved === 'name'}
        <p class='done' role='status' data-testid='room-name-saved'>{m.room_name_saved()}</p>
      {/if}
    </section>

    <DeleteRoom {roomId} {onDeleted} />
  {/if}
</div>

<style>
  .screen,
  section,
  form {
    display: grid;
    gap: 1rem;
  }

  .screen {
    gap: 2rem;
  }

  header {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
  }

  h2 {
    margin: 0;
    font-size: 1.125rem;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  label {
    display: grid;
    gap: 0.375rem;
    font-weight: 600;
  }

  .label {
    margin-bottom: -0.75rem;
    font-size: 0.875rem;
  }

  .note {
    font-size: 0.875rem;
  }

  .value {
    padding: 0.75rem 1rem;
    border-radius: var(--radius);
    background: var(--color-surface);
    color: var(--color-text);
    overflow-wrap: anywhere;
  }

  .link {
    font-size: 0.875rem;
    user-select: all;
  }

  .done {
    color: var(--color-text);
    font-weight: 600;
  }

  .meter {
    height: 0.5rem;
    overflow: hidden;
    border-radius: 0.25rem;
    background: var(--color-surface);
  }

  .meter span {
    display: block;
    height: 100%;
    background: var(--color-accent);
  }

  .meter.low span {
    background: var(--color-danger);
  }

  ul {
    display: grid;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    border-top: 1px solid var(--color-border);
  }

  .row {
    display: flex;
    gap: 1rem;
    align-items: center;
    justify-content: space-between;
    padding: 0.75rem 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--color-text);
    font-weight: 400;
    text-align: start;
  }

  .more {
    color: var(--color-text-muted);
    font-size: 1.25rem;
  }

  .who {
    display: grid;
    gap: 0.125rem;
    min-width: 0;
  }

  .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0 0.75rem;
    color: var(--color-text-muted);
    font-size: 0.875rem;
  }
</style>
