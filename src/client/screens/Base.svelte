<script lang='ts'>
  import type { CreateRoomRequest, CreateRoomResponse } from '../../shared/api.ts'
  import type { RoomLocation } from '../../shared/location.ts'
  import { untrack } from 'svelte'
  import { normalizeRoomName, ROOM_NAME_MAX_LENGTH } from '../../shared/api.ts'
  import { LOCATIONS } from '../../shared/location.ts'
  import { post } from '../lib/api.ts'
  import { findRoom } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import { roomUrl } from '../site.ts'
  import Notice from './Notice.svelte'

  const props: { location: RoomLocation } = $props()

  const LOCATION_NAMES: Record<RoomLocation, () => string> = {
    apac: m.location_apac,
    oc: m.location_oc,
    wnam: m.location_wnam,
    enam: m.location_enam,
    sam: m.location_sam,
    weur: m.location_weur,
    eeur: m.location_eeur,
    me: m.location_me,
    afr: m.location_afr,
  }

  const available = passkeysAvailable()
  let name = $state('')
  let region = $state(untrack(() => props.location))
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
      openMessage = passkeyNotice(error, m.base_open_failed())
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
      const body: CreateRoomRequest = { name: validName, location: region }
      const room = await post<CreateRoomResponse>('/api/rooms', body)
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
      <label for='room-location'>{m.base_create_location()}</label>
      <select id='room-location' data-testid='room-location' bind:value={region}>
        {#each LOCATIONS as option (option)}
          <option value={option}>{LOCATION_NAMES[option]()}</option>
        {/each}
      </select>
      <p class='note'>{m.base_create_location_note()}</p>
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
