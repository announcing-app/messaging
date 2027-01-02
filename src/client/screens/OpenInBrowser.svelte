<script lang='ts'>
  import type { WayOut } from '../lib/embedded.ts'
  import { outsideUrl } from '../lib/embedded.ts'
  import { m } from '../paraglide/messages.js'

  const { way, onContinue }: {
    way: WayOut
    onContinue: () => void
  } = $props()

  let copied = $state(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(location.href)
      copied = true
    }
    catch {
      copied = false
    }
  }
</script>

<div class='screen' data-testid='open-in-browser' data-way={way}>
  <h1>{m.embedded_title()}</h1>
  <p>{m.embedded_body()}</p>
  {#if way === 'manual'}
    <p>{m.embedded_manual()}</p>
  {:else}
    <a class='button' href={outsideUrl(way, location.href)} data-testid='open-outside'>{m.embedded_open()}</a>
  {/if}
  <button type='button' class={way === 'manual'
    ? undefined
    : 'secondary'} data-testid='copy-address' onclick={copy}>{m.invite_copy()}</button>
  {#if copied}
    <p class='done' role='status' data-testid='address-copied'>{m.invite_copied()}</p>
  {/if}
  <button type='button' class='secondary' data-testid='continue-here' onclick={onContinue}>{m.embedded_continue()}</button>
</div>

<style>
  .screen {
    display: grid;
    gap: 1rem;
    justify-items: start;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .button {
    width: 100%;
    min-height: 3rem;
    padding: 0.75rem 1rem;
    border-radius: var(--radius);
    background: var(--color-accent);
    color: var(--color-on-accent);
    font-weight: 600;
    text-align: center;
    text-decoration: none;
  }

  .done {
    color: var(--color-text);
    font-weight: 600;
  }
</style>
