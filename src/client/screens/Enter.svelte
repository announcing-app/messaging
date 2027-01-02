<script lang='ts'>
  import type { AuthOptionsResponse, RoomSession } from '../../shared/api.ts'
  import type { Prepared } from '../lib/entry.ts'
  import { onMount } from 'svelte'
  import { ApiError } from '../lib/api.ts'
  import { enterRoom, isFresh, prepareEntry } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import { roomUrl } from '../site.ts'
  import Notice from './Notice.svelte'

  const { roomId, session, unsure, onSession, onDone, onAgain }: {
    roomId: string
    session: RoomSession | null
    unsure: boolean
    onSession: (session: RoomSession) => void
    onDone: (session: RoomSession) => void
    onAgain: () => void
  } = $props()

  const available = passkeysAvailable()
  let busy = $state(false)
  let message = $state<string>()
  let otherRoom = $state<string>()
  let entry: Prepared<AuthOptionsResponse> | undefined

  async function prepare(): Promise<AuthOptionsResponse> {
    if (!isFresh(entry))
      entry = await prepareEntry()
    return entry.value
  }

  function prepareQuietly() {
    prepare().catch(() => {})
  }

  async function enter() {
    message = undefined
    otherRoom = undefined
    busy = true
    try {
      const current = await prepare()
      const result = await enterRoom(roomId, current)
      if (result.kind === 'other_room') {
        message = m.enter_other_room()
        otherRoom = roomUrl(result.roomId, current.options.rpId)
      }
      else {
        entry = undefined
        if (result.kind === 'entered')
          return onDone(result.session)
        onSession(result.session)
        message = m.enter_locked()
      }
    }
    catch (error) {
      if (error instanceof ApiError) {
        entry = undefined
        message = error.code === 'unknown_credential'
          ? m.enter_unknown_passkey()
          : m.error_generic()
      }
      else {
        message = passkeyNotice(error, m.enter_no_passkey())
      }
    }
    busy = false
    prepareQuietly()
  }

  onMount(prepareQuietly)
</script>

<div class='screen' data-testid='enter'>
  <h1>
    {#if session}
      {m.enter_title_named({ room: session.roomName })}
    {:else}
      {m.enter_title()}
    {/if}
  </h1>
  <p>{unsure
    ? m.enter_unsure()
    : m.enter_body()}</p>
  {#if !available}
    <Notice>{m.error_passkeys_missing()}</Notice>
  {:else if message}
    <Notice>
      {message}
      {#if otherRoom}
        <a href={otherRoom} data-testid='other-room'>{m.enter_other_room_link()}</a>
      {/if}
    </Notice>
  {/if}
  <button type='button' data-testid='enter-room' disabled={busy || !available} onclick={enter}>{m.enter_button()}</button>
  {#if unsure}
    <button type='button' class='secondary' data-testid='link-again' disabled={busy} onclick={onAgain}>{m.enter_link_again()}</button>
  {/if}
</div>

<style>
  .screen {
    display: grid;
    gap: 1rem;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  a {
    display: block;
    margin-top: 0.5rem;
    color: var(--color-accent);
    font-weight: 600;
  }
</style>
