<script lang='ts'>
  import type { RoomSession } from '../../shared/api.ts'
  import { onMount, untrack } from 'svelte'
  import { loadMasterKey } from '../lib/keystore.ts'
  import { m } from '../paraglide/messages.js'
  import Enter from './Enter.svelte'
  import Home from './Home.svelte'
  import Settings from './Settings.svelte'
  import Setup from './Setup.svelte'

  const props: { roomId: string, session: RoomSession | null } = $props()

  const SETUP_PREFIX = '#setup='
  const setupToken = location.hash.startsWith(SETUP_PREFIX)
    ? location.hash.slice(SETUP_PREFIX.length)
    : undefined

  let session = $state(untrack(() => props.session))
  let unlocked = $state<boolean>()
  let view = $state<'home' | 'settings'>('home')

  function clearSetupLink() {
    if (setupToken)
      history.replaceState(null, '', location.pathname + location.search)
  }

  function entered(value: RoomSession) {
    session = value
    unlocked = true
    clearSetupLink()
  }

  onMount(async () => {
    try {
      unlocked = await loadMasterKey() !== undefined
    }
    catch {
      unlocked = false
    }
    if (session && unlocked)
      clearSetupLink()
  })
</script>

{#if unlocked === undefined}
  <p data-testid='loading'>{m.loading()}</p>
{:else if session && unlocked && view === 'settings'}
  <Settings roomId={props.roomId} onBack={() => view = 'home'} />
{:else if session && unlocked}
  <Home {session} onSettings={() => view = 'settings'} />
{:else if setupToken && !session}
  <Setup roomId={props.roomId} {setupToken} onDone={entered} />
{:else}
  <Enter roomId={props.roomId} {session} onSession={value => session = value} onDone={entered} />
{/if}

<style>
  p {
    margin: 0;
    color: var(--color-text-muted);
    text-align: center;
  }
</style>
