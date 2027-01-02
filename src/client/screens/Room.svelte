<script lang='ts'>
  import type { LegalLinks, RoomSession } from '../../shared/api.ts'
  import type { EndReason } from '../../shared/chat.ts'
  import type { NotificationState } from '../lib/notifications.ts'
  import { onDestroy, onMount, untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { errorCode, speakAs, speakFor, wasRefused } from '../lib/api.ts'
  import { discardAllPasskeys, renamePasskeys } from '../lib/entry.ts'
  import { openPicture } from '../lib/images.ts'
  import { peekInvite, readInviteSecret } from '../lib/invites.ts'
  import { clearMasterKey, loadMasterKey, saveRoomName } from '../lib/keystore.ts'
  import { fullName, openNames } from '../lib/names.ts'
  import { forgetNotifications, resumeNotifications } from '../lib/notifications.ts'
  import { fetchProfile } from '../lib/profile.ts'
  import { Thumbnails } from '../lib/thumbnails.ts'
  import { m } from '../paraglide/messages.js'
  import Admin from './Admin.svelte'
  import Chat from './Chat.svelte'
  import Clash from './Clash.svelte'
  import Enter from './Enter.svelte'
  import Images from './Images.svelte'
  import Join from './Join.svelte'
  import NotificationOffer from './NotificationOffer.svelte'
  import Settings from './Settings.svelte'
  import Setup from './Setup.svelte'

  const props: { roomId: string, session: RoomSession | null, legal: LegalLinks } = $props()

  untrack(() => speakFor(props.roomId, () => location.reload()))

  const SETUP_PREFIX = '#setup='
  const INVITE_PREFIX = '#invite='
  let setupToken = $state(location.hash.startsWith(SETUP_PREFIX)
    ? location.hash.slice(SETUP_PREFIX.length)
    : undefined)
  let inviteSecret = $state(readInviteSecret(location.hash))

  let session = $state(untrack(() => props.session))
  let unlocked = $state<boolean>()
  let view = $state<'home' | 'settings' | 'admin' | 'images'>('home')
  let farewell = $state<'left' | 'deleted'>()
  let unsure = $state(false)
  let clash = $state<{ name: string | undefined }>()
  let keepLink = false
  let notifications = $state<NotificationState>()
  let showSteps = $state(false)
  let memberChanges = $state(0)
  let imageArrivals = $state(0)
  const removedImages = new SvelteSet<string>()
  const thumbnails = new Thumbnails(picture => openPicture(props.roomId, 'thumbnail', picture))
  const otherTabs = new BroadcastChannel('room')
  otherTabs.onmessage = () => {
    if (!unlocked)
      location.reload()
  }

  function clearSetupLink() {
    if (setupToken)
      history.replaceState(null, '', location.pathname + location.search)
    else if (inviteSecret)
      history.replaceState(null, '', location.pathname)
    setupToken = undefined
    inviteSecret = undefined
  }

  function opened() {
    unlocked = true
    unsure = false
    clash = undefined
    if (!keepLink)
      clearSetupLink()
    if (session) {
      speakAs(session.userId)
      renamePasskeys(props.roomId, session.userId, session.roomName)
      saveRoomName(session.roomName).catch((error: unknown) => console.error(error))
    }
    resumeNotifications().then(value => notifications = value).catch((error: unknown) => console.error(error))
  }

  function entered(value: RoomSession) {
    session = value
    keepLink = false
    opened()
    otherTabs.postMessage('entered')
  }

  function forget() {
    forgetNotifications().catch((error: unknown) => console.error(error))
    thumbnails.clear()
    notifications = undefined
    session = null
    speakAs(undefined)
    unlocked = false
    clash = undefined
    view = 'home'
  }

  async function signedOut() {
    await clearMasterKey().catch(() => {})
    forget()
  }

  function withoutLink() {
    history.replaceState(null, '', location.pathname)
    location.reload()
  }

  function stay() {
    clash = undefined
    if (unlocked)
      opened()
    else
      clearSetupLink()
  }

  function followLink() {
    if (location.hash.startsWith(SETUP_PREFIX) || location.hash.startsWith(INVITE_PREFIX))
      location.reload()
  }

  function part(reason: 'left' | 'deleted') {
    forget()
    farewell = reason
  }

  function openSettings(withSteps: boolean) {
    showSteps = withSteps
    view = 'settings'
  }

  function withoutRole() {
    showRole(false)
    view = 'home'
  }

  function showRole(admin: boolean) {
    if (session)
      session = { ...session, admin }
  }

  function showRoomName(roomName: string) {
    if (!session || session.roomName === roomName)
      return
    session = { ...session, roomName }
    renamePasskeys(props.roomId, session.userId, roomName)
    saveRoomName(roomName).catch((error: unknown) => console.error(error))
  }

  async function ownName(userId: string): Promise<string | undefined> {
    const key = await loadMasterKey(props.roomId, userId)
    return key && fullName(await openNames(key, props.roomId, {
      userId,
      ...await fetchProfile(),
    }))
  }

  async function lookForClash() {
    if (!session || !inviteSecret)
      return
    try {
      await peekInvite(inviteSecret)
    }
    catch (error) {
      if (errorCode(error) !== 'joining_paused') {
        keepLink = !wasRefused(error)
        return
      }
    }
    clash = {
      name: await ownName(session.userId).catch(() => undefined),
    }
  }

  async function ended(reason: EndReason) {
    if (reason === 'moved') {
      location.reload()
      return
    }
    if (!session)
      return
    const { userId } = session
    await clearMasterKey().catch(() => {})
    if (reason !== 'deleted') {
      forget()
      return
    }
    discardAllPasskeys(props.roomId, userId)
    part('deleted')
  }

  onMount(async () => {
    try {
      if (!session) {
        await clearMasterKey()
        await forgetNotifications()
      }
      const key = await loadMasterKey(props.roomId, session?.userId)
      await lookForClash()
      unlocked = key !== undefined
    }
    catch {
      unlocked = false
    }
    if (session && unlocked && clash === undefined)
      opened()
  })

  onDestroy(() => {
    thumbnails.clear()
    otherTabs.close()
  })
</script>

<svelte:window onhashchange={followLink} />

<svelte:head>
  {#if session && unlocked}
    <link rel='manifest' href='/api/room/manifest' crossorigin='use-credentials' />
    <meta name='apple-mobile-web-app-title' content={session.roomName} />
  {/if}
</svelte:head>

{#if unlocked === undefined}
  <p data-testid='loading'>{m.loading()}</p>
{:else if session && clash}
  <Clash name={clash.name} onStay={stay} onSignedOut={signedOut} />
{:else if session && unlocked}
  {#if view === 'settings'}
    <Settings
      roomId={props.roomId}
      userId={session.userId}
      legal={props.legal}
      {notifications}
      {showSteps}
      onNotifications={value => notifications = value}
      onBack={() => view = 'home'}
      onLeft={() => part('left')}
      onSignedOut={signedOut}
    />
  {:else if view === 'admin' && session.admin}
    <Admin
      roomId={props.roomId}
      changes={memberChanges}
      onBack={() => view = 'home'}
      onRoleLost={withoutRole}
      onImages={() => view = 'images'}
      onDeleted={() => ended('deleted')}
    />
  {:else if view === 'images'}
    <Images roomId={props.roomId} {session} {thumbnails} removed={removedImages} arrivals={imageArrivals} onBack={() => view = 'home'} />
  {/if}
  <Chat
    roomId={props.roomId}
    {session}
    {thumbnails}
    hidden={view === 'settings' || view === 'images' || (view === 'admin' && session.admin)}
    onSettings={() => openSettings(false)}
    onImages={() => view = 'images'}
    onAdmin={() => view = 'admin'}
    onRole={showRole}
    onRoomName={showRoomName}
    onMembers={() => memberChanges++}
    onImageArrived={() => imageArrivals++}
    onImageRemoved={id => removedImages.add(id)}
    onEnded={ended}
  >
    {#snippet offer()}
      {#if notifications}
        <NotificationOffer current={notifications} onChange={value => notifications = value} onSteps={() => openSettings(true)} />
      {/if}
    {/snippet}
  </Chat>
{:else if farewell === 'left'}
  <h1 data-testid='left'>{m.left_body()}</h1>
{:else if farewell === 'deleted'}
  <h1 data-testid='deleted'>{m.deleted_body()}</h1>
{:else if inviteSecret && !session && !unsure}
  <Join roomId={props.roomId} secret={inviteSecret} legal={props.legal} onDone={entered} onUnsure={() => unsure = true} onUsed={withoutLink} />
{:else if setupToken && !session && !unsure}
  <Setup roomId={props.roomId} {setupToken} onDone={entered} onUnsure={() => unsure = true} onUsed={withoutLink} />
{:else}
  <Enter roomId={props.roomId} {session} {unsure} onSession={value => session = value} onDone={entered} onAgain={() => unsure = false} />
{/if}

<style>
  h1,
  p {
    margin: 0;
    color: var(--color-text-muted);
    font-size: 1rem;
    font-weight: normal;
    text-align: center;
  }
</style>
