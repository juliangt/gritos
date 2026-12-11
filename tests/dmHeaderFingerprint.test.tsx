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
 * Audit G2 (issue #267): the fingerprint is verifiable in place — an
 * icon-only "Mark as verified" control persists the mark INSIDE the peer's
 * existing `gritos:tofu` record and the ✓ affordance rides the fingerprint
 * row. Since issue #348 (task 2) the always-visible notice line is retired:
 * the compare guidance lives in the verify control's TOOLTIP
 * (`dm.markVerifiedHint`) and the verified ✓ keeps `dm.verifiedNotice` as
 * its tooltip — and the key-CHANGED warning always outranks the mark, on
 * warning rows that keep their own lines at every viewport.
 */

const SPACED = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
/** The retired always-visible notice — must never render again (#348). */
const RETIRED_NOTICE = 'Compare it with your contact to verify their identity'
const VERIFY_HINT = 'Mark this fingerprint as verified after comparing it with your contact.'
const VERIFIED_TOOLTIP = 'You marked this fingerprint as verified'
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

describe('DmHeader mark-as-verified (audit G2, issue #267; single-line since #348)', () => {
  it('offers the icon-only control with the compare guidance as its tooltip — no notice line', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)

    // The control's accessible name states the ACTION; the compare guidance
    // rides the tooltip (`dm.markVerifiedHint`, issue #348 task 1).
    const control = screen.getByRole('button', { name: 'Mark as verified' })
    expect(control).toHaveAttribute('title', VERIFY_HINT)
    // The retired notice line renders nowhere, in any state wording.
    expect(screen.queryByText(RETIRED_NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByText(VERIFIED_TOOLTIP)).not.toBeInTheDocument()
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
    // The in-session mirror: the next render shows the ✓ mark, whose
    // tooltip is the verified notice (`dm.verifiedNotice`), and the control
    // is gone.
    rerender(<DmHeader channel={useAppStore.getState().dms['peer-a']} onToggleSidebar={() => {}} />)
    const mark = screen.getByRole('img', { name: 'Fingerprint verified' })
    expect(mark).toHaveAttribute('title', VERIFIED_TOOLTIP)
    expect(screen.queryByText(RETIRED_NOTICE)).not.toBeInTheDocument()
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
    expect(screen.getByRole('img', { name: 'Fingerprint verified' })).toBeInTheDocument()

    // A second, unverified channel still gets the plain verify control.
    render(
      <DmHeader
        channel={{ ...channel(), peerId: 'peer-z', verified: false }}
        onToggleSidebar={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: 'Mark as verified' })).toBeInTheDocument()
  })

  it('the key-changed warning outranks the mark (verified pin, rotated live key)', () => {
    render(<DmHeader channel={channel({ verified: true, keyChanged: true })} onToggleSidebar={() => {}} />)

    // The warning renders on its own row, plus its alert hint row — the one
    // state that may grow the header (#348).
    expect(screen.getByText(KEY_CHANGED_WARNING)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The peer may have reinstalled the app or could be an impersonation',
    )
    expect(screen.queryByText(RETIRED_NOTICE)).not.toBeInTheDocument()
    // The ✓ mark stays visible on the fingerprint row (the pin itself was
    // verified), but there is nothing left to mark: the control hides.
    expect(screen.getByRole('img', { name: 'Fingerprint verified' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
  })

  it('hides the control while a rotation is flagged even when unverified', () => {
    render(<DmHeader channel={channel({ keyChanged: true })} onToggleSidebar={() => {}} />)
    expect(screen.getByText(KEY_CHANGED_WARNING)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Fingerprint verified' })).not.toBeInTheDocument()
  })
})

/**
 * Issue #348 (task 3) — the height contract pinned STRUCTURALLY: a calm
 * header (unverified or verified) may not grow extra rows at EITHER
 * breakpoint. jsdom has no viewport, so both breakpoints are asserted
 * through the Tailwind classes that implement them on the one shared DOM
 * (the chatHeaderMobile.test.tsx precedent): on phones (<640 px) the
 * content is at most two compact rows — row 1 the nickname/status group
 * under the `max-sm:items-start` header alignment, row 2 the fingerprint
 * row; at ≥640 px the `sm:grid sm:grid-cols-[minmax(0,1fr)_auto]` wrapper
 * collapses those same two groups onto ONE row. The calm wrapper therefore
 * renders EXACTLY two element children; only the key-CHANGED alarm may add
 * rows. The verification copy is tooltip-only: the compare guidance
 * (`dm.markVerifiedHint`) lives solely in the verify control's `title`,
 * the verified notice (`dm.verifiedNotice`) solely in the ✓ mark's `title`
 * — neither renders as text content anywhere, and the retired
 * `dm.verifyNotice` line renders nowhere at all.
 */
describe('DmHeader height contract — calm states stay one/two rows (issue #348, task 3)', () => {
  /** The row-2 grid cell: the flex group wrapping the fingerprint button. */
  function fingerprintRowGroup(): HTMLElement {
    const group = screen.getByRole('button', { name: 'Copy fingerprint' }).parentElement
    if (group === null) throw new Error('fingerprint row group missing')
    return group
  }

  /** The grid/stack wrapper: the parent of row 1 and row 2. */
  function contentWrapper(): HTMLElement {
    const wrapper = fingerprintRowGroup().parentElement
    if (wrapper === null) throw new Error('content wrapper missing')
    return wrapper
  }

  it('unverified calm: guidance is tooltip-only and the verify control rides the fingerprint row group — no extra row at either breakpoint', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)

    // Both breakpoint contracts hold on the shared DOM: phones get at most
    // two compact rows (the flanking icons top-align with row 1), and
    // ≥640 px collapses the two groups onto one grid row.
    expect(document.querySelector('header')).toHaveClass('max-sm:items-start')
    const wrapper = contentWrapper()
    expect(wrapper).toHaveClass('sm:grid', 'sm:grid-cols-[minmax(0,1fr)_auto]')

    // The calm wrapper renders EXACTLY its two content groups: no notice
    // line, no standalone button row — nothing else.
    expect(wrapper.children).toHaveLength(2)

    // The compare guidance renders ONLY as the verify control's title
    // attribute — never as text content (the `dm.verifyNotice` line is
    // retired outright).
    const control = screen.getByRole('button', { name: 'Mark as verified' })
    expect(control).toHaveAttribute('title', VERIFY_HINT)
    expect(screen.queryByText(VERIFY_HINT)).not.toBeInTheDocument()
    expect(screen.queryByText(RETIRED_NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByText(VERIFIED_TOOLTIP)).not.toBeInTheDocument()

    // Structural containment: the control rides the SAME grid cell/row
    // group as the fingerprint button — it is not a direct child of the
    // grid wrapper (which would make it its own row at every viewport).
    const group = fingerprintRowGroup()
    expect(screen.getByRole('button', { name: 'Copy fingerprint' }).parentElement).toBe(group)
    expect(control.parentElement).toBe(group)
    expect(group.parentElement).toBe(wrapper)
  })

  it('verified calm: the ✓ mark rides the fingerprint row with the notice as its tooltip — no text notice row', () => {
    render(<DmHeader channel={channel({ verified: true })} onToggleSidebar={() => {}} />)

    // Same calm two-group structure — verification alone grows nothing.
    expect(contentWrapper().children).toHaveLength(2)

    // `dm.verifiedNotice` lives ONLY as the ✓ mark's tooltip — never as a
    // rendered text row.
    const mark = screen.getByRole('img', { name: 'Fingerprint verified' })
    expect(mark).toHaveAttribute('title', VERIFIED_TOOLTIP)
    expect(screen.queryByText(VERIFIED_TOOLTIP)).not.toBeInTheDocument()
    expect(screen.queryByText(RETIRED_NOTICE)).not.toBeInTheDocument()

    // The mark rides the fingerprint row group too (no standalone row), and
    // the verify control is gone — nothing left to mark.
    expect(mark.parentElement).toBe(fingerprintRowGroup())
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
  })

  it('keyChanged is the only growth: its warning row and alert row are the ONLY extra rows, full-width at both breakpoints', () => {
    render(<DmHeader channel={channel({ keyChanged: true })} onToggleSidebar={() => {}} />)

    // Exactly two rows grew — the ⚠ warning and its alert hint — and
    // nothing else. (The pre-existing pins above cover the mark/control
    // interplay in this state; this pins the ROW STRUCTURE.)
    const wrapper = contentWrapper()
    expect(wrapper.children).toHaveLength(4)

    // Both alarm rows are direct grid children spanning BOTH desktop
    // columns (`sm:col-span-2`) — their own full-width rows at every
    // viewport, outside the fingerprint row group.
    const warning = screen.getByText(KEY_CHANGED_WARNING)
    const alert = screen.getByRole('alert')
    expect(warning.parentElement).toBe(wrapper)
    expect(warning).toHaveClass('sm:col-span-2')
    expect(alert.parentElement).toBe(wrapper)
    expect(alert).toHaveTextContent(
      'The peer may have reinstalled the app or could be an impersonation',
    )
    expect(alert).toHaveClass('sm:col-span-2')
    expect(fingerprintRowGroup().contains(warning)).toBe(false)
    expect(fingerprintRowGroup().contains(alert)).toBe(false)
  })
})
