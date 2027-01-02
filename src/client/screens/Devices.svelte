<script lang='ts'>
  import type { PassSummary } from '../../shared/api.ts'
  import { deviceLabel, formatDate } from '../lib/devices.ts'
  import { m } from '../paraglide/messages.js'

  const { passes, busy, onRevoke }: {
    passes: PassSummary[]
    busy: boolean
    onRevoke: (pass: PassSummary) => void
  } = $props()
</script>

{#if passes.length === 0}
  <p data-testid='no-devices'>{m.devices_none()}</p>
{:else}
  <ul data-testid='devices'>
    {#each passes as pass (pass.id)}
      <li data-testid='device' data-current={pass.current}>
        <div class='what'>
          <span class='name'>{deviceLabel(pass.device)}</span>
          <span class='detail'>
            {#if pass.current}
              <span>{m.device_current()}</span>
            {/if}
            <span>{m.device_last_used({
              date: formatDate(pass.lastUsedAt),
            })}</span>
          </span>
        </div>
        <button
          type='button'
          class='secondary'
          data-testid={pass.current
            ? 'sign-out-here'
            : 'sign-out-device'}
          disabled={busy}
          onclick={() => onRevoke(pass)}
        >{m.device_sign_out()}</button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  ul {
    display: grid;
    width: 100%;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    align-items: center;
    justify-content: space-between;
    padding: 0.75rem 0;
    border-top: 1px solid var(--color-border);
  }

  .what {
    display: grid;
    gap: 0.125rem;
    min-width: 0;
  }

  .name {
    font-weight: 600;
  }

  .detail {
    display: flex;
    flex-wrap: wrap;
    gap: 0 0.75rem;
    color: var(--color-text-muted);
    font-size: 0.875rem;
  }
</style>
