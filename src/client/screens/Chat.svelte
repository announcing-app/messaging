<script lang='ts'>
  import type { Snippet } from 'svelte'
  import type { AuthOptionsResponse, RoomSession } from '../../shared/api.ts'
  import type { ChatMember, ChatMessage, DeletionNotice, EndReason, MessageKind, Reaction, RejectReason, ServerFrame, SystemKind } from '../../shared/chat.ts'
  import type { ImageInfo } from '../crypto/image.ts'
  import type { MessageBinding } from '../crypto/message.ts'
  import type { Prepared } from '../lib/entry.ts'
  import type { Picture, SealedImage } from '../lib/images.ts'
  import type { OpenedNames } from '../lib/names.ts'
  import type { ChatConnection, ConnectionState } from '../lib/socket.ts'
  import type { Thumbnails } from '../lib/thumbnails.ts'
  import type { Timeline } from '../lib/timeline.ts'
  import { onMount, tick, untrack } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { randomToken } from '../../shared/base64url.ts'
  import { isContent, isDeletionNotice, MESSAGE_TEXT_MAX_LENGTH } from '../../shared/chat.ts'
  import { deletionTime } from '../../shared/lifetime.ts'
  import { openImageInfo } from '../crypto/image.ts'
  import { normalizeMessageText, openMessage, sealMessage, textLength } from '../crypto/message.ts'
  import { sealPreview } from '../crypto/preview.ts'
  import { openReaction, sealReaction } from '../crypto/reaction.ts'
  import { errorCode, refusedForGood } from '../lib/api.ts'
  import { deletionText } from '../lib/deletion.ts'
  import { confirmPasskey, isFresh, prepareEntry } from '../lib/entry.ts'
  import { DELIVERY_TOLERANCE, formatMoment, imageLabel } from '../lib/format.ts'
  import { prepareImage, sealPrepared, sendImage } from '../lib/images.ts'
  import { loadMasterKey } from '../lib/keystore.ts'
  import { linkify } from '../lib/linkify.ts'
  import { deleteMessages } from '../lib/messages.ts'
  import { fullName, openNames, shownNames } from '../lib/names.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { showUnread } from '../lib/notifications.ts'
  import { paced } from '../lib/paced.ts'
  import { pieces } from '../lib/pieces.ts'
  import { watchPresence } from '../lib/presence.ts'
  import { fetchIcon, openPortrait } from '../lib/profile.ts'
  import { isOutdated, refresh } from '../lib/refresh.ts'
  import { openConnection } from '../lib/socket.ts'
  import { applyHello, applyHistory, applyMessage, isLong, latestOf, unreadAfter } from '../lib/timeline.ts'
  import { m } from '../paraglide/messages.js'
  import { getLocale } from '../paraglide/runtime.js'
  import Avatar from './Avatar.svelte'
  import Thumbnail from './Thumbnail.svelte'
  import Viewer from './Viewer.svelte'

  const { roomId, session, thumbnails, hidden, offer, onSettings, onImages, onAdmin, onRole, onRoomName, onMembers, onImageArrived, onImageRemoved, onEnded }: {
    roomId: string
    session: RoomSession
    thumbnails: Thumbnails
    hidden: boolean
    offer: Snippet
    onSettings: () => void
    onImages: () => void
    onAdmin: () => void
    onRole: (admin: boolean) => void
    onRoomName: (name: string) => void
    onMembers: () => void
    onImageArrived: () => void
    onImageRemoved: (id: string) => void
    onEnded: (reason: EndReason) => void
  } = $props()

  type Problem = 'refused' | 'offline' | 'storage_full' | 'unusable'

  interface OutgoingText {
    kind: 'text'
    id: string
    at: number
    body: string
    preview: string
    text: string
    problem?: Problem
  }

  interface OutgoingImage {
    kind: 'image'
    id: string
    at: number
    file: File
    info?: ImageInfo
    sealed?: SealedImage
    stored?: boolean
    problem?: Problem
  }

  type Outgoing = OutgoingText | OutgoingImage

  interface Content {
    body: string
    text?: string
    image?: ImageInfo
    at?: number
  }

  interface RowImage {
    picture: Picture | undefined
    ratio: number
    label: string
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
      username: string | undefined
      sender: string
      label: string | undefined
      icon: string | undefined
      suspended: boolean
      text: string | undefined
      image: RowImage | undefined
      time: string
      written: string | undefined
      state: 'sent' | 'sending' | 'failed'
      problem: Problem | undefined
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

  const SYSTEM_TEXT: Record<Exclude<SystemKind, DeletionNotice>, (input: { name: string }) => string> = {
    joined: m.chat_system_joined,
    returned: m.chat_system_returned,
    left: m.chat_system_left,
    suspended: m.chat_system_suspended,
    admin_added: m.chat_system_admin_added,
    admin_removed: m.chat_system_admin_removed,
    renamed: m.chat_system_renamed,
  }

  const PROBLEM_TEXT: Record<Problem, () => string> = {
    refused: m.chat_failed,
    offline: m.chat_failed,
    storage_full: m.chat_storage_full,
    unusable: m.chat_image_unusable,
  }

  const REJECTED: Partial<Record<RejectReason, Problem>> = {
    storage_full: 'storage_full',
    unavailable: 'offline',
  }

  const BOTTOM_SLACK = 40
  const OLDER_TRIGGER = 300
  const INPUT_MAX_HEIGHT = 160
  const QUIET_MOMENT = 15_000
  const READ_INTERVAL = 1000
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
  const contents = new SvelteMap<string, Content>()
  const names = new SvelteMap<string, OpenedNames>()
  const icons = new SvelteMap<string, { version: number, url: string }>()
  let loadingIcons = Promise.resolve()
  const emojis = new SvelteMap<string, string | undefined>()
  let key: CryptoKey | undefined
  let connection: ChatConnection | undefined
  let queue = Promise.resolve()
  let sealing = Promise.resolve()
  let uploading = Promise.resolve()

  let root = $state<HTMLElement>()
  let list = $state<HTMLElement>()
  let input = $state<HTMLTextAreaElement>()
  let picker = $state<HTMLInputElement>()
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
  let greetings = $state(0)
  let menu = $state<Menu>()
  let notice = $state<string>()
  let viewed = $state.raw<{ picture: Picture, label: string }>()
  let entry: Prepared<AuthOptionsResponse> | undefined
  let outdated = false
  let choosing = false
  const presence = watchPresence(settle)
  const tellRead = paced(READ_INTERVAL, () => connection?.send({ t: 'read', seq: readSeq }))

  const count = $derived(textLength(draft.normalize('NFC').replace(/\r\n?/g, '\n').trim()))
  const sendable = $derived(count > 0 && count <= MESSAGE_TEXT_MAX_LENGTH)
  const alone = $derived(members.filter(member => member.status === 'active').length === 1)

  function contentKey({ sender, id }: { sender: string | null, id: string }): string {
    return `${sender}.${id}`
  }

  function reactionKey({ id }: ChatMessage, { userId, body }: Reaction): string {
    return `${userId}.${id}.${body}`
  }

  function grouped(message: ChatMessage): ReactionGroup[] {
    const groups: ReactionGroup[] = []
    for (const reaction of message.reactions) {
      const emoji = emojis.get(reactionKey(message, reaction))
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

  function systemText(kind: SystemKind, target: string | null | undefined, at: number): string | undefined {
    if (isDeletionNotice(kind))
      return deletionText(kind, deletionTime(kind, at))
    const known = target
      ? names.get(target)
      : undefined
    return Object.hasOwn(SYSTEM_TEXT, kind)
      ? SYSTEM_TEXT[kind]({ name: (known && fullName(known)) ?? m.chat_a_member() })
      : undefined
  }

  function rowImage(id: string, sender: string, at: number, info: ImageInfo | undefined): RowImage {
    return {
      picture: info && { id, sender, type: info.type },
      ratio: info
        ? Math.min(2, Math.max(0.5, info.width / info.height))
        : 1,
      label: imageLabel(at),
    }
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
      text?: string
      image?: RowImage
      written?: number
      problem?: Problem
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
          key: `day ${entry.id}`,
          label: dayFormat.format(date),
        })
      }
      if (entry.kind !== undefined && !isContent(entry.kind)) {
        const text = systemText(entry.kind, entry.target, entry.at)
        previous = undefined
        if (text)
          result.push({ kind: 'system', key: entry.id, text })
        return
      }
      const sender = entry.sender ?? ''
      const known = names.get(sender)
      const shown = known && shownNames(known)
      result.push({
        kind: 'message',
        key: entry.id,
        mine,
        name: mine || previous === entry.sender
          ? undefined
          : shown?.name ?? m.member_unnamed(),
        username: shown?.username,
        sender,
        label: shown?.name,
        icon: icons.get(sender)?.url,
        suspended: byId.get(sender)?.status === 'suspended',
        text: entry.text,
        image: entry.image,
        time: timeFormat.format(date),
        written: entry.written !== undefined && Math.abs(entry.at - entry.written) > DELIVERY_TOLERANCE
          ? m.chat_written({
            date: formatMoment(entry.written),
          })
          : undefined,
        state: entry.state,
        problem: entry.problem,
        deleted: entry.deleted ?? null,
        canReact: entry.state === 'sent' && !entry.deleted,
        canDelete: entry.state === 'sent' && !entry.deleted && (mine || session.admin),
        reactions: entry.reactions ?? [],
        reacted: entry.reactions?.find(item => item.mine)?.emoji,
      })
      previous = entry.sender
    }

    for (const message of timeline.messages) {
      const content = contents.get(contentKey(message))
      add({
        id: message.id,
        seq: message.seq,
        sender: message.sender,
        at: message.sentAt,
        written: content?.at,
        text: content?.text,
        image: content?.image && message.sender !== null
          ? rowImage(message.id, message.sender, message.sentAt, content.image)
          : undefined,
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
        text: item.kind === 'text'
          ? item.text
          : undefined,
        image: item.kind === 'image'
          ? rowImage(item.id, session.userId, item.at, item.info)
          : undefined,
        problem: item.problem,
        state: item.problem
          ? 'failed'
          : 'sending',
      })
    }
    return result
  })

  async function revealReactions(roomKey: CryptoKey, message: ChatMessage) {
    await Promise.all(message.reactions.map(async (reaction) => {
      const known = reactionKey(message, reaction)
      if (emojis.has(known))
        return
      let emoji: string | undefined
      try {
        emoji = await openReaction(roomKey, { roomId, userId: reaction.userId, messageId: message.id }, reaction.body)
      }
      catch {}
      emojis.set(known, emoji)
    }))
  }

  async function openedContent(roomKey: CryptoKey, kind: MessageKind, binding: MessageBinding, body: string): Promise<Content> {
    try {
      return kind === 'image'
        ? {
          body,
          ...await openImageInfo(roomKey, binding, body),
        }
        : {
          body,
          ...await openMessage(roomKey, binding, body),
        }
    }
    catch {
      return { body }
    }
  }

  async function reveal(messages: ChatMessage[]) {
    const roomKey = key
    if (!roomKey)
      return
    await Promise.all(messages.map(async (message) => {
      const { id, sender, kind, body } = message
      if (!isContent(kind) || sender === null)
        return
      await revealReactions(roomKey, message)
      const known = contentKey(message)
      if (body === null) {
        contents.delete(known)
        if (kind === 'image')
          dropImage(id, sender)
      }
      else if (contents.get(known)?.body !== body) {
        contents.set(known, await openedContent(roomKey, kind, { roomId, sender, id }, body))
      }
    }))
  }

  function dropImage(id: string, sender: string) {
    thumbnails.forget({ id, sender })
    if (viewed?.picture.id === id)
      viewed = undefined
    onImageRemoved(id)
  }

  async function revealNames(current: ChatMember[]) {
    const roomKey = key
    if (!roomKey)
      return
    await Promise.all(current.map(async member =>
      names.set(member.userId, await openNames(roomKey, roomId, member))))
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
          const image = await openPortrait(roomKey, { roomId, userId }, reply.icon)
          dropIcon(userId)
          icons.set(userId, {
            version: reply.version,
            url: URL.createObjectURL(image),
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

  function keepOnly(opened: SvelteMap<string, unknown>, keys: string[]) {
    const wanted = new Set(keys)
    for (const key of [
      ...opened.keys(),
    ]) {
      if (!wanted.has(key))
        opened.delete(key)
    }
  }

  async function dropOlder() {
    if (!timeline || !atBottom || !isLong(timeline))
      return
    timeline = latestOf(timeline)
    const { messages } = timeline
    keepOnly(contents, messages.map(contentKey))
    keepOnly(emojis, messages.flatMap(message => message.reactions.map(reaction => reactionKey(message, reaction))))
    if (unreadFrom !== undefined && unreadFrom < messages[0]!.seq)
      unreadFrom = undefined
    if (menu && !messages.some(({ id }) => id === menu?.id))
      menu = undefined
    await tick()
    toBottom()
  }

  function settle() {
    if (!list || !timeline)
      return
    atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < BOTTOM_SLACK
    if (atBottom && isLong(timeline))
      queue = queue.then(dropOlder).catch((error: unknown) => console.error(error))
    const first = timeline.messages[0]
    if (first && timeline.more && !loadingOlder && list.scrollTop < OLDER_TRIGGER)
      loadingOlder = connection?.send({ t: 'history', before: first.seq }) ?? false
    const last = timeline.messages.at(-1)
    if (last && last.seq > readSeq && atBottom && !hidden && presence.present()) {
      readSeq = last.seq
      unread = 0
      tellRead.call()
    }
  }

  function showRole(current: ChatMember[]) {
    const me = current.find(member => member.userId === session.userId)
    if (me && me.admin !== session.admin)
      onRole(me.admin)
  }

  function moveOn() {
    const busy = choosing || menu || viewed || draft !== '' || outgoing.length > 0 || getSelection()?.type === 'Range'
    if (outdated && visible && !hidden && atBottom && !busy && presence.untouchedFor() > QUIET_MOMENT)
      refresh()
  }

  async function handle(frame: ServerFrame) {
    if (frame.t === 'hello') {
      if (frame.userId !== session.userId) {
        onEnded('moved')
        return
      }
      outdated = isOutdated(frame.build)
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
      greetings++
      loadingOlder = false
      if (fresh) {
        unreadFrom = frame.unread > 0
          ? frame.readSeq
          : undefined
      }
      const stored = new Set(timeline.messages.map(message => message.id))
      outgoing = outgoing.filter(item => !stored.has(item.id) && !(item.kind === 'image' && item.stored))
      for (const item of outgoing) {
        if (item.kind === 'text' && !item.problem)
          send(item)
        else if (item.problem === 'offline')
          retry(item.id)
      }
      thumbnails.retry()
      if (frame.reset || frame.messages.some(message => message.kind === 'image'))
        onImageArrived()
      showRole(frame.members)
      onRoomName(frame.roomName)
      await tick()
      const marker = fresh
        ? list?.querySelector('[data-unread]')
        : undefined
      if (marker)
        marker.scrollIntoView({ block: 'start' })
      else if (fresh || stick)
        toBottom()
      settle()
      moveOn()
      return
    }
    if (frame.t === 'room')
      onRoomName(frame.name)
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
      if (isNew && message.kind === 'image')
        onImageArrived()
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
      if (outgoing.some(item => item.id === frame.id))
        change(frame.id, { problem: REJECTED[frame.reason] ?? 'refused' })
      else if (frame.reason === 'storage_full')
        notice = m.chat_storage_full()
      else if (frame.reason === 'unavailable')
        notice = m.error_generic()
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

  function change(id: string, update: Partial<Omit<OutgoingImage, 'kind' | 'id'>>) {
    outgoing = outgoing.map(item => item.id === id
      ? {
        ...item,
        ...update,
      }
      : item)
  }

  function send({ id, body, preview }: OutgoingText) {
    connection?.send({ t: 'send', id, body, preview })
  }

  async function post(roomKey: CryptoKey, text: string) {
    const id = randomToken(16)
    const binding = { roomId, sender: session.userId, id }
    const at = Date.now()
    const item: OutgoingText = {
      kind: 'text',
      id,
      at,
      body: await sealMessage(roomKey, binding, { text, at }),
      preview: await sealPreview(roomKey, binding, { text, at }),
      text,
    }
    outgoing = [
      ...outgoing,
      item,
    ]
    send(item)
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
    notice = undefined
    sealing = sealing.then(() => post(roomKey, text)).catch((error: unknown) => console.error(error))
    input?.focus()
    void tick().then(resize)
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing)
      submit()
  }

  async function prepareUpload(roomKey: CryptoKey, item: OutgoingImage): Promise<SealedImage> {
    const prepared = await prepareImage(item.file)
    thumbnails.put({ id: item.id, sender: session.userId }, prepared.thumbnail)
    change(item.id, { info: prepared.info })
    void tick().then(() => {
      if (atBottom)
        toBottom()
    })
    const sealed = await sealPrepared(roomKey, { roomId, sender: session.userId, id: item.id }, prepared, item.at)
    change(item.id, { sealed })
    return sealed
  }

  async function upload(id: string) {
    const item = outgoing.find(item => item.id === id)
    const roomKey = key
    if (item?.kind !== 'image' || !roomKey)
      return
    let sealed = item.sealed
    try {
      sealed ??= await prepareUpload(roomKey, item)
    }
    catch {
      change(id, { problem: 'unusable' })
      return
    }
    try {
      await sendImage(id, sealed)
      change(id, { stored: true })
    }
    catch (error) {
      change(id, {
        problem: errorCode(error) === 'storage_full'
          ? 'storage_full'
          : refusedForGood(error)
          ? 'refused'
          : 'offline',
      })
    }
  }

  function enqueue(id: string) {
    uploading = uploading.then(() => upload(id)).catch((error: unknown) => console.error(error))
  }

  function openPicker() {
    choosing = true
    picker?.click()
  }

  function chooseImages() {
    choosing = false
    const files = [
      ...picker?.files ?? [],
    ]
    if (picker)
      picker.value = ''
    if (files.length === 0 || !key)
      return
    notice = undefined
    const added = files.map((file): OutgoingImage => ({
      kind: 'image',
      id: randomToken(16),
      at: Date.now(),
      file,
    }))
    outgoing = [
      ...outgoing,
      ...added,
    ]
    for (const { id } of added)
      enqueue(id)
    void tick().then(toBottom)
  }

  function retry(id: string) {
    const item = outgoing.find(item => item.id === id)
    if (!item)
      return
    change(id, { problem: undefined })
    if (item.kind === 'image')
      enqueue(id)
    else
      send(item)
  }

  async function react(id: string, emoji: string, mine: boolean) {
    menu = undefined
    notice = undefined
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
      await deleteMessages([id])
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

  function view(image: RowImage | undefined) {
    if (image?.picture)
      viewed = { picture: image.picture, label: image.label }
  }

  function discard(id: string) {
    thumbnails.forget({ id, sender: session.userId })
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
    if (greetings > 0)
      showUnread(unread).catch((error: unknown) => console.error(error))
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
    const seen = () => {
      visible = document.visibilityState === 'visible'
      if (!visible)
        tellRead.flush()
      moveOn()
    }
    const rounds = setInterval(moveOn, QUIET_MOMENT)

    void loadMasterKey(roomId, session.userId).then((stored) => {
      if (closed)
        return
      if (!stored) {
        onEnded('moved')
        return
      }
      key = stored
      connection = openConnection({
        roomId,
        member: session.userId,
        rev: () => timeline?.rev ?? 0,
        onFrame: (frame) => {
          queue = queue.then(() => handle(frame)).catch((error: unknown) => console.error(error))
        },
        onState: state => link = state,
        onEnded,
      })
    })
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    document.addEventListener('visibilitychange', seen)
    fit()

    return () => {
      closed = true
      clearInterval(rounds)
      presence.stop()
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

{#snippet text(whole: string)}{#each pieces(whole) as piece, index (index)}{piece}{/each}{/snippet}

<div class={[
  'chat',
  { hidden },
]} inert={hidden} data-testid='home' data-link={link} bind:this={root}>
  <header>
    <h1 data-testid='room-name'>{session.roomName}</h1>
    <button type='button' class='secondary icon' aria-label={m.images_title()} data-testid='open-images' onclick={onImages}>
      <svg viewBox='0 0 24 24' aria-hidden='true'>
        <rect x='3' y='5' width='18' height='14' rx='2' />
        <circle cx='8.5' cy='10' r='1.5' />
        <path d='m4 17 5-4 3 2.5 4-4.5 4 4' />
      </svg>
    </button>
    {#if session.admin}
      <button type='button' class='secondary' data-testid='open-admin' onclick={onAdmin}>{m.chat_manage()}</button>
    {/if}
    <button type='button' class='secondary' data-testid='open-settings' onclick={onSettings}>{m.home_settings()}</button>
  </header>

  <div class='banners'>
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
    {#if timeline}
      {@render offer()}
    {/if}
  </div>

  <div class='body'>
    <div class='list' role='log' aria-label={m.chat_log()} data-testid='messages' data-scroller bind:this={list} onscroll={settle}>
      {#if !timeline}
        <p class='note' data-testid='chat-loading'>{m.loading()}</p>
      {:else if rows.length === 0}
        <div class='note' data-testid='chat-empty'>
          {#if alone && session.admin}
            <p>{m.chat_alone()}</p>
            <button type='button' class='secondary' data-testid='invite-people' onclick={onAdmin}>{m.chat_invite()}</button>
          {:else}
            <p>{m.chat_empty()}</p>
          {/if}
        </div>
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
                    <span class='name'>{row.name}</span>
                    {#if row.username}
                      <span data-testid='message-username'>{row.username}</span>
                    {/if}
                    {#if row.suspended}
                      <span class='status'>{m.member_suspended()}</span>
                    {/if}
                  </p>
                {/if}
                <div class='line'>
                  {#if row.deleted}
                    <p class='bubble unreadable' data-testid='message-text' data-deleted={row.deleted}>
                      {row.deleted === 'admin'
                        ? m.chat_deleted_by_admin()
                        : m.chat_unsent()}
                    </p>
                  {:else if row.image}
                    <button
                      type='button'
                      class='image'
                      style:--ratio={row.image.ratio}
                      aria-label={row.image.label}
                      disabled={!row.image.picture}
                      data-testid='message-image'
                      onclick={() => view(row.image)}
                    >
                      {#if row.image.picture}
                        <Thumbnail {thumbnails} picture={row.image.picture} />
                      {/if}
                    </button>
                  {:else if row.text === undefined}
                    <p class='bubble unreadable' data-testid='message-text'>{m.chat_unreadable()}</p>
                  {:else}
                    <p class='bubble' data-testid='message-text'>{#each linkify(row.text) as part, index (index)}{#if part.href}<a href={part.href} target='_blank' rel='noopener noreferrer'>{@render text(part.text)}</a>{:else}{@render text(part.text)}{/if}{/each}</p>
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
                {#if row.written}
                  <p class='meta' data-testid='message-written'>{row.written}</p>
                {/if}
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
                {#if row.problem}
                  <p class='failed' role='alert' data-testid='message-problem'>
                    <span>{PROBLEM_TEXT[row.problem]()}</span>
                    {#if row.problem === 'offline' || row.problem === 'storage_full'}
                      <button type='button' class='secondary' data-testid='retry' onclick={() => retry(row.key)}>{m.chat_retry()}</button>
                    {/if}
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
    {#if notice}
      <p class='notice' role='alert' data-testid='chat-notice'>{notice}</p>
    {/if}
    <input type='file' accept='image/*' multiple hidden bind:this={picker} data-testid='image-input' onchange={chooseImages} oncancel={() => choosing = false} />
    <button type='button' class='secondary icon' aria-label={m.chat_send_images()} disabled={!timeline} data-testid='choose-images' onclick={openPicker}>
      <svg viewBox='0 0 24 24' aria-hidden='true'>
        <path d='M12 5v14M5 12h14' />
      </svg>
    </button>
    <div class='field'>
      <textarea
        rows='1'
        autocomplete='off'
        spellcheck='false'
        writingsuggestions='false'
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

{#if viewed}
  <Viewer {roomId} {thumbnails} picture={viewed.picture} label={viewed.label} onClose={() => viewed = undefined} />
{/if}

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

  button.icon {
    display: grid;
    flex: none;
    place-items: center;
    width: 2.75rem;
    padding: 0;
  }

  .icon svg {
    width: 1.375rem;
    height: 1.375rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .banners {
    grid-row: 2;
  }

  .banner {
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

  .note button {
    margin: 0.75rem auto 0;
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
    display: flex;
    flex-wrap: wrap;
    gap: 0 0.5rem;
    margin: 0.5rem 0 0.125rem;
    color: var(--color-text-muted);
    font-size: 0.75rem;
    overflow-wrap: anywhere;
  }

  .name {
    color: var(--color-text);
    font-weight: 600;
  }

  .status {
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
    background: var(--color-fill);
    color: var(--color-on-fill);
  }

  .bubble a {
    color: inherit;
    text-decoration: underline;
    direction: ltr;
    unicode-bidi: isolate;
  }

  .bubble.unreadable {
    border: 1px dashed var(--color-border);
    background: transparent;
    color: var(--color-text-muted);
    font-size: 0.875rem;
  }

  .image {
    flex: none;
    width: min(60vw, 15rem, calc(18rem * var(--ratio)));
    min-height: 0;
    aspect-ratio: var(--ratio);
    padding: 0;
    overflow: hidden;
    border: 1px solid var(--color-border);
    border-radius: 1rem;
    background: var(--color-surface);
  }

  .image:disabled {
    opacity: 1;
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
    flex-wrap: wrap;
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
    background: var(--color-fill);
    color: var(--color-on-fill);
    font-size: 0.75rem;
  }

  .composer {
    grid-row: 4;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: flex-end;
    padding: 0.5rem 0.75rem;
    padding-bottom: max(0.5rem, env(safe-area-inset-bottom));
    border-top: 1px solid var(--color-border);
  }

  .notice {
    flex: 0 0 100%;
    color: var(--color-danger);
    font-size: 0.875rem;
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

  .composer button.icon {
    width: 2.75rem;
    padding: 0;
  }
</style>
