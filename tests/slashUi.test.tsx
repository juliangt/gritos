// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Sidebar } from '../src/components/sidebar/Sidebar'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import { SlashHelpModal } from '../src/components/chat/SlashHelpModal'
import { MessageItem } from '../src/components/chat/MessageItem'
import { resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import { SLASH_HELP_ESCAPE_HINT, SLASH_HELP_LABEL } from '../src/components/settings/messages'
import {
  CLEAR_FEED_DIALOG_BODY,
  CLEAR_FEED_DIALOG_TITLE,
  SLASH_POPUP_LABEL,
} from '../src/components/settings/messages'
import { SLASH_COMMANDS } from '../src/lib/slashCommands'
import { t } from '../src/i18n/index'
import { useAppStore, type Message, type Peer, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #99 Phase 2 — the UI endpoints of the executor seams: the /help
 * overlay, the sidebar popover prefill (/room password flow), the /clear
 * confirmation and the italic /me rendering convention.
 */

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  useSettingsStore.getState().resetSettings()
  useSettingsStore.getState().setSettings({ autoJoinLobby: false })
  // The fake transport guards any accidental join from the mounted layout;
  // these tests drive the stores directly, so the handle stays unused.
  installFakeTrystero()
  useUiStore.setState({
    joinPopoverName: null,
    helpOpen: false,
    clearFeedOpen: false,
    recoveryRoom: null,
  })
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  setJoinRoomFactory(null)
  vi.useRealTimers()
})

function peer(id: string, nickname: string): Peer {
  return { id, nickname, fingerprint: null, latencyMs: null, degraded: false }
}

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-lobby',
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

function userMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    roomId: 'room-lobby',
    authorId: 'self',
    authorNick: 'zorro-bravo',
    text: 'hola',
    ts: Date.now(),
    encrypted: false,
    status: 'sent',
    kind: 'user',
    ...overrides,
  }
}

describe('SlashHelpModal (/help overlay)', () => {
  it('lists every command straight from the parser table plus the escape hatch', () => {
    render(<SlashHelpModal open onClose={vi.fn()} />)

    const dialog = screen.getByRole('dialog', { name: SLASH_HELP_LABEL })
    for (const command of SLASH_COMMANDS) {
      expect(within(dialog).getByText(command.usage)).toBeInTheDocument()
      expect(within(dialog).getByText(command.help)).toBeInTheDocument()
    }
    expect(within(dialog).getByText(SLASH_HELP_ESCAPE_HINT)).toBeInTheDocument()
  })

  it('shows the Keyboard shortcuts block (audit E3): sidebar, quick switcher, room cycling', () => {
    render(<SlashHelpModal open onClose={vi.fn()} />)

    const dialog = screen.getByRole('dialog', { name: SLASH_HELP_LABEL })
    // The section heading, then one row per navigation shortcut: the key
    // combo (literal chrome in both locales) above the translated one-liner.
    expect(within(dialog).getByText(t('slash.helpShortcutsTitle'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutSidebarKey'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutSidebarDesc'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutSwitcherKey'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutSwitcherDesc'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutCycleKey'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutCycleDesc'))).toBeInTheDocument()
  })

  it('documents the panic combo as a fourth row with the honest safety property (issue #394)', () => {
    render(<SlashHelpModal open onClose={vi.fn()} />)

    const dialog = screen.getByRole('dialog', { name: SLASH_HELP_LABEL })
    // The combo is literal chrome like its siblings; the description must
    // carry the safety property: the shortcut only OPENS the confirmation
    // chain — the wipe itself still requires both confirms.
    expect(within(dialog).getByText(t('slash.shortcutPanicKey'))).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.shortcutPanicDesc'))).toBeInTheDocument()
    expect(t('slash.shortcutPanicKey')).toBe('Ctrl/Cmd+Shift+P')
    expect(t('slash.shortcutPanicDesc')).toContain('double-confirmation chain')
    expect(t('slash.shortcutPanicDesc')).toContain('still requires both confirms')
  })

  it('renders nothing while closed', () => {
    render(<SlashHelpModal open={false} onClose={vi.fn()} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('Esc closes it through the Modal focus trap', () => {
    const onClose = vi.fn()
    render(<SlashHelpModal open onClose={onClose} />)
    // The trap listens on document (capture phase).
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ChatLayout shows the overlay when the executor flips the ui-store seam', () => {
    render(<ChatLayout />)
    expect(screen.queryByRole('dialog', { name: SLASH_HELP_LABEL })).not.toBeInTheDocument()

    act(() => {
      useUiStore.getState().openHelp()
    })
    expect(screen.getByRole('dialog', { name: SLASH_HELP_LABEL })).toBeInTheDocument()
    expect(screen.getByText('/nick <name>')).toBeInTheDocument()

    act(() => {
      useUiStore.getState().closeHelp()
    })
    expect(screen.queryByRole('dialog', { name: SLASH_HELP_LABEL })).not.toBeInTheDocument()
  })
})

describe('Sidebar join-popover prefill (/room password flow seam)', () => {
  it('opens the popover prefilled when the executor flips the ui-store seam', () => {
    render(<Sidebar />)
    expect(screen.queryByLabelText('Room name')).not.toBeInTheDocument()

    act(() => {
      useUiStore.getState().openJoinPopover('sala-secreta')
    })
    expect(screen.getByLabelText('Room name')).toHaveValue('sala-secreta')
    // Audit C2 — the popover is a floating panel: md elevation token plus
    // the strong border token, so its edge stays findable in dark theme.
    const form = screen.getByLabelText('Room name').closest('form')
    expect(form).toHaveClass('shadow-elevated-md', 'border-border-strong')

    // Dismissing clears the seam: the popover closes for the store too.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useUiStore.getState().joinPopoverName).toBeNull()
    expect(screen.queryByLabelText('Room name')).not.toBeInTheDocument()
  })

  it('the manual + Join toggle and the seam share one popover', () => {
    useUiStore.getState().openJoinPopover('desde-comando')
    render(<Sidebar />)
    // Toggling the button keeps the form open (the seam still holds the name)
    // and dismissing from the form clears both sources.
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    expect(screen.getByLabelText('Room name')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useUiStore.getState().joinPopoverName).toBeNull()
    expect(screen.queryByLabelText('Room name')).not.toBeInTheDocument()
  })
})

describe('/me rendering convention (MessageItem)', () => {
  it('renders an isAction row as the italic "*nick action*" line, no Markdown pass', () => {
    render(
      <MessageItem
        message={userMessage({ text: 'se estira **despacio**', isAction: true })}
        grouped={false}
        peers={[]}
        mentionCandidates={[]}
        ownNickname="zorro-bravo"
      />,
    )
    expect(screen.getByText('*zorro-bravo se estira **despacio***').tagName).toBe('EM')
  })

  it('a peer action row uses the disambiguated nickname', () => {
    render(
      <MessageItem
        message={userMessage({
          authorId: 'peer-1',
          authorNick: 'luna-cauta',
          text: 'asiente',
          isAction: true,
        })}
        peers={[peer('peer-1', 'luna-cauta')]}
        grouped={false}
        mentionCandidates={[]}
        ownNickname="zorro-bravo"
      />,
    )
    expect(screen.getByText('*luna-cauta asiente*').tagName).toBe('EM')
  })

  it('a plain message keeps the Markdown rendering (no isAction flag)', () => {
    render(
      <MessageItem
        message={userMessage({ text: '**negrita**' })}
        grouped={false}
        peers={[]}
        mentionCandidates={[]}
        ownNickname="zorro-bravo"
      />,
    )
    expect(screen.getByText('negrita').tagName).toBe('STRONG')
  })
})

describe('/clear confirmation (ChatLayout + ConfirmDialog)', () => {
  function seedRoomWithHistory() {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(room({ messages: [userMessage()], fifoTrimmed: true }))
  }

  it('only an explicit confirm wipes the local feed', () => {
    seedRoomWithHistory()
    render(<ChatLayout />)
    expect(screen.getByText('hola')).toBeInTheDocument()

    act(() => {
      useUiStore.getState().requestClearFeed()
    })
    expect(screen.getByRole('dialog', { name: CLEAR_FEED_DIALOG_TITLE })).toBeInTheDocument()
    expect(screen.getByText(CLEAR_FEED_DIALOG_BODY)).toBeInTheDocument()

    // Cancel: untouched.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(useAppStore.getState().rooms['room-lobby']?.messages).toHaveLength(1)

    // Confirm: the feed view empties, the room and its latched facts stay.
    act(() => {
      useUiStore.getState().requestClearFeed()
    })
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    const stored = useAppStore.getState().rooms['room-lobby']
    expect(stored?.messages).toEqual([])
    expect(stored?.fifoTrimmed).toBe(true)
    expect(useUiStore.getState().clearFeedOpen).toBe(false)
  })
})

describe('/room password recovery (ChatLayout)', () => {
  it('offers the prefilled join form once the armed room exhausts the heuristic', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-secreta' })
    store.upsertRoom(room({ id: 'room-secreta', name: 'secreta', status: 'error' }))
    // What the executor's /room success armed.
    useUiStore.getState().armPasswordRecovery('secreta')

    render(<ChatLayout />)
    const recovery = screen.getByRole('region', { name: 'Join with password' })
    expect(within(recovery).getByLabelText('Room name')).toHaveValue('secreta')

    // Dismissing retires the offer and clears the ui-store seam.
    fireEvent.click(within(recovery).getByRole('button', { name: 'Cancel' }))
    expect(useUiStore.getState().recoveryRoom).toBeNull()
    expect(screen.queryByRole('region', { name: 'Join with password' })).not.toBeInTheDocument()
  })

  it('does not offer the form for other rooms', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(room({ id: 'room-secreta', name: 'secreta', status: 'error' }))
    store.upsertRoom(room())
    useUiStore.getState().armPasswordRecovery('secreta')

    render(<ChatLayout />)
    expect(screen.queryByRole('region', { name: 'Join with password' })).not.toBeInTheDocument()
  })

  // Issue #125 — a wrong-password/nonexistent room over healthy trackers no
  // longer reaches `error`: it stays `searching` with the latched peerless
  // hint, which must arm the same prefilled recovery offer.
  it('offers the form for a searching room whose peerless hint latched (issue #125)', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-secreta' })
    store.upsertRoom(
      room({ id: 'room-secreta', name: 'secreta', status: 'searching', peerlessHint: true }),
    )
    useUiStore.getState().armPasswordRecovery('secreta')

    render(<ChatLayout />)
    const recovery = screen.getByRole('region', { name: 'Join with password' })
    expect(within(recovery).getByLabelText('Room name')).toHaveValue('secreta')
  })

  it('does not offer the form for a plain searching room without the hint', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-secreta' })
    store.upsertRoom(room({ id: 'room-secreta', name: 'secreta', status: 'searching' }))
    useUiStore.getState().armPasswordRecovery('secreta')

    render(<ChatLayout />)
    expect(screen.queryByRole('region', { name: 'Join with password' })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #389 (task 3) — the /topic row rides the SLASH_COMMANDS table, so
// both UI endpoints pick it up for free; these tests pin that they actually
// do: the composer autocomplete and the /help overlay.
// ---------------------------------------------------------------------------

describe('/topic autocomplete in the composer (issue #389, task 3)', () => {
  it('typing "/t" lists exactly the /topic option with its literal usage and localized help', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(room())
    render(<ChatLayout />)

    fireEvent.change(screen.getByLabelText('Write a message'), { target: { value: '/t' } })
    const listbox = screen.getByRole('listbox', { name: SLASH_POPUP_LABEL })
    // '/t' is a unique prefix in the table: one option, the topic row.
    expect(within(listbox).getAllByRole('option')).toHaveLength(1)
    // The option's accessible name is usage + help: the literal-English
    // usage (protocol grammar) and the localized description.
    expect(
      within(listbox).getByRole('option', {
        name: (accessibleName) => accessibleName.includes('/topic <text…>'),
      }),
    ).toBeInTheDocument()
    expect(
      within(listbox).getByRole('option', {
        name: (accessibleName) => accessibleName.includes(t('slash.topicHelp')),
      }),
    ).toBeInTheDocument()
  })
})

describe('/help overlay /topic row (issue #389, task 3)', () => {
  it('renders the row straight from the table: literal usage + localized description', () => {
    render(<SlashHelpModal open onClose={vi.fn()} />)

    const dialog = screen.getByRole('dialog', { name: SLASH_HELP_LABEL })
    expect(within(dialog).getByText('/topic <text…>')).toBeInTheDocument()
    expect(within(dialog).getByText(t('slash.topicHelp'))).toBeInTheDocument()
    // The clearing contract is part of the shipped description.
    expect(t('slash.topicHelp')).toContain('clear')
  })
})
