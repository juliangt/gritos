// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DmHeader } from '../src/components/dm/DmHeader'
import { TOFU_STORAGE_KEY, isTofuVerified, pinTofuFingerprint } from '../src/lib/tofu'
import { INITIAL_APP_STATE, useAppStore, type DmChannel } from '../src/stores/useAppStore'

/**
 * Issue #122 regression: the DM header must render the peer fingerprint in
 * the SAME spaced 8×4 form for every transport. The room and manual paths
 * store the spaced display string while the signal path stores the canonical
 * 32-hex one; before the fix the header printed whichever spelling it got,
 * so two private chats side by side showed the format differently.
 *
 * Audit G2 (issue #267): the fingerprint is verifiable in place — a
 * "Mark as verified" control persists the mark INSIDE the peer's existing
 * `gritos:tofu` record, the ✓ affordance rides the fingerprint row, the
 * compare nudge is suppressed for a verified peer, and the key-CHANGED
 * warning always outranks the mark.
 */

const SPACED = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
const VERIFY_NOTICE = 'Compare it with your contact to verify their identity'
const VERIFIED_NOTICE = 'You marked this fingerprint as verified'
const KEY_CHANGED_WARNING = '⚠ The fingerprint changed since your last verification'

function channel(overrides: Partial<DmChannel> = {}): DmChannel {
  return {
    peerId: 'peer-a',
    peerNick: 'zorro-b',
    peerFingerprint: SPACED,
    messages: [],
    unread: 0,
    expiredCount: 0,
    available: true,
    typing: {},
    keyChanged: false,
    verified: false,
    compat: 'compatible',
    ...overrides,
  }
}

/** Seeds the store with the channel under its peerId (the TOFU key). */
function seedChannel(channel: DmChannel): void {
  useAppStore.setState({ dms: { [channel.peerId]: channel } })
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
})

describe('DmHeader fingerprint normalization (issue #122)', () => {
  it('renders a canonical-form fingerprint as the spaced 8×4 groups', () => {
    render(<DmHeader channel={channel({ peerFingerprint: 'a31f09bc77d24e5a51c0ffee12345678' })} onToggleSidebar={() => {}} />)
    expect(screen.getByText(SPACED)).toBeInTheDocument()
  })

  it('renders a display-form fingerprint unchanged (single shared format)', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)
    expect(screen.getByText(SPACED)).toBeInTheDocument()
  })

  it('keeps the em-dash placeholder when no fingerprint is known', () => {
    render(<DmHeader channel={channel({ peerFingerprint: null })} onToggleSidebar={() => {}} />)
    expect(screen.getByText('— — —')).toBeInTheDocument()
  })
})

describe('DmHeader mark-as-verified (audit G2, issue #267)', () => {
  it('offers the control for a pinned, unverified fingerprint and keeps the compare nudge', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)
    expect(screen.getByRole('button', { name: 'Mark as verified' })).toBeInTheDocument()
    expect(screen.getByText(VERIFY_NOTICE)).toBeInTheDocument()
    expect(screen.queryByText(VERIFIED_NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Fingerprint verified' })).not.toBeInTheDocument()
  })

  it('persists the mark inside the existing tofu record and flips the channel mirror', () => {
    pinTofuFingerprint('peer-a', SPACED)
    seedChannel(channel())

    const { rerender } = render(
      <DmHeader channel={useAppStore.getState().dms['peer-a']} onToggleSidebar={() => {}} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Mark as verified' }))

    // The persistent authority: the SAME record grew the mark, no new key.
    expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
      'peer-a': { fingerprint: SPACED, verified: true },
    })
    expect(isTofuVerified('peer-a')).toBe(true)
    // The in-session mirror: the next render shows the verified state.
    rerender(<DmHeader channel={useAppStore.getState().dms['peer-a']} onToggleSidebar={() => {}} />)
    expect(screen.getByText(VERIFIED_NOTICE)).toBeInTheDocument()
    expect(screen.queryByText(VERIFY_NOTICE)).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Fingerprint verified' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
  })

  it('does nothing (and renders nothing to click) without a fingerprint to verify', () => {
    render(<DmHeader channel={channel({ peerFingerprint: null })} onToggleSidebar={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
    // No pin, no mark — the store stays untouched.
    expect(isTofuVerified('peer-a')).toBe(false)
  })

  it('suppression is per peer: the mark rides the verified channel only', () => {
    render(<DmHeader channel={channel({ verified: true })} onToggleSidebar={() => {}} />)
    expect(screen.getByText(VERIFIED_NOTICE)).toBeInTheDocument()

    // A second, unverified channel still gets the plain nudge.
    render(
      <DmHeader
        channel={{ ...channel(), peerId: 'peer-z', verified: false }}
        onToggleSidebar={() => {}}
      />,
    )
    expect(screen.getByText(VERIFY_NOTICE)).toBeInTheDocument()
  })

  it('the key-changed warning outranks the mark (verified pin, rotated live key)', () => {
    render(<DmHeader channel={channel({ verified: true, keyChanged: true })} onToggleSidebar={() => {}} />)

    // The warning renders, the verified notice does not.
    expect(screen.getByText(KEY_CHANGED_WARNING)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The peer may have reinstalled the app or could be an impersonation',
    )
    expect(screen.queryByText(VERIFIED_NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByText(VERIFY_NOTICE)).not.toBeInTheDocument()
    // The ✓ mark stays visible on the fingerprint row (the pin itself was
    // verified), but there is nothing left to mark: the control hides.
    expect(screen.getByRole('img', { name: 'Fingerprint verified' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
  })

  it('hides the control while a rotation is flagged even when unverified', () => {
    render(<DmHeader channel={channel({ keyChanged: true })} onToggleSidebar={() => {}} />)
    expect(screen.getByText(KEY_CHANGED_WARNING)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
    expect(screen.queryByText(VERIFIED_NOTICE)).not.toBeInTheDocument()
  })
})
