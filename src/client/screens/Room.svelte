<script lang='ts'>
  import type { RoomSession } from '../../shared/api.ts'
  import { onMount, untrack } from 'svelte'
  import { readInviteSecret } from '../lib/invites.ts'
  import { clearMasterKey, loadMasterKey } from '../lib/keystore.ts'
  import { m } from '../paraglide/messages.js'
  import Admin from './Admin.svelte'
  import Enter from './Enter.svelte'
  import Home from './Home.svelte'
  import Join from './Join.svelte'
  import Settings from './Settings.svelte'
  import Setup from './Setup.svelte'

  const props: { roomId: string, session: RoomSession | null } = $props()

  const SETUP_PREFIX = '#setup='
  const INVITE_PREFIX = '#invite='
  const setupToken = location.hash.startsWith(SETUP_PREFIX)
    ? location.hash.slice(SETUP_PREFIX.length)
    : undefined
  const inviteSecret = readInviteSecret(location.hash)

  let session = $state(untrack(() => props.session))
  let unlocked = $state<boolean>()
  let view = $state<'home' | 'settings' | 'admin'>('home')
  let left = $state(false)

  function clearSetupLink() {
    if (setupToken)
      history.replaceState(null, '', location.pathname + location.search)
    else if (inviteSecret)
      history.replaceState(null, '', location.pathname)
  }

  function entered(value: RoomSession) {
    session = value
    unlocked = true
    clearSetupLink()
  }

  function followLink() {
    if (location.hash.startsWith(SETUP_PREFIX) || location.hash.startsWith(INVITE_PREFIX))
      location.reload()
  }

  function afterLeaving() {
    session = null
    unlocked = false
    view = 'home'
    left = true
  }

  function withoutRole() {
    if (session)
      session = { ...session, admin: false }
    view = 'home'
  }

  onMount(async () => {
    try {
      if (!session)
        await clearMasterKey()
      unlocked = await loadMasterKey() !== undefined
    }
    catch {
      unlocked = false
    }
    if (session && unlocked)
      clearSetupLink()
  })
</script>

<svelte:window onhashchange={followLink} />

{#if unlocked === undefined}
  <p data-testid='loading'>{m.loading()}</p>
{:else if session && unlocked && view === 'settings'}
  <Settings roomId={props.roomId} onBack={() => view = 'home'} onLeft={afterLeaving} />
{:else if session && unlocked && view === 'admin' && session.admin}
  <Admin roomId={props.roomId} onBack={() => view = 'home'} onRoleLost={withoutRole} />
{:else if session && unlocked}
  <Home {session} onSettings={() => view = 'settings'} onAdmin={() => view = 'admin'} />
{:else if left}
  <p data-testid='left'>{m.left_body()}</p>
{:else if inviteSecret && !session}
  <Join roomId={props.roomId} secret={inviteSecret} onDone={entered} />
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
