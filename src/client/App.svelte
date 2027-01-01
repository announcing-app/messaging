<script lang='ts'>
  import { m } from './paraglide/messages.js'
  import { fetchSite } from './site.ts'

  const site = fetchSite()
</script>

<main>
  {#await site}
    <p class='status' data-testid='loading'>{m.loading()}</p>
  {:then value}
    {#if value.kind === 'base'}
      <section data-testid='base'>
        <h1>{m.app_name()}</h1>
        <p>{m.base_tagline()}</p>
      </section>
    {:else if value.kind === 'room'}
      <section data-testid='room' data-room={value.label}>
        <h1>{m.app_name()}</h1>
        <p>{m.room_placeholder()}</p>
      </section>
    {:else}
      <section data-testid='not-found'>
        <p>{m.not_found()}</p>
      </section>
    {/if}
  {:catch}
    <p class='status' role='alert' data-testid='load-failed'>{m.load_failed()}</p>
  {/await}
</main>

<style>
  main {
    display: grid;
    place-content: center;
    min-height: 100dvh;
    padding: 1.5rem;
    text-align: center;
  }

  h1 {
    margin: 0 0 0.5rem;
    font-size: 1.5rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }
</style>
