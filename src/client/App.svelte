<script lang='ts'>
  import type { SiteResponse } from '../shared/api.ts'
  import { ApiError } from './lib/api.ts'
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
  let site = $state.raw<SiteResponse>()
  let trouble = $state<'connection' | 'service'>()

  async function forgetRoom() {
    await Promise.race([
      Promise.allSettled([
        clearMasterKey(),
        forgetNotifications(),
      ]),
      new Promise(resolve => setTimeout(resolve, FORGET_LIMIT)),
    ])
  }

  async function arrive() {
    trouble = undefined
    try {
      const value = await fetchSite()
      if (value.kind === 'moved') {
        const address = thisPageAt(value.label)
        await forgetRoom()
        location.replace(address)
        return
      }
      if (value.kind === 'none')
        void forgetRoom()
      site = value
    }
    catch (error) {
      trouble = error instanceof ApiError
        ? 'service'
        : 'connection'
    }
  }

  function tryAgain() {
    if (trouble)
      void arrive()
  }

  void arrive()
</script>

<svelte:window ononline={tryAgain} />
<svelte:document onvisibilitychange={() => document.visibilityState === 'visible' && tryAgain()} />

<main>
  {#if trouble}
    <div role='alert' data-testid='load-failed'>
      <h1 class='status'>{trouble === 'service'
        ? m.load_unavailable()
        : m.load_failed()}</h1>
    </div>
    <button type='button' class='secondary' data-testid='load-again' onclick={tryAgain}>{m.load_again()}</button>
  {:else if !site}
    <p class='status' data-testid='loading'>{m.loading()}</p>
  {:else if wayOut && (site.kind === 'base' || (site.kind === 'room' && !site.session))}
    <OpenInBrowser way={wayOut} onContinue={() => wayOut = undefined} />
  {:else if site.kind === 'base'}
    <Base location={site.location} terms={site.creation} legal={site.legal} />
  {:else if site.kind === 'room'}
    <Room roomId={site.roomId} session={site.session} legal={site.legal} />
  {:else}
    <h1 class='status' data-testid='not-found'>{m.not_found()}</h1>
  {/if}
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

  button {
    margin: 1rem auto 0;
  }
</style>
