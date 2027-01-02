<script lang='ts'>
  import type { Snippet } from 'svelte'

  const { heading = false, children }: {
    heading?: boolean
    children: Snippet
  } = $props()
</script>

<div role='alert' data-testid='notice'>
  {#if heading}
    <h1>{@render children()}</h1>
  {:else}
    {@render children()}
  {/if}
</div>

<style>
  div {
    padding: 0.75rem 1rem;
    border: 1px solid var(--color-danger);
    border-radius: var(--radius);
    color: var(--color-danger);
    font-size: 0.9375rem;
  }

  h1 {
    margin: 0;
    font-size: inherit;
    font-weight: normal;
  }
</style>
