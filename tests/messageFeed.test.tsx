// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { formatTimeHHMM } from '../src/lib/feed'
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
    // the top of the reading column, above the history (issue #312 moved
    // the column inside the full-width log).
    const line = screen.getByText('— 2 expired messages —')
    expect(line).toBeInTheDocument()
    expect(line.className).toBe('my-1 text-center text-xs text-muted')
    const column = container.querySelector('[role="log"]')?.firstElementChild as HTMLElement
    expect(column).toContainElement(line)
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
    // line at the top of the reading column (issue #312 moved the column
    // inside the full-width log — and the column carries the max-w-3xl cap).
    expect(line.className).toBe('my-1 text-center text-xs text-muted')
    const column = container.querySelector('[role="log"]')?.firstElementChild as HTMLElement
    expect(column).toHaveClass('max-w-3xl')
    expect(column).toContainElement(line)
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
    const column = log.firstElementChild as HTMLElement
    const rows = [...column.children].filter((child) => child.tagName === 'DIV')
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
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument()
  })

  it('routes [Ask] to onAsk and [Decline] to onDismiss', () => {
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

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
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
    // The body keeps its wrapping bound (issue #312 caps desktop bubbles
    // at 75 % from the sm edge).
    expect(body).toHaveClass('max-w-[85%]', 'sm:max-w-[75%]', 'break-words')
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

  it('other-author rows keep the author header inside the bubble and carry no receipt', () => {
    render(<MessageFeed {...feedProps()} messages={makeMessages(1)} />)

    const row = screen.getByText('hola 0').closest('.group') as HTMLElement
    // Issue #311 — the bubble is the row's first element; the author header
    // lives INSIDE it, above the body.
    const bubble = row.firstElementChild as HTMLElement
    expect(bubble).toHaveAttribute('data-bubble', 'other')
    const authorLine = bubble.firstElementChild as HTMLElement
    // Nickname + time stay put above the body (D5 grouping is a later item).
    expect(within(authorLine).getByText('luna-cauta')).toBeInTheDocument()
    expect(authorLine.querySelector('time')).not.toBeNull()
    // And others' rows never render the receipt marker.
    expect(screen.queryByLabelText('delivered')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Audit A11 (P3) — the feed's bare HH:MM timestamp is ambiguous across days.
// The `<time>` element now carries a native `title` with the FULL local
// date-time ('2026-12-06 14:32', deterministic digit arithmetic via
// lib/feed.ts formatFullDateTime — the no-Intl format rule stands), so
// hovering the timestamp disambiguates the day. The same element rides both
// row shapes (author line / D4 meta cluster), and the visible HH:MM text
// itself is untouched.
// ---------------------------------------------------------------------------

describe('MessageItem timestamp tooltip (audit A11)', () => {
  const LOCAL_TS = new Date(2026, 11, 6, 14, 32).getTime()
  const FULL = '2026-12-06 14:32'

  function feedProps() {
    return {
      peers: [] as Peer[],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  function row(overrides: Partial<Message> = {}): Message {
    return { ...makeMessages(1)[0]!, ts: LOCAL_TS, ...overrides }
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  it('the visible HH:MM element carries the full local date-time as its title', () => {
    render(<MessageFeed {...feedProps()} messages={[row()]} />)

    const time = screen.getByText('14:32')
    // Native tooltip = the deterministic 'YYYY-MM-DD HH:MM' local date-time.
    expect(time).toHaveAttribute('title', FULL)
    // The visible render stays the plain locale-neutral clock digits (no
    // locale-aware format change).
    expect(time).toHaveTextContent('14:32')
  })

  it('own rows get the same tooltip on the D4 meta cluster time', () => {
    render(<MessageFeed {...feedProps()} messages={[row({ authorId: 'self' })]} />)

    // The D4 cluster reuses the SAME shared time element, so the tooltip
    // reaches own rows without a second render path.
    const meta = screen.getByLabelText('delivered').parentElement as HTMLElement
    const time = meta.querySelector('time')
    expect(time).not.toBeNull()
    expect(time).toHaveAttribute('title', FULL)
  })
})

// ---------------------------------------------------------------------------
// Audit D7 (P1) — self-destructing messages were invisible as such: a row
// carrying `expiresAt` now renders a small timer badge right after the
// HH:MM — inside the D4 trailing meta cluster on own rows, on the author
// line for others' — with the localized hint (aria-label + title) and the
// expiry's absolute local HH:MM. Non-TTL rows render no badge. TTL
// semantics (the sweep, the store) are untouched: presentation only.
// ---------------------------------------------------------------------------

describe('MessageItem TTL badge (audit D7)', () => {
  const TTL_TS = 1_760_000_500_000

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

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  it('a TTL row shows the timer badge with the localized hint (aria-label + title)', () => {
    render(<MessageFeed {...feedProps()} messages={[row({ expiresAt: TTL_TS })]} />)

    const hint = `Disappears at ${formatTimeHHMM(TTL_TS)}`
    const badge = screen.getByLabelText(hint)
    expect(badge).toHaveAttribute('title', hint)
    // The visible glyph is the aria-hidden TimerIcon (C1); the span speaks.
    expect(badge.querySelector('svg')).not.toBeNull()
    expect(badge.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('a non-TTL row renders no badge', () => {
    render(<MessageFeed {...feedProps()} messages={[row()]} />)

    expect(screen.queryByLabelText(/^Disappears/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/^Disappears/)).not.toBeInTheDocument()
  })

  it('own rows carry the badge inside the D4 cluster, others on the author line', () => {
    const hint = `Disappears at ${formatTimeHHMM(TTL_TS)}`
    const { rerender } = render(
      <MessageFeed {...feedProps()} messages={[row({ authorId: 'self', expiresAt: TTL_TS })]} />,
    )

    // Own row: the badge sits INSIDE the D4 inline meta cluster — right
    // after the time, before the receipt — never on a separate line.
    const ownBadge = screen.getByLabelText(hint)
    const meta = ownBadge.parentElement as HTMLElement
    expect(meta).toHaveClass('inline-flex', 'whitespace-nowrap')
    expect(meta.querySelector('time')!.nextElementSibling).toBe(ownBadge)
    expect(within(meta).getByLabelText('delivered')).toBeInTheDocument()

    // Others' row: the badge rides the author line, right after the HH:MM.
    rerender(<MessageFeed {...feedProps()} messages={[row({ expiresAt: TTL_TS })]} />)
    const badge = screen.getByLabelText(hint)
    const authorLine = badge.parentElement as HTMLElement
    expect(authorLine.querySelector('time')!.nextElementSibling).toBe(badge)
    expect(within(authorLine).getByText('luna-cauta')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Audit D9 (P2) — a queued own message (room still searching, envelope parked
// in the manager's pendingChats queue) used to render the same ✓ receipt as a
// delivered one. The queued row now shows a distinct pending marker in the
// receipt slot of the D4 meta cluster — the hollow clock (the shared
// TimerIcon) plus a muted "Queued" text — with a "Queued — not sent yet"
// aria-label instead of the receipt's. The flush clears the flag and the
// ordinary receipt returns; a delivered status always wins over a stale flag.
// ---------------------------------------------------------------------------

describe('MessageItem queued state (audit D9)', () => {
  function feedProps() {
    return {
      peers: [] as Peer[],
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

  it('a queued row renders the pending marker instead of the ✓ receipt', () => {
    render(<MessageFeed {...feedProps()} messages={[ownRow({ queued: true, status: 'sent' })]} />)

    const marker = screen.getByLabelText('Queued — not sent yet')
    expect(marker).toHaveAttribute('title', 'Queued — not sent yet')
    // The hollow clock glyph is the shared aria-hidden TimerIcon; the muted
    // "Queued" text rides beside it.
    expect(marker.querySelector('svg')).not.toBeNull()
    expect(marker.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(marker).toHaveTextContent('Queued')
    // No receipt label anywhere on the row: queued ≠ sent.
    expect(screen.queryByLabelText('sent, pending receipt')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('delivered')).not.toBeInTheDocument()
  })

  it('the marker rides the receipt slot of the D4 meta cluster', () => {
    render(<MessageFeed {...feedProps()} messages={[ownRow({ queued: true, status: 'sent' })]} />)

    const marker = screen.getByLabelText('Queued — not sent yet')
    const meta = marker.parentElement as HTMLElement
    expect(meta).toHaveClass('inline-flex', 'whitespace-nowrap')
    // Right after the HH:MM — exactly where the receipt sits on sent rows.
    expect(meta.querySelector('time')!.nextElementSibling).toBe(marker)
  })

  it('the flip renders: clearing the flag restores the ordinary receipt', () => {
    const { rerender } = render(
      <MessageFeed {...feedProps()} messages={[ownRow({ queued: true, status: 'sent' })]} />,
    )
    expect(screen.getByLabelText('Queued — not sent yet')).toBeInTheDocument()

    // The manager's flush dispatched the envelope (markQueuedSent cleared
    // the flag): the queued marker is gone, the pending ✓ is back.
    rerender(
      <MessageFeed {...feedProps()} messages={[ownRow({ queued: false, status: 'sent' })]} />,
    )
    expect(screen.queryByLabelText('Queued — not sent yet')).not.toBeInTheDocument()
    expect(screen.getByLabelText('sent, pending receipt').querySelector('svg')).not.toBeNull()
  })

  it('a delivered receipt wins over a stale queued flag', () => {
    render(
      <MessageFeed {...feedProps()} messages={[ownRow({ queued: true, status: 'delivered' })]} />,
    )
    expect(screen.getByLabelText('delivered').querySelector('svg')).not.toBeNull()
    expect(screen.queryByLabelText('Queued — not sent yet')).not.toBeInTheDocument()
  })

  it('rows without the flag render the receipts exactly as before', () => {
    render(<MessageFeed {...feedProps()} messages={[ownRow({ status: 'sent' })]} />)
    expect(screen.queryByLabelText('Queued — not sent yet')).not.toBeInTheDocument()
    expect(screen.getByLabelText('sent, pending receipt')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #298 (spec RF-04) — sender-side honesty for DMs stuck at `sent`
// (finding F3): an own DM whose receipt window (DM_RECEIPT_WINDOW_MS since
// its ts) elapsed without any receipt carries the store's memory-only
// `receiptUnconfirmed` flag and renders a third receipt-slot state — the ✓
// glyph STAYS (the message was sent) next to a muted "not confirmed"
// fragment, with a "Sent — not confirmed yet" aria-label instead of either
// receipt label. Subtle by design (no error chrome) and NON-LATCHING: the
// cue renders only while the status is 'sent', so a late receipt still
// flips the row to ✓✓. Rooms never surface it even if a flag leaked onto
// one — the renderer additionally requires the `dm:` roomId (and the sweep
// structurally never sets it there).
// ---------------------------------------------------------------------------

describe('MessageItem DM receipt-window cue (issue #298)', () => {
  function feedProps() {
    return {
      peers: [] as Peer[],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  function ownDmRow(overrides: Partial<Message> = {}): Message {
    return {
      ...makeMessages(1)[0]!,
      roomId: 'dm:peer-1',
      authorId: 'self',
      status: 'sent',
      ...overrides,
    }
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  it('a surfaced DM renders the not-confirmed cue instead of the bare ✓', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[ownDmRow({ receiptUnconfirmed: true })]}
      />,
    )

    const marker = screen.getByLabelText('Sent — not confirmed yet')
    expect(marker).toHaveAttribute('title', 'Sent — not confirmed yet')
    // The ✓ glyph stays (the message WAS sent) — the shared aria-hidden
    // CheckIcon — with the muted lowercase fragment beside it.
    expect(marker.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(marker).toHaveTextContent('not confirmed')
    // Neither receipt label anywhere on the row.
    expect(screen.queryByLabelText('sent, pending receipt')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('delivered')).not.toBeInTheDocument()
  })

  it('the cue rides the receipt slot of the D4 meta cluster', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[ownDmRow({ receiptUnconfirmed: true })]}
      />,
    )

    const marker = screen.getByLabelText('Sent — not confirmed yet')
    const meta = marker.parentElement as HTMLElement
    expect(meta).toHaveClass('inline-flex', 'whitespace-nowrap')
    expect(meta.querySelector('time')!.nextElementSibling).toBe(marker)
  })

  it('a receipt arriving AFTER surfacing flips the row to ✓✓ (never latches)', () => {
    const { rerender } = render(
      <MessageFeed
        {...feedProps()}
        messages={[ownDmRow({ receiptUnconfirmed: true })]}
      />,
    )
    expect(screen.getByLabelText('Sent — not confirmed yet')).toBeInTheDocument()

    // The late receipt lands (markDmMessagesDelivered flipped the status):
    // the flag may still sit on the row, but the cue is gone and ✓✓ shows.
    rerender(
      <MessageFeed
        {...feedProps()}
        messages={[ownDmRow({ receiptUnconfirmed: true, status: 'delivered' })]}
      />,
    )
    expect(screen.queryByLabelText('Sent — not confirmed yet')).not.toBeInTheDocument()
    expect(screen.getByLabelText('delivered').querySelector('svg')).not.toBeNull()
  })

  it('room-chat rows never surface, even with the flag and still sent', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[ownDmRow({ roomId: 'room-1', receiptUnconfirmed: true })]}
      />,
    )
    expect(screen.queryByLabelText('Sent — not confirmed yet')).not.toBeInTheDocument()
    expect(screen.getByLabelText('sent, pending receipt')).toBeInTheDocument()
  })

  it('the manual DM flavor surfaces through the same cue', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          ownDmRow({ roomId: 'dm:manual:A31F09BC77D24E5A51C0FFEE12345678', receiptUnconfirmed: true }),
        ]}
      />,
    )
    expect(screen.getByLabelText('Sent — not confirmed yet')).toBeInTheDocument()
    expect(screen.getByText('not confirmed')).toBeInTheDocument()
  })

  it('DM rows inside the window keep the ordinary pending ✓', () => {
    render(<MessageFeed {...feedProps()} messages={[ownDmRow()]} />)
    expect(screen.queryByLabelText('Sent — not confirmed yet')).not.toBeInTheDocument()
    expect(screen.getByLabelText('sent, pending receipt')).toBeInTheDocument()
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

  /** The feed's message rows (div children of the centered column; separators are `<p>`). */
  function feedRows(): HTMLElement[] {
    const column = screen.getByRole('log').firstElementChild as HTMLElement
    return [...column.children].filter((child) => child.tagName === 'DIV') as HTMLElement[]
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

// ---------------------------------------------------------------------------
// Audit D6 (P2) — hairline separators between feed rows. DAY separators
// (centered, muted) render between rows whose local calendar days differ,
// labelled Today / Yesterday / the localized short date (lib/feed's
// differsLocalDay + daySeparatorLabel, driven by D5's day-key rule; no
// `Intl` — the i18n runtime's design constraint). The UNREAD divider
// (accent hairline, "New messages") renders before the first unread row:
// the position is the unread count the STORE captured in setActiveView the
// moment BEFORE it cleared the badge (`lastReadCount`), frozen at feed
// mount. Both carry role="separator" with an accessible label, and a row
// landing right after either renders as a D5 group start (nick shows).
// ---------------------------------------------------------------------------

describe('MessageFeed day separators (audit D6)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000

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

  /** The feed's message rows (the `.group` roots; separators are siblings). */
  function feedRows(): HTMLElement[] {
    return [...screen.getByRole('log').querySelectorAll('.group')] as HTMLElement[]
  }

  afterEach(cleanup)

  it('inserts a Today separator between a yesterday row and a today row', () => {
    const yesterday = Date.now() - DAY_MS
    render(
      <MessageFeed
        {...feedProps()}
        messages={[row({ ts: yesterday }), row({ id: 'm2', text: 'hola 1', ts: Date.now() })]}
      />,
    )

    // The separator labels the LATER row's day; both labels ride the same
    // hairline element, accessible name included (RNF-05).
    const separator = screen.getByRole('separator', { name: 'Today' })
    expect(within(separator).getByText('Today')).toBeInTheDocument()
    expect(feedRows()).toHaveLength(2)
  })

  it('inserts a Yesterday separator between a two-days-ago row and a yesterday row', () => {
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: Date.now() - 2 * DAY_MS }),
          row({ id: 'm2', text: 'hola 1', ts: Date.now() - DAY_MS }),
        ]}
      />,
    )

    const separator = screen.getByRole('separator', { name: 'Yesterday' })
    expect(within(separator).getByText('Yesterday')).toBeInTheDocument()
  })

  it('labels an older day break with the localized short date (no Intl)', () => {
    // Two fixed rows in the PREVIOUS real year: the label is the day-first
    // short date with the year appended (those days are not this year's).
    // Local Date constructors throughout, so the expectation holds in any
    // timezone and on any run date.
    const previousYear = new Date().getFullYear() - 1
    render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: new Date(previousYear, 11, 5, 22, 0, 0).getTime() }),
          row({ id: 'm2', text: 'hola 1', ts: new Date(previousYear, 11, 6, 9, 0, 0).getTime() }),
        ]}
      />,
    )

    expect(screen.getByRole('separator', { name: `6 Dec ${previousYear}` })).toBeInTheDocument()
  })

  it('inserts nothing between same-day rows', () => {
    const base = Date.now()
    render(
      <MessageFeed
        {...feedProps()}
        messages={[row({ ts: base }), row({ id: 'm2', text: 'hola 1', ts: base + 60_000 })]}
      />,
    )

    expect(screen.queryAllByRole('separator')).toHaveLength(0)
  })

  it('a day-break row renders as a D5 group start: the nick shows despite the one-minute window', () => {
    // Same author one minute across local midnight — inside the D5 window,
    // but belongsToGroup refuses the day change, so both rows show the nick.
    const beforeMidnight = new Date(2026, 5, 15, 23, 59, 0).getTime()
    const afterMidnight = new Date(2026, 5, 16, 0, 0, 0).getTime()
    render(
      <MessageFeed
        {...feedProps()}
        messages={[row({ ts: beforeMidnight }), row({ id: 'm2', text: 'hola 1', ts: afterMidnight })]}
      />,
    )

    expect(screen.getAllByText('luna-cauta')).toHaveLength(2)
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    const rows = feedRows()
    expect(rows[0]!.className).not.toContain('-mt-0.5')
    expect(rows[1]!.className).not.toContain('-mt-0.5')
  })
})

describe('MessageFeed unread divider (audit D6)', () => {
  function feedProps() {
    return {
      peers: [],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  /** The feed's message rows (the `.group` roots; separators are siblings). */
  function feedRows(): HTMLElement[] {
    return [...screen.getByRole('log').querySelectorAll('.group')] as HTMLElement[]
  }

  afterEach(cleanup)

  it('renders the divider before the first unread row when opened with unread > 0', () => {
    // Four rows, two unread at open → the divider sits before index 2.
    const { container } = render(
      <MessageFeed {...feedProps()} messages={makeMessages(4)} unreadAtOpen={2} />,
    )

    const divider = screen.getByRole('separator', { name: 'New messages' })
    expect(within(divider).getByText('New messages')).toBeInTheDocument()
    const rows = [...container.querySelectorAll('.group')]
    expect(rows).toHaveLength(4)
    expect(rows[2]!.previousElementSibling).toBe(divider)
    expect(rows[1]!.nextElementSibling).toBe(divider)
  })

  it('keeps the divider position frozen while the user reads (live arrivals never drag it)', () => {
    const { rerender, container } = render(
      <MessageFeed {...feedProps()} messages={makeMessages(4)} unreadAtOpen={2} />,
    )

    // An arrival rides in while the feed is open (unread stays 0): the
    // divider must stay pinned before the SAME row, not slide to the tail.
    rerender(
      <MessageFeed
        {...feedProps()}
        messages={[...makeMessages(4), { ...makeMessages(1)[0]!, id: 'fresh', text: 'fresh' }]}
        unreadAtOpen={2}
      />,
    )

    const divider = screen.getByRole('separator', { name: 'New messages' })
    const rows = [...container.querySelectorAll('.group')]
    expect(rows).toHaveLength(5)
    expect(rows[2]!.previousElementSibling).toBe(divider)
    expect(rows[2]).toHaveTextContent('hola 2')
  })

  it('renders no divider when opened with everything read', () => {
    const { container } = render(
      <MessageFeed {...feedProps()} messages={makeMessages(4)} unreadAtOpen={0} />,
    )
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(0)

    // The prop is optional: an absent capture (never opened under D6
    // semantics) divides nothing either.
    const noProp = render(<MessageFeed {...feedProps()} messages={makeMessages(4)} />)
    expect(noProp.container.querySelectorAll('[role="separator"]')).toHaveLength(0)
  })

  it('a reopen with everything read retires the divider (remount with a zero capture)', () => {
    // The first mount models "opened with unread": divider present.
    const first = render(<MessageFeed {...feedProps()} messages={makeMessages(4)} unreadAtOpen={2} />)
    expect(screen.getByRole('separator', { name: 'New messages' })).toBeInTheDocument()
    first.unmount()

    // Switching away and back remounts the feed (ChatLayout keys it per
    // room/DM) — and the store has latched the capture to 0: no divider.
    render(<MessageFeed {...feedProps()} messages={makeMessages(4)} unreadAtOpen={0} />)
    expect(screen.queryByRole('separator', { name: 'New messages' })).not.toBeInTheDocument()
  })

  it('the row after the divider renders as a D5 group start: the nick shows', () => {
    // One author, same day, inside the D5 window: without the divider rows
    // 1..3 would all be continuations. With two unread, row 2 sits right
    // after the divider and must open a fresh group.
    const base = 1_760_000_000_000
    const messages = makeMessages(4).map((message, index) => ({
      ...message,
      ts: base + index * 30_000,
    }))
    render(<MessageFeed {...feedProps()} messages={messages} unreadAtOpen={2} />)

    const divider = screen.getByRole('separator', { name: 'New messages' })
    const rows = feedRows()
    expect(rows[2]!.previousElementSibling).toBe(divider)
    // Nicks render on the two group starts only (row 0 and the row after
    // the divider); the true continuations stay nick-less.
    expect(screen.getAllByText('luna-cauta')).toHaveLength(2)
    expect(rows[1]).not.toHaveTextContent('luna-cauta')
    expect(within(rows[2] as HTMLElement).getByText('luna-cauta')).toBeInTheDocument()
    expect(rows[3]).not.toHaveTextContent('luna-cauta')
    expect(rows[2]!.className).not.toContain('-mt-0.5')
    expect(rows[3]!.className).toContain('-mt-0.5')
  })
})

describe('store capture of the unread boundary (audit D6)', () => {
  function seedRoom(messages: Message[], unread: number): void {
    useAppStore.getState().upsertRoom({
      id: 'room-1',
      name: 'lobby',
      hasPassword: false,
      status: 'connected',
      peers: [],
      messages,
      typing: {},
      unread,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      historyAskDismissed: false,
    })
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({ rooms: {}, dms: {}, manualDms: {}, activeView: null })
  })

  it('captures the unread count at open BEFORE the badge clears (clearing semantics untouched)', () => {
    seedRoom(makeMessages(5), 3)
    useAppStore.getState().setActiveView({ kind: 'room', id: 'room-1' })

    const room = useAppStore.getState().rooms['room-1']!
    expect(room.unread).toBe(0) // the badge still clears on open (RF-02)
    expect(room.lastReadCount).toBe(3) // captured in the same write, pre-clear
  })

  it('retires the capture on a clean reopen (the divider must not reappear)', () => {
    seedRoom(makeMessages(5), 3)
    useAppStore.getState().setActiveView({ kind: 'room', id: 'room-1' })
    useAppStore.getState().setActiveView(null)
    useAppStore.getState().setActiveView({ kind: 'room', id: 'room-1' })

    expect(useAppStore.getState().rooms['room-1']!.lastReadCount).toBe(0)
  })

  it('captures the DM channel boundary the same way (RF-04 path)', () => {
    useAppStore.getState().ensureDmChannel('peer-9', 'luna-cauta', null)
    for (let index = 0; index < 3; index += 1) {
      useAppStore.getState().appendDmMessage('peer-9', {
        ...makeMessages(1)[0]!,
        id: `dm${index}`,
        authorId: 'peer-9',
        authorNick: 'luna-cauta',
        ts: 1_760_000_000_000 + index,
      })
    }
    expect(useAppStore.getState().dms['peer-9']!.unread).toBe(3)

    useAppStore.getState().setActiveView({ kind: 'dm', peerId: 'peer-9' })
    const channel = useAppStore.getState().dms['peer-9']!
    expect(channel.unread).toBe(0)
    expect(channel.lastReadCount).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// Issue #311 — every user message renders inside a soft, theme-aware
// bubble: one `[data-bubble]` element per row carrying the Task 1 token
// utilities (`bg-bubble-other`/`bg-bubble-own` + their border pairs),
// `px-3 py-2` padding and a grouped corner rhythm — the corner facing a
// continuation inside one author's burst softens (`rounded-*-sm`), every
// group break resets the shape, and non-message lines (system, day
// separator, unread divider) stay unboxed.
// ---------------------------------------------------------------------------

describe('MessageItem soft bubbles & grouped corner rhythm (issue #311)', () => {
  const BASE_TS = 1_760_000_000_000

  function feedProps() {
    return {
      peers: [] as Peer[],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  function row(overrides: Partial<Message> = {}): Message {
    return { ...makeMessages(1)[0]!, ...overrides }
  }

  /** The user-message bubbles in feed order (separators never carry one). */
  function bubbles(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll('[data-bubble]')] as HTMLElement[]
  }

  /** No corner of `bubble` may soften — the fully rounded group-break shape. */
  function expectNoSoftCorners(bubble: HTMLElement): void {
    for (const corner of ['rounded-tl-sm', 'rounded-tr-sm', 'rounded-bl-sm', 'rounded-br-sm']) {
      expect(bubble, corner).not.toHaveClass(corner)
    }
  }

  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    useAppStore.setState({
      identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
    })
  })

  afterEach(cleanup)

  it('wraps an other-author row in a single bubble carrying nickname, time and body', () => {
    const { container } = render(<MessageFeed {...feedProps()} messages={[row()]} />)

    const bubble = container.querySelector('[data-bubble="other"]') as HTMLElement
    expect(bubble).toBeInTheDocument()
    // Exactly ONE bubble per row — the author line moved inside it, it is
    // no longer a sibling above the body.
    expect(bubbles(container)).toHaveLength(1)
    // The audited bubble vocabulary: token surface + border, soft padding,
    // fully rounded ends — and the row's first element position.
    expect(bubble).toHaveClass(
      'bg-bubble-other',
      'border-bubble-other-border',
      'border',
      'px-3',
      'py-2',
      'rounded-xl',
    )
    const rowEl = bubble.closest('.group') as HTMLElement
    expect(rowEl.firstElementChild).toBe(bubble)
    // The bubble wraps nickname, time and body.
    expect(within(bubble).getByText('luna-cauta')).toBeInTheDocument()
    expect(bubble.querySelector('time')).not.toBeNull()
    expect(within(bubble).getByText('hola 0')).toBeInTheDocument()
  })

  it('wraps an own row in a single bubble carrying body, time and receipt', () => {
    const { container } = render(
      <MessageFeed {...feedProps()} messages={[row({ authorId: 'self' })]} />,
    )

    const bubble = container.querySelector('[data-bubble="own"]') as HTMLElement
    expect(bubble).toBeInTheDocument()
    expect(bubbles(container)).toHaveLength(1)
    expect(bubble).toHaveClass(
      'bg-bubble-own',
      'border-bubble-own-border',
      'border',
      'px-3',
      'py-2',
      'rounded-xl',
    )
    expect(within(bubble).getByText('hola 0')).toBeInTheDocument()
    expect(bubble.querySelector('time')).not.toBeNull()
    expect(within(bubble).getByLabelText('delivered')).toBeInTheDocument()
  })

  it('leaves system lines, day separators and the unread divider unboxed', () => {
    const yesterday = Date.now() - 24 * 60 * 60 * 1000
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: yesterday }),
          row({ id: 'm2', text: 'hola 1', ts: Date.now() }),
          {
            ...row({ id: 'sys', ts: Date.now() + 1_000, text: '— luna-cauta joined —' }),
            kind: 'system',
            authorId: 'system',
            authorNick: '',
          },
        ]}
        unreadAtOpen={2}
      />,
    )

    // The two user rows are bubble-wrapped; the three non-message lines
    // (unread divider, day separator, system line) ride no bubble at all.
    expect(bubbles(container)).toHaveLength(2)
    expect(screen.getByText('— luna-cauta joined —').closest('[data-bubble]')).toBeNull()
    expect(screen.getByRole('separator', { name: 'Today' }).closest('[data-bubble]')).toBeNull()
    expect(
      screen.getByRole('separator', { name: 'New messages' }).closest('[data-bubble]'),
    ).toBeNull()
  })

  it('shapes a three-message other-author burst: only the shared corners soften', () => {
    const alice = { authorId: 'peer-a', authorNick: 'alice' }
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ...alice, id: 'm1', text: 'uno', ts: BASE_TS }),
          row({ ...alice, id: 'm2', text: 'dos', ts: BASE_TS + 60_000 }),
          row({ ...alice, id: 'm3', text: 'tres', ts: BASE_TS + 120_000 }),
        ]}
      />,
    )

    const [first, middle, last] = bubbles(container)
    // Burst start: soft bottom-left toward the continuation, crisp top.
    expect(first).toHaveClass('rounded-xl', 'rounded-bl-sm')
    expect(first).not.toHaveClass('rounded-tl-sm')
    // Middle: the whole left side melts into the column.
    expect(middle).toHaveClass('rounded-xl', 'rounded-tl-sm', 'rounded-bl-sm')
    expect(middle).not.toHaveClass('rounded-tr-sm')
    expect(middle).not.toHaveClass('rounded-br-sm')
    // Burst end: soft top-left only, crisp bottom edge.
    expect(last).toHaveClass('rounded-xl', 'rounded-tl-sm')
    expect(last).not.toHaveClass('rounded-bl-sm')
  })

  it('shapes a three-message own burst on the mirrored (right) corners', () => {
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ authorId: 'self', id: 'm1', text: 'uno', ts: BASE_TS }),
          row({ authorId: 'self', id: 'm2', text: 'dos', ts: BASE_TS + 60_000 }),
          row({ authorId: 'self', id: 'm3', text: 'tres', ts: BASE_TS + 120_000 }),
        ]}
      />,
    )

    const [first, middle, last] = bubbles(container)
    expect(first).toHaveClass('rounded-xl', 'rounded-br-sm')
    expect(first).not.toHaveClass('rounded-tr-sm')
    expect(middle).toHaveClass('rounded-xl', 'rounded-tr-sm', 'rounded-br-sm')
    expect(middle).not.toHaveClass('rounded-tl-sm')
    expect(middle).not.toHaveClass('rounded-bl-sm')
    expect(last).toHaveClass('rounded-xl', 'rounded-tr-sm')
    expect(last).not.toHaveClass('rounded-br-sm')
  })

  it('resets the corner rhythm when a different author breaks the group', () => {
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ authorId: 'peer-a', authorNick: 'alice', ts: BASE_TS }),
          row({ authorId: 'peer-a', authorNick: 'alice', id: 'm2', text: 'dos', ts: BASE_TS + 60_000 }),
          row({
            authorId: 'peer-b',
            authorNick: 'bob',
            id: 'm3',
            text: 'tres',
            ts: BASE_TS + 120_000,
          }),
        ]}
      />,
    )

    const [first, second, third] = bubbles(container)
    // The burst's start keeps its soft bottom corner...
    expect(first).toHaveClass('rounded-bl-sm')
    // ...its last row before the break is a top-only continuation — the
    // soft bottom corner is gone...
    expect(second).toHaveClass('rounded-xl', 'rounded-tl-sm')
    expect(second).not.toHaveClass('rounded-bl-sm')
    // ...and the new author's row starts fully rounded.
    expect(third).toHaveClass('rounded-xl')
    expectNoSoftCorners(third)
  })

  it('resets the corner rhythm across a five-minute gap', () => {
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: BASE_TS }),
          row({ id: 'm2', text: 'hola 1', ts: BASE_TS + 6 * 60 * 1000 }),
        ]}
      />,
    )

    const [first, second] = bubbles(container)
    for (const bubble of [first, second]) {
      expect(bubble).toHaveClass('rounded-xl')
      expectNoSoftCorners(bubble)
    }
  })

  it('resets the corner rhythm across a system line', () => {
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: BASE_TS }),
          {
            ...row({ id: 'sys', ts: BASE_TS + 1_000 }),
            kind: 'system',
            authorId: 'system',
            authorNick: '',
          },
          row({ id: 'm2', text: 'hola 1', ts: BASE_TS + 2_000 }),
        ]}
      />,
    )

    const [first, second] = bubbles(container)
    for (const bubble of [first, second]) {
      expect(bubble).toHaveClass('rounded-xl')
      expectNoSoftCorners(bubble)
    }
  })

  it('resets the corner rhythm across a day separator', () => {
    // Same author one minute across local midnight — inside the D5 window,
    // but the day break refuses the group (and the feed draws the line).
    const beforeMidnight = new Date(2026, 5, 15, 23, 59, 0).getTime()
    const afterMidnight = new Date(2026, 5, 16, 0, 0, 0).getTime()
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          row({ ts: beforeMidnight }),
          row({ id: 'm2', text: 'hola 1', ts: afterMidnight }),
        ]}
      />,
    )

    expect(screen.getAllByRole('separator')).toHaveLength(1)
    const [first, second] = bubbles(container)
    for (const bubble of [first, second]) {
      expect(bubble).toHaveClass('rounded-xl')
      expectNoSoftCorners(bubble)
    }
  })

  it('resets the corner rhythm across the unread divider, on both sides of it', () => {
    // Four same-author rows inside the window, the last two unread: the
    // divider lands before index 2 and must cut the rhythm in both
    // directions — the row above keeps a crisp bottom corner and the row
    // below starts a fresh shape.
    const messages = makeMessages(4).map((message, index) => ({
      ...message,
      ts: BASE_TS + index * 30_000,
    }))
    const { container } = render(
      <MessageFeed {...feedProps()} messages={messages} unreadAtOpen={2} />,
    )

    expect(screen.getByRole('separator', { name: 'New messages' })).toBeInTheDocument()
    const [first, above, below, last] = bubbles(container)
    expect(first).toHaveClass('rounded-bl-sm')
    // The row right before the divider: it continues the burst above (soft
    // top corner) but `!nextIsUnreadBoundary` keeps its bottom corner crisp.
    expect(above).toHaveClass('rounded-xl', 'rounded-tl-sm')
    expect(above).not.toHaveClass('rounded-bl-sm')
    // The row right after the divider: a group start that flows on — soft
    // bottom only.
    expect(below).toHaveClass('rounded-xl', 'rounded-bl-sm')
    expect(below).not.toHaveClass('rounded-tl-sm')
    expect(last).toHaveClass('rounded-xl', 'rounded-tl-sm')
    expect(last).not.toHaveClass('rounded-bl-sm')
    expect(last).not.toHaveClass('rounded-br-sm')
  })

  it('keeps /me rows bubble-wrapped', () => {
    const { container } = render(
      <MessageFeed {...feedProps()} messages={[row({ isAction: true, text: 'asiente' })]} />,
    )

    const bubble = container.querySelector('[data-bubble]') as HTMLElement
    expect(bubble).toBeInTheDocument()
    expect(within(bubble).getByText('*luna-cauta asiente*').tagName).toBe('EM')
  })

  it('keeps recovered rows bubble-wrapped with the dimming and the harmonized badge border', () => {
    const recovered = { ...row(), id: 'rec', recovered: true }
    const { container, rerender } = render(
      <MessageFeed {...feedProps()} messages={[recovered]} recoveredCount={1} />,
    )

    // The recovered dimming stays on the row root; the bubble rides inside.
    const rowEl = container.querySelector('.group') as HTMLElement
    expect(rowEl.className).toContain('opacity-70')
    const bubble = rowEl.querySelector('[data-bubble]') as HTMLElement
    expect(bubble).toBeInTheDocument()
    // The provenance badge rides inside the bubble. The issue #311
    // harmonization: others' rows keep the generic hairline, own rows take
    // the own-bubble border token.
    expect(within(bubble).getByText('recovered')).toHaveClass('border-border')

    // Own recovered rows take the own-bubble border token instead.
    rerender(
      <MessageFeed
        {...feedProps()}
        messages={[{ ...row(), id: 'rec-own', recovered: true, authorId: 'self' }]}
        recoveredCount={1}
      />,
    )
    expect(screen.getByText('recovered')).toHaveClass('border-bubble-own-border')
  })

  it('prevents horizontal scrollbars on the feed scroller from beside-bubble hit-area overhang', () => {
    render(<MessageFeed {...feedProps()} messages={[row()]} />)
    const log = screen.getByRole('log')
    expect(log).toHaveClass('overflow-x-hidden', 'overflow-y-auto')
  })
})

// ---------------------------------------------------------------------------
// Issue #312 — the reading column: the `role="log"` scroller stays
// full-width (`h-full w-full`) while everything it renders rides inside a
// centered `max-w-3xl` column, so wide panes keep a comfortable line
// length. The column keeps the feed's uniform 6 px gap (issue #311's
// `-mt-0.5` grouping reference) and carries no overflow classes, so the
// ⋯ dropdown and the beside-bubble rails never clip.
// ---------------------------------------------------------------------------

describe('MessageFeed reading column (issue #312)', () => {
  function feedProps() {
    return {
      peers: [],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  function row(): Message {
    return makeMessages(1)[0]!
  }

  afterEach(cleanup)

  it('centers the feed content in a max-w-3xl column inside the full-width scroller (issue #312)', () => {
    render(<MessageFeed {...feedProps()} messages={[row()]} />)
    const log = screen.getByRole('log')
    expect(log).toHaveClass('h-full', 'w-full', 'overflow-x-hidden', 'overflow-y-auto')
    expect(log).not.toHaveClass('max-w-3xl')
    const column = log.firstElementChild as HTMLElement
    expect(column).toHaveClass(
      'mx-auto',
      'w-full',
      'max-w-3xl',
      'flex',
      'flex-col',
      'gap-1.5',
      'px-4',
      'py-3',
    )
    expect(column).toContainElement(screen.getByText('hola 0').closest('.group') as HTMLElement)
  })
})

describe('MessageItem incoming monogram avatars (issue #425, task 6)', () => {
  const BASE_TS = 1_760_000_000_000

  function feedProps() {
    return {
      peers: [] as Peer[],
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      ariaLabel: 'feed',
    }
  }

  afterEach(cleanup)

  it('renders a compact circular monogram on incoming group-start rows and aligns grouped rows with pl-9', () => {
    const { container } = render(
      <MessageFeed
        {...feedProps()}
        messages={[
          { ...makeMessages(1)[0]!, id: 'm1', text: 'uno', ts: BASE_TS },
          { ...makeMessages(1)[0]!, id: 'm2', text: 'dos', ts: BASE_TS + 30_000 },
          { ...makeMessages(1)[0]!, id: 'm3', authorId: 'self', text: 'mio', ts: BASE_TS + 60_000 },
        ]}
      />,
    )

    const rows = [...container.querySelectorAll('.group')] as HTMLElement[]
    expect(rows).toHaveLength(3)

    // Incoming group-start: pl-9 gutter + decorative circular monogram avatar.
    expect(rows[0]).toHaveClass('items-start', 'pl-9')
    const avatars = rows[0]!.querySelectorAll('span[aria-hidden="true"].rounded-full.h-7.w-7')
    expect(avatars).toHaveLength(1)
    expect(avatars[0]).toHaveTextContent('l')
    expect(avatars[0]).toHaveClass('border', 'border-border', 'bg-surface', 'uppercase')

    // Incoming grouped row: preserves pl-9 alignment without duplicating the monogram.
    expect(rows[1]).toHaveClass('items-start', 'pl-9')
    expect(rows[1]!.querySelectorAll('span[aria-hidden="true"].rounded-full.h-7.w-7')).toHaveLength(
      0,
    )

    // Own row: right-aligned, no pl-9 gutter and no monogram avatar.
    expect(rows[2]).toHaveClass('items-end')
    expect(rows[2]).not.toHaveClass('pl-9')
    expect(rows[2]!.querySelectorAll('span[aria-hidden="true"].rounded-full.h-7.w-7')).toHaveLength(
      0,
    )
  })
})
