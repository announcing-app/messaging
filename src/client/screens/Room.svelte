<script lang='ts'>
  import type { RoomSession } from '../../shared/api.ts'
  import { onMount, untrack } from 'svelte'
  import { readInviteSecret } from '../lib/invites.ts'
  import { clearMasterKey, loadMasterKey } from '../lib/keystore.ts'
  import { m } from '../paraglide/messages.js'
  import Admin from './Admin.svelte'
  import Chat from './Chat.svelte'
  import Enter from './Enter.svelte'
  import Join from './Join.svelte'
  import Settings from './Settings.svelte'
  import Setup from './Setup.svelte'

  const props: { roomId: string, session: RoomSession | null } = $props()

  const SETUP_PREFIX = '#setup='
  const INVITE_PREFIX = '#invite='
  let setupToken = $state(location.hash.startsWith(SETUP_PREFIX)
    ? location.hash.slice(SETUP_PREFIX.length)
    : undefined)
  let inviteSecret = $state(readInviteSecret(location.hash))

  let session = $state(untrack(() => props.session))
  let unlocked = $state<boolean>()
  let view = $state<'home' | 'settings' | 'admin'>('home')
  let left = $state(false)
  let memberChanges = $state(0)

  function clearSetupLink() {
    if (setupToken)
      history.replaceState(null, '', location.pathname + location.search)
    else if (inviteSecret)
      history.replaceState(null, '', location.pathname)
    setupToken = undefined
    inviteSecret = undefined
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
    showRole(false)
    view = 'home'
  }

  function showRole(admin: boolean) {
    if (session)
      session = { ...session, admin }
  }

  async function ended() {
    if (!session)
      return
    await clearMasterKey().catch(() => {})
    session = null
    unlocked = false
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
{:else if session && unlocked}
  {#if view === 'settings'}
    <Settings roomId={props.roomId} userId={session.userId} onBack={() => view = 'home'} onLeft={afterLeaving} />
  {:else if view === 'admin' && session.admin}
    <Admin roomId={props.roomId} changes={memberChanges} onBack={() => view = 'home'} onRoleLost={withoutRole} />
  {/if}
  <Chat
    roomId={props.roomId}
    {session}
    hidden={view === 'settings' || (view === 'admin' && session.admin)}
    onSettings={() => view = 'settings'}
    onAdmin={() => view = 'admin'}
    onRole={showRole}
    onMembers={() => memberChanges++}
    onEnded={ended}
  />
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
