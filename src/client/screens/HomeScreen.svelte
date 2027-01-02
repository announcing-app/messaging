<script lang='ts'>
  import { onMount } from 'svelte'
  import { canInstall, install } from '../lib/install.svelte.ts'
  import { inBrowserOfIos } from '../lib/notifications.ts'
  import { m } from '../paraglide/messages.js'

  const { reveal }: { reveal: boolean } = $props()

  const steps = inBrowserOfIos()
  let section = $state<HTMLElement>()

  onMount(() => {
    if (reveal)
      section?.scrollIntoView()
  })
</script>

{#if steps || canInstall()}
  <section data-testid='home-screen' bind:this={section}>
    <h2>{m.home_screen_title()}</h2>
    <p>{m.home_screen_body()}</p>
    {#if steps}
      <ol>
        <li>{m.home_screen_step_share()}</li>
        <li>{m.home_screen_step_add()}</li>
        <li>{m.home_screen_step_open()}</li>
        <li>{m.home_screen_step_notifications()}</li>
      </ol>
    {:else}
      <button type='button' class='secondary' data-testid='add-to-home-screen' onclick={install}>{m.home_screen_add()}</button>
    {/if}
  </section>
{/if}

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

  ol {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding-left: 1.5rem;
  }

  button {
    justify-self: start;
  }
</style>
