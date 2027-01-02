<script lang='ts'>
  import type { AuthOptionsResponse } from '../../shared/api.ts'
  import type { Prepared } from '../lib/entry.ts'
  import { ApiError } from '../lib/api.ts'
  import { confirmPasskey, discardAllPasskeys, isFresh, leaveRoom, prepareEntry } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'

  const { roomId, userId, onLeft }: {
    roomId: string
    userId: string
    onLeft: () => void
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

  async function leave() {
    const member = userId
    message = undefined
    busy = true
    try {
      const verified = await confirmPasskey(roomId, await prepare())
      entry = undefined
      if (!verified) {
        message = m.enter_other_room()
        busy = false
        return
      }
      await leaveRoom()
      discardAllPasskeys(roomId, member)
      onLeft()
    }
    catch (error) {
      if (error instanceof ApiError) {
        entry = undefined
        message = error.code === 'last_admin'
          ? m.last_admin()
          : error.code === 'unknown_credential'
          ? m.enter_unknown_passkey()
          : m.error_generic()
      }
      else {
        message = passkeyNotice(error, m.error_passkey_cancelled())
      }
      busy = false
    }
  }
</script>

<section data-testid='leave'>
  <h2>{m.leave_title()}</h2>
  <p>{m.leave_body()}</p>
  {#if message}
    <Notice>{message}</Notice>
  {/if}
  {#if confirming}
    <button type='button' data-testid='leave-yes' disabled={busy} onclick={leave}>{m.leave_confirm()}</button>
    <button type='button' class='secondary' data-testid='leave-no' disabled={busy} onclick={() => confirming = false}>{m.cancel()}</button>
  {:else}
    <button type='button' class='secondary' data-testid='leave-room' onclick={ask}>{m.leave_button()}</button>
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
</style>
