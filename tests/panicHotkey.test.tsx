// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import { resetManagerForTests } from '../src/lib/p2p/roomManager'
import {
  INITIAL_APP_STATE,
  useAppStore,
  type ActiveView,
  type Identity,
  type Room,
} from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'

/**
 * Issue #394 (task 2) — the Ctrl/Cmd+Shift+P panic hotkey, wired into the
 * audit-E3 window keydown next to Ctrl/Cmd+B and Ctrl/Cmd+K: the combo arms
 * the SAME double-confirmation chain the Privacy tab's button opens (the
 * shared `useUiStore.panicStage` seam from task 1), so the safety property
 * holds — the hotkey is a shortcut to the ritual, never a replacement (the
 * destructive wipe still requires BOTH explicit confirms). Pins: held-key
 * auto-repeat opens nothing; a press while the chain is open never restarts
 * or rewinds it (`openPanicConfirm` is a no-op from any non-null stage);
 * NO input guard, on purpose (the modifiers make ordinary typing
 * impossible); no regression to B/K; and the final confirm runs the real
 * panic wipe exactly as the settingsModal task-1 suite pins it.
 */

const PANIC_TITLE = 'Wipe everything and leave'
const FIRST_BODY = 'Nickname, keys, settings and every local trace will be wiped. Continue?'
const FINAL_BODY =
  'This action is definitive: every connection will be closed and the app will reload to start from scratch.'
const SWITCHER_DIALOG = 'Quick switcher'

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useSettingsStore.getState().setSettings({ autoJoinLobby: false })
  useAppStore.setState(useAppStore.getInitialState())
  useUiStore.setState({ sidebarCollapsed: false, settingsOpen: false, panicStage: null })
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  vi.unstubAllGlobals()
})

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

function makeRoom(overrides: Partial<Room> = {}): Room {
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

/** Replaces the whole app state with the given conversations. */
function seedStore(seed: { rooms?: Room[]; activeView?: ActiveView | null }): void {
  useAppStore.setState({
    ...INITIAL_APP_STATE,
    identity: IDENTITY,
    rooms: Object.fromEntries((seed.rooms ?? []).map((room) => [room.id, room])),
    activeView: seed.activeView ?? null,
  })
}

const FULL_SEED = {
  rooms: [makeRoom({ id: 'room-lobby' }), makeRoom({ id: 'room-dev', name: 'dev' })],
  activeView: { kind: 'room', id: 'room-lobby' } as ActiveView,
}

function pressCombo(
  key: string,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
) {
  fireEvent.keyDown(window, { key, ...modifiers })
}

describe('Panic hotkey Ctrl/Cmd+Shift+P (issue #394, task 2)', () => {
  it('opens the FIRST confirmation through the shared seam (Ctrl+Shift+P)', () => {
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    expect(useUiStore.getState().panicStage).toBeNull()
    expect(screen.queryByRole('dialog', { name: PANIC_TITLE })).not.toBeInTheDocument()

    pressCombo('p', { ctrlKey: true, shiftKey: true })

    // The seam is armed and the first dialog of THE one chain renders at the
    // ChatLayout root — the exact dialog the Privacy button opens (same
    // RF-08 copy, the safe Cancel focused by the trap).
    expect(useUiStore.getState().panicStage).toBe('confirm')
    expect(screen.getByRole('dialog', { name: PANIC_TITLE })).toBeInTheDocument()
    expect(screen.getByText(FIRST_BODY)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    // Opening the chain has wiped nothing.
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()
  })

  it('opens with Cmd+Shift+P too (the mac modifier), in either key case', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('P', { metaKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('confirm')
    expect(screen.getByRole('dialog', { name: PANIC_TITLE })).toBeInTheDocument()

    // Cancel between the two so the second press opens from scratch.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useUiStore.getState().panicStage).toBeNull()

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('confirm')
  })

  it('the second press while open is idempotent: no restart, no rewind', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    // At 'confirm': a repeat keeps the FIRST dialog, exactly once.
    pressCombo('p', { ctrlKey: true, shiftKey: true })
    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('confirm')
    expect(screen.getAllByRole('dialog', { name: PANIC_TITLE })).toHaveLength(1)
    expect(screen.getByText(FIRST_BODY)).toBeInTheDocument()
    expect(screen.queryByText(FINAL_BODY)).not.toBeInTheDocument()

    // At 'final' (the destructive stage): a press must not rewind to the
    // first dialog either — the chain only ever moves forward on explicit
    // confirms.
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    expect(useUiStore.getState().panicStage).toBe('final')
    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('final')
    expect(screen.getByText(FINAL_BODY)).toBeInTheDocument()
    expect(screen.queryByText(FIRST_BODY)).not.toBeInTheDocument()
  })

  it('held-key auto-repeat opens nothing (the event-layer guard)', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    fireEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true, repeat: true })

    expect(useUiStore.getState().panicStage).toBeNull()
    expect(screen.queryByRole('dialog', { name: PANIC_TITLE })).not.toBeInTheDocument()
  })

  it('works while the focus is in the composer — the deliberate NO input guard', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    const composer = screen.getByLabelText('Write a message') as HTMLTextAreaElement
    composer.focus()
    expect(document.activeElement).toBe(composer)

    // Fired FROM the composer textarea (it bubbles to the window listener
    // with the input as target): the combo still opens, because Ctrl/Cmd+
    // Shift+P cannot be ordinary typing — the modifiers are part of the
    // combo, the same reasoning the audit-E3 comment states for Ctrl/Cmd+K.
    fireEvent.keyDown(composer, { key: 'p', ctrlKey: true, shiftKey: true })

    expect(useUiStore.getState().panicStage).toBe('confirm')
    expect(screen.getByRole('dialog', { name: PANIC_TITLE })).toBeInTheDocument()
  })

  it('preventDefaults the combo so the browser never eats it (Firefox private window)', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    const event = createEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true })
    fireEvent(window, event)
    expect(event.defaultPrevented).toBe(true)
    expect(useUiStore.getState().panicStage).toBe('confirm')
  })

  it('the exact modifier shape: plain p / shift+p / ctrl+p / meta+p / alt mixes never open', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('p')
    pressCombo('p', { shiftKey: true })
    pressCombo('p', { ctrlKey: true })
    pressCombo('p', { metaKey: true })
    pressCombo('p', { ctrlKey: true, altKey: true })
    pressCombo('p', { metaKey: true, altKey: true })
    pressCombo('p', { altKey: true, shiftKey: true })
    // Sibling keys with the same modifiers belong to no branch at all.
    pressCombo('k', { ctrlKey: true, shiftKey: true })
    pressCombo('b', { ctrlKey: true, shiftKey: true })

    expect(useUiStore.getState().panicStage).toBeNull()
    expect(screen.queryByRole('dialog', { name: PANIC_TITLE })).not.toBeInTheDocument()
  })

  it('double confirm wipes everything through the real panic path (the task-1 mold)', async () => {
    useSettingsStore.getState().setSettings({ theme: 'dark' })
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    localStorage.setItem('other-app:data', 'keep-me')
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    // The shell mounts BEFORE the location stub: its boot-time hash readers
    // run against the real jsdom location; the stub only serves the wipe's
    // reload below (verbatim from the settingsModal task-1 panic suite —
    // the real `panicWipe` runs, no module mock).
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('confirm')
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // Second confirmation before anything is destroyed — the hotkey path
    // reaches the same ritual, one confirm still never wipes.
    expect(useUiStore.getState().panicStage).toBe('final')
    expect(screen.getByText(FINAL_BODY)).toBeInTheDocument()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // The final confirm cleared the stage for the synchronous window before
    // the async wipe reloads (`resetPanicConfirm` runs BEFORE `panicWipe`).
    expect(useUiStore.getState().panicStage).toBeNull()
    expect(Object.keys(localStorage).filter((key) => key.startsWith('gritos:'))).toEqual([])
    expect(localStorage.getItem('other-app:data')).toBe('keep-me')
    expect(useSettingsStore.getState().settings.theme).toBe('system')
    expect(useAppStore.getState().identity).toBeNull()
    // Issue #154 — panicWipe is async (the IndexedDB clears are awaited):
    // drain the tail so the reload lands before the environment is unstubbed.
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })

  it('a single confirm stops at the second dialog and wipes nothing', () => {
    useSettingsStore.getState().setSettings({ theme: 'dark' })
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    expect(useUiStore.getState().panicStage).toBe('final')
    expect(screen.getByText(FINAL_BODY)).toBeInTheDocument()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()
    expect(useSettingsStore.getState().settings.theme).toBe('dark')
    expect(reload).not.toHaveBeenCalled()
  })

  it('cancel at the first stage clears the chain without wiping', () => {
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('confirm')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(useUiStore.getState().panicStage).toBeNull()
    expect(screen.queryByRole('dialog', { name: PANIC_TITLE })).not.toBeInTheDocument()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()
  })

  it('Esc closes the chain at either stage without wiping', () => {
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(useUiStore.getState().panicStage).toBe('confirm')
    // Esc through the Modal focus trap (it listens on document, capture).
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(useUiStore.getState().panicStage).toBeNull()
    expect(screen.queryByRole('dialog', { name: PANIC_TITLE })).not.toBeInTheDocument()

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    expect(useUiStore.getState().panicStage).toBe('final')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(useUiStore.getState().panicStage).toBeNull()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()
  })

  it('no regression: Ctrl/Cmd+B still toggles the sidebar next to the combo', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)

    pressCombo('b', { ctrlKey: true })
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)
    pressCombo('b', { metaKey: true })
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)
    // And the panic chain stayed shut throughout.
    expect(useUiStore.getState().panicStage).toBeNull()
  })

  it('no regression: Ctrl/Cmd+K still opens the quick switcher next to the combo', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('k', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: SWITCHER_DIALOG })).toBeInTheDocument()
    expect(useUiStore.getState().panicStage).toBeNull()

    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter rooms and direct messages' }), {
      key: 'Escape',
    })
    expect(screen.queryByRole('dialog', { name: SWITCHER_DIALOG })).not.toBeInTheDocument()

    pressCombo('p', { ctrlKey: true, shiftKey: true })
    expect(screen.getByRole('dialog', { name: PANIC_TITLE })).toBeInTheDocument()
  })
})
