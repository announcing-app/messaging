<script lang='ts'>
  import { m } from './paraglide/messages.js'
  import Base from './screens/Base.svelte'
  import Room from './screens/Room.svelte'
  import { fetchSite } from './site.ts'

  const site = fetchSite()
</script>

<main>
  {#await site}
    <p class='status' data-testid='loading'>{m.loading()}</p>
  {:then value}
    {#if value.kind === 'base'}
      <Base location={value.location} />
    {:else if value.kind === 'room'}
      <Room roomId={value.roomId} session={value.session} />
    {:else}
      <p class='status' data-testid='not-found'>{m.not_found()}</p>
    {/if}
  {:catch}
    <p class='status' role='alert' data-testid='load-failed'>{m.load_failed()}</p>
  {/await}
</main>

<style>
  main {
    display: grid;
    align-content: center;
    min-height: 100dvh;
    padding: 1.5rem;
    padding-top: max(1.5rem, env(safe-area-inset-top));
    padding-bottom: max(1.5rem, env(safe-area-inset-bottom));
  }

  .status {
    margin: 0;
    color: var(--color-text-muted);
    text-align: center;
  }
</style>
