<script lang='ts'>
  import type { SiteResponse } from '../shared/api.ts'
  import { embeddedWayOut } from './lib/embedded.ts'
  import { clearMasterKey } from './lib/keystore.ts'
  import { forgetNotifications } from './lib/notifications.ts'
  import { m } from './paraglide/messages.js'
  import Base from './screens/Base.svelte'
  import OpenInBrowser from './screens/OpenInBrowser.svelte'
  import Room from './screens/Room.svelte'
  import { fetchSite, thisPageAt } from './site.ts'

  const FORGET_LIMIT = 3000

  let wayOut = $state(embeddedWayOut())

  async function forgetRoom() {
    await Promise.race([
      Promise.allSettled([
        clearMasterKey(),
        forgetNotifications(),
      ]),
      new Promise(resolve => setTimeout(resolve, FORGET_LIMIT)),
    ])
  }

  async function arrive(): Promise<SiteResponse> {
    const value = await fetchSite()
    if (value.kind === 'moved') {
      await forgetRoom()
      location.replace(thisPageAt(value.label))
      return await new Promise(() => {})
    }
    if (value.kind === 'none')
      void forgetRoom()
    return value
  }

  const site = arrive()
</script>

<main>
  {#await site}
    <p class='status' data-testid='loading'>{m.loading()}</p>
  {:then value}
    {#if wayOut && (value.kind === 'base' || (value.kind === 'room' && !value.session))}
      <OpenInBrowser way={wayOut} onContinue={() => wayOut = undefined} />
    {:else if value.kind === 'base'}
      <Base location={value.location} terms={value.creation} legal={value.legal} />
    {:else if value.kind === 'room'}
      <Room roomId={value.roomId} session={value.session} legal={value.legal} />
    {:else}
      <h1 class='status' data-testid='not-found'>{m.not_found()}</h1>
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
    font-size: 1rem;
    font-weight: normal;
    color: var(--color-text-muted);
    text-align: center;
  }
</style>
