<script lang='ts'>
  import type { Picture } from '../lib/images.ts'
  import type { Thumbnails } from '../lib/thumbnails.ts'
  import { onMount, untrack } from 'svelte'
  import { openPicture } from '../lib/images.ts'
  import { m } from '../paraglide/messages.js'

  const { roomId, picture, label, thumbnails, onClose }: {
    roomId: string
    picture: Picture
    label: string
    thumbnails: Thumbnails
    onClose: () => void
  } = $props()

  let dialog = $state<HTMLDialogElement>()
  let full = $state<string>()
  let failed = $state(false)
  const src = $derived(full ?? thumbnails.url(picture.id))

  onMount(() => {
    let closed = false
    dialog?.showModal()
    openPicture(roomId, 'image', untrack(() => picture)).then((image) => {
      if (!closed)
        full = URL.createObjectURL(image)
    }).catch(() => failed = true)
    return () => {
      closed = true
      if (full)
        URL.revokeObjectURL(full)
    }
  })
</script>

<dialog aria-label={label} data-testid='viewer' data-full={full !== undefined} bind:this={dialog} onclose={onClose}>
  {#if src}
    <img {src} alt={label} data-testid='viewer-image' />
  {/if}
  {#if failed}
    <p role='alert' data-testid='viewer-failed'>{m.image_failed()}</p>
  {:else if !full}
    <p role='status'>{m.loading()}</p>
  {/if}
  <button type='button' data-testid='viewer-close' onclick={() => dialog?.close()}>{m.image_close()}</button>
</dialog>

<style>
  dialog {
    width: 100vw;
    max-width: none;
    height: 100dvh;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: #000000;
    color: #ffffff;
  }

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  p {
    position: absolute;
    right: 0;
    bottom: max(1.5rem, env(safe-area-inset-bottom));
    left: 0;
    margin: 0;
    text-align: center;
    text-shadow: 0 0 4px #000000;
  }

  button {
    position: absolute;
    top: max(0.75rem, env(safe-area-inset-top));
    right: 0.75rem;
    width: auto;
    min-height: 2.75rem;
    padding: 0.25rem 1rem;
    border-color: rgb(255 255 255 / 40%);
    background: rgb(0 0 0 / 60%);
    color: #ffffff;
  }
</style>
