// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ChatInput } from '../src/components/chat/ChatInput'
import { TypingBar } from '../src/components/chat/TypingBar'
import { FileTransferCards } from '../src/components/chat/FileTransferCards'
import { SLASH_POPUP_LABEL, fileCardLabel } from '../src/components/settings/messages'
import type { FileTransferRecord } from '../src/lib/p2p/fileTransfer'
import type { Peer, Room } from '../src/stores/useAppStore'

/**
 * Issue #312 task 2 — the surfaces flanking the feed align with the
 * centered reading column Task 1 gave the message list:
 *
 *  1. The typing bar keeps a full-width strip (height + aria-live region)
 *     while the text centers in a `max-w-3xl mx-auto` wrapper whose `px-4`
 *     aligns it with the feed bubbles at column + 16.
 *  2. The file-transfer cards strip keeps its full-bleed border/surface
 *     chrome while the cards center in a `max-w-3xl` wrapper (empty state
 *     still renders nothing).
 *  3. The composer's #310 2-column grid resolves against a centered
 *     `max-w-3xl` wrapper inside the full-bleed chrome strip — and the
 *     wrapper's `relative` keeps the slash/mention popups (`absolute
 *     bottom-full left-0`) anchored above the textarea's left edge.
 */

const { sendChat, sendTyping } = vi.hoisted(() => ({
  sendChat: vi.fn(),
  sendTyping: vi.fn(),
}))

vi.mock('../src/hooks/useRoomManager', () => ({
  useRoomManager: () => ({ sendChat, sendTyping }),
}))

afterEach(cleanup)

function peer(id: string, nickname: string): Peer {
  return { id, nickname, fingerprint: null, latencyMs: null, degraded: false }
}

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

/** A valid incoming offer as the §12.4 engine would record it. */
function makeIncomingOfferRecord(): FileTransferRecord {
  return {
    key: 'peer-9:transfer-1',
    roomId: 'room-1',
    peerId: 'peer-9',
    direction: 'receive',
    meta: {
      id: 'transfer-1',
      name: 'notes.txt',
      size: 1,
      mime: 'text/plain',
      chunks: 1,
      enc: false,
    },
    state: 'offer',
    transferred: 0,
    url: null,
    failureReason: null,
    hashVerified: false,
  }
}

describe('TypingBar reading column (issue #312, task 2)', () => {
  it('centers the typing text in the column wrapper of a full-width aria-live strip', () => {
    render(<TypingBar typing={{ p1: 1 }} peers={[peer('p1', 'luna-cauta')]} />)

    const text = screen.getByText('luna-cauta is typing…')
    // The inner wrapper carries the column geometry; `px-4` keeps the text
    // aligned with the feed bubbles at column + 16.
    expect(text).toHaveClass('mx-auto', 'w-full', 'max-w-3xl', 'px-4', 'pt-1')
    // The outer strip stays full-width and keeps the live region + height.
    expect(text.parentElement).toHaveClass('h-6')
    expect(text.parentElement).toHaveAttribute('aria-live', 'polite')
  })
})

describe('FileTransferCards reading column (issue #312, task 2)', () => {
  it('keeps the strip chrome full-bleed while the cards center in the column wrapper', () => {
    render(
      <FileTransferCards
        records={[makeIncomingOfferRecord()]}
        peerNick={() => 'luna-cauta'}
        onAccept={() => {}}
        onDecline={() => {}}
        onCancel={() => {}}
        onDismiss={() => {}}
      />,
    )

    // The section is the full-bleed strip: border/surface stay on it, the
    // column cap must not.
    const section = screen.getByRole('region', { name: 'File transfers' })
    expect(section).toHaveClass('border-t', 'border-border', 'bg-surface', 'py-2')
    expect(section).not.toHaveClass('max-w-3xl')

    // The card sits inside the centered column wrapper (a direct child of
    // the strip), not directly on the section.
    const card = screen.getByLabelText(fileCardLabel('notes.txt', 'luna-cauta'))
    expect(card).toHaveClass('rounded-lg', 'border', 'border-border', 'bg-bg', 'px-3', 'py-2')
    const column = card.parentElement as HTMLElement
    expect(column).toHaveClass(
      'mx-auto',
      'flex',
      'w-full',
      'max-w-3xl',
      'flex-col',
      'gap-2',
      'px-3',
    )
    expect(column.parentElement).toBe(section)
  })

  it('renders nothing while no transfer is live for the view', () => {
    const { container } = render(
      <FileTransferCards
        records={[]}
        peerNick={() => null}
        onAccept={() => {}}
        onDecline={() => {}}
        onCancel={() => {}}
        onDismiss={() => {}}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('ChatInput reading column (issue #312, task 2)', () => {
  it('anchors the slash popup to the centered grid wrapper above the textarea', () => {
    render(<ChatInput room={room()} />)

    const grid = screen.getByLabelText('Write a message').parentElement as HTMLElement
    expect(grid).toHaveClass('relative', 'mx-auto', 'grid', 'w-full', 'max-w-3xl')

    fireEvent.change(screen.getByLabelText('Write a message'), { target: { value: '/' } })

    // The popup's positioning parent is the column wrapper: `absolute
    // bottom-full left-0` anchors it above the textarea's left edge,
    // inside the centered column.
    const listbox = screen.getByRole('listbox', { name: SLASH_POPUP_LABEL })
    expect(listbox).toHaveClass('absolute', 'bottom-full', 'left-0')
    expect(listbox.parentElement).toBe(grid)
  })
})
