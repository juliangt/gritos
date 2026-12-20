// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../src/App'
import { joinRoom, resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import { EMPTY_ROOM_PASSWORD_TEXT } from '../src/lib/rooms'
import { useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { buildSetupParam } from '../src/lib/setupLinks'
import { fakePeerJoins, installFakeTrystero, makeFakeRemotePeer } from './fakeTrystero'
import { t } from '../src/i18n/index'

/**
 * Issue #41 — '#room=<name>' deep links end to end: a returning visitor
 * lands in the linked room (hash consumed), a first visit carries the room
 * through onboarding, failures degrade to the current behavior, and a link
 * to a password room ends in the regular password join flow — never in the
 * URL or localStorage.
 *
 * Issue #294 (task 5) — SEALED-flagged links ('&s=1') prompt for the
 * passphrase BEFORE any join on both deep-link paths: the shell parks on
 * the sealed prompt (no manager call, hash consumed), onboarding collects
 * the passphrase in the enter form and refuses an empty one before the
 * identity exists. The password-room recovery flow above is untouched.
 *
 * Issue #386 (task 4) — every UNFLAGGED link is a NAME-ONLY join (RF-05:
 * the URL never carries the password), so it lands in the public branch
 * even when the sender meant a private room — and a populated public
 * namesake looks exactly like the private room expected. Every such join
 * (chat shell, setup companion, onboarding carry-through) arms the
 * `linkedPublicJoin` disclosure seam; the chat shell shows the
 * LinkedPublicJoinBanner on the matching room and its button opens the
 * password-recovery section regardless of the room's status. Sealed links
 * never arm it.
 */

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  localStorage.clear()
  window.history.pushState({}, '', '/')
  useSettingsStore.getState().resetSettings()
  // Issue #386 (task 4) — the disclosure seam is session-only in the
  // module-level ui store: drop any arming a previous test left behind.
  useUiStore.getState().clearLinkedPublicJoin()
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  setJoinRoomFactory(null)
  window.history.pushState({}, '', '/')
  vi.useRealTimers()
})

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

describe('deep links — chat shell (existing identity)', () => {
  it('lands in the linked room, focuses it and consumes the hash', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=test')
    render(<App />)

    const linkedRoomId = await deriveRoomId('test')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[linkedRoomId]).toBeDefined()
    })
    // The linked room is the destination even though the lobby auto-join
    // also ran (default settings).
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(2) // lobby + link
    })
    // The header shows the linked room; the hash is gone (a reload would
    // not re-trigger the join).
    expect(screen.getByRole('heading', { name: '#test' })).toBeInTheDocument()
    expect(window.location.hash).toBe('')
  })

  it('joins only the linked room when autoJoinLobby is off', async () => {
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=mi-sala')
    render(<App />)

    const linkedRoomId = await deriveRoomId('mi-sala')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('')
  })

  it('degrades to the current behavior on an invalid linked name', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=!!nope!!')
    render(<App />)

    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: lobbyRoomId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1) // lobby only
    expect(screen.getByRole('button', { name: 'Account and settings' })).toBeInTheDocument()
    expect(window.location.hash).toBe('')
  })

  it('degrades gracefully when the linked join hits the room cap', async () => {
    // The manager checks the cap BEFORE the join dedup, so a full cap fails
    // every boot join (lobby re-join included): nothing may crash and the
    // shell must stay usable.
    useSettingsStore.getState().setSettings({ maxActiveRooms: 1 })
    await joinRoom('lobby') // takes the only slot before the app mounts
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=otra')
    render(<App />)

    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(useAppStore.getState().activeView).toBeNull()
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Account and settings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ Join' })).toBeInTheDocument()
    expect(window.location.hash).toBe('')
  })
})

describe('deep links — onboarding carry-through', () => {
  it('lands a first visit in the linked room after the nickname', async () => {
    window.history.pushState({}, '', '/#room=pueblo-libre')
    render(<App />)

    // The onboarding screen announces the linked room.
    const enterForm = screen.getByRole('form', { name: 'Enter the room' })
    expect(within(enterForm).getByText('#pueblo-libre')).toBeInTheDocument()
    expect(within(enterForm).getByText(/from the shared link\./)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    const linkedRoomId = await deriveRoomId('pueblo-libre')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    expect(window.location.hash).toBe('')
  })

  it('carries the link through onboarding even with autoJoinLobby off', async () => {
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    window.history.pushState({}, '', '/#room=duo')
    render(<App />)

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const linkedRoomId = await deriveRoomId('duo')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('')
  })
})

describe('deep links — password rooms (RF-05)', () => {
  it('offers the prefilled password join form once the link cannot find peers', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=secreta')
    render(<App />)

    // The no-password join lands in the public namespace, which can never
    // find the password room's peers.
    const publicRoomId = await deriveRoomId('secreta')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[publicRoomId]).toBeDefined()
    })
    expect(window.location.hash).toBe('')

    // Exhaust the not-found heuristic.
    useAppStore.getState().setRoomStatus(publicRoomId, 'error')

    // The existing password-room join flow appears, prefilled with the
    // linked name; the URL carries no password ever.
    const recovery = await screen.findByRole('region', { name: 'Join with password' })
    expect(within(recovery).getByLabelText('Room name')).toHaveValue('secreta')

    fireEvent.click(within(recovery).getByRole('radio', { name: 'Private' }))
    fireEvent.change(within(recovery).getByLabelText('Room password'), {
      target: { value: 'clave-secreta' },
    })
    fireEvent.submit(within(recovery).getByRole('form', { name: 'Join by name' }))

    const passwordRoomId = await deriveRoomId('secreta', 'clave-secreta')
    await waitFor(() => {
      expect(fake.configs.some((entry) => entry.roomId === passwordRoomId)).toBe(true)
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: passwordRoomId })
    })
    expect(useAppStore.getState().rooms[passwordRoomId]?.hasPassword).toBe(true)

    // The password never leaks into the URL or localStorage.
    expect(window.location.hash).not.toContain('clave-secreta')
    for (const key of Object.keys(localStorage)) {
      expect(localStorage.getItem(key)).not.toContain('clave-secreta')
    }
  })

  it('the recovery form can be dismissed', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=secreta')
    render(<App />)

    const publicRoomId = await deriveRoomId('secreta')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[publicRoomId]).toBeDefined()
    })
    useAppStore.getState().setRoomStatus(publicRoomId, 'error')

    await screen.findByRole('region', { name: 'Join with password' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Join with password' })).not.toBeInTheDocument()
    })
  })

  it('the unflagged password-room link keeps its day-one behavior next to the sealed flag (degradation guard)', async () => {
    // The #294 parser change must not perturb the plain links: an unflagged
    // link still auto-joins (public namespace) and arms the recovery form.
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=secreta')
    render(<App />)

    const publicRoomId = await deriveRoomId('secreta')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[publicRoomId]).toBeDefined()
    })
    expect(window.location.hash).toBe('')
    useAppStore.getState().setRoomStatus(publicRoomId, 'error')
    expect(await screen.findByRole('region', { name: 'Join with password' })).toBeInTheDocument()
  })
})

describe('deep links — sealed rooms (issue #294)', () => {
  it('chat shell: prompts for the passphrase BEFORE any join, refuses empty, then joins sealed', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=sellada&s=1')
    render(<App />)

    // The prompt stands (the sealed flag routed here, not into a join) and
    // the hash is consumed, but NO manager call ever dialed the sealed
    // swarm — only the lobby auto-join may appear in the configs.
    expect(await screen.findByText(t('chat.sealedDeepLinkPrompt'))).toBeInTheDocument()
    expect(window.location.hash).toBe('')
    const sealedId = await deriveSealedRoomId('sellada')
    expect(fake.configs.some((entry) => entry.roomId === sealedId)).toBe(false)
    expect(useAppStore.getState().rooms[sealedId]).toBeUndefined()

    // Empty passphrase: the reused inline error, still no join.
    fireEvent.submit(screen.getByRole('form', { name: 'Join with password' }))
    expect(screen.getByRole('alert')).toHaveTextContent(EMPTY_ROOM_PASSWORD_TEXT)
    expect(fake.configs.some((entry) => entry.roomId === sealedId)).toBe(false)

    // Any non-empty passphrase goes out as the options-object join (a
    // WRONG one joins too — the swarm is public by design; the unreadable
    // result speaks through the placeholders + hint, never a blocking
    // error).
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'frase' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join with password' }))

    await waitFor(() => {
      expect(fake.configs.some((entry) => entry.roomId === sealedId)).toBe(true)
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedId })
    })
    expect(useAppStore.getState().rooms[sealedId]?.sealed).toBe(true)
    expect(useAppStore.getState().rooms[sealedId]?.hasPassword).toBe(false)
    // RF-05: the passphrase never lands in the URL or storage.
    expect(window.location.hash).not.toContain('frase')
    for (const key of Object.keys(localStorage)) {
      expect(localStorage.getItem(key)).not.toContain('frase')
    }
  })

  it('chat shell: dismissing the prompt joins nothing', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    window.history.pushState({}, '', '/#room=sellada&s=1')
    render(<App />)

    await screen.findByText(t('chat.sealedDeepLinkPrompt'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByText(t('chat.sealedDeepLinkPrompt'))).not.toBeInTheDocument()
    })
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeView).toBeNull()
  })

  it('onboarding: the flagged link renders the passphrase form and refuses an empty passphrase before the identity', async () => {
    window.history.pushState({}, '', '/#room=pueblo&s=1')
    render(<App />)

    // The linked-room hint and the sealed prompt render; the #292 room
    // section still does not (R1: the deep link wins, now sealed-aware).
    const enterForm = screen.getByRole('form', { name: 'Enter the room' })
    expect(within(enterForm).getByText('#pueblo')).toBeInTheDocument()
    expect(within(enterForm).getByText(t('chat.sealedDeepLinkPrompt'))).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'Public' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Room password')).toBeInTheDocument()

    // Enter with an empty passphrase: the reused inline error, BEFORE the
    // identity exists (no half-entered state) and before any join.
    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))
    expect(screen.getByRole('alert')).toHaveTextContent(EMPTY_ROOM_PASSWORD_TEXT)
    expect(useAppStore.getState().identity).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    // With the passphrase, Enter creates the identity and joins SEALED
    // (the options object — the sealed-prefix swarm, store room flagged).
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'frase' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const sealedId = await deriveSealedRoomId('pueblo')
    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedId })
    })
    expect(useAppStore.getState().rooms[sealedId]?.sealed).toBe(true)
    expect(useAppStore.getState().rooms[sealedId]?.hasPassword).toBe(false)
    expect(window.location.hash).toBe('')
    expect(window.location.hash).not.toContain('frase')
  })

  it('onboarding: an unflagged link keeps the plain carry-through (no passphrase asked)', async () => {
    window.history.pushState({}, '', '/#room=duo')
    render(<App />)

    const enterForm = screen.getByRole('form', { name: 'Enter the room' })
    expect(within(enterForm).getByText('#duo')).toBeInTheDocument()
    expect(screen.queryByText(t('chat.sealedDeepLinkPrompt'))).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const linkedRoomId = await deriveRoomId('duo')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    expect(useAppStore.getState().rooms[linkedRoomId]?.sealed).toBeUndefined()
  })
})

describe('deep links — public-branch disclosure (issue #386, task 4)', () => {
  /** Joins one v2-capable peer into the named room's fake swarm (POPULATED branch). */
  async function populateBranch(roomId: string, peerId: string, nick: string): Promise<void> {
    const room = fake.rooms[fake.configs.findIndex((entry) => entry.roomId === roomId)]
    if (room === undefined) throw new Error(`expected a joined fake room for ${roomId}`)
    await fakePeerJoins(room, await makeFakeRemotePeer(peerId), { nick })
  }

  it('an unflagged #room=lobby link into a POPULATED public branch shows the disclosure banner naming the room', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=lobby')
    render(<App />)

    // The linked join dedups with the lobby auto-join (same name-only key).
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    await populateBranch(lobbyRoomId, 'peer-lobby', 'vecino')

    // The GAP B scenario: a normal-looking, populated room on the chat
    // shell — the banner now names the room and states the fact.
    expect(screen.getByRole('heading', { name: '#lobby' })).toBeInTheDocument()
    // Explicit timeout: findByText's 1 s default raced the join + banner
    // render on loaded CI runners (the v1.4.0 deploy gate red at 19:33Z).
    // The condition is arrival-of-render, so a wider window only costs
    // time on genuine regressions.
    expect(
      await screen.findByText(t('chat.linkedPublicJoinBanner', { name: 'lobby' }), undefined, {
        timeout: 5000,
      }),
    ).toBeInTheDocument()
    expect(useUiStore.getState().linkedPublicJoin).toEqual({ name: 'lobby' })
  })

  it("the banner's button mounts the password form even though the room is connected and populated", async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=lobby')
    render(<App />)

    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    await populateBranch(lobbyRoomId, 'peer-lobby', 'vecino')
    await screen.findByText(t('chat.linkedPublicJoinBanner', { name: 'lobby' }))

    // The day-one gate would never mount the recovery section here: a
    // connected, populated room never exhausts the not-found heuristic.
    expect(screen.queryByRole('region', { name: 'Join with password' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Password join form' }))

    const recovery = await screen.findByRole('region', { name: 'Join with password' })
    expect(within(recovery).getByLabelText('Room name')).toHaveValue('lobby')
  })

  it('dismissing the banner hides it and the form and clears the store flag', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=lobby')
    render(<App />)

    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    await screen.findByText(t('chat.linkedPublicJoinBanner', { name: 'lobby' }))
    fireEvent.click(screen.getByRole('button', { name: 'Password join form' }))
    await screen.findByRole('region', { name: 'Join with password' })

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the public-room notice' }))
    await waitFor(() => {
      expect(
        screen.queryByText(t('chat.linkedPublicJoinBanner', { name: 'lobby' })),
      ).not.toBeInTheDocument()
      expect(screen.queryByRole('region', { name: 'Join with password' })).not.toBeInTheDocument()
    })
    expect(useUiStore.getState().linkedPublicJoin).toBeNull()
  })

  it('a SEALED-flagged link never arms the banner (the SealedJoinPrompt path is unchanged)', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=sellada&s=1')
    render(<App />)

    await screen.findByText(t('chat.sealedDeepLinkPrompt'))
    expect(useUiStore.getState().linkedPublicJoin).toBeNull()

    // Join sealed: the room view then shows the very name the banner's
    // gate matches, yet the disclosure must never appear.
    fireEvent.change(screen.getByLabelText('Room password'), { target: { value: 'frase' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Join with password' }))

    const sealedId = await deriveSealedRoomId('sellada')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedId })
    })
    expect(
      screen.queryByText(t('chat.linkedPublicJoinBanner', { name: 'sellada' })),
    ).not.toBeInTheDocument()
    expect(useUiStore.getState().linkedPublicJoin).toBeNull()
  })

  it('an unflagged link carried through onboarding shows the same banner once the chat shell renders', async () => {
    window.history.pushState({}, '', '/#room=pueblo-libre')
    render(<App />)

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const linkedRoomId = await deriveRoomId('pueblo-libre')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    // The seam is the module-level store, so the arming done by
    // OnboardingScreen survives the switch to the chat shell.
    expect(
      await screen.findByText(t('chat.linkedPublicJoinBanner', { name: 'pueblo-libre' })),
    ).toBeInTheDocument()
    expect(useUiStore.getState().linkedPublicJoin).toEqual({ name: 'pueblo-libre' })
  })

  it('the setup-link companion join arms the banner too', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    const param = buildSetupParam({ relays: ['wss://relay.example'], autoJoinLobby: false })
    if (param === null) throw new Error('expected a non-null setup param')
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    // Confirm-to-apply first (zero joins), then Apply runs the companion
    // join — inherently name-only, so the disclosure arms with it.
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    expect(
      await screen.findByText(t('chat.linkedPublicJoinBanner', { name: 'community' })),
    ).toBeInTheDocument()
    expect(useUiStore.getState().linkedPublicJoin).toEqual({ name: 'community' })
  })
})
