<script lang='ts'>
  import type { LegalLinks, RoomSession } from '../../shared/api.ts'
  import type { InviteLink, OpenedInvite } from '../lib/invites.ts'
  import type { CreatedPasskey } from '../lib/passkey.ts'
  import { onDestroy, onMount } from 'svelte'
  import { PASSPHRASE_MIN_LENGTH } from '../../shared/api.ts'
  import { normalizePassphrase } from '../crypto/invite.ts'
  import { ApiError, errorCode, wasRefused } from '../lib/api.ts'
  import { discardPasskey, readKeyMaterial } from '../lib/entry.ts'
  import { finishInvite, openInvite, peekInvite, refreshInvite } from '../lib/invites.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { createPasskey, passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import Legal from './Legal.svelte'
  import Notice from './Notice.svelte'
  import UsedLink from './UsedLink.svelte'

  const { roomId, secret, legal, onDone, onUnsure, onUsed }: {
    roomId: string
    secret: string
    legal: LegalLinks
    onDone: (session: RoomSession) => void
    onUnsure: () => void
    onUsed: () => void
  } = $props()

  type Phase = 'loading' | 'passphrase' | 'checking' | 'passkey' | 'working' | 'confirm' | 'unavailable' | 'paused' | 'unreachable'

  const ASKED_LIFETIME = 60_000

  const available = passkeysAvailable()
  let phase = $state<Phase>('loading')
  let message = $state<string>()
  let roomName = $state<string>()
  let passphrase = $state('')
  let link: InviteLink | undefined
  let opened: OpenedInvite | undefined
  let created: CreatedPasskey | undefined
  let gone = false
  let askedAt = 0

  function forget() {
    opened?.masterKey.fill(0)
    opened = undefined
    created = undefined
  }

  function refused(error: unknown, retry: Phase) {
    if (error instanceof ApiError && error.code === 'invite_unavailable') {
      forget()
      phase = 'unavailable'
      return
    }
    if (error instanceof ApiError && error.code === 'joining_paused') {
      forget()
      phase = 'paused'
      return
    }
    if (error instanceof ApiError && error.code === 'wrong_passphrase') {
      forget()
      message = m.join_wrong_passphrase({ remaining: error.remaining ?? 0 })
      phase = 'passphrase'
      return
    }
    message = error instanceof ApiError
      ? m.error_generic()
      : passkeyNotice(error, m.error_passkey_cancelled())
    phase = retry
  }

  async function check(event: SubmitEvent) {
    event.preventDefault()
    if (!link)
      return
    const normalized = normalizePassphrase(passphrase)
    if (!normalized) {
      message = m.passphrase_rule({ min: PASSPHRASE_MIN_LENGTH })
      return
    }
    message = undefined
    phase = 'checking'
    try {
      opened = await openInvite(roomId, link, normalized)
      if (gone) {
        forget()
        return
      }
      passphrase = ''
      phase = 'passkey'
    }
    catch (error) {
      if (error instanceof ApiError)
        return refused(error, 'passphrase')
      message = m.error_generic()
      phase = 'passphrase'
    }
  }

  function storeUnsupported(passkey: CreatedPasskey) {
    discardPasskey(passkey)
    created = undefined
    message = m.setup_store_unsupported()
    phase = 'passkey'
  }

  async function finish(current: OpenedInvite, passkey: CreatedPasskey, keyMaterial: ArrayBuffer) {
    try {
      onDone(await finishInvite({
        roomId,
        opened: current,
        created: passkey,
        keyMaterial,
      }))
    }
    catch (error) {
      if (!wasRefused(error)) {
        forget()
        onUnsure()
        return
      }
      discardPasskey(passkey)
      created = undefined
      refused(error, 'passkey')
    }
  }

  async function confirm() {
    if (!opened || !created)
      return
    const current = opened
    const passkey = created
    message = undefined
    phase = 'working'
    let keyMaterial: ArrayBuffer | undefined
    try {
      keyMaterial = await readKeyMaterial(passkey)
    }
    catch (error) {
      message = passkeyNotice(error, m.error_passkey_cancelled())
      phase = 'confirm'
      return
    }
    if (!keyMaterial)
      return storeUnsupported(passkey)
    await finish(current, passkey, keyMaterial)
  }

  async function register() {
    if (!opened)
      return
    const current = opened
    message = undefined
    phase = 'working'
    let passkey: CreatedPasskey
    try {
      if (Date.now() - askedAt > ASKED_LIFETIME) {
        await refreshInvite(current)
        askedAt = Date.now()
      }
      passkey = await createPasskey(current.creation.options, { roomId, userId: current.userId })
      askedAt = 0
    }
    catch (error) {
      return refused(error, 'passkey')
    }
    created = passkey
    if (!passkey.prfEnabled)
      return storeUnsupported(passkey)
    if (passkey.prf)
      return await finish(current, passkey, passkey.prf)
    await confirm()
  }

  async function peek() {
    phase = 'loading'
    try {
      const peeked = await peekInvite(secret)
      link = peeked.link
      roomName = peeked.roomName
      phase = 'passphrase'
    }
    catch (error) {
      const code = errorCode(error)
      phase = code === 'joining_paused'
        ? 'paused'
        : code === 'invite_unavailable'
        ? 'unavailable'
        : 'unreachable'
    }
  }

  onMount(peek)

  onDestroy(() => {
    gone = true
    forget()
  })
</script>

<div class='screen' data-testid='join' data-phase={phase}>
  {#if phase === 'loading'}
    <p>{m.loading()}</p>
  {:else if phase === 'unavailable'}
    <UsedLink reason={m.join_unavailable()} onEnter={onUsed} />
  {:else if phase === 'paused' || phase === 'unreachable'}
    <Notice heading>{phase === 'paused'
      ? m.join_paused()
      : m.load_failed()}</Notice>
    <button type='button' class='secondary' data-testid='join-again' onclick={peek}>{m.load_again()}</button>
  {:else}
    <header>
      <p class='lead'>{m.join_invited()}</p>
      <h1 data-testid='room-name'>{roomName}</h1>
    </header>
    {#if phase === 'passphrase' || phase === 'checking'}
      <form onsubmit={check}>
        <p>{m.join_passphrase_body()}</p>
        <label>
          <span>{m.passphrase_label()}</span>
          <input
            type='text'
            bind:value={passphrase}
            data-testid='passphrase'
            autocomplete='off'
            autocapitalize='off'
            autocorrect='off'
            spellcheck='false'
            writingsuggestions='false'
            required
          />
        </label>
        {#if message}
          <Notice>{message}</Notice>
        {/if}
        <button type='submit' data-testid='check-passphrase' disabled={phase !== 'passphrase'}>{m.join_passphrase_button()}</button>
      </form>
    {:else}
      <h2>{m.setup_title()}</h2>
      {#if phase === 'confirm'}
        <p>{m.setup_confirm_body()}</p>
      {:else}
        <p>{m.setup_body()}</p>
        <p>{m.join_passkey_note()}</p>
      {/if}
      {#if !available}
        <Notice>{m.error_passkeys_missing()}</Notice>
      {:else if message}
        <Notice>{message}</Notice>
      {/if}
      {#if phase === 'confirm'}
        <button type='button' data-testid='confirm-passkey' onclick={confirm}>{m.setup_confirm_button()}</button>
      {:else}
        {#if legal.terms}
          <p class='note' data-testid='accept-terms'>{m.legal_accept_join()}</p>
        {/if}
        <button type='button' data-testid='create-passkey' disabled={phase !== 'passkey' || !available} onclick={register}>{m.setup_button()}</button>
      {/if}
    {/if}
    <Legal links={legal} />
  {/if}
</div>

<style>
  .screen,
  form {
    display: grid;
    gap: 1rem;
  }

  header {
    display: grid;
    gap: 0.25rem;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
    overflow-wrap: anywhere;
  }

  h2 {
    margin: 0;
    font-size: 1.125rem;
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

  .note {
    font-size: 0.875rem;
  }
</style>
