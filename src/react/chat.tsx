/**
 * Issue #439 — `<GritosChat />`: the OPTIONAL minimal chat component for
 * rapid prototyping (the issue's "unstyled/lightly styled" tier). One room
 * name in, a working chat out: auto-join on mount, auto-leave on unmount,
 * live feed, typing-presence count in the header, a composer.
 *
 * It is a THIN composition of the public hooks (useGritosRoom /
 * useGritosMessages / useGritosPresence) — no extra client wiring, no
 * i18n, no design-system dependency. Styling is inline style objects over
 * the SPA's theme tokens (`--gritos-*`, with standalone fallbacks), so it
 * blends into a Gritos-themed host out of the box and stays legible
 * anywhere else; `className`/`style` pass through for real theming and the
 * `renderMessage` slot replaces the built-in row renderer.
 *
 * Lifecycle contract: `roomName` (and `options`) are read ONCE per mount —
 * a prototype does not re-join on a prop flip; remount to switch rooms.
 * Under StrictMode the mount → unmount → mount cycle joins, leaves and
 * re-joins: `useGritosRoom().leave()` awaits the in-flight join before
 * leaving, so no duplicate swarm and no stranded room (pinned by tests).
 *
 * This component rides the package entry (it pulls only core hooks — no
 * capability module), so `import { GritosChat } from '@gritos/react'` is
 * the whole setup.
 */

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import type { JoinRoomOptions, Message } from '@gritos/core'
import { useClientOrNull, useGritosMessages, useGritosPresence, useGritosRoom } from './hooks'

/** The props of `<GritosChat />` (see the module docblock). */
export interface GritosChatProps {
  /** The room to join (the `useGritosRoom` name — read once per mount). */
  readonly roomName: string
  /** The join options (`mode`/`password`/`passphrase`), read once per mount. */
  readonly options?: JoinRoomOptions
  /** Header title. Default: `#<roomName>`. */
  readonly title?: string
  /** Composer placeholder. Default: `'Message'`. */
  readonly placeholder?: string
  /** `false` renders the shell without joining (default `true`). */
  readonly autoJoin?: boolean
  /** className for the root element (theme pass-through). */
  readonly className?: string
  /** style for the root element (theme pass-through). */
  readonly style?: CSSProperties
  /**
   * The message-row slot: replaces the built-in renderer (nick + text).
   * Receives every feed row; return the ReactNode to render for it.
   */
  readonly renderMessage?: (message: Message) => ReactNode
}

/** How long the composer keeps the typing signal warm without keystrokes. */
const TYPING_REFRESH_MS = 2_000

/** The theme-token style sheet of the component (standalone fallbacks). */
const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    height: '100%',
    fontFamily: 'var(--gritos-font, system-ui, sans-serif)',
    background: 'var(--gritos-bg, #fafaf9)',
    color: 'var(--gritos-text, #1c1917)',
    border: '1px solid var(--gritos-border, #e7e5e4)',
    borderRadius: 'var(--gritos-radius, 10px)',
    overflow: 'hidden',
  } satisfies CSSProperties,
  header: {
    display: 'flex',
    alignItems: 'baseline',
    gap: 8,
    padding: '8px 12px',
    borderBottom: '1px solid var(--gritos-border, #e7e5e4)',
    background: 'var(--gritos-surface, #ffffff)',
    fontSize: 14,
    fontWeight: 600,
  } satisfies CSSProperties,
  headerMeta: {
    marginLeft: 'auto',
    fontSize: 12,
    fontWeight: 400,
    color: 'var(--gritos-text-muted, #6f6a65)',
  } satisfies CSSProperties,
  feed: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '8px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    listStyle: 'none',
    margin: 0,
  } satisfies CSSProperties,
  row: {
    display: 'flex',
    flexDirection: 'column',
    maxWidth: '80%',
    padding: '6px 10px',
    borderRadius: 10,
    fontSize: 14,
    lineHeight: 1.35,
    background: 'var(--gritos-bubble-other, #ffffff)',
    border: '1px solid var(--gritos-bubble-other-border, #e7e5e4)',
  } satisfies CSSProperties,
  rowOwn: {
    alignSelf: 'flex-end',
    background: 'var(--gritos-bubble-own, #fff3e8)',
    border: '1px solid var(--gritos-bubble-own-border, #f2d8c2)',
  } satisfies CSSProperties,
  nick: {
    fontSize: 11,
    color: 'var(--gritos-text-muted, #6f6a65)',
  } satisfies CSSProperties,
  systemRow: {
    alignSelf: 'center',
    fontSize: 11,
    color: 'var(--gritos-text-muted, #6f6a65)',
    background: 'transparent',
    border: 'none',
    padding: '2px 0',
  } satisfies CSSProperties,
  error: {
    padding: '4px 12px',
    fontSize: 12,
    color: 'var(--gritos-danger, #dc2626)',
  } satisfies CSSProperties,
  composer: {
    display: 'flex',
    gap: 8,
    padding: 8,
    borderTop: '1px solid var(--gritos-border, #e7e5e4)',
    background: 'var(--gritos-surface, #ffffff)',
  } satisfies CSSProperties,
  input: {
    flex: 1,
    minWidth: 0,
    padding: '6px 10px',
    fontSize: 14,
    color: 'inherit',
    background: 'var(--gritos-bg, #fafaf9)',
    border: '1px solid var(--gritos-border, #e7e5e4)',
    borderRadius: 8,
    outline: 'none',
  } satisfies CSSProperties,
  send: {
    padding: '6px 14px',
    fontSize: 14,
    color: 'var(--gritos-accent-text, #fffbeb)',
    background: 'var(--gritos-accent, #c2410c)',
    border: 'none',
    borderRadius: 8,
    cursor: 'pointer',
  } satisfies CSSProperties,
}

/** The built-in message row (the `renderMessage` slot's default). */
function MessageRow({ message }: { readonly message: Message }) {
  if (message.kind === 'system') {
    return (
      <li style={{ ...styles.row, ...styles.systemRow }}>{message.text}</li>
    )
  }
  // Own echoes carry authorId 'self' (the engine's local convention); the
  // built-in row renders the author nick on peer rows only.
  const own = message.authorId === 'self'
  return (
    <li style={{ ...styles.row, ...(own ? styles.rowOwn : {}) }}>
      {own ? null : <span style={styles.nick}>{message.authorNick}</span>}
      <span>{message.text}</span>
    </li>
  )
}

/** The slot indirection (keeps the feed map body legible above). */
function MessageSlot({
  message,
  render,
}: {
  readonly message: Message
  readonly render: (message: Message) => ReactNode
}) {
  return <>{render(message)}</>
}

/**
 * The minimal prototype chat (see the module docblock). Requires a
 * `<GritosProvider>` ancestor (config- or client-owned).
 */
export function GritosChat({
  roomName,
  options,
  title,
  placeholder = 'Message',
  autoJoin = true,
  className,
  style,
  renderMessage,
}: GritosChatProps) {
  const room = useGritosRoom(roomName, options)
  const messages = useGritosMessages(room.roomId ?? '')
  const presence = useGritosPresence(room.roomId ?? '')
  const client = useClientOrNull()
  const [draft, setDraft] = useState('')

  // The latest room actions for the auto-join effect (refs are synced in
  // an effect, never during render; the join/leave identities churn with
  // the options literal, so the effect keys on the CLIENT instead).
  const joinRef = useRef(room.join)
  const leaveRef = useRef(room.leave)
  useEffect(() => {
    joinRef.current = room.join
    leaveRef.current = room.leave
  }, [room.join, room.leave])

  useEffect(() => {
    if (!autoJoin || client === null) return
    void joinRef.current().catch(() => {})
    // The unmount (or client-swap) leave: awaits any in-flight join first
    // (the hook's sequencing), so StrictMode's cycle can never strand a
    // room. Runs after the provider's own effect (children mount last),
    // which is why the client gate is the same commit's precondition.
    return () => {
      void leaveRef.current()
    }
  }, [autoJoin, client])

  // The typing signal: a warm-keeper (periodic true while composing) plus
  // the clear on send/unmount — the same shape as the SPA's composer, with
  // no per-keystroke wire spam.
  const typingRef = useRef(false)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const setTypingRef = useRef(presence.setTyping)
  useEffect(() => {
    setTypingRef.current = presence.setTyping
  }, [presence.setTyping])
  useEffect(() => {
    return () => {
      if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current)
      if (typingRef.current) {
        typingRef.current = false
        // Best-effort clear: the provider's cleanup (which destroys the
        // client) runs BEFORE this child's cleanup in React's unmount
        // order — a dead client must never crash the tree's teardown (the
        // engine closes every swarm either way).
        try {
          setTypingRef.current(false)
        } catch {
          // The client was already destroyed — nothing to clear on the wire.
        }
      }
    }
  }, [])
  const noteTyping = (composing: boolean): void => {
    if (composing && !typingRef.current) {
      typingRef.current = true
      presence.setTyping(true)
    }
    if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current)
    if (composing) {
      typingTimerRef.current = setTimeout(() => {
        if (typingRef.current) {
          typingRef.current = false
          setTypingRef.current(false)
        }
      }, TYPING_REFRESH_MS)
    }
  }

  const send = (): void => {
    const text = draft.trim()
    if (text === '') return
    messages.send(text)
    setDraft('')
    noteTyping(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const statusLabel =
    room.status === 'idle' ? 'idle' : room.status === 'connected' ? 'connected' : room.status

  return (
    <div className={className} style={{ ...styles.root, ...style }}>
      <div style={styles.header}>
        <span>{title ?? `#${roomName}`}</span>
        <span style={styles.headerMeta}>
          {statusLabel}
          {presence.peers.length > 0
            ? ` · ${presence.peers.length} peer${presence.peers.length === 1 ? '' : 's'}`
            : ''}
          {presence.typingPeers.length > 0 ? ' · typing…' : ''}
        </span>
      </div>
      {room.error !== null ? <div style={styles.error}>error: {room.error.code}</div> : null}
      <ul style={styles.feed}>
        {messages.messages.map((message) =>
          renderMessage !== undefined ? (
            <MessageSlot key={message.id} message={message} render={renderMessage} />
          ) : (
            <MessageRow key={message.id} message={message} />
          ),
        )}
      </ul>
      <div style={styles.composer}>
        <input
          style={styles.input}
          value={draft}
          placeholder={placeholder}
          aria-label={`Message #${roomName}`}
          onChange={(event) => {
            setDraft(event.target.value)
            noteTyping(event.target.value !== '')
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          style={styles.send}
          onClick={send}
          disabled={room.status === 'idle'}
        >
          Send
        </button>
      </div>
    </div>
  )
}
