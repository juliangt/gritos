// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Badge } from '../src/components/common/Badge'
import { StatusDot } from '../src/components/common/StatusDot'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { en } from '../src/i18n/en'
import { setLocale, t, tPlural } from '../src/i18n/index'
import type { Peer, Room } from '../src/stores/useAppStore'

/**
 * Issue #119 phase 3 — the inline-literal migration: proves that the
 * formerly hardcoded aria labels and counts now RESOLVE THROUGH the i18n
 * runtime inside the real components (not just that the dictionary holds
 * the strings — i18nCopy.test.ts covers the key-level contract):
 *
 *  (a) StatusDot's three connection-status labels render through `t`,
 *  (b) ChatHeader's peer count renders through the `chat.connectedStatus`
 *      tPlural pair at 1 and 2 inside the §10.3 status text (audit E1: the
 *      separate `common.peerCount` span is gone — the count renders once;
 *      DmHeader's count keeps the `common.peerCount` pair),
 *  (c) Badge's unread pill renders through the `common.unreadCount` pair,
 *  and that all of it is LOCALE-LIVE (an es flip re-renders the labels).
 */

afterEach(() => {
  cleanup()
  setLocale('en')
})

function peer(id: string): Peer {
  return { id, nickname: `nick-${id}`, fingerprint: null, latencyMs: null, degraded: false }
}

function roomWithPeers(peers: Peer[]): Room {
  return {
    id: 'room-1',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers,
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
  }
}

describe('StatusDot — a11y labels resolve through t', () => {
  it('renders the three §10.3 status labels (en)', () => {
    const { rerender } = render(<StatusDot status="searching" />)
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', 'looking for people')
    // Audit H4 — the technical relay detail the visible §10.3 line dropped
    // rides the plain searching dot's tooltip.
    expect(screen.getByRole('img')).toHaveAttribute(
      'title',
      'Looking for people on the Nostr relays…',
    )
    rerender(<StatusDot status="connected" />)
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', 'connected')
    rerender(<StatusDot status="error" />)
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', 'connection problem')
    // The exact-text contract: the rendered strings are the dictionary's.
    expect(en['chat.statusSearching']).toBe('looking for people')
  })

  it('is locale-live: the label flips with the locale and back', () => {
    const { rerender } = render(<StatusDot status="searching" />)
    setLocale('es')
    rerender(<StatusDot status="searching" />)
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', t('chat.statusSearching'))
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', 'buscando personas')
    setLocale('en')
    rerender(<StatusDot status="searching" />)
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', 'looking for people')
  })
})

describe('ChatHeader — peer count through the tPlural pair', () => {
  it('renders 1 and 2 peers inside the status text through chat.connectedStatus (audit E1: once)', () => {
    const { rerender } = render(
      <ChatHeader room={roomWithPeers([peer('a')])} onToggleSidebar={() => {}} />,
    )
    // The count rides the §10.3 status text ('· 1 person with you'), the
    // only place it renders since audit E1 dropped the separate
    // `common.peerCount` span (the old hardcoded 'peer'/'peers' ternary
    // died with issue #119; audit H4 humanized the sentence).
    expect(screen.getByText('Connected · 1 person with you')).toBeInTheDocument()

    rerender(<ChatHeader room={roomWithPeers([peer('a'), peer('b')])} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Connected · 2 people with you')).toBeInTheDocument()
    // No bare count element anywhere (the status span's full text does not
    // match a bare query — this asserts the duplicate's absence).
    expect(screen.queryByText('2 people')).not.toBeInTheDocument()

    // The pair itself, at the template level.
    expect(tPlural('chat.connectedStatus', 1)).toBe('Connected · 1 person with you')
    expect(tPlural('chat.connectedStatus', 2)).toBe('Connected · 2 people with you')
  })
})

describe('ChatHeader — the #295 transport fact renders through the keys', () => {
  it('appends the sampled transport fact to the status line when connected (R6)', () => {
    const connected = (overrides: Partial<Room> = {}): Room => ({
      ...roomWithPeers([peer('a'), peer('b')]),
      ...overrides,
    })
    // The sampled summary flows through the store field the
    // useTransportSample action writes (the status text reads it from the
    // room record — the same composition the unit pins cover).
    const { rerender } = render(
      <ChatHeader room={connected({ linkSummary: 'direct' })} onToggleSidebar={() => {}} />,
    )
    expect(screen.getByText('Connected · 2 people with you · direct P2P')).toBeInTheDocument()

    rerender(<ChatHeader room={connected({ linkSummary: 'relay' })} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Connected · 2 people with you · via TURN')).toBeInTheDocument()

    rerender(<ChatHeader room={connected({ linkSummary: 'mixed' })} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Connected · 2 people with you · direct + TURN')).toBeInTheDocument()

    // Honesty over completeness: 'unknown' and absent render the base line.
    rerender(<ChatHeader room={connected({ linkSummary: 'unknown' })} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Connected · 2 people with you')).toBeInTheDocument()
    rerender(<ChatHeader room={connected()} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Connected · 2 people with you')).toBeInTheDocument()

    // Never while searching/error, even with a (stale) sample on record.
    rerender(
      <ChatHeader
        room={connected({ status: 'searching', peers: [] })}
        onToggleSidebar={() => {}}
      />,
    )
    expect(screen.getByText('Looking for people…')).toBeInTheDocument()
    rerender(
      <ChatHeader
        room={connected({ status: 'error', peers: [], linkSummary: 'direct' })}
        onToggleSidebar={() => {}}
      />,
    )
    expect(screen.getByText('Connection problem')).toBeInTheDocument()
  })

  it('the dot gains the per-peer detail (roomLinkDetail) and is locale-live', () => {
    const room: Room = {
      ...roomWithPeers([peer('a'), peer('b')]),
      linkSummary: 'mixed',
      linkPaths: { 'peer-a': 'direct', 'peer-b': 'relay', 'peer-c': 'unknown' },
    }
    const { rerender } = render(<ChatHeader room={room} onToggleSidebar={() => {}} />)
    // 'unknown' entries never count: the detail speaks about the determinable
    // paths only, composed from the chat.link* keys and the numbers.
    expect(screen.getByRole('img', { name: '1 direct P2P · 1 via TURN' })).toHaveAttribute(
      'title',
      '1 direct P2P · 1 via TURN',
    )

    setLocale('es')
    rerender(<ChatHeader room={room} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Conectado · 2 personas contigo · directo + TURN')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '1 P2P directo · 1 vía TURN' })).toBeInTheDocument()

    setLocale('en')
    rerender(<ChatHeader room={room} onToggleSidebar={() => {}} />)
    expect(screen.getByText('Connected · 2 people with you · direct + TURN')).toBeInTheDocument()
  })

  it('without a determinable sample the dot keeps its plain connected label', () => {
    // All-unknown sample → roomLinkDetail is null → no detail anywhere.
    render(
      <ChatHeader
        room={{ ...roomWithPeers([peer('a')]), linkPaths: { 'peer-a': 'unknown' } }}
        onToggleSidebar={() => {}}
      />,
    )
    expect(screen.getByRole('img', { name: 'connected' })).toBeInTheDocument()
    expect(screen.getByText('Connected · 1 person with you')).toBeInTheDocument()
  })
})

describe('Badge — unread pill through the plural pair', () => {
  it('renders 1 unread / 2 unread through common.unreadCount', () => {
    const { rerender } = render(<Badge count={1} />)
    expect(screen.getByText('1')).toHaveAttribute('aria-label', '1 unread')
    rerender(<Badge count={2} />)
    expect(screen.getByText('2')).toHaveAttribute('aria-label', '2 unread')
    expect(tPlural('common.unreadCount', 1)).toBe('1 unread')
    expect(tPlural('common.unreadCount', 2)).toBe('2 unread')
  })
})
