<script lang='ts'>
  import type { LegalLinks } from '../../shared/api.ts'
  import { m } from '../paraglide/messages.js'

  const { links }: { links: LegalLinks } = $props()

  const shown = $derived([
    {
      href: links.terms,
      text: m.legal_terms(),
    },
    {
      href: links.privacy,
      text: m.legal_privacy(),
    },
  ].filter(link => link.href?.startsWith('https://')))
</script>

{#if shown.length > 0}
  <footer data-testid='legal'>
    {#each shown as { href, text } (text)}
      <a {href} target='_blank' rel='noopener noreferrer'>{text}</a>
    {/each}
  </footer>
{/if}

<style>
  footer {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1.25rem;
    justify-content: center;
    font-size: 0.875rem;
  }

  a {
    padding: 0.5rem 0;
    color: var(--color-text-muted);
  }
</style>
