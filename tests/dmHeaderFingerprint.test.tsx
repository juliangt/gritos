// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DmHeader } from '../src/components/dm/DmHeader'
import { TOFU_STORAGE_KEY, isTofuVerified, pinTofuFingerprint } from '../src/lib/tofu'
import { INITIAL_APP_STATE, useAppStore, type DmChannel } from '../src/stores/useAppStore'

// Issue #392 (task 3) — the header now mounts the QR verify modal, so the
// scan plumbing is stubbed exactly as the modal suite does (task 1 proved
// vi.mock intercepts even the module's DYNAMIC jsqr import):
// `startCamera`/`stopCamera`/`scanFrame` are recording fakes, while
// `parseContactFingerprint` stays REAL — the payloads below are genuine
// contact links, so the canonical comparison runs against the true parser.
const { startCamera, stopCamera, scanFrame } = vi.hoisted(() => ({
  startCamera: vi.fn(),
  stopCamera: vi.fn(),
  scanFrame: vi.fn(),
}))

vi.mock('../src/lib/qrScan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/qrScan')>()
  return {
    ...actual,
    startCamera,
    stopCamera,
    scanFrame,
  }
})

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

// Issue #392 (task 3) — the verify-by-QR entry's exact-text contract (the
// en copy of the new keys) and the modal surfaces the flow drives.
const ENTRY_ARIA = 'Verify by QR code'
const ENTRY_HINT =
  'Show your QR code and scan your contact’s in person — when the fingerprints match, the scan marks them verified.'
const DIALOG_LABEL = 'Verify zorro-b with a QR code'
const CLOSE_ARIA = 'Close the verification dialog'
const START_BUTTON = 'Start camera'
const MATCH_TITLE = 'Verified — the fingerprint matches'
const MISMATCH_TITLE = 'The scanned fingerprint does not match'
/** SPACED in canonical form — the QR payload's spelling (the `#contact=` value). */
const FP_CANONICAL = 'A31F09BC77D24E5A51C0FFEE12345678'
/** A different valid fingerprint — the mismatch payload. */
const FP_STRANGER = 'C33F2BED99F46A7C73E2BFFE3456789A'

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

// --- Camera/scan fakes (the qrVerifyModal.test.tsx mold) -------------------

/** A structural MediaStream whose single track records its stop() call. */
function makeFakeStream(): MediaStream {
  return { getTracks: () => [{ kind: 'video', stop: vi.fn() }] } as unknown as MediaStream
}

/** The default per-test stubs: the camera attaches (mimicking the real
 * startCamera contract) and every polled frame decodes to nothing —
 * individual tests override `scanFrame` with their payload. */
function stubHappyCamera(): void {
  startCamera.mockImplementation(async (video: HTMLVideoElement) => {
    const stream = makeFakeStream()
    video.srcObject = stream
    return stream
  })
  stopCamera.mockImplementation((stream: MediaStream | null, video: HTMLVideoElement | null) => {
    for (const track of stream?.getTracks() ?? []) (track as { stop: () => void }).stop()
    if (video !== null) video.srcObject = null
  })
  scanFrame.mockResolvedValue(null)
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  vi.clearAllMocks()
  stubHappyCamera()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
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

/**
 * Issue #392 (task 3) — the "Verify by QR" entry rides the fingerprint
 * row's verify cluster under the EXACT mark-verified gate, opens the
 * two-pane QrVerifyModal and reports a canonical match through the header's
 * own `markVerified` seam — the modal never writes TOFU, the header stays
 * THE one writer. The scan plumbing is stubbed (the mock above); everything
 * else — header, modal, the REAL contact-link parser, the tofu record and
 * the store mirror — is the code under test.
 */
describe('DmHeader verify-by-QR entry (issue #392, task 3)', () => {
  /** Renders the header from the seeded store and returns a rerender that
   * always reads the CURRENT channel object (the mark-verified mold). */
  function renderHeaderFromStore() {
    const { rerender } = render(
      <DmHeader channel={useAppStore.getState().dms['peer-a']} onToggleSidebar={() => {}} />,
    )
    return () =>
      rerender(
        <DmHeader channel={useAppStore.getState().dms['peer-a']} onToggleSidebar={() => {}} />,
      )
  }

  /** Advances one poll tick (the 150 ms scan interval) and flushes the decode. */
  async function pollTick(ms = 150): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('renders for a pinned, unverified, non-rotated fingerprinted channel, riding the fingerprint row', () => {
    pinTofuFingerprint('peer-a', SPACED)
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)

    // The accessible name states the ACTION; the ritual guidance is the
    // tooltip (`dm.qrVerify.entryHint`).
    const entry = screen.getByRole('button', { name: ENTRY_ARIA })
    expect(entry).toHaveAttribute('title', ENTRY_HINT)
    // It rides the fingerprint row group, next to its mark-verified sibling
    // (the icon-only sibling of audit A5 — no standalone row).
    expect(entry.parentElement).toBe(
      screen.getByRole('button', { name: 'Copy fingerprint' }).parentElement,
    )
    expect(screen.getByRole('button', { name: 'Mark as verified' })).toBeInTheDocument()
  })

  it('hides while a rotation stands, once verified, and without a fingerprint — the mark-verified gate verbatim', () => {
    render(<DmHeader channel={channel({ keyChanged: true })} onToggleSidebar={() => {}} />)
    expect(screen.queryByRole('button', { name: ENTRY_ARIA })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    cleanup()
    render(<DmHeader channel={channel({ verified: true })} onToggleSidebar={() => {}} />)
    expect(screen.queryByRole('button', { name: ENTRY_ARIA })).not.toBeInTheDocument()

    cleanup()
    render(<DmHeader channel={channel({ peerFingerprint: null })} onToggleSidebar={() => {}} />)
    expect(screen.queryByRole('button', { name: ENTRY_ARIA })).not.toBeInTheDocument()
    // Nothing to open either: the entry never renders for these states.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('opens the modal named after the peer on click, with the camera still off', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: ENTRY_ARIA }))

    // The dialog names the peer (`dm.qrVerify.dialogLabel` + the shared
    // Modal contract), and task 2's gesture gate holds: no camera yet.
    const dialog = screen.getByRole('dialog', { name: DIALOG_LABEL })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(startCamera).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: START_BUTTON })).toBeInTheDocument()
  })

  it('a matching scan verifies through the header seam: tofu record, store mirror and the ✓ all flip', async () => {
    pinTofuFingerprint('peer-a', SPACED)
    seedChannel(channel())
    const rerenderFromStore = renderHeaderFromStore()
    fireEvent.click(screen.getByRole('button', { name: ENTRY_ARIA }))

    // A genuine contact link that parses (REAL parser) to the channel's
    // pinned fingerprint — the canonical match of task 2.
    scanFrame.mockResolvedValue({ text: `#contact=${FP_CANONICAL}`, source: 'jsqr' })
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {}) // flush the startCamera promise → scanning
      await pollTick()

      // The modal's success state stays visible (auto-dismissal is the
      // parent's business)…
      expect(screen.getByText(MATCH_TITLE)).toBeInTheDocument()
      // …and the report went through `markVerified`: the persistent
      // authority grew `verified: true` inside the SAME `gritos:tofu` record.
      expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
        'peer-a': { fingerprint: SPACED, verified: true },
      })
      expect(isTofuVerified('peer-a')).toBe(true)
      // The store mirror flipped too.
      expect(useAppStore.getState().dms['peer-a']?.verified).toBe(true)

      // Re-render with the current channel: the ✓ mark replaces the whole
      // verify cluster (whose gate `!channel.verified` is now false) — while
      // the dialog is still open on its match state.
      rerenderFromStore()
      expect(screen.getByRole('img', { name: 'Fingerprint verified' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: ENTRY_ARIA })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a mismatched scan writes nothing: pin untouched, mirror untouched, no ✓', async () => {
    pinTofuFingerprint('peer-a', SPACED)
    seedChannel(channel())
    renderHeaderFromStore()
    fireEvent.click(screen.getByRole('button', { name: ENTRY_ARIA }))

    scanFrame.mockResolvedValue({ text: `#contact=${FP_STRANGER}`, source: 'jsqr' })
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {})
      await pollTick()

      // The honest mismatch alarm renders inside the dialog (the only alert
      // on a calm header — `keyChanged` is false).
      expect(screen.getByRole('alert')).toHaveTextContent(MISMATCH_TITLE)
      // Nothing was written: the pin stands unverified, nothing changed.
      expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
        'peer-a': { fingerprint: SPACED },
      })
      expect(useAppStore.getState().dms['peer-a']?.verified).toBe(false)
      // No ✓ anywhere, and the verify cluster is intact.
      expect(screen.queryByRole('img', { name: 'Fingerprint verified' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: ENTRY_ARIA })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('✕ and Esc close the dialog and the header returns to rest, nothing written', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={() => {}} />)

    // ✕: the dialog's own close control.
    fireEvent.click(screen.getByRole('button', { name: ENTRY_ARIA }))
    expect(screen.getByRole('dialog', { name: DIALOG_LABEL })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: CLOSE_ARIA }))
    expect(screen.queryByRole('dialog', { name: DIALOG_LABEL })).not.toBeInTheDocument()

    // Esc: the shared Modal trap — reopening lands back on the gesture state.
    fireEvent.click(screen.getByRole('button', { name: ENTRY_ARIA }))
    expect(screen.getByRole('dialog', { name: DIALOG_LABEL })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: DIALOG_LABEL })).not.toBeInTheDocument()

    // Rest: the verify cluster is untouched and nothing was written.
    expect(screen.getByRole('button', { name: ENTRY_ARIA })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark as verified' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Fingerprint verified' })).not.toBeInTheDocument()
    expect(isTofuVerified('peer-a')).toBe(false)
  })
})
