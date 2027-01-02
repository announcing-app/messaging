<script lang='ts'>
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'

  const { reason, onEnter }: {
    reason: string
    onEnter: () => void
  } = $props()
</script>

<Notice heading>{reason}</Notice>
<p>{m.link_used()}</p>
<button type='button' class='secondary' data-testid='link-used' onclick={onEnter}>{m.enter_title()}</button>

<style>
  p {
    margin: 0;
    color: var(--color-text-muted);
  }
</style>
