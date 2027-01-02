<script lang='ts'>
  import type { NotificationState } from '../lib/notifications.ts'
  import { declineOffer, offerDeclined, turnOnNotifications } from '../lib/notifications.ts'
  import { m } from '../paraglide/messages.js'

  const { current, onChange, onSteps }: {
    current: NotificationState
    onChange: (value: NotificationState) => void
    onSteps: () => void
  } = $props()

  let declined = $state(false)
  let busy = $state(false)
  let failed = $state(false)
  const offered = $derived((current === 'off' || current === 'needs_home_screen') && !declined && !offerDeclined())

  function decline() {
    declineOffer()
    declined = true
  }

  async function turnOn() {
    failed = false
    busy = true
    try {
      onChange(await turnOnNotifications())
    }
    catch {
      failed = true
    }
    busy = false
  }
</script>

{#if offered}
  <aside data-testid='notification-offer'>
    {#if current === 'needs_home_screen'}
      <p>{m.offer_home_screen()}</p>
    {:else if failed}
      <p role='alert'>{m.notifications_failed()}</p>
    {:else}
      <p>{m.offer_notifications()}</p>
    {/if}
    <div class='choices'>
      {#if current === 'needs_home_screen'}
        <button type='button' class='secondary' data-testid='offer-steps' onclick={onSteps}>{m.offer_show_steps()}</button>
      {:else}
        <button type='button' class='secondary' data-testid='offer-turn-on' disabled={busy} onclick={turnOn}>{m.offer_turn_on()}</button>
      {/if}
      <button type='button' class='secondary' data-testid='offer-decline' disabled={busy} onclick={decline}>{m.offer_decline()}</button>
    </div>
  </aside>
{/if}

<style>
  aside {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.75rem;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 0.75rem;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface);
    font-size: 0.875rem;
  }

  p {
    flex: 1 1 12rem;
    margin: 0;
  }

  .choices {
    display: flex;
    gap: 0.5rem;
  }

  button {
    min-height: 2.25rem;
    padding: 0.125rem 0.75rem;
  }
</style>
