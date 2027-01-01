<script lang='ts'>
  import { colorOf, initialOf } from '../lib/avatar.ts'

  const { userId, name, src, large = false }: {
    userId: string
    name: string | undefined
    src: string | undefined
    large?: boolean
  } = $props()
</script>

{#if src}
  <img class={[
    'avatar',
    { large },
  ]} {src} alt='' data-testid='avatar' />
{:else}
  <span class={[
    'avatar',
    { large },
  ]} style:background={colorOf(userId)} aria-hidden='true' data-testid='avatar'>{initialOf(name)}</span>
{/if}

<style>
  .avatar {
    display: grid;
    flex: none;
    place-items: center;
    width: 2rem;
    height: 2rem;
    border-radius: 50%;
    color: #ffffff;
    font-size: 0.9375rem;
    font-weight: 600;
    line-height: 1;
    object-fit: cover;
    user-select: none;
  }

  .avatar.large {
    width: 4.5rem;
    height: 4.5rem;
    font-size: 2rem;
  }
</style>
