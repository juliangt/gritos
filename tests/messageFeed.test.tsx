// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { getSelfPeerId } from '../src/lib/p2p/roomManager'
import { MESSAGE_CAP, type Message, type Peer } from '../src/stores/useAppStore'
import { useAppStore } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * RF-03 regression (validation audit): once the 500-message FIFO cap is
 * reached the feed length no longer grows, so the arrival detection must
 * key on the first/last ids. Otherwise auto-scroll and the
 * '↓ N new messages' counter die in exactly the long-room scenario the
 * cap was designed for.
 */

function makeMessages(count: number, startIndex = 0): Message[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${startIndex + index}`,
    roomId: 'room-1',
    authorId: 'peer-1',
    authorNick: 'luna-cauta',
    text: `hola ${startIndex + index}`,
    ts: 1_760_000_000_000 + startIndex + index,
    encrypted: false,
    status: 'delivered',
    kind: 'user',
  }))
}

/** A capped append: same length, one message in at the tail, one out at the head. */
function cappedAppend(messages: Message[], tag: number): Message[] {
  const tail: Message = {
    ...messages[messages.length - 1]!,
    id: `new-${tag}`,
    text: `new message ${tag}`,
  }
  const next = [...messages, tail]
  return next.length > MESSAGE_CAP ? next.slice(next.length - MESSAGE_CAP) : next
}

function scrollTo(el: HTMLElement, scrollTop: number): void {
  Object.defineProperty(el, 'scrollHeight', { value: 1000, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: 400, configurable: true })
  el.scrollTop = scrollTop
  fireEvent.scroll(el)
}

describe('MessageFeed smart scroll past the FIFO cap (RF-03)', () => {
  afterEach(cleanup)

  it('auto-scrolls on a capped append while the user is at the bottom', () => {
    const props = {
      peers: [],
      fifoTrimmed: true,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
    const base = makeMessages(MESSAGE_CAP)
    const { rerender, container } = render(<MessageFeed {...props} messages={base} />)
    const log = container.querySelector('[role="log"]') as HTMLElement
    scrollTo(log, 600) // distance 0 → engaged

    rerender(<MessageFeed {...props} messages={cappedAppend(base, 1)} />)
    expect(log.scrollTop).toBe(1000)
  })

  it('counts capped appends into the new-messages button while scrolled up', () => {
    const props = {
      peers: [],
      fifoTrimmed: true,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
    const base = makeMessages(MESSAGE_CAP)
    const { rerender, container } = render(<MessageFeed {...props} messages={base} />)
    const log = container.querySelector('[role="log"]') as HTMLElement
    scrollTo(log, 100) // distance 500 → disengaged

    const one = cappedAppend(base, 1)
    rerender(<MessageFeed {...props} messages={one} />)
    // Audit C1 — the ↓ glyph of the frozen RF-03 label is the aria-hidden
    // ArrowDownIcon now, so the accessible name is the plain text.
    expect(screen.getByRole('button', { name: '1 new message' })).toBeInTheDocument()

    // A second capped append accumulates.
    rerender(<MessageFeed {...props} messages={cappedAppend(one, 2)} />)
    expect(screen.getByRole('button', { name: '2 new messages' })).toBeInTheDocument()
  })
})

describe('MessageFeed TTL expiry separator (issue #96)', () => {
  afterEach(cleanup)

  it('renders the separator with the accumulated count, mirroring the FIFO line', () => {
    const { container } = render(
      <MessageFeed
        messages={makeMessages(2)}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={2}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    // Same rendering path as the FIFO separator: a muted centered line at
    // the top of the log, above the history.
    const line = screen.getByText('— 2 expired messages —')
    expect(line).toBeInTheDocument()
    expect(line.className).toBe('my-1 text-center text-xs text-muted')
    expect(container.querySelector('[role="log"]')?.firstElementChild).toBe(line)
  })

  it('pluralizes the count exactly like the other feed counters', () => {
    render(
      <MessageFeed
        messages={makeMessages(1)}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={1}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    expect(screen.getByText('— 1 expired message —')).toBeInTheDocument()
  })

  it('renders nothing when no message has expired', () => {
    render(
      <MessageFeed
        messages={makeMessages(1)}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    expect(screen.queryByText(/expired/)).not.toBeInTheDocument()
  })

  it('coexists with the FIFO separator above the history', () => {
    render(
      <MessageFeed
        messages={makeMessages(1)}
        peers={[]}
        fifoTrimmed={true}
        expiredCount={5}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    expect(screen.getByText('— earlier messages discarded —')).toBeInTheDocument()
    expect(screen.getByText('— 5 expired messages —')).toBeInTheDocument()
  })
})

describe('MessageItem mute affordance (issue #95)', () => {
  const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'
  const CANONICAL_FP = 'A31F09BC77D24E5A0F1E2D3C4B5A6978'

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
  })

  afterEach(cleanup)

  function authorPeer(fingerprint: string | null): Peer[] {
    return [{ id: 'peer-1', nickname: 'luna-cauta', fingerprint, latencyMs: 42, degraded: false }]
  }

  it('offers Mute @nick and mutes by the author fingerprint', () => {
    render(
      <MessageFeed
        messages={makeMessages(1)}
        peers={authorPeer(PEER_FP)}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    // The affordance is reachable by its accessible name (RNF-05).
    fireEvent.click(screen.getByRole('button', { name: 'Mute @luna-cauta' }))

    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([CANONICAL_FP])
    // No active room (the feed is rendered standalone): the local system
    // line is skipped silently, and nothing else leaks into any store room.
    expect(Object.keys(useAppStore.getState().rooms)).toHaveLength(0)
  })

  it('offers no mute affordance on own rows or fingerprint-less authors', () => {
    const ownMessage: Message = { ...makeMessages(1)[0]!, authorId: 'self' }
    const { rerender } = render(
      <MessageFeed
        messages={[ownMessage]}
        peers={authorPeer(PEER_FP)}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    expect(screen.queryByRole('button', { name: 'Mute @luna-cauta' })).not.toBeInTheDocument()

    // The author is visible but has not announced keys yet: nothing to key
    // the mute on, so no affordance. Issue #149 — a keyless peer stays in
    // this state permanently (its self-declared presence fp never lands on
    // the entry), so a declared fingerprint is never muteable here.
    rerender(
      <MessageFeed
        messages={makeMessages(1)}
        peers={authorPeer(null)}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    expect(screen.queryByRole('button', { name: 'Mute @luna-cauta' })).not.toBeInTheDocument()
  })
})

describe('MessageItem reactions through the real manager toggle (issue #98)', () => {
  const FEED_PEERS: Peer[] = [
    { id: 'peer-1', nickname: 'luna-cauta', fingerprint: null, latencyMs: 42, degraded: false },
  ]
  const FEED_PROPS = {
    peers: FEED_PEERS,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    ariaLabel: 'feed',
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  /** Seeds the store room the manager's toggleReaction reads and writes. */
  function seedRoom(messages: Message[]): void {
    useAppStore.getState().upsertRoom({
      id: 'room-1',
      name: 'lobby',
      hasPassword: false,
      status: 'connected',
      peers: [],
      messages,
      typing: {},
      unread: 0,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      historyAskDismissed: false,
    })
  }

  function storedMessages(): Message[] {
    return useAppStore.getState().rooms['room-1']!.messages
  }

  it('clicking a chip toggles the own reaction on and off', () => {
    const selfId = getSelfPeerId()
    seedRoom([{ ...makeMessages(1)[0]!, reactions: { '👍': ['peer-1'] } }])
    const { rerender } = render(<MessageFeed {...FEED_PROPS} messages={storedMessages()} />)

    // The local optimistic toggle lands in the store with the session's own
    // peerId even with no connection (cosmetic class: the toggle stands).
    fireEvent.click(screen.getByRole('button', { name: '👍 1' }))
    expect(storedMessages()[0]!.reactions?.['👍']).toEqual(['peer-1', selfId])

    rerender(<MessageFeed {...FEED_PROPS} messages={storedMessages()} />)
    expect(screen.getByRole('button', { name: '👍 2' })).toHaveAttribute('aria-pressed', 'true')

    // Second click on the same chip unreacts (the manager reads the live
    // direction from state).
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }))
    expect(storedMessages()[0]!.reactions?.['👍']).toEqual(['peer-1'])
  })

  it('the quick-pick adds the own reaction to the message', () => {
    const selfId = getSelfPeerId()
    seedRoom(makeMessages(1))
    const { rerender } = render(<MessageFeed {...FEED_PROPS} messages={storedMessages()} />)

    fireEvent.click(screen.getByRole('button', { name: 'React' }))
    fireEvent.click(screen.getByRole('button', { name: 'React with 🎉' }))

    expect(storedMessages()[0]!.reactions?.['🎉']).toEqual([selfId])
    rerender(<MessageFeed {...FEED_PROPS} messages={storedMessages()} />)
    expect(screen.getByRole('button', { name: '🎉 1' })).toHaveAttribute('aria-pressed', 'true')
  })
})

// ---------------------------------------------------------------------------
// Issue #102 phase 3 — the recovered separator, the dimmed recovered rows
// and the inline history-request card. The separator mirrors the #96
// latched lines; the card is one explicit tap ([Ask] asks, [No]
// declines) and disappears on either choice.
// ---------------------------------------------------------------------------

describe('MessageFeed recovered separator + dimming (issue #102)', () => {
  afterEach(cleanup)

  it('renders the recovered separator above the history while recoveredCount > 0', () => {
    const { container } = render(
      <MessageFeed
        messages={makeMessages(2)}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={3}
        ariaLabel="feed"
      />,
    )
    const line = screen.getByText('— messages recovered from peers —')
    expect(line).toBeInTheDocument()
    // Same rendering path as the FIFO/expired separators: a muted centered
    // line at the top of the log.
    expect(line.className).toBe('my-1 text-center text-xs text-muted')
    expect(container.querySelector('[role="log"]')?.firstElementChild).toBe(line)
  })

  it('renders nothing when no rows were recovered', () => {
    render(
      <MessageFeed
        messages={makeMessages(1)}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    expect(screen.queryByText(/recovered/)).not.toBeInTheDocument()
  })

  it('coexists with the FIFO and expiry separators above the history', () => {
    render(
      <MessageFeed
        messages={makeMessages(1)}
        peers={[]}
        fifoTrimmed={true}
        expiredCount={2}
        recoveredCount={5}
        ariaLabel="feed"
      />,
    )
    expect(screen.getByText('— earlier messages discarded —')).toBeInTheDocument()
    expect(screen.getByText('— 2 expired messages —')).toBeInTheDocument()
    expect(screen.getByText('— messages recovered from peers —')).toBeInTheDocument()
  })

  it('renders recovered rows slightly dimmed and normal rows untouched', () => {
    const recovered = { ...makeMessages(1)[0]!, id: 'rec', recovered: true }
    render(
      <MessageFeed
        messages={[...makeMessages(1), recovered]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={1}
        ariaLabel="feed"
      />,
    )
    const log = screen.getByRole('log')
    const rows = [...log.children].filter((child) => child.tagName === 'DIV')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.className).not.toContain('opacity-70')
    expect(rows[1]?.className).toContain('opacity-70')
  })
})

// ---------------------------------------------------------------------------
// Issue #153 — nickname display authority in the row rendering: the author's
// ANNOUNCED nickname (the peers entry, bound to its transport identity) is
// what renders while the author is present; the per-envelope `nick` is
// display-only and surfaces only for departed authors. Recovered rows carry
// the visible provenance badge.
// ---------------------------------------------------------------------------

describe('MessageItem announced-nickname authority (issue #153)', () => {
  const ALICE: Peer = {
    id: 'peer-alice-1a2b',
    nickname: 'alice',
    fingerprint: null,
    latencyMs: null,
    degraded: false,
  }
  const MALLORY: Peer = {
    id: 'peer-mallory-9c8d',
    nickname: 'mallory',
    fingerprint: null,
    latencyMs: null,
    degraded: false,
  }

  afterEach(cleanup)

  /** A row authored by mallory whose envelope claims `alice` — the issue's
   * spoof. The store keeps the envelope nick (display-only). */
  function spoofedRow(overrides: Partial<Message> = {}): Message {
    return {
      ...makeMessages(1)[0]!,
      authorId: MALLORY.id,
      authorNick: 'alice',
      ...overrides,
    }
  }

  function feedProps(peers: Peer[]) {
    return {
      peers,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  it('renders the announced nickname of a present author, not the envelope nick (the issue reproduction fails)', () => {
    // mallory announces `mallory` and posts an envelope claiming `alice`,
    // with alice PRESENT: the row renders the announced name — never a bare
    // other-peer's name.
    render(<MessageFeed {...feedProps([ALICE, MALLORY])} messages={[spoofedRow()]} />)
    expect(screen.getByText('mallory')).toBeInTheDocument()
    expect(screen.queryByText('alice')).not.toBeInTheDocument()
  })

  it('duplicate announced names keep the RF-06 suffix computed on the announced source', () => {
    // mallory ALSO announces `alice`: both peers share the announced name, so
    // the spoofed row renders the suffix keyed by the AUTHOR's own peerId —
    // it can never pass as alice's bare name.
    const twin = { ...MALLORY, nickname: 'alice' }
    render(<MessageFeed {...feedProps([ALICE, twin])} messages={[spoofedRow()]} />)
    expect(screen.getByText('alice·9c8d')).toBeInTheDocument()
  })

  it('a departed author falls back to the envelope nick (documented display-only fallback)', () => {
    // mallory left: its announced entry is gone, so the row shows the
    // envelope nick — the documented display fallback for departed authors.
    render(<MessageFeed {...feedProps([ALICE])} messages={[spoofedRow()]} />)
    expect(screen.getByText('alice')).toBeInTheDocument()
  })

  it('the mute affordance is labelled with the displayed (announced) nickname', () => {
    const fingerprinted = {
      ...MALLORY,
      fingerprint: 'A31F09BC77D24E5A0F1E2D3C4B5A6978',
    }
    render(
      <MessageFeed
        {...feedProps([ALICE, fingerprinted])}
        messages={[spoofedRow()]}
      />,
    )
    // The row displays `mallory`; the mute button names the same source, not
    // the spoofed envelope nick.
    expect(screen.getByRole('button', { name: 'Mute @mallory' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mute @alice' })).not.toBeInTheDocument()
  })

  it('recovered rows carry a visible provenance badge; ordinary rows do not', () => {
    const recovered = {
      ...spoofedRow({ authorNick: 'mallory' }),
      id: 'rec-1',
      recovered: true,
    }
    render(
      <MessageFeed
        {...feedProps([MALLORY])}
        messages={[...makeMessages(1), recovered]}
        recoveredCount={1}
      />,
    )
    const badge = screen.getByText('recovered')
    expect(badge).toBeInTheDocument()
    // The badge explains the provenance honestly (tooltip/accessible text).
    expect(badge).toHaveAttribute('title', expect.stringContaining('unverified'))
    // Exactly one badge: the ordinary row of the same author carries none —
    // a recovered row can never pass as an ordinary row of the peer it names.
    expect(screen.getAllByText('recovered')).toHaveLength(1)
  })
})

describe('MessageFeed history-request card (issue #102 phase 3)', () => {
  afterEach(cleanup)

  it('renders the offer with both buttons only while the caller passes historyAsk', () => {
    const { rerender } = render(
      <MessageFeed
        messages={[]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
        emptyStateText="Share the room name so others can join."
      />,
    )
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument()

    rerender(
      <MessageFeed
        messages={[]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
        emptyStateText="Share the room name so others can join."
        historyAsk={{ onAsk: () => {}, onDismiss: () => {} }}
      />,
    )
    // The card lives inside the log, next to the empty-state invitation.
    expect(screen.getByRole('region', { name: 'Request recent messages' })).toBeInTheDocument()
    expect(screen.getByText('Ask the room for the latest messages?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'No' })).toBeInTheDocument()
  })

  it('routes [Ask] to onAsk and [No] to onDismiss', () => {
    const onAsk = vi.fn()
    const onDismiss = vi.fn()
    render(
      <MessageFeed
        messages={[]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
        historyAsk={{ onAsk, onDismiss }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(onAsk).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onAsk).toHaveBeenCalledTimes(1) // the tap already happened
  })
})

// ---------------------------------------------------------------------------
// Audit D4 (P1) — an own message used to take three visual lines (measured
// ≈55 px vs ≈39 px for others' one-line rows: nickname + HH:MM, body, then
// the ✓/✓✓ receipt on its own line). Own rows now skip the author line
// entirely and ride the time + receipt as ONE atomic meta cluster INLINE at
// the trailing edge of the body, so a short own message is a single visual
// line. Other-author rows are untouched (grouping is D5).
// ---------------------------------------------------------------------------

describe('MessageItem own-row structure (audit D4)', () => {
  const FEED_PEERS: Peer[] = [
    { id: 'peer-1', nickname: 'luna-cauta', fingerprint: null, latencyMs: 42, degraded: false },
  ]

  function feedProps() {
    return {
      peers: FEED_PEERS,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  function ownRow(overrides: Partial<Message> = {}): Message {
    return { ...makeMessages(1)[0]!, authorId: 'self', ...overrides }
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  it('own rows drop the nickname: no author line renders above the body', () => {
    render(<MessageFeed {...feedProps()} messages={[ownRow()]} />)

    // The nickname is always you — the author slot is not rendered at all
    // (no nickname anywhere on the row, not even as the line's residue).
    expect(screen.queryByText('yo-propio')).not.toBeInTheDocument()

    // The body block is the row's FIRST child: the author line is gone,
    // not just emptied (an emptied flex line would still take vertical
    // space — the measured 55 px → one-line reduction hinges on this).
    const body = screen.getByText('hola 0').closest('div') as HTMLElement
    const row = body.closest('.group') as HTMLElement
    expect(row.firstElementChild).toBe(body)
    // Right alignment and the D3 anchoring context stay untouched.
    expect(row).toHaveClass('relative', 'items-end')
  })

  it('time and receipt render inline at the trailing edge of the body line', () => {
    render(<MessageFeed {...feedProps()} messages={[ownRow()]} />)

    const body = screen.getByText('hola 0').closest('div') as HTMLElement
    const receipt = screen.getByLabelText('delivered')
    const meta = receipt.parentElement as HTMLElement
    const time = meta.querySelector('time')
    expect(time).not.toBeNull()

    // ONE atomic trailing cluster INSIDE the body block (inline flow — no
    // forced extra line), holding the time and the receipt together.
    expect(time!.parentElement).toBe(meta)
    expect(meta.parentElement).toBe(body)
    // Non-wrapping internally: time+receipt never split across lines; the
    // cluster keeps the muted text-xs sizing on the text baseline.
    expect(meta).toHaveClass('inline-flex', 'items-baseline', 'whitespace-nowrap')
    expect(meta).toHaveClass('text-xs', 'text-muted')
    // The body keeps its wrapping bound.
    expect(body).toHaveClass('max-w-[85%]', 'break-words')
  })

  it('receipts keep their aria-labels exactly (pending and delivered)', () => {
    const { rerender } = render(
      <MessageFeed {...feedProps()} messages={[ownRow({ status: 'sent' })]} />,
    )
    expect(screen.getByLabelText('sent, pending receipt').querySelector('svg')).not.toBeNull()

    rerender(<MessageFeed {...feedProps()} messages={[ownRow({ status: 'delivered' })]} />)
    expect(screen.getByLabelText('delivered').querySelector('svg')).not.toBeNull()
  })

  it('a wrapping own body keeps the meta inline after the last word (no extra line)', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          ownRow({ text: 'una respuesta bastante larga que seguro desborda la línea del feed' }),
        ]}
      />,
    )

    // Structural pin: the meta cluster stays a flow child of the body
    // block, so the wrapped text and the cluster share one inline
    // formatting context — the meta flows after the last word instead of
    // being forced onto its own line.
    const body = screen.getByText(/desborda/).closest('div') as HTMLElement
    const meta = screen.getByLabelText('delivered').parentElement as HTMLElement
    expect(meta.parentElement).toBe(body)
  })

  it('other-author rows keep the author line and carry no receipt', () => {
    render(<MessageFeed {...feedProps()} messages={makeMessages(1)} />)

    const row = screen.getByText('hola 0').closest('.group') as HTMLElement
    const authorLine = row.firstElementChild as HTMLElement
    // Nickname + time stay put above the body (D5 grouping is a later item).
    expect(within(authorLine).getByText('luna-cauta')).toBeInTheDocument()
    expect(authorLine.querySelector('time')).not.toBeNull()
    // And others' rows never render the receipt marker.
    expect(screen.queryByLabelText('delivered')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Audit D5 (P2) — consecutive messages of the same author group: MessageFeed
// computes lib/feed's belongsToGroup (same authorId within five minutes,
// same local day, no system line in between) per row and passes `grouped`
// down. A continuation row of another author drops the repeated nickname but
// keeps the VISIBLE HH:MM (the audit's "time on hover" stays optional —
// always-visible times are the simpler, more accessible reading), pulls
// itself 2px up against the feed's 4px gap, and own rows keep the exact D4
// shape. First-of-group rows render exactly as before.
// ---------------------------------------------------------------------------

describe('MessageFeed author grouping (audit D5)', () => {
  const BASE_TS = 1_760_000_000_000

  function feedProps() {
    return {
      peers: [],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  function row(overrides: Partial<Message> = {}): Message {
    return { ...makeMessages(1)[0]!, ...overrides }
  }

  /** The feed's message rows (div children of the log; separators are `<p>`). */
  function feedRows(): HTMLElement[] {
    const log = screen.getByRole('log')
    return [...log.children].filter((child) => child.tagName === 'DIV') as HTMLElement[]
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  it('a group start renders exactly as before: nick + time, full spacing', () => {
    render(<MessageFeed {...feedProps()} messages={[row()]} />)

    const rowEl = screen.getByText('hola 0').closest('.group') as HTMLElement
    expect(within(rowEl).getByText('luna-cauta')).toBeInTheDocument()
    expect(rowEl.querySelector('time')).not.toBeNull()
    expect(rowEl.className).not.toContain('-mt-0.5')
  })

  it('a continuation row drops the nick, keeps the visible time and tightens spacing', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[row({ ts: BASE_TS }), row({ id: 'm2', text: 'hola 1', ts: BASE_TS + 60_000 })]}
      />,
    )

    const rows = feedRows()
    expect(rows).toHaveLength(2)
    // The nick renders ONCE for the whole two-row group — on the first row.
    const nicks = screen.getAllByText('luna-cauta')
    expect(nicks).toHaveLength(1)
    expect(rows[0]).toContainElement(nicks[0] as HTMLElement)
    expect(rows[1]).not.toHaveTextContent('luna-cauta')
    // The visible HH:MM stays on the continuation row (kept visible rather
    // than hover-only — the simpler accessible reading of the audit).
    const continuationTime = rows[1]!.querySelector('time')
    expect(continuationTime).not.toBeNull()
    expect(continuationTime).toHaveTextContent(/^\d{2}:\d{2}$/)
    // Continuation rows pull up 2px against the feed's uniform 4px gap.
    expect(rows[0]!.className).not.toContain('-mt-0.5')
    expect(rows[1]!.className).toContain('-mt-0.5')
  })

  it('a different author mid-group breaks it: the new row shows its nick again', () => {
    const alice = { authorId: 'peer-a', authorNick: 'alice' }
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ...alice, ts: BASE_TS }),
          row({ ...alice, id: 'm2', text: 'segunda', ts: BASE_TS + 60_000 }),
          row({
            authorId: 'peer-b',
            authorNick: 'bob',
            id: 'm3',
            text: 'tercera',
            ts: BASE_TS + 120_000,
          }),
        ]}
      />,
    )

    const rows = feedRows()
    expect(rows).toHaveLength(3)
    expect(rows[1]).not.toHaveTextContent('alice')
    expect(within(rows[2] as HTMLElement).getByText('bob')).toBeInTheDocument()
    expect(rows[2]!.className).not.toContain('-mt-0.5')
  })

  it('the same nickname from two different authors never groups (authorId is the key)', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ authorId: 'peer-a', authorNick: 'alice', ts: BASE_TS }),
          row({
            authorId: 'peer-b',
            authorNick: 'alice',
            id: 'm2',
            text: 'spoof',
            ts: BASE_TS + 30_000,
          }),
        ]}
      />,
    )

    // Different transport identities (different fingerprints) with the same
    // display nick: both rows keep their nick and full spacing.
    expect(screen.getAllByText('alice')).toHaveLength(2)
    const rows = feedRows()
    expect(rows[0]!.className).not.toContain('-mt-0.5')
    expect(rows[1]!.className).not.toContain('-mt-0.5')
  })

  it('a gap beyond five minutes breaks the group', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: BASE_TS }),
          row({ id: 'm2', text: 'hola 1', ts: BASE_TS + 6 * 60 * 1000 }),
        ]}
      />,
    )

    expect(screen.getAllByText('luna-cauta')).toHaveLength(2)
    expect(feedRows()[1]!.className).not.toContain('-mt-0.5')
  })

  it('a system line between two rows of one author breaks the group', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: BASE_TS }),
          row({
            kind: 'system',
            authorId: 'system',
            authorNick: '',
            id: 'sys',
            text: '— luna-cauta joined —',
            ts: BASE_TS + 1_000,
          }),
          row({ id: 'm2', text: 'hola 1', ts: BASE_TS + 2_000 }),
        ]}
      />,
    )

    expect(screen.getByText('— luna-cauta joined —')).toBeInTheDocument()
    // Both regular rows are group starts of the same author: both show the nick.
    expect(screen.getAllByText('luna-cauta')).toHaveLength(2)
    const rows = feedRows()
    expect(rows).toHaveLength(2)
    expect(rows[0]!.className).not.toContain('-mt-0.5')
    expect(rows[1]!.className).not.toContain('-mt-0.5')
  })

  it('grouped own rows keep the exact D4 shape: no nick, inline trailing meta', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ authorId: 'self', ts: BASE_TS }),
          row({ authorId: 'self', id: 'm2', text: 'hola 1', ts: BASE_TS + 30_000 }),
        ]}
      />,
    )

    // Own rows never render a nick (D4), grouped or not.
    expect(screen.queryByText('yo-propio')).not.toBeInTheDocument()
    const rows = feedRows()
    expect(rows).toHaveLength(2)
    expect(rows[0]!.className).not.toContain('-mt-0.5')
    expect(rows[1]!.className).toContain('-mt-0.5')
    // The continuation keeps the D4 structure: body block first (no author
    // line), with the time+receipt meta cluster inside it.
    const body = rows[1]!.firstElementChild as HTMLElement
    expect(within(body).getByText('hola 1')).toBeInTheDocument()
    expect(body.querySelector('time')).not.toBeNull()
    expect(within(body).getByLabelText('delivered')).toBeInTheDocument()
  })
})
