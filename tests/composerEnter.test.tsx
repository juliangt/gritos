// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import { ChatInput } from '../src/components/chat/ChatInput'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import type { Room } from '../src/stores/useAppStore'

/**
 * Audit D15 (P3, umbrella #166) — the Settings → Appearance composer
 * Enter-key preference ('send' / 'newline'). Pins the tab's control face
 * (since audit F5 the theme/text-size/Enter picks share the segmented
 * control — real same-name radios re-styled — with the tab writing the
 * settings store only) and its persistence into `gritos:settings` (no
 * sixth localStorage key).
 *
 * The apply path — ChatInput's keydown honoring the pick in both modes,
 * with the popup precedence and the helper-line swap — is pinned by
 * tests/chatInput.test.tsx's Enter-mode suite; the store-side
 * validation/rehydration faces by settingsValidation/settingsPersistence.
 * Issue #388 (task 3) adds an apply-path face HERE too: the armed reply's
 * stamping must ride EVERY send path of the picked mode (the mode decides
 * WHICH keys send, never WHAT a send carries), pinned below against the
 * same send-seam stub mold the chatInput suite uses.
 */

// Issue #388 (task 3) — the send seam stub (the chatInput.test.tsx mold):
// only the room-mode methods the composer destructures and calls here.
const { sendChat, sendTyping } = vi.hoisted(() => ({
  sendChat: vi.fn(),
  sendTyping: vi.fn(),
}))

vi.mock('../src/hooks/useRoomManager', () => ({
  // Stable references: the component's cleanup effects depend on them.
  useRoomManager: () => ({ sendChat, sendTyping }),
}))

function makeRoom(overrides: Partial<Room> = {}): Room {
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

const composerTextarea = () => screen.getByLabelText('Write a message') as HTMLTextAreaElement

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  // The guarded form (the lifecycle-effect mold, task 2): a disarmed reset
  // stays write-free — an unguarded clearReply() fires the persist
  // middleware's setItem and would re-create the `gritos:ui` envelope this
  // file's no-sixth-key pin forbids.
  if (useUiStore.getState().replyTarget !== null) useUiStore.getState().clearReply()
})

afterEach(() => {
  cleanup()
  useSettingsStore.getState().resetSettings()
  localStorage.clear()
  // The guarded form (the lifecycle-effect mold): a disarmed unmount stays
  // write-free.
  if (useUiStore.getState().replyTarget !== null) useUiStore.getState().clearReply()
})

describe('composer Enter-mode picker (Settings → Appearance, audit D15)', () => {
  it('renders the two segments with Send message selected by default', () => {
    render(<AppearanceTab />)

    expect(screen.getByRole('radio', { name: 'Send message' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Insert a line break' })).not.toBeChecked()
  })

  it('selecting "Insert a line break" persists the choice and re-selects the radio without a reload', () => {
    render(<AppearanceTab />)

    fireEvent.click(screen.getByRole('radio', { name: 'Insert a line break' }))

    // The tab writes the settings store (the theme write path)…
    expect(useSettingsStore.getState().settings.composerEnter).toBe('newline')
    // …which lands in the persisted record like every other field.
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          composerEnter: string
        }
      ).composerEnter,
    ).toBe('newline')
    expect(screen.getByRole('radio', { name: 'Insert a line break' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Send message' })).not.toBeChecked()
  })

  it('switching back to "Send message" restores the default mode', () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<AppearanceTab />)
    expect(screen.getByRole('radio', { name: 'Insert a line break' })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: 'Send message' }))

    expect(useSettingsStore.getState().settings.composerEnter).toBe('send')
    expect(screen.getByRole('radio', { name: 'Send message' })).toBeChecked()
  })

  it('the persisted choice rides gritos:settings — no sixth localStorage key', () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<AppearanceTab />)

    expect(screen.getByRole('radio', { name: 'Insert a line break' })).toBeChecked()
    const keys = Object.keys(localStorage)
    expect(keys).toContain(SETTINGS_STORAGE_KEY)
    expect(keys.filter((key) => key.startsWith('gritos:'))).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 3) — the reply stamping's Enter-mode face: the mode
// decides WHICH keys send ('newline' → Ctrl/Cmd+Enter and the Send button),
// never WHAT a send carries. Every 'newline' send path goes through the
// same sendText seam as the default Enter, so an armed reply stamps its
// three fields and closes the chip from all of them, and a plain Enter —
// the mode's line-break, never a send — neither sends nor disarms.
// ---------------------------------------------------------------------------

describe('composer send paths stamp the armed reply (issue #388, task 3)', () => {
  beforeEach(() => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
  })

  it("the 'newline' mode stamps the armed reply on Ctrl+Enter", () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(composerTextarea(), { target: { value: 'con control' } })

    fireEvent.keyDown(composerTextarea(), { key: 'Enter', ctrlKey: true })

    expect(sendChat).toHaveBeenCalledWith('room-1', 'con control', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'hola',
      replyAuthor: 'luna-cauta',
    })
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })

  it("the Send button stamps too, and plain Enter neither sends nor disarms in 'newline'", () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(composerTextarea(), { target: { value: 'por el botón' } })

    // Plain Enter is the native line break in this mode: no send, no disarm.
    fireEvent.keyDown(composerTextarea(), { key: 'Enter' })
    expect(sendChat).not.toHaveBeenCalled()
    expect(useUiStore.getState().replyTarget).not.toBeNull()
    expect(screen.getByRole('note', { name: /Replying to/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(sendChat).toHaveBeenCalledWith('room-1', 'por el botón', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'hola',
      replyAuthor: 'luna-cauta',
    })
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })
})
