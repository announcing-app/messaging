<script lang='ts'>
  import type { Snippet } from 'svelte'

  const { children }: { children: Snippet } = $props()
</script>

<p role='alert' data-testid='notice'>{@render children()}</p>

<style>
  p {
    margin: 0;
    padding: 0.75rem 1rem;
    border: 1px solid var(--color-danger);
    border-radius: var(--radius);
    color: var(--color-danger);
    font-size: 0.9375rem;
  }
</style>
