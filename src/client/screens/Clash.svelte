<script lang='ts'>
  import { signOutHere } from '../lib/entry.ts'
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'

  const { name, onStay, onSignedOut }: {
    name: string
    onStay: () => void
    onSignedOut: () => void
  } = $props()

  let busy = $state(false)
  let failed = $state(false)

  async function change() {
    busy = true
    failed = false
    try {
      await signOutHere()
      onSignedOut()
    }
    catch {
      failed = true
    }
    busy = false
  }
</script>

<div class='screen' data-testid='clash'>
  <h1>{m.clash_title()}</h1>
  <p>{m.clash_body({ name })}</p>
  {#if failed}
    <Notice>{m.error_generic()}</Notice>
  {/if}
  <button type='button' data-testid='clash-stay' disabled={busy} onclick={onStay}>{m.clash_stay({ name })}</button>
  <button type='button' class='secondary' data-testid='clash-change' disabled={busy} onclick={change}>{m.clash_change({ name })}</button>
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
    overflow-wrap: anywhere;
  }
</style>
