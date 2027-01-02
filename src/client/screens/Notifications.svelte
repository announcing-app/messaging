<script lang='ts'>
  import type { NotificationState } from '../lib/notifications.ts'
  import { turnOffNotifications, turnOnNotifications } from '../lib/notifications.ts'
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'

  const { current, onChange }: {
    current: NotificationState
    onChange: (value: NotificationState) => void
  } = $props()

  let busy = $state(false)
  let message = $state<string>()

  async function change(action: () => Promise<NotificationState>, problem: string) {
    message = undefined
    busy = true
    try {
      onChange(await action())
    }
    catch {
      message = problem
    }
    busy = false
  }
</script>

<section data-testid='notifications' data-state={current}>
  <h2>{m.notifications_title()}</h2>
  {#if current === 'unsupported'}
    <p>{m.notifications_unsupported()}</p>
  {:else if current === 'needs_home_screen'}
    <p>{m.notifications_home_screen()}</p>
  {:else if current === 'blocked'}
    <p>{m.notifications_blocked()}</p>
  {:else}
    <p>{m.notifications_body()}</p>
    {#if current === 'on'}
      <p class='status' role='status' data-testid='notifications-on'>{m.notifications_on()}</p>
    {/if}
    {#if message}
      <Notice>{message}</Notice>
    {/if}
    {#if current === 'on'}
      <button type='button' class='secondary' data-testid='turn-off-notifications' disabled={busy} onclick={() => change(turnOffNotifications, m.error_generic())}>{m.notifications_turn_off()}</button>
    {:else}
      <button type='button' data-testid='turn-on-notifications' disabled={busy} onclick={() => change(turnOnNotifications, m.notifications_failed())}>{m.notifications_turn_on()}</button>
    {/if}
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: 1rem;
  }

  h2 {
    margin: 0;
    font-size: 1.125rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .status {
    color: var(--color-text);
    font-weight: 600;
  }

  .secondary {
    justify-self: start;
  }
</style>
