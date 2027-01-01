<script lang='ts'>
  import type { AuthOptionsResponse, DeleteMessageRequest, RoomSession } from '../../shared/api.ts'
  import type { ChatMember, ChatMessage, MessageKind, ServerFrame, SystemKind } from '../../shared/chat.ts'
  import type { Prepared } from '../lib/entry.ts'
  import type { ChatConnection, ConnectionState } from '../lib/socket.ts'
  import type { Timeline } from '../lib/timeline.ts'
  import { onMount, tick, untrack } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { randomToken } from '../../shared/base64url.ts'
  import { MESSAGE_TEXT_MAX_LENGTH } from '../../shared/chat.ts'
  import { normalizeMessageText, openMessage, sealMessage, textLength } from '../crypto/message.ts'
  import { openDisplayName, openIcon } from '../crypto/profile.ts'
  import { openReaction, sealReaction } from '../crypto/reaction.ts'
  import { unsealText } from '../crypto/sealed.ts'
  import { errorCode, post as postJson } from '../lib/api.ts'
  import { confirmPasskey, isFresh, prepareEntry } from '../lib/entry.ts'
  import { loadMasterKey } from '../lib/keystore.ts'
  import { linkify } from '../lib/linkify.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { fetchIcon, iconUrl } from '../lib/profile.ts'
  import { openConnection } from '../lib/socket.ts'
  import { applyHello, applyHistory, applyMessage, unreadAfter } from '../lib/timeline.ts'
  import { m } from '../paraglide/messages.js'
  import { getLocale } from '../paraglide/runtime.js'
  import Avatar from './Avatar.svelte'

  const { roomId, session, hidden, onSettings, onAdmin, onRole, onMembers, onEnded }: {
    roomId: string
    session: RoomSession
    hidden: boolean
    onSettings: () => void
    onAdmin: () => void
    onRole: (admin: boolean) => void
    onMembers: () => void
    onEnded: () => void
  } = $props()

  interface Outgoing {
    id: string
    body: string
    text: string
    at: number
    failed: boolean
  }

  type Row =
    | { kind: 'day', key: string, label: string }
    | { kind: 'unread', key: string }
    | { kind: 'system', key: string, text: string }
    | {
      kind: 'message'
      key: string
      mine: boolean
      name: string | undefined
      sender: string
      label: string | undefined
      icon: string | undefined
      suspended: boolean
      text: string | undefined
      time: string
      state: 'sent' | 'sending' | 'failed'
      deleted: 'sender' | 'admin' | null
      canReact: boolean
      canDelete: boolean
      reactions: ReactionGroup[]
      reacted: string | undefined
    }

  interface ReactionGroup {
    emoji: string
    count: number
    mine: boolean
  }

  interface Menu {
    id: string
    phase: 'open' | 'ask' | 'working' | 'passkey'
    notice?: string
  }

  const EMOJI = [
    '\u{1F44D}',
    '\u2764\uFE0F',
    '\u{1F602}',
    '\u{1F62E}',
    '\u{1F622}',
    '\u{1F64F}',
  ]

  const SYSTEM_TEXT: Record<SystemKind, (input: { name: string }) => string> = {
    joined: m.chat_system_joined,
    left: m.chat_system_left,
    suspended: m.chat_system_suspended,
    admin_added: m.chat_system_admin_added,
    admin_removed: m.chat_system_admin_removed,
  }

  const BOTTOM_SLACK = 40
  const OLDER_TRIGGER = 300
  const INPUT_MAX_HEIGHT = 160
  const COUNTER_FROM = MESSAGE_TEXT_MAX_LENGTH - 200

  const timeFormat = new Intl.DateTimeFormat(getLocale(), { hour: 'numeric', minute: '2-digit' })
  const dayFormat = new Intl.DateTimeFormat(getLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  })
  const numberFormat = new Intl.NumberFormat(getLocale())

  const pageTitle = document.title
  const texts = new SvelteMap<string, { rev: number, text: string | undefined }>()
  const names = new SvelteMap<string, string>()
  const icons = new SvelteMap<string, { version: number, url: string }>()
  let loadingIcons = Promise.resolve()
  const emojis = new SvelteMap<string, string | undefined>()
  let key: CryptoKey | undefined
  let connection: ChatConnection | undefined
  let queue = Promise.resolve()
  let sealing = Promise.resolve()

  let root = $state<HTMLElement>()
  let list = $state<HTMLElement>()
  let input = $state<HTMLTextAreaElement>()
  let timeline = $state.raw<Timeline>()
  let members = $state.raw<ChatMember[]>([])
  let outgoing = $state.raw<Outgoing[]>([])
  let link = $state<ConnectionState>('connecting')
  let readSeq = $state(0)
  let unread = $state(0)
  let unreadFrom = $state<number>()
  let draft = $state('')
  let atBottom = $state(true)
  let loadingOlder = $state(false)
  let visible = $state(document.visibilityState === 'visible')
  let menu = $state<Menu>()
  let entry: Prepared<AuthOptionsResponse> | undefined

  const count = $derived(textLength(draft.normalize('NFC').replace(/\r\n?/g, '\n').trim()))
  const sendable = $derived(count > 0 && count <= MESSAGE_TEXT_MAX_LENGTH)

  function grouped(message: ChatMessage): ReactionGroup[] {
    const groups: ReactionGroup[] = []
    for (const reaction of message.reactions) {
      const emoji = emojis.get(reaction.body)
      if (!emoji)
        continue
      let group = groups.find(item => item.emoji === emoji)
      if (!group) {
        group = { emoji, count: 0, mine: false }
        groups.push(group)
      }
      group.count++
      group.mine ||= reaction.userId === session.userId
    }
    return groups
  }

  const rows = $derived.by(() => {
    const result: Row[] = []
    if (!timeline)
      return result
    const byId = new Map(members.map(member => [member.userId, member]))
    let day: string | undefined
    let previous: string | null | undefined
    let marked = unreadFrom === undefined

    function add(entry: {
      id: string
      seq?: number
      sender: string | null
      at: number
      text: string | undefined
      state: 'sent' | 'sending' | 'failed'
      deleted?: 'sender' | 'admin' | null
      kind?: MessageKind
      target?: string | null
      reactions?: ReactionGroup[]
    }) {
      const mine = entry.sender === session.userId
      if (!marked && entry.seq !== undefined && entry.seq > unreadFrom! && !mine) {
        marked = true
        previous = undefined
        result.push({ kind: 'unread', key: 'unread' })
      }
      const date = new Date(entry.at)
      const dayKey = date.toDateString()
      if (dayKey !== day) {
        day = dayKey
        previous = undefined
        result.push({
          kind: 'day',
          key: `day ${dayKey}`,
          label: dayFormat.format(date),
        })
      }
      if (entry.kind !== undefined && entry.kind !== 'text') {
        const text = Object.hasOwn(SYSTEM_TEXT, entry.kind)
          ? SYSTEM_TEXT[entry.kind]
          : undefined
        previous = undefined
        if (text) {
          result.push({
            kind: 'system',
            key: entry.id,
            text: text({ name: (entry.target && names.get(entry.target)) || m.chat_a_member() }),
          })
        }
        return
      }
      const member = entry.sender === null
        ? undefined
        : byId.get(entry.sender)
      result.push({
        kind: 'message',
        key: entry.id,
        mine,
        name: mine || previous === entry.sender
          ? undefined
          : (entry.sender !== null && names.get(entry.sender)) || m.member_unnamed(),
        sender: entry.sender ?? '',
        label: entry.sender === null
          ? undefined
          : names.get(entry.sender),
        icon: entry.sender === null
          ? undefined
          : icons.get(entry.sender)?.url,
        suspended: member?.status === 'suspended',
        text: entry.text,
        time: timeFormat.format(date),
        state: entry.state,
        deleted: entry.deleted ?? null,
        canReact: entry.state === 'sent' && !entry.deleted,
        canDelete: entry.state === 'sent' && !entry.deleted && (mine || session.admin),
        reactions: entry.reactions ?? [],
        reacted: entry.reactions?.find(item => item.mine)?.emoji,
      })
      previous = entry.sender
    }

    for (const message of timeline.messages) {
      add({
        id: message.id,
        seq: message.seq,
        sender: message.sender,
        at: message.sentAt,
        text: texts.get(message.id)?.text,
        state: 'sent',
        deleted: message.deleted,
        kind: message.kind,
        target: message.target,
        reactions: grouped(message),
      })
    }
    const stored = timeline.messages
    for (const item of outgoing.filter(item => !stored.some(message => message.id === item.id))) {
      add({
        id: item.id,
        sender: session.userId,
        at: item.at,
        text: item.text,
        state: item.failed
          ? 'failed'
          : 'sending',
      })
    }
    return result
  })

  async function reveal(messages: ChatMessage[]) {
    const roomKey = key
    if (!roomKey)
      return
    await Promise.all(messages.map(async (message) => {
      if (message.kind !== 'text')
        return
      await Promise.all(message.reactions.map(async (reaction) => {
        if (emojis.has(reaction.body))
          return
        let emoji: string | undefined
        try {
          emoji = await openReaction(roomKey, { roomId, userId: reaction.userId, messageId: message.id }, reaction.body)
        }
        catch {}
        emojis.set(reaction.body, emoji)
      }))
      if (texts.has(message.id) && message.body !== null)
        return
      let text: string | undefined
      if (message.body !== null && message.sender !== null) {
        try {
          text = (await openMessage(roomKey, { roomId, sender: message.sender, id: message.id }, message.body)).text
        }
        catch {}
      }
      texts.set(message.id, { rev: message.rev, text })
    }))
  }

  async function revealNames(current: ChatMember[]) {
    const roomKey = key
    if (!roomKey)
      return
    await Promise.all(current.map(async ({ userId, name, displayName }) => {
      let shown: string | undefined
      for (const open of [
        displayName !== null && (() => openDisplayName(roomKey, { roomId, userId }, displayName)),
        name !== null && (() => unsealText(roomKey, { purpose: 'username', roomId, id: userId }, name)),
      ]) {
        if (shown !== undefined || !open)
          continue
        try {
          shown = await open()
        }
        catch {}
      }
      if (shown === undefined)
        names.delete(userId)
      else
        names.set(userId, shown)
    }))
  }

  function dropIcon(userId: string) {
    const shown = icons.get(userId)
    if (shown)
      URL.revokeObjectURL(shown.url)
    icons.delete(userId)
  }

  function loadIcons(current: ChatMember[]) {
    loadingIcons = loadingIcons.then(async () => {
      const roomKey = key
      if (!roomKey)
        return
      for (const { userId, icon } of current) {
        if (icon === null) {
          dropIcon(userId)
          continue
        }
        if (icons.get(userId)?.version === icon)
          continue
        try {
          const reply = await fetchIcon(userId)
          const image = await openIcon(roomKey, { roomId, userId }, reply.icon)
          dropIcon(userId)
          icons.set(userId, {
            version: reply.version,
            url: iconUrl(image),
          })
        }
        catch {}
      }
    })
  }

  function toBottom() {
    if (list)
      list.scrollTop = list.scrollHeight
  }

  function settle() {
    if (!list || !timeline)
      return
    atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < BOTTOM_SLACK
    const first = timeline.messages[0]
    if (first && timeline.more && !loadingOlder && list.scrollTop < OLDER_TRIGGER)
      loadingOlder = connection?.send({ t: 'history', before: first.seq }) ?? false
    const last = timeline.messages.at(-1)
    if (last && last.seq > readSeq && atBottom && !hidden && visible && connection?.send({ t: 'read', seq: last.seq })) {
      readSeq = last.seq
      unread = 0
    }
  }

  function showRole(current: ChatMember[]) {
    const me = current.find(member => member.userId === session.userId)
    if (me && me.admin !== session.admin)
      onRole(me.admin)
  }

  async function handle(frame: ServerFrame) {
    if (frame.t === 'hello') {
      await Promise.all([
        reveal(frame.messages),
        revealNames(frame.members),
      ])
      loadIcons(frame.members)
      const fresh = !timeline || frame.reset
      const stick = atBottom
      timeline = applyHello(timeline, frame)
      members = frame.members
      readSeq = frame.readSeq
      unread = frame.unread
      loadingOlder = false
      if (fresh) {
        unreadFrom = frame.unread > 0
          ? frame.readSeq
          : undefined
      }
      const stored = new Set(timeline.messages.map(message => message.id))
      outgoing = outgoing.filter(item => !stored.has(item.id))
      for (const item of outgoing) {
        if (!item.failed)
          connection?.send({ t: 'send', id: item.id, body: item.body })
      }
      showRole(frame.members)
      await tick()
      const marker = fresh
        ? list?.querySelector('[data-unread]')
        : undefined
      if (marker)
        marker.scrollIntoView({ block: 'start' })
      else if (fresh || stick)
        toBottom()
      settle()
      return
    }
    if (!timeline)
      return
    if (frame.t === 'message') {
      const { message } = frame
      await reveal([message])
      const mine = message.sender === session.userId
      const isNew = message.seq > (timeline.messages.at(-1)?.seq ?? 0)
      const stick = atBottom || outgoing.some(item => item.id === message.id)
      timeline = applyMessage(timeline, message)
      outgoing = outgoing.filter(item => item.id !== message.id)
      if (isNew && !mine)
        unread++
      else if (!isNew && !mine && message.deleted && message.seq > readSeq && unread > 0)
        unread--
      await tick()
      if (stick)
        toBottom()
      settle()
    }
    else if (frame.t === 'history') {
      await reveal(frame.messages)
      const fromEnd = list
        ? list.scrollHeight - list.scrollTop
        : 0
      timeline = applyHistory(timeline, frame)
      loadingOlder = false
      await tick()
      if (list)
        list.scrollTop = list.scrollHeight - fromEnd
      settle()
    }
    else if (frame.t === 'read') {
      readSeq = Math.max(readSeq, frame.seq)
      unread = unreadAfter(timeline, readSeq, session.userId)
    }
    else if (frame.t === 'members') {
      await revealNames(frame.members)
      loadIcons(frame.members)
      members = frame.members
      showRole(frame.members)
      onMembers()
    }
    else if (frame.t === 'rejected') {
      outgoing = outgoing.map(item => item.id === frame.id
        ? { ...item, failed: true }
        : item)
    }
  }

  function resize() {
    if (!input)
      return
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight + 2, INPUT_MAX_HEIGHT)}px`
    if (atBottom)
      toBottom()
  }

  async function post(roomKey: CryptoKey, text: string) {
    const id = randomToken(16)
    const body = await sealMessage(roomKey, { roomId, sender: session.userId, id }, { text })
    outgoing = [
      ...outgoing,
      {
        id,
        body,
        text,
        at: Date.now(),
        failed: false,
      },
    ]
    connection?.send({ t: 'send', id, body })
    await tick()
    toBottom()
  }

  function submit(event?: SubmitEvent) {
    event?.preventDefault()
    const text = normalizeMessageText(draft)
    const roomKey = key
    if (!text || !roomKey)
      return
    draft = ''
    sealing = sealing.then(() => post(roomKey, text)).catch((error: unknown) => console.error(error))
    input?.focus()
    void tick().then(resize)
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing)
      submit()
  }

  async function react(id: string, emoji: string, mine: boolean) {
    menu = undefined
    const roomKey = key
    if (!roomKey)
      return
    const body = mine
      ? null
      : await sealReaction(roomKey, { roomId, userId: session.userId, messageId: id }, emoji)
    connection?.send({ t: 'react', id, body })
  }

  async function remove(id: string) {
    menu = { id, phase: 'working' }
    try {
      const body: DeleteMessageRequest = { id }
      await postJson('/api/room/messages/delete', body)
      menu = undefined
    }
    catch (error) {
      if (errorCode(error) !== 'auth_required') {
        menu = {
          id,
          phase: 'ask',
          notice: m.error_generic(),
        }
        return
      }
      try {
        entry = await prepareEntry()
        menu = { id, phase: 'passkey' }
      }
      catch {
        menu = {
          id,
          phase: 'ask',
          notice: m.error_generic(),
        }
      }
    }
  }

  async function confirmAndRemove(id: string) {
    menu = { id, phase: 'working' }
    try {
      const current = isFresh(entry)
        ? entry
        : await prepareEntry()
      entry = undefined
      if (await confirmPasskey(roomId, current.value)) {
        await remove(id)
      }
      else {
        menu = {
          id,
          phase: 'passkey',
          notice: m.error_generic(),
        }
      }
    }
    catch (error) {
      menu = {
        id,
        phase: 'passkey',
        notice: passkeyNotice(error, m.error_passkey_cancelled()),
      }
    }
  }

  function discard(id: string) {
    outgoing = outgoing.filter(item => item.id !== id)
  }

  function fit() {
    const viewport = window.visualViewport
    if (!root || !viewport || viewport.scale !== 1)
      return
    root.style.height = `${viewport.height}px`
    root.style.top = `${viewport.offsetTop}px`
    if (atBottom)
      toBottom()
  }

  $effect(() => {
    if (!hidden && visible)
      untrack(settle)
  })

  $effect(() => {
    const badge = unread > 99
      ? '99+'
      : String(unread)
    document.title = unread > 0
      ? `(${badge}) ${session.roomName}`
      : session.roomName
    return () => {
      document.title = pageTitle
    }
  })

  onMount(() => {
    const viewport = window.visualViewport
    let closed = false
    const seen = () => visible = document.visibilityState === 'visible'

    void loadMasterKey().then((stored) => {
      if (closed || !stored)
        return
      key = stored.key
      connection = openConnection({
        rev: () => timeline?.rev ?? 0,
        onFrame: (frame) => {
          queue = queue.then(() => handle(frame)).catch((error: unknown) => console.error(error))
        },
        onState: (state) => {
          link = state
          if (state === 'ended')
            onEnded()
        },
      })
    })
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    document.addEventListener('visibilitychange', seen)
    fit()

    return () => {
      closed = true
      connection?.close()
      for (const userId of [
        ...icons.keys(),
      ])
        dropIcon(userId)
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      document.removeEventListener('visibilitychange', seen)
    }
  })
</script>

<div class={[
  'chat',
  { hidden },
]} inert={hidden} data-testid='home' data-link={link} bind:this={root}>
  <header>
    <h1 data-testid='room-name'>{session.roomName}</h1>
    {#if session.admin}
      <button type='button' class='secondary' data-testid='open-admin' onclick={onAdmin}>{m.chat_manage()}</button>
    {/if}
    <button type='button' class='secondary' data-testid='open-settings' onclick={onSettings}>{m.home_settings()}</button>
  </header>

  {#if link === 'replaced'}
    <div class='banner' role='status' data-testid='replaced'>
      <p>{m.chat_replaced()}</p>
      <button type='button' class='secondary' data-testid='reconnect' onclick={() => connection?.reconnect()}>{m.chat_reconnect()}</button>
    </div>
  {:else if link === 'waiting' || (link === 'connecting' && timeline)}
    <div class='banner' role='status' data-testid='reconnecting'>
      <p>{m.chat_reconnecting()}</p>
    </div>
  {/if}

  <div class='body'>
    <div class='list' role='log' aria-label={m.chat_log()} data-testid='messages' bind:this={list} onscroll={settle}>
      {#if !timeline}
        <p class='note' data-testid='chat-loading'>{m.loading()}</p>
      {:else if rows.length === 0}
        <p class='note' data-testid='chat-empty'>{m.chat_empty()}</p>
      {:else}
        {#if loadingOlder}
          <p class='note'>{m.loading()}</p>
        {/if}
        <ol>
          {#each rows as row (row.key)}
            {#if row.kind === 'day'}
              <li class='mark' data-testid='day'><span>{row.label}</span></li>
            {:else if row.kind === 'unread'}
              <li class='mark unread' data-unread data-testid='unread-mark'><span>{m.chat_unread()}</span></li>
            {:else if row.kind === 'system'}
              <li class='system' data-testid='system-message'>{row.text}</li>
            {:else}
              <li class={[
                'message',
                { mine: row.mine },
              ]} data-testid='message' data-mine={row.mine} data-state={row.state}>
                {#if row.name !== undefined}
                  <span class='face'><Avatar userId={row.sender} name={row.label} src={row.icon} /></span>
                  <p class='sender' data-testid='message-sender'>
                    {row.name}{#if row.suspended}<span class='status'>{m.member_suspended()}</span>{/if}
                  </p>
                {/if}
                <div class='line'>
                  {#if row.deleted}
                    <p class='bubble unreadable' data-testid='message-text' data-deleted={row.deleted}>
                      {row.deleted === 'admin'
                        ? m.chat_deleted_by_admin()
                        : m.chat_unsent()}
                    </p>
                  {:else if row.text === undefined}
                    <p class='bubble unreadable' data-testid='message-text'>{m.chat_unreadable()}</p>
                  {:else}
                    <p class='bubble' data-testid='message-text'>{#each linkify(row.text) as part, index (index)}{#if part.href}<a href={part.href} target='_blank' rel='noopener noreferrer'>{part.text}</a>{:else}{part.text}{/if}{/each}</p>
                  {/if}
                  <p class='meta'>
                    {#if row.state === 'sending'}
                      {m.chat_sending()}
                    {:else if row.state === 'sent'}
                      <time>{row.time}</time>
                    {/if}
                  </p>
                  {#if row.canReact}
                    <button
                      type='button'
                      class='more'
                      aria-label={m.chat_actions()}
                      aria-expanded={menu?.id === row.key}
                      data-testid='message-menu'
                      onclick={() => menu = menu?.id === row.key
                        ? undefined
                        : { id: row.key, phase: 'open' }}
                    >⋯</button>
                  {/if}
                </div>
                {#if row.reactions.length > 0}
                  <div class='reactions'>
                    {#each row.reactions as item (item.emoji)}
                      <button
                        type='button'
                        class={[
                          'chip',
                          { own: item.mine },
                        ]}
                        aria-label={m.chat_reaction({ emoji: item.emoji, count: item.count })}
                        aria-pressed={item.mine}
                        data-testid='reaction'
                        onclick={() => react(row.key, item.emoji, item.mine)}
                      >
                        <span>{item.emoji}</span>
                        <span>{item.count}</span>
                      </button>
                    {/each}
                  </div>
                {/if}
                {#if row.canReact && menu?.id === row.key && menu.phase === 'open'}
                  <div class='confirm' data-testid='message-panel'>
                    <div class='palette' role='group' aria-label={m.chat_react()}>
                      {#each EMOJI as emoji (emoji)}
                        <button type='button' class='emoji' aria-pressed={row.reacted === emoji} data-testid='react' onclick={() => react(row.key, emoji, row.reacted === emoji)}>{emoji}</button>
                      {/each}
                    </div>
                    {#if row.canDelete}
                      <div class='choices'>
                        <button type='button' class='secondary danger' data-testid='delete-message' onclick={() => menu = { id: row.key, phase: 'ask' }}>
                          {row.mine
                            ? m.chat_unsend()
                            : m.chat_delete()}
                        </button>
                      </div>
                    {/if}
                  </div>
                {:else if row.canDelete && menu?.id === row.key}
                  <div class='confirm' data-testid='message-confirm'>
                    {#if menu.phase === 'passkey'}
                      <p>{m.chat_delete_passkey()}</p>
                    {:else}
                      <p>{row.mine
                        ? m.chat_unsend_confirm()
                        : m.chat_delete_confirm()}</p>
                    {/if}
                    {#if menu.notice}
                      <p class='problem' role='alert' data-testid='message-notice'>{menu.notice}</p>
                    {/if}
                    <div class='choices'>
                      {#if menu.phase === 'passkey'}
                        <button type='button' class='secondary' data-testid='delete-passkey' onclick={() => confirmAndRemove(row.key)}>{m.enter_button()}</button>
                      {:else}
                        <button type='button' class='secondary danger' data-testid='delete-yes' disabled={menu.phase === 'working'} onclick={() => remove(row.key)}>
                          {row.mine
                            ? m.chat_unsend()
                            : m.chat_delete()}
                        </button>
                      {/if}
                      <button type='button' class='secondary' data-testid='delete-no' disabled={menu.phase === 'working'} onclick={() => menu = undefined}>{m.cancel()}</button>
                    </div>
                  </div>
                {/if}
                {#if row.state === 'failed'}
                  <p class='failed' role='alert'>
                    {m.chat_failed()}
                    <button type='button' class='secondary' data-testid='discard' onclick={() => discard(row.key)}>{m.chat_discard()}</button>
                  </p>
                {/if}
              </li>
            {/if}
          {/each}
        </ol>
      {/if}
    </div>
    {#if !atBottom}
      <button type='button' class='jump' data-testid='jump-latest' onclick={toBottom}>
        {#if unread > 0}
          <span class='badge' data-testid='unread-count'>{unread > 99
            ? '99+'
            : unread}</span>
        {/if}
        {m.chat_jump()}
      </button>
    {/if}
  </div>

  <form class='composer' onsubmit={submit}>
    <div class='field'>
      <textarea
        rows='1'
        autocomplete='off'
        enterkeyhint='enter'
        placeholder={m.chat_placeholder()}
        aria-label={m.chat_placeholder()}
        data-testid='message-input'
        bind:this={input}
        bind:value={draft}
        oninput={resize}
        onkeydown={keydown}
      ></textarea>
      {#if count > COUNTER_FROM}
        <p class={[
          'counter',
          { over: count > MESSAGE_TEXT_MAX_LENGTH },
        ]} data-testid='counter'>
          {numberFormat.format(count)} / {numberFormat.format(MESSAGE_TEXT_MAX_LENGTH)}
        </p>
      {/if}
    </div>
    <button type='submit' data-testid='send' disabled={!sendable}>{m.chat_send()}</button>
  </form>
</div>

<style>
  .chat {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    grid-template-columns: minmax(0, 1fr);
    height: 100dvh;
    max-width: var(--content-width);
    margin: 0 auto;
    background: var(--color-bg);
  }

  .chat.hidden {
    visibility: hidden;
  }

  header {
    grid-row: 1;
    display: flex;
    gap: 0.5rem;
    align-items: center;
    padding: 0.5rem 0.75rem;
    padding-top: max(0.5rem, env(safe-area-inset-top));
    border-bottom: 1px solid var(--color-border);
  }

  h1 {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    font-size: 1.125rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  header button {
    flex: none;
    min-height: 2.5rem;
    padding: 0.25rem 0.75rem;
    font-size: 0.875rem;
  }

  .banner {
    grid-row: 2;
    display: flex;
    gap: 0.75rem;
    align-items: center;
    justify-content: center;
    padding: 0.5rem 0.75rem;
    background: var(--color-surface);
    font-size: 0.875rem;
  }

  p {
    margin: 0;
  }

  .body {
    grid-row: 3;
    position: relative;
    min-height: 0;
  }

  .list {
    height: 100%;
    padding: 0.75rem;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  ol {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .note {
    padding: 1rem 0;
    color: var(--color-text-muted);
    text-align: center;
  }

  .mark {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    margin: 0.75rem 0 0.5rem;
    color: var(--color-text-muted);
    font-size: 0.75rem;
  }

  .mark::before,
  .mark::after {
    flex: 1;
    height: 1px;
    background: var(--color-border);
    content: '';
  }

  .mark.unread {
    color: var(--color-accent);
    font-weight: 600;
    scroll-margin-top: 0.75rem;
  }

  .mark.unread::before,
  .mark.unread::after {
    background: var(--color-accent);
  }

  .system {
    margin: 0.5rem 0;
    color: var(--color-text-muted);
    font-size: 0.8125rem;
    text-align: center;
    overflow-wrap: anywhere;
  }

  .message {
    display: grid;
    justify-items: start;
  }

  .message.mine {
    justify-items: end;
  }

  .message:not(.mine) {
    position: relative;
    padding-left: 2.5rem;
  }

  .face {
    position: absolute;
    top: 0.5rem;
    left: 0;
  }

  .sender {
    margin: 0.5rem 0 0.125rem;
    color: var(--color-text-muted);
    font-size: 0.75rem;
    overflow-wrap: anywhere;
  }

  .status {
    margin-left: 0.5rem;
    padding: 0 0.375rem;
    border: 1px solid var(--color-border);
    border-radius: 0.5rem;
  }

  .line {
    display: flex;
    gap: 0.375rem;
    align-items: flex-end;
    max-width: 100%;
  }

  .mine .line {
    flex-direction: row-reverse;
  }

  .bubble {
    min-width: 0;
    max-width: min(80vw, 30rem);
    padding: 0.5rem 0.75rem;
    border-radius: 1rem;
    background: var(--color-surface);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .mine .bubble {
    background: var(--color-own-message);
    color: var(--color-on-accent);
  }

  .bubble a {
    color: inherit;
    text-decoration: underline;
  }

  .bubble.unreadable {
    border: 1px dashed var(--color-border);
    background: transparent;
    color: var(--color-text-muted);
    font-size: 0.875rem;
  }

  .meta {
    flex: none;
    color: var(--color-text-muted);
    font-size: 0.6875rem;
  }

  .more {
    flex: none;
    width: 2.25rem;
    min-height: 2.25rem;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--color-text-muted);
    font-size: 1.125rem;
    line-height: 1;
  }

  .confirm {
    display: grid;
    gap: 0.5rem;
    max-width: min(80vw, 30rem);
    margin: 0.375rem 0 0.5rem;
    padding: 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    font-size: 0.875rem;
  }

  .reactions,
  .palette {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .reactions {
    margin-top: 0.125rem;
  }

  .chip {
    display: flex;
    gap: 0.25rem;
    align-items: center;
    width: auto;
    min-height: 2rem;
    padding: 0 0.625rem;
    border-color: var(--color-border);
    border-radius: 1rem;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: 0.8125rem;
    font-weight: 400;
  }

  .chip.own {
    border-color: var(--color-accent);
    background: color-mix(in srgb, var(--color-accent) 15%, transparent);
  }

  .emoji {
    width: 2.75rem;
    min-height: 2.75rem;
    padding: 0;
    border-color: transparent;
    background: transparent;
    font-size: 1.375rem;
  }

  .emoji[aria-pressed='true'] {
    border-color: var(--color-accent);
  }

  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .choices button {
    min-height: 2.5rem;
  }

  .danger,
  .problem {
    color: var(--color-danger);
  }

  .failed {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    margin-top: 0.25rem;
    color: var(--color-danger);
    font-size: 0.875rem;
  }

  .failed button {
    min-height: 2.25rem;
    padding: 0.125rem 0.75rem;
  }

  .jump {
    position: absolute;
    right: 0.75rem;
    bottom: 0.75rem;
    display: flex;
    gap: 0.375rem;
    align-items: center;
    width: auto;
    min-height: 2.5rem;
    padding: 0.25rem 0.875rem;
    border-color: var(--color-border);
    border-radius: 1.25rem;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: 0.875rem;
    box-shadow: 0 1px 4px rgb(0 0 0 / 20%);
  }

  .badge {
    min-width: 1.25rem;
    padding: 0 0.375rem;
    border-radius: 0.625rem;
    background: var(--color-accent);
    color: var(--color-on-accent);
    font-size: 0.75rem;
  }

  .composer {
    grid-row: 4;
    display: flex;
    gap: 0.5rem;
    align-items: flex-end;
    padding: 0.5rem 0.75rem;
    padding-bottom: max(0.5rem, env(safe-area-inset-bottom));
    border-top: 1px solid var(--color-border);
  }

  .field {
    flex: 1;
    min-width: 0;
  }

  textarea {
    display: block;
    width: 100%;
    min-height: 2.75rem;
    padding: 0.5625rem 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 1.375rem;
    background: var(--color-bg);
    font-size: 1rem;
    line-height: 1.5;
    resize: none;
  }

  .counter {
    padding: 0.125rem 0.875rem 0;
    color: var(--color-text-muted);
    font-size: 0.75rem;
    text-align: right;
  }

  .counter.over {
    color: var(--color-danger);
    font-weight: 600;
  }

  .composer button {
    flex: none;
    width: auto;
    min-height: 2.75rem;
    padding: 0.5rem 1rem;
    border-radius: 1.375rem;
  }
</style>
