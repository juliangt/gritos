// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'
import { toggleReaction } from '../src/lib/p2p/roomManager'
import {
  COPY_MESSAGE_LABEL,
  REACTION_ADD_LABEL,
  REACTION_BAR_LABEL,
  REACTIONS_ROW_LABEL,
  REPLY_ACTION_LABEL,
} from '../src/components/settings/messages'
import { REACT_EMOJIS, REPLY_EXCERPT_MAX_LENGTH } from '../src/lib/p2p/protocol'
import { t } from '../src/i18n/index'
import { useAppStore, type Message, type Peer } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'

/**
 * Issue #98 phase 3 — the reaction UI on the message row: the 7-whitelist
 * quick-pick bar (hover + a click/focus opener so touch and keyboard users
 * reach it), the aggregated chips row under the bubble (counts, own
 * reaction highlighted, nickname tooltip) and the toggle routing — rooms
 * broadcast, DM rows ride the directed `to` payload, manual channels offer
 * nothing. The manager seam is mocked here so the assertions are about
 * WHAT the row asks the manager to do; tests/messageFeed.test.tsx covers
 * the real store round-trip through the unmocked `toggleReaction`.
 */

vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  return {
    ...actual,
    toggleReaction: vi.fn(() => true),
    getSelfPeerId: vi.fn(() => 'self-peer-1'),
  }
})

const SELF_ID = 'self-peer-1'

/** Audit D1 — the touch menu trigger/menu accessible name (exact-text contract). */
const MESSAGE_ACTIONS_LABEL = t('common.messageActions')

function peer(id: string, nickname: string): Peer {
  return { id, nickname, fingerprint: null, latencyMs: 42, degraded: false }
}

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm0',
    roomId: 'room-1',
    authorId: 'peer-1',
    authorNick: 'luna-cauta',
    text: 'hola 0',
    ts: 1_760_000_000_000,
    encrypted: false,
    status: 'delivered',
    kind: 'user',
    ...overrides,
  }
}

const PEERS = [peer('peer-1', 'luna-cauta'), peer('peer-2', 'zorro-bravo')]

function renderFeed(messages: Message[], peers: Peer[] = PEERS) {
  return render(
    <MessageFeed
      messages={messages}
      peers={peers}
      fifoTrimmed={false}
      expiredCount={0}
      recoveredCount={0}
      ariaLabel="feed"
    />,
  )
}

function chipsRow(): HTMLElement {
  return screen.getByRole('group', { name: REACTIONS_ROW_LABEL })
}

function chipNames(): string[] {
  return within(chipsRow())
    .getAllByRole('button')
    .map((chip) => chip.textContent)
}

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  // The shared feedback toast is a module-level store: a stale toast from a
  // previous test must never leak into the next assertion.
  useToastStore.getState().dismiss()
  // The feed resolves the own nickname for chip tooltips from the identity.
  useAppStore.setState({
    identity: { nickname: 'yo-propio', fingerprint: 'A31F 09BC', createdAt: 0 },
  })
})

afterEach(() => {
  cleanup()
  useToastStore.getState().dismiss()
  useUiStore.getState().clearReply()
  vi.mocked(toggleReaction).mockClear()
})

describe('clean rows (no reactions, closed bar)', () => {
  it('renders no chips row and no quick-pick, only the opener affordance', () => {
    renderFeed([makeMessage()])

    // The opener is the row's reaction affordance (audit D1: hover-revealed
    // on fine pointers, behind the touch menu on coarse ones — always in
    // the DOM and reachable).
    expect(screen.getByRole('button', { name: REACTION_ADD_LABEL })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: REACTIONS_ROW_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: REACTION_BAR_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /React con/ })).not.toBeInTheDocument()
  })

  it('system lines carry no affordance at all', () => {
    renderFeed([makeMessage({ kind: 'system', authorId: 'system', text: '— hola —' })])

    expect(screen.queryByRole('button', { name: REACTION_ADD_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: REACTIONS_ROW_LABEL })).not.toBeInTheDocument()
  })
})

describe('aggregated chips row', () => {
  it('shows one chip per emoji with its count, ordered by count then whitelist order', () => {
    renderFeed([
      makeMessage({
        reactions: {
          '👍': ['peer-1'],
          '🎉': ['peer-1', 'peer-2', SELF_ID],
          '😂': ['peer-1', 'peer-2'],
        },
      }),
    ])

    // 🎉 (3) first, then 😂 (2), then 👍 (1): count descending; ties would
    // fall back to the fixed whitelist order.
    expect(chipNames()).toEqual(['🎉 3', '😂 2', '👍 1'])
  })

  it('highlights the own reaction (aria-pressed + visual class)', () => {
    renderFeed([makeMessage({ reactions: { '👍': ['peer-1', SELF_ID], '😂': ['peer-1'] } })])

    const mine = within(chipsRow()).getByRole('button', { name: '👍 2' })
    expect(mine).toHaveAttribute('aria-pressed', 'true')
    expect(mine.className).toContain('border-accent')

    const theirs = within(chipsRow()).getByRole('button', { name: '😂 1' })
    expect(theirs).toHaveAttribute('aria-pressed', 'false')
    expect(theirs.className).not.toContain('border-accent')
  })

  it('tooltips list the reactor nicknames, resolving the own peerId to the own nickname', () => {
    renderFeed([makeMessage({ reactions: { '👍': ['peer-1', SELF_ID] } })])

    expect(within(chipsRow()).getByRole('button', { name: '👍 2' })).toHaveAttribute(
      'title',
      'luna-cauta, yo-propio',
    )
  })

  it('falls back to the raw peerId for unknown reactors', () => {
    renderFeed([makeMessage({ reactions: { '👎': ['peer-desconocido-9'] } })])

    expect(within(chipsRow()).getByRole('button', { name: '👎 1' })).toHaveAttribute(
      'title',
      'peer-desconocido-9',
    )
  })

  it('clicking a chip toggles the own reaction for that emoji', () => {
    renderFeed([makeMessage({ reactions: { '👍': ['peer-1'] } })])

    fireEvent.click(within(chipsRow()).getByRole('button', { name: '👍 1' }))

    expect(toggleReaction).toHaveBeenCalledWith('room-1', 'm0', '👍')
  })
})

describe('quick-pick bar', () => {
  it('offers exactly the 7 whitelisted emojis in whitelist order on hover, and hides it on leave', () => {
    renderFeed([makeMessage()])
    const row = screen.getByText('hola 0')

    fireEvent.mouseOver(row)
    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })
    expect(
      within(bar)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([...REACT_EMOJIS])

    fireEvent.mouseOut(row)
    expect(screen.queryByRole('group', { name: REACTION_BAR_LABEL })).not.toBeInTheDocument()
  })

  it('opens on opener click and the pick routes through the manager (room row)', () => {
    renderFeed([makeMessage()])

    fireEvent.click(screen.getByRole('button', { name: REACTION_ADD_LABEL }))
    expect(screen.getByRole('group', { name: REACTION_BAR_LABEL })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'React with 🎉' }))

    expect(toggleReaction).toHaveBeenCalledWith('room-1', 'm0', '🎉')
    // A pick dismisses the bar.
    expect(screen.queryByRole('group', { name: REACTION_BAR_LABEL })).not.toBeInTheDocument()
  })

  it('routes DM rows through the directed payload (the `to` peer)', () => {
    renderFeed([makeMessage({ roomId: 'dm:peer-9' })])

    fireEvent.click(screen.getByRole('button', { name: REACTION_ADD_LABEL }))
    fireEvent.click(screen.getByRole('button', { name: 'React with ❤️' }))

    expect(toggleReaction).toHaveBeenCalledWith('dm:peer-9', 'm0', '❤️', 'peer-9')
  })

  it('offers no reaction affordance on manual channels (no swarm to carry react)', () => {
    renderFeed([
      makeMessage({ roomId: 'dm:manual:ABCDEF0123456789', reactions: { '👍': [SELF_ID] } }),
    ])

    expect(screen.queryByRole('button', { name: REACTION_ADD_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: REACTIONS_ROW_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '👍 1' })).not.toBeInTheDocument()
    // Audit D13 — the ⋯ trigger itself REMAINS: copying needs no swarm, so
    // the menu still exists carrying (at least) the Copy entry. No React
    // entry is mirrored into it.
    expect(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    expect(within(menu).getByRole('menuitem', { name: COPY_MESSAGE_LABEL })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: REACTION_ADD_LABEL })).not.toBeInTheDocument()
  })
})

describe('keyboard reachability (RNF-05)', () => {
  it('opens the bar from opener focus and dismisses it with Escape', () => {
    renderFeed([makeMessage()])
    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })

    // Native <button>: tab-reachable; focus alone opens the bar.
    fireEvent.focus(opener)
    expect(screen.getByRole('group', { name: REACTION_BAR_LABEL })).toBeInTheDocument()

    // The bar buttons are native buttons too: next Tab stop lands on 👍.
    const first = within(screen.getByRole('group', { name: REACTION_BAR_LABEL })).getAllByRole(
      'button',
    )[0]
    expect(first).toHaveTextContent('👍')

    fireEvent.keyDown(screen.getByText('hola 0'), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: REACTION_BAR_LABEL })).not.toBeInTheDocument()
  })

  it('picking with the keyboard toggles the reaction', () => {
    renderFeed([makeMessage({ reactions: { '👍': ['peer-1'] } })])
    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })

    fireEvent.focus(opener)
    fireEvent.click(screen.getByRole('button', { name: 'React with 👍' }))

    expect(toggleReaction).toHaveBeenCalledWith('room-1', 'm0', '👍')
  })
})

describe('message row actions (audit D1)', () => {
  const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'
  const CANONICAL_FP = 'A31F09BC77D24E5A0F1E2D3C4B5A6978'

  function fingerprintedPeer(): Peer[] {
    return [
      { id: 'peer-1', nickname: 'luna-cauta', fingerprint: PEER_FP, latencyMs: 42, degraded: false },
    ]
  }

  it('keeps the inline buttons layout-stable but transparent until row hover or focus-within', () => {
    renderFeed([makeMessage()])

    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })
    // Opacity only: the buttons keep their layout space on reveal — a
    // hover/focus reveal never shifts the feed. jsdom cannot express
    // :hover, so the classes are the pin (established pattern).
    expect(opener).toHaveClass('opacity-0')
    expect(opener).toHaveClass('group-hover:opacity-100')
    // Tabbing to the (still tabbable) button reveals it through the row's
    // focus-within.
    expect(opener).toHaveClass('group-focus-within:opacity-100')
    // The fade rides the C6 reduced-motion guard.
    expect(opener).toHaveClass('motion-safe:transition-opacity')
    // `hidden` never rides the opener itself — the space stays reserved
    // (the pointer-coarse:hidden needle below is asserted separately).
    expect(opener.className).not.toMatch(/(?:^|\s)hidden(?:\s|$)/)
  })

  it('drops the inline buttons on coarse pointers in favor of the per-row menu trigger', () => {
    renderFeed([makeMessage()])

    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })
    // The B7-verified v4 media-query variant: no hover on touch, so the
    // always-tappable inline buttons are gone under (pointer: coarse).
    expect(opener).toHaveClass('pointer-coarse:hidden')

    // The subtle ⋯ trigger rides the timestamp line: hidden on fine
    // pointers, shown only where the hover reveal cannot exist.
    const trigger = screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL })
    expect(trigger).toHaveClass('hidden', 'pointer-coarse:inline-flex')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens a per-row menu whose React entry pins the same quick-pick bar and routes through the manager', () => {
    renderFeed([makeMessage()])

    const trigger = screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL })
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })

    fireEvent.click(within(menu).getByRole('menuitem', { name: REACTION_ADD_LABEL }))
    // The menu closed into the SAME bar the opener pins (one code path).
    expect(screen.queryByRole('menu', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: REACTION_BAR_LABEL })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'React with 🎉' }))
    expect(toggleReaction).toHaveBeenCalledWith('room-1', 'm0', '🎉')
  })

  it('the menu Mute entry runs the same fingerprint-keyed mute as the inline button', () => {
    renderFeed([makeMessage()], fingerprintedPeer())

    // The inline affordance keeps the same touch model as the opener.
    expect(screen.getByRole('button', { name: 'Mute @luna-cauta' })).toHaveClass(
      'pointer-coarse:hidden',
    )

    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    // Same label, same store action as the inline mute button.
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Mute @luna-cauta' }))

    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([CANONICAL_FP])
  })

  it('mirrors exactly the actions the row has, and closes on Escape', () => {
    renderFeed([makeMessage()])
    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))

    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    // Fingerprint-less author: the row has no mute affordance, the menu
    // must not grow one.
    expect(within(menu).getByRole('menuitem', { name: REACTION_ADD_LABEL })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: /Mute @/ })).not.toBeInTheDocument()

    fireEvent.keyDown(screen.getByText('hola 0'), { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Audit D13 — copy-message: every user row gains a copy affordance on both
// per-row surfaces — the hover/focus-revealed inline button (fine pointers)
// and a «Copy message» entry in the ⋯ touch menu — writing the body's RAW
// markdown source to the clipboard and confirming on the shared H2 toast
// (success «Copied», honest warning on a denied clipboard).
// ---------------------------------------------------------------------------

function stubClipboard(writeText: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
}

/** The feed plus THE shared toast renderer (App mounts it once). */
function renderFeedWithToast(messages: Message[], peers: Peer[] = PEERS) {
  return render(
    <>
      <MessageFeed
        messages={messages}
        peers={peers}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />
      <FeedbackToast />
    </>,
  )
}

describe('copy message (audit D13)', () => {
  it('the hover-revealed button copies the RAW markdown source and toasts «Copied»', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    renderFeedWithToast([
      makeMessage({ text: '**hola** `code` and a [link](https://example.com)' }),
    ])

    const copy = screen.getByRole('button', { name: COPY_MESSAGE_LABEL })
    // Same D1 reveal vocabulary as the reaction opener/mute: opacity-only.
    expect(copy).toHaveClass('opacity-0', 'group-hover:opacity-100')
    expect(copy).toHaveClass('pointer-coarse:hidden')

    fireEvent.click(copy)

    // The RAW source — never the rendered HTML.
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('**hola** `code` and a [link](https://example.com)')
    const toast = await screen.findByText('Copied')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
  })

  it('works on own rows too (the affordance rides the D4 meta cluster)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    renderFeedWithToast([makeMessage({ authorId: 'self', text: 'mi propio mensaje' })])

    fireEvent.click(screen.getByRole('button', { name: COPY_MESSAGE_LABEL }))

    expect(writeText).toHaveBeenCalledWith('mi propio mensaje')
    await screen.findByText('Copied')
  })

  it('a denied clipboard shows the honest warning toast', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    stubClipboard(writeText)
    renderFeedWithToast([makeMessage()])

    fireEvent.click(screen.getByRole('button', { name: COPY_MESSAGE_LABEL }))

    const toast = await screen.findByText('Copy failed — the browser blocked clipboard access.')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(screen.queryByText('Copied')).not.toBeInTheDocument()
  })

  it('the touch menu carries the Copy entry and closes after the action', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    renderFeedWithToast([makeMessage()])

    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    fireEvent.click(within(menu).getByRole('menuitem', { name: COPY_MESSAGE_LABEL }))

    expect(writeText).toHaveBeenCalledWith('hola 0')
    expect(screen.queryByRole('menu', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
  })

  it('system lines keep no copy affordance', () => {
    renderFeed([makeMessage({ kind: 'system', authorId: 'system', text: '— hola —' })])

    expect(screen.queryByRole('button', { name: COPY_MESSAGE_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
  })
})

describe('reaction hit areas (audit A5)', () => {
  it('expands the inline opener to ≥40×40 px via the inset pseudo-element (no layout shift)', () => {
    renderFeed([makeMessage()])

    // The 🙂 opener rides the ~16 px author line; the absolutely-positioned
    // before box adds 12 px on every side of the small button — a real
    // 40×40 px hit area with zero impact on the row's layout or baseline.
    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })
    expect(opener).toHaveClass('relative', 'before:absolute', 'before:-inset-3')
    expect(opener).toHaveClass('before:content-[""]')
  })

  it('gives quick-pick buttons a 40×40 px box with the emoji centered', () => {
    renderFeed([makeMessage()])
    fireEvent.click(screen.getByRole('button', { name: REACTION_ADD_LABEL }))

    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })
    for (const button of within(bar).getAllByRole('button')) {
      expect(button).toHaveClass('min-h-10', 'min-w-10', 'inline-flex', 'items-center')
    }
  })

  it('raises the chips row to the 40 px floor without enlarging the emoji text', () => {
    renderFeed([makeMessage({ reactions: { '👍': [SELF_ID] } })])

    const chip = within(chipsRow()).getByRole('button', { name: '👍 1' })
    expect(chip).toHaveClass('min-h-10', 'inline-flex', 'items-center')
    expect(chip).toHaveClass('text-xs')
  })
})

describe('reaction bar overlay (audit D3)', () => {
  it('renders the bar out of flow — opening it shifts no row layout', () => {
    renderFeed([makeMessage()])
    const row = screen.getByText('hola 0').closest('.group') as HTMLElement
    const rowClassesBefore = row.className

    fireEvent.click(screen.getByRole('button', { name: REACTION_ADD_LABEL }))
    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })

    // The measured D3 evidence: an in-flow bar pushed every later message
    // down 24 px on open and the feed jittered under the pointer. The fix
    // is structural — the row root is the `relative` positioning context
    // and the bar hangs `absolute` below it (`top-full`, above its static
    // siblings via z-10), so it is NOT a flow child: its mount/unmount
    // cannot change any row's height. jsdom cannot measure layout, so the
    // classes are the pin (established pattern).
    expect(row).toHaveClass('relative')
    expect(bar).toHaveClass('absolute', 'top-full', 'z-10')
    // Pinned positively: the row's own class list is byte-identical with
    // the bar open — no layout-affecting class toggles on open/close.
    expect(row.className).toBe(rowClassesBefore)
  })

  it('gets the C2 floating-panel treatment and the C6-guarded fade', () => {
    renderFeed([makeMessage({ authorId: 'self' })])
    fireEvent.click(screen.getByRole('button', { name: REACTION_ADD_LABEL }))

    // The bar overlays content now, so it wears the same floating-panel
    // vocabulary as D1's touch menu, and its entrance rides the reduced-
    // motion-guarded fade class (C6: resolves to nothing under `reduce`).
    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })
    expect(bar).toHaveClass('shadow-elevated-md')
    expect(bar).toHaveClass('bg-surface', 'border-border-strong')
    expect(bar).toHaveClass('gritos-fade-in')
    // Anchored to the action side, mirroring the row alignment like the D1
    // menu: an own row grows the bar leftward from its bubble's edge.
    expect(bar).toHaveClass('right-0')
    expect(bar).not.toHaveClass('left-0')
  })

  it('anchors to the left on other-author rows', () => {
    renderFeed([makeMessage()])
    fireEvent.click(screen.getByRole('button', { name: REACTION_ADD_LABEL }))

    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })
    expect(bar).toHaveClass('left-0')
    expect(bar).not.toHaveClass('right-0')
  })
})

// ---------------------------------------------------------------------------
// Audit D4 — own rows drop the (always-you) nickname and ride the time +
// receipt as one atomic meta cluster INLINE at the trailing edge of the
// body. The D1 affordances must survive that restructure on own rows: same
// classes, same labels, same bar anchor.
// ---------------------------------------------------------------------------

describe('own-row reactions after the D4 restructure', () => {
  it('the hover-revealed opener keeps its D1 classes and opens the bar on own rows', () => {
    renderFeed([makeMessage({ authorId: 'self' })])

    // No nickname on own rows (audit D4) — and the opener still carries the
    // full D1 vocabulary (hover/focus reveal, coarse-pointer drop).
    expect(screen.queryByText('yo-propio')).not.toBeInTheDocument()
    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })
    expect(opener).toHaveClass('opacity-0', 'group-hover:opacity-100')
    expect(opener).toHaveClass('pointer-coarse:hidden')

    fireEvent.click(opener)
    expect(screen.getByRole('group', { name: REACTION_BAR_LABEL })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'React with 🎉' }))
    expect(toggleReaction).toHaveBeenCalledWith('room-1', 'm0', '🎉')
  })

  it('the touch trigger rides the own-row meta cluster and pins the same bar', () => {
    renderFeed([makeMessage({ authorId: 'self' })])

    // The ⋯ trigger sits INSIDE the body's trailing meta cluster — the same
    // atomic nowrap span that carries the time and the receipt.
    const meta = screen.getByLabelText('delivered').parentElement as HTMLElement
    expect(meta).toHaveClass('whitespace-nowrap')
    const trigger = within(meta).getByRole('button', { name: MESSAGE_ACTIONS_LABEL })
    expect(trigger).toHaveClass('hidden', 'pointer-coarse:inline-flex')

    fireEvent.click(trigger)
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    // Own rows offer no Mute entry (their author has no fingerprint to key).
    expect(within(menu).queryByRole('menuitem', { name: /Mute @/ })).not.toBeInTheDocument()
    fireEvent.click(within(menu).getByRole('menuitem', { name: REACTION_ADD_LABEL }))
    // The menu closed into the SAME bar, still anchored right-0 on own rows.
    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })
    expect(bar).toHaveClass('right-0')

    fireEvent.click(screen.getByRole('button', { name: 'React with 🎉' }))
    expect(toggleReaction).toHaveBeenCalledWith('room-1', 'm0', '🎉')
  })
})

// ---------------------------------------------------------------------------
// Issue #311 — the bubble geometry keeps the reaction UI out of the
// message's box: the chips render as a sibling BENEATH the [data-bubble],
// the quick-pick bar stays an out-of-flow sibling anchored to the row root,
// and the hover actions float in an absolute rail beside the bubble — no
// padding change or layout shift on the bubble itself.
// ---------------------------------------------------------------------------

describe('reaction UI around the bubble (issue #311)', () => {
  it('chips sit beneath the bubble, the bar stays an out-of-flow sibling, hover actions float beside it', () => {
    const view = renderFeed([makeMessage({ reactions: { '👍': [SELF_ID] } })])

    const bubble = screen.getByText('hola 0').closest('[data-bubble]') as HTMLElement
    expect(bubble).toHaveAttribute('data-bubble', 'other')

    // Chips: a sibling of the bubble (not inside it), directly beneath.
    const chips = chipsRow()
    expect(chips.parentElement).toBe(bubble.parentElement)
    expect(chips.previousElementSibling).toBe(bubble)

    // Hover actions: an out-of-flow rail inside the bubble's box but
    // positioned BESIDE it (left-full on other-author rows) — absolute, so
    // it can never shift the bubble's layout, and the bubble keeps the
    // fixed px-3/py-2 recipe.
    const opener = screen.getByRole('button', { name: REACTION_ADD_LABEL })
    const rail = opener.parentElement as HTMLElement
    expect(rail.parentElement).toBe(bubble)
    expect(rail).toHaveClass('absolute', 'top-1/2', '-translate-y-1/2', 'left-full', 'pl-1.5')
    expect(rail).not.toHaveClass('right-full')
    expect(bubble).toHaveClass('px-3', 'py-2')

    // The quick-pick bar stays an out-of-flow sibling of the bubble,
    // anchored to the row root right below it.
    fireEvent.click(opener)
    const bar = screen.getByRole('group', { name: REACTION_BAR_LABEL })
    expect(bar.parentElement).toBe(bubble.parentElement)
    expect(bar.previousElementSibling).toBe(bubble)
    expect(bar).toHaveClass('absolute', 'top-full', 'z-10')

    // Escape closes the pinned bar so the own-row rerender starts clean.
    fireEvent.keyDown(screen.getByText('hola 0'), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: REACTION_BAR_LABEL })).not.toBeInTheDocument()

    // Own rows mirror the rail to the bubble's LEFT edge; the chips keep
    // the same beneath-the-bubble slot.
    view.rerender(
      <MessageFeed
        messages={[makeMessage({ authorId: 'self', reactions: { '👍': [SELF_ID] } })]}
        peers={PEERS}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="feed"
      />,
    )
    const ownBubble = screen.getByText('hola 0').closest('[data-bubble]') as HTMLElement
    expect(ownBubble).toHaveAttribute('data-bubble', 'own')
    const ownRail = screen.getByRole('button', { name: REACTION_ADD_LABEL })
      .parentElement as HTMLElement
    expect(ownRail.parentElement).toBe(ownBubble)
    expect(ownRail).toHaveClass('right-full', 'pr-1.5')
    expect(ownRail).not.toHaveClass('left-full')
    expect(chipsRow().previousElementSibling).toBe(ownBubble)
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 2) — the Reply action on both per-message surfaces: a ↩
// hover-rail button (leading the rail, the D1 reveal vocabulary) and a
// «Reply» entry in the ⋯ touch menu. Activating either arms the composer's
// reply target — the memory-only useUiStore session field the composer's
// preview chip reads (task 3 consumes it at send time). Replyable rows are
// the user rows with an id: system lines early-return before any
// affordance exists, and the failed-decrypt `encrypted: true` placeholders
// have no real text to quote.
// ---------------------------------------------------------------------------

describe('reply action (issue #388, task 2)', () => {
  it('renders the hover-rail Reply button with its accessible name on a chat row', () => {
    renderFeed([makeMessage()])

    const reply = screen.getByRole('button', { name: REPLY_ACTION_LABEL })
    // A real <button>: keyboard Enter/Space activation needs no extra
    // wiring, and the D1 reveal keeps it tab-reachable (focus-within).
    expect(reply.tagName).toBe('BUTTON')
    expect(reply).toHaveClass('opacity-0', 'group-hover:opacity-100')
    expect(reply).toHaveClass('pointer-coarse:hidden')
    // The A5 inline hit area around the small glyph.
    expect(reply).toHaveClass('relative', 'before:absolute', 'before:-inset-3')
    // Leading the rail, before the reaction opener (the touch menu mirrors
    // the order).
    const rail = reply.parentElement as HTMLElement
    expect(rail.firstElementChild).toBe(reply)
  })

  it('offers no Reply on system lines', () => {
    renderFeed([makeMessage({ kind: 'system', authorId: 'system', text: '— hola —' })])

    expect(screen.queryByRole('button', { name: REPLY_ACTION_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
  })

  it('offers no Reply on failed-decrypt placeholders, keeping the menu with Copy', () => {
    renderFeed([makeMessage({ encrypted: true, text: '🔒 encrypted message' })])

    expect(screen.queryByRole('button', { name: REPLY_ACTION_LABEL })).not.toBeInTheDocument()
    // The ⋯ trigger stays (copy is unconditional); the menu carries no
    // Reply entry — there is no honest text to quote.
    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    expect(
      within(menu).queryByRole('menuitem', { name: REPLY_ACTION_LABEL }),
    ).not.toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: COPY_MESSAGE_LABEL })).toBeInTheDocument()
  })

  it('arming from the hover rail writes the store seam (id, nick, excerpt)', () => {
    renderFeed([makeMessage()])

    fireEvent.click(screen.getByRole('button', { name: REPLY_ACTION_LABEL }))

    expect(useUiStore.getState().replyTarget).toEqual({
      id: 'm0',
      authorNick: 'luna-cauta',
      excerpt: 'hola 0',
    })
  })

  it('arms from the ⋯ menu too, and a menu dismissal keeps the armed state', () => {
    renderFeed([makeMessage()])

    // The rail arms first (the pre-menu state).
    fireEvent.click(screen.getByRole('button', { name: REPLY_ACTION_LABEL }))
    expect(useUiStore.getState().replyTarget).not.toBeNull()

    // The menu's own entry arms (or replaces — one reply at a time) and
    // closes the menu into the armed state, like every action entry.
    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))
    const menu = screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })
    fireEvent.click(within(menu).getByRole('menuitem', { name: REPLY_ACTION_LABEL }))
    expect(useUiStore.getState().replyTarget).toEqual({
      id: 'm0',
      authorNick: 'luna-cauta',
      excerpt: 'hola 0',
    })
    expect(screen.queryByRole('menu', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()

    // Dismissal ≠ cancel: Escape closing a LATER menu must not touch the
    // armed target — only the composer's chip ✕/Escape (and task 3's
    // send) clear it.
    fireEvent.click(screen.getByRole('button', { name: MESSAGE_ACTIONS_LABEL }))
    expect(screen.getByRole('menu', { name: MESSAGE_ACTIONS_LABEL })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByText('hola 0'), { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: MESSAGE_ACTIONS_LABEL })).not.toBeInTheDocument()
    expect(useUiStore.getState().replyTarget).toEqual({
      id: 'm0',
      authorNick: 'luna-cauta',
      excerpt: 'hola 0',
    })
  })

  it('truncates the armed excerpt to the wire cap', () => {
    renderFeed([makeMessage({ text: 'x'.repeat(4000) })])

    fireEvent.click(screen.getByRole('button', { name: REPLY_ACTION_LABEL }))

    expect(useUiStore.getState().replyTarget?.excerpt).toBe('x'.repeat(REPLY_EXCERPT_MAX_LENGTH))
  })

  it('offers Reply on own rows too (the rail rides the D4 meta cluster)', () => {
    renderFeed([makeMessage({ authorId: 'self' })])

    fireEvent.click(screen.getByRole('button', { name: REPLY_ACTION_LABEL }))

    // The armed nick is the row's DISPLAYED name — the own nickname.
    expect(useUiStore.getState().replyTarget).toEqual({
      id: 'm0',
      authorNick: 'yo-propio',
      excerpt: 'hola 0',
    })
  })
})
