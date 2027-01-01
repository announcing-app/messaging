<script lang='ts'>
  import type { CreateRoomResponse } from '../../shared/api.ts'
  import { normalizeRoomName, ROOM_NAME_MAX_LENGTH } from '../../shared/api.ts'
  import { post } from '../lib/api.ts'
  import { findRoom } from '../lib/entry.ts'
  import { passkeyFailure, passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import { roomUrl } from '../site.ts'
  import Notice from './Notice.svelte'

  const available = passkeysAvailable()
  let name = $state('')
  let busy = $state(false)
  let openMessage = $state<string>()
  let createMessage = $state<string>()
  const validName = $derived(normalizeRoomName(name))

  async function open() {
    openMessage = undefined
    busy = true
    try {
      const roomId = await findRoom(location.hostname)
      if (roomId) {
        location.assign(roomUrl(roomId, location.hostname))
        return
      }
      openMessage = m.base_open_failed()
    }
    catch (error) {
      openMessage = passkeyFailure(error) === 'cancelled'
        ? m.base_open_failed()
        : m.error_generic()
    }
    busy = false
  }

  async function create(event: SubmitEvent) {
    event.preventDefault()
    if (!validName)
      return
    createMessage = undefined
    busy = true
    try {
      const room = await post<CreateRoomResponse>('/api/rooms', { name: validName })
      location.assign(`${roomUrl(room.roomId, location.hostname)}#setup=${room.setupToken}`)
    }
    catch {
      createMessage = m.base_create_failed()
      busy = false
    }
  }

  function restored(event: PageTransitionEvent) {
    if (event.persisted)
      busy = false
  }
</script>

<svelte:window onpageshow={restored} />

<div class='screen' data-testid='base'>
  <header>
    <h1>{m.app_name()}</h1>
    <p>{m.base_tagline()}</p>
  </header>

  {#if !available}
    <Notice>{m.error_passkeys_missing()}</Notice>
  {/if}

  <section>
    <h2>{m.base_open_title()}</h2>
    <p>{m.base_open_body()}</p>
    {#if openMessage}
      <Notice>{openMessage}</Notice>
    {/if}
    <button type='button' data-testid='open-room' disabled={busy || !available} onclick={open}>{m.base_open_button()}</button>
  </section>

  <section>
    <h2>{m.base_create_title()}</h2>
    <form onsubmit={create}>
      <label for='room-name'>{m.base_create_name()}</label>
      <input
        id='room-name'
        type='text'
        autocomplete='off'
        enterkeyhint='done'
        maxlength={ROOM_NAME_MAX_LENGTH}
        bind:value={name}
      />
      <p class='note'>{m.base_create_note()}</p>
      {#if createMessage}
        <Notice>{createMessage}</Notice>
      {/if}
      <button type='submit' data-testid='create-room' disabled={busy || !available || !validName}>{m.base_create_button()}</button>
    </form>
  </section>
</div>

<style>
  .screen,
  section,
  form {
    display: grid;
    gap: 0.75rem;
  }

  .screen {
    gap: 2.5rem;
  }

  header {
    text-align: center;
  }

  h1 {
    margin: 0 0 0.25rem;
    font-size: 1.5rem;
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
    font-weight: 600;
  }

  .note {
    font-size: 0.875rem;
  }
</style>
