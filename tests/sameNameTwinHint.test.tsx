// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from '../src/App'
import { leaveRoom, resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import { useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { installFakeTrystero } from './fakeTrystero'
import { t } from '../src/i18n/index'

/**
 * Issue #396 (task 2) — the same-name coexistence hint. Task 1 stopped
 * ONBOARDING from creating same-name twins (a keyed pick flips
 * `autoJoinLobby` off), but the amplifying path survives: joining a keyed
 * room through the + Join popover AFTER onboarding (the default first
 * visit keeps `autoJoinLobby` on) leaves the session in TWO same-named
 * rooms — the auto-joined public `#lobby` and the keyed `#lobby` — with
 * sidebar rows that read identically. The suite pins the seam contract:
 *
 *  - a keyed join (Private or Sealed) that resolves while a public room of
 *    the same name is active arms the `sameNamePublicTwin` ui-store seam
 *    with the PUBLIC twin's record id, and the chat shell renders the
 *    SameNameTwinBanner on the focused keyed room;
 *  - the banner's [Leave] exits the PUBLIC twin through the same manager
 *    path the sidebar's room ✕ uses (store no longer holds that id) and
 *    clears the seam; the keyed room stays;
 *  - dismissing (✕) clears the seam and the banner without leaving
 *    anything;
 *  - a keyed join with NO same-name public room arms nothing, and a
 *    public join never arms;
 *  - the visibility is DERIVED per render: a twin left by other means
 *    (the manager's leaveRoom, the sidebar ✕'s own path) hides the banner
 *    while the seam itself stays armed.
 */

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

beforeEach(() => {
  localStorage.clear()
  window.history.pushState({}, '', '/')
  useSettingsStore.getState().resetSettings()
  // The seam is session-only in the module-level ui store: drop any arming
  // a previous test left behind (the shareDeepLinks discipline).
  useUiStore.getState().clearSameNamePublicTwin()
  // The fake swarm installs the manager's joinRoom factory; its handles are
  // not inspected here (the assertions read the store records: room ids,
  // mode markers, the seam), so the return value is deliberately discarded.
  installFakeTrystero()
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  setJoinRoomFactory(null)
  window.history.pushState({}, '', '/')
  vi.useRealTimers()
})

/**
 * Boots the chat shell with an existing identity (no onboarding) and waits
 * for the default-boot public #lobby auto-join — the canonical public twin
 * every keyed-join scenario here overlaps with.
 */
async function bootWithPublicLobby(): Promise<string> {
  useAppStore.getState().setIdentity(IDENTITY)
  render(<App />)
  const lobbyRoomId = await deriveRoomId('lobby')
  await waitFor(() => {
    expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
  })
  return lobbyRoomId
}

/** Joins `name` in the given keyed mode through the sidebar's + Join popover. */
async function keyedJoinViaPopover(
  name: string,
  mode: 'Private' | 'Sealed',
  secret: string,
): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
  fireEvent.change(screen.getByLabelText('Room name'), { target: { value: name } })
  fireEvent.click(screen.getByRole('radio', { name: mode }))
  fireEvent.change(screen.getByLabelText('Room password'), { target: { value: secret } })
  fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))
}

describe('same-name coexistence — arming the seam (issue #396, task 2)', () => {
  it('a PRIVATE join of a name whose public room is active arms the seam and shows the banner', async () => {
    const publicLobbyId = await bootWithPublicLobby()
    const privateKeyedId = await deriveRoomId('lobby', 'clave-secreta')

    await keyedJoinViaPopover('lobby', 'Private', 'clave-secreta')

    // The join focuses the keyed room; the seam names the PUBLIC twin's
    // record id (the [Leave] target), not the keyed join's own.
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: privateKeyedId })
    })
    expect(useUiStore.getState().sameNamePublicTwin).toEqual({
      name: 'lobby',
      publicRoomId: publicLobbyId,
    })
    // The banner states the fact with the header badge's own mode word.
    expect(
      await screen.findByText(
        t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
      ),
    ).toBeInTheDocument()
  })

  it('a SEALED join of the same name arms it too, with the sealed mode word', async () => {
    const publicLobbyId = await bootWithPublicLobby()
    const sealedKeyId = await deriveSealedRoomId('lobby')

    await keyedJoinViaPopover('lobby', 'Sealed', 'frase-sellada')

    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedKeyId })
    })
    expect(useUiStore.getState().sameNamePublicTwin).toEqual({
      name: 'lobby',
      publicRoomId: publicLobbyId,
    })
    expect(
      await screen.findByText(
        t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgeSealed') }),
      ),
    ).toBeInTheDocument()
  })

  it('a keyed join with NO same-name public room arms nothing and renders no banner', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    const privateKeyedId = await deriveRoomId('estudio', 'clave-estudio')

    // The name has no public namesake anywhere in the store: the overlap
    // the seam describes does not exist.
    await keyedJoinViaPopover('estudio', 'Private', 'clave-estudio')

    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: privateKeyedId })
    })
    expect(useAppStore.getState().rooms[privateKeyedId]?.hasPassword).toBe(true)
    expect(useUiStore.getState().sameNamePublicTwin).toBeNull()
    expect(
      screen.queryByText(
        t('chat.sameNameTwinBanner', { name: 'estudio', mode: t('chat.modeBadgePrivate') }),
      ),
    ).not.toBeInTheDocument()
  })

  it('a public join never arms the seam', async () => {
    await bootWithPublicLobby()

    // The default Public mode join (the day-one behavior) through the same
    // popover: no keyed join is involved, so no overlap warning may arm.
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: 'plaza' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    const plazaId = await deriveRoomId('plaza')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: plazaId })
    })
    expect(useUiStore.getState().sameNamePublicTwin).toBeNull()
  })
})

describe('same-name coexistence — the banner actions (issue #396, task 2)', () => {
  it("[Leave] removes the PUBLIC twin, keeps the keyed room and clears the seam", async () => {
    const publicLobbyId = await bootWithPublicLobby()
    const privateKeyedId = await deriveRoomId('lobby', 'clave-secreta')
    await keyedJoinViaPopover('lobby', 'Private', 'clave-secreta')
    await screen.findByText(
      t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
    )

    // The explicit user action: one press, one leave, no confirmation.
    fireEvent.click(
      screen.getByRole('button', { name: t('chat.sameNameTwinLeaveAria', { name: 'lobby' }) }),
    )

    // The PUBLIC twin's record is gone from the store; the keyed room and
    // the focus stay untouched; the seam retired (one-shot per overlap).
    await waitFor(() => {
      expect(useAppStore.getState().rooms[publicLobbyId]).toBeUndefined()
    })
    expect(useAppStore.getState().rooms[privateKeyedId]).toBeDefined()
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: privateKeyedId })
    expect(useUiStore.getState().sameNamePublicTwin).toBeNull()
    expect(
      screen.queryByText(
        t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
      ),
    ).not.toBeInTheDocument()
  })

  it('dismiss (✕) clears the seam and the banner without leaving any room', async () => {
    const publicLobbyId = await bootWithPublicLobby()
    const privateKeyedId = await deriveRoomId('lobby', 'clave-secreta')
    await keyedJoinViaPopover('lobby', 'Private', 'clave-secreta')
    await screen.findByText(
      t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
    )

    fireEvent.click(screen.getByRole('button', { name: t('chat.sameNameTwinDismiss') }))

    expect(useUiStore.getState().sameNamePublicTwin).toBeNull()
    expect(
      screen.queryByText(
        t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
      ),
    ).not.toBeInTheDocument()
    // The dismissal is not a leave: both records survive.
    expect(useAppStore.getState().rooms[publicLobbyId]).toBeDefined()
    expect(useAppStore.getState().rooms[privateKeyedId]).toBeDefined()
  })

  it('the banner clears when the twin is left by other means (derived visibility)', async () => {
    const publicLobbyId = await bootWithPublicLobby()
    await keyedJoinViaPopover('lobby', 'Private', 'clave-secreta')
    await screen.findByText(
      t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
    )

    // The sidebar ✕'s own path (the manager leaveRoom the list fires): the
    // banner's gate derives per render, so the gone record hides the banner
    // WITHOUT the seam being cleared — a fresh public join of the name
    // would legitimately re-show it (the same record id derives back).
    await leaveRoom(publicLobbyId)

    await waitFor(() => {
      expect(
        screen.queryByText(
          t('chat.sameNameTwinBanner', { name: 'lobby', mode: t('chat.modeBadgePrivate') }),
        ),
      ).not.toBeInTheDocument()
    })
    expect(useUiStore.getState().sameNamePublicTwin).toEqual({
      name: 'lobby',
      publicRoomId: publicLobbyId,
    })
  })
})
