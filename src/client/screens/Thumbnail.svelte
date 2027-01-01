<script lang='ts'>
  import type { Picture } from '../lib/images.ts'
  import type { Thumbnails } from '../lib/thumbnails.ts'

  const { thumbnails, picture }: {
    thumbnails: Thumbnails
    picture: Picture
  } = $props()

  let frame = $state<HTMLElement>()
  const id = $derived(picture.id)
  const src = $derived(thumbnails.url(id))

  $effect(() => {
    const element = frame
    const current = id
    if (!element)
      return
    let shown = false
    const observer = new IntersectionObserver((entries) => {
      const near = entries.at(-1)!.isIntersecting
      if (near === shown)
        return
      shown = near
      if (near)
        thumbnails.show(picture)
      else
        thumbnails.hide(current)
    }, {
      root: element.closest('[data-scroller]'),
      rootMargin: '400px',
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      if (shown)
        thumbnails.hide(current)
    }
  })
</script>

<span bind:this={frame}>
  {#if src}
    <img {src} alt='' draggable='false' data-testid='thumbnail' />
  {/if}
</span>

<style>
  span {
    display: block;
    width: 100%;
    height: 100%;
  }

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
