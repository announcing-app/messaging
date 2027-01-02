<script lang='ts'>
  import type { AuthOptionsResponse } from '../../shared/api.ts'
  import type { Prepared } from '../lib/entry.ts'
  import { ApiError, errorCode } from '../lib/api.ts'
  import { confirmPasskey, deleteRoom, isFresh, prepareEntry } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'

  const { roomId, onDeleted }: {
    roomId: string
    onDeleted: () => void
  } = $props()

  let confirming = $state(false)
  let busy = $state(false)
  let message = $state<string>()
  let entry: Prepared<AuthOptionsResponse> | undefined

  async function prepare(): Promise<AuthOptionsResponse> {
    if (!isFresh(entry))
      entry = await prepareEntry()
    return entry.value
  }

  function ask() {
    message = undefined
    confirming = true
    prepare().catch(() => {})
  }

  async function remove() {
    message = undefined
    busy = true
    try {
      const verified = await confirmPasskey(roomId, await prepare())
      entry = undefined
      if (verified) {
        await deleteRoom()
        onDeleted()
        return
      }
      message = m.enter_other_room()
    }
    catch (error) {
      if (error instanceof ApiError)
        entry = undefined
      message = error instanceof ApiError
        ? errorCode(error) === 'unknown_credential'
          ? m.enter_unknown_passkey()
          : m.error_generic()
        : passkeyNotice(error, m.error_passkey_cancelled())
    }
    busy = false
  }
</script>

<section data-testid='delete-room'>
  <h2>{m.delete_room_title()}</h2>
  <p>{m.delete_room_body()}</p>
  {#if message}
    <Notice>{message}</Notice>
  {/if}
  {#if confirming}
    <button type='button' class='danger' data-testid='delete-room-yes' disabled={busy} onclick={remove}>{m.delete_room_confirm()}</button>
    <button type='button' class='secondary' data-testid='delete-room-no' disabled={busy} onclick={() => confirming = false}>{m.cancel()}</button>
  {:else}
    <button type='button' class='secondary danger' data-testid='delete-room-ask' onclick={ask}>{m.delete_room_button()}</button>
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: 1rem;
    justify-items: start;
  }

  h2 {
    margin: 0;
    font-size: 1.125rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .danger {
    border-color: var(--color-danger-fill);
    background: var(--color-danger-fill);
  }

  .secondary.danger {
    border-color: var(--color-border);
    background: transparent;
    color: var(--color-danger);
  }
</style>
