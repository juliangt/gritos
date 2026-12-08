// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DmHeader } from '../src/components/dm/DmHeader'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'
import type { DmChannel } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit item B3 (P0) — the DM header on a phone. jsdom has no viewport, so
 * the ≤640 px branch is asserted through the Tailwind classes that implement
 * it (the chatHeaderMobile.test.tsx precedent): the audit measured the
 * fingerprint and the RF-04 verification notice sharing ONE truncated line
 * (580 px of text in a 281 px header — the notice was not visible at all),
 * so the header now wraps into rows: the tap-to-copy fingerprint wraps
 * instead of truncating, the pinned notice gets its own full-width row, and
 * the redundant '1 peer' count disappears on phones. The ≥640 px §10.1
 * layout is pinned unchanged, and no i18n string moves (the RF-04 wording
 * is contract text).
 *
 * Audit H2 — the copy confirmation moved off the inline span onto the
 * shared feedback toast (rendered here by the App-level `<FeedbackToast />`
 * mount): success on a success toast, and the previously silent clipboard
 * denial on an honest warning toast. The span was never part of the B3
 * wrap group, so the mobile row structure above is untouched.
 */

const SPACED = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
const NOTICE = 'Compare it with your contact to verify their identity'
const COPY_FAILED = 'Copy failed — the browser blocked clipboard access.'

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useToastStore.getState().dismiss()
})

afterEach(() => {
  cleanup()
  useToastStore.getState().dismiss()
  Reflect.deleteProperty(window.navigator, 'clipboard')
})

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

function stubClipboard(writeText: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
}

describe('DmHeader — mobile layout (audit B3)', () => {
  it('wraps the fingerprint on phones and gives the verification notice its own row', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    // The fingerprint+notice line: a wrapping row group on phones, the
    // single truncated §10.1 line at ≥640 px.
    const line = screen.getByText(NOTICE).closest('div')
    expect(line).not.toBeNull()
    expect(line).toHaveClass('max-sm:flex', 'max-sm:flex-wrap')
    expect(line).toHaveClass('sm:truncate')
    expect(line).not.toHaveClass('truncate')

    // The fingerprint never truncates on phones (the audit measured it cut
    // at '…7777 88…'): it wraps at the 8×4 group spaces instead.
    const fingerprint = screen.getByRole('button', { name: 'Copy fingerprint' })
    expect(fingerprint).toHaveTextContent(SPACED)
    expect(fingerprint).toHaveClass('max-sm:break-words')
    expect(fingerprint).not.toHaveClass('truncate')

    // The pinned RF-04 notice is visible on its own full-width row
    // (`basis-full`) — never truncated, never hidden on phones.
    const notice = screen.getByText(NOTICE)
    expect(notice).toHaveClass('max-sm:basis-full')
    expect(notice).not.toHaveClass('truncate')
    expect(notice).not.toHaveClass('hidden')

    // The '·' separator belongs to the desktop single line only.
    expect(screen.getByText('·')).toHaveClass('max-sm:hidden')
  })

  it('gives the key-changed warning the same own-row treatment on phones', () => {
    render(<DmHeader channel={channel({ keyChanged: true })} onToggleSidebar={vi.fn()} />)

    // Issue #22 wording replaces the verification notice inside the same
    // wrapped row group; the advisory hint keeps its alert line below.
    const warning = screen.getByText('⚠ The fingerprint changed since your last verification')
    expect(warning).toHaveClass('max-sm:basis-full')
    expect(warning.closest('div')).toHaveClass('max-sm:flex-wrap', 'sm:truncate')
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('keeps the ≥640 px layout: truncated single line, visible count, separator', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    const line = screen.getByText(NOTICE).closest('div')
    expect(line).toHaveClass('sm:truncate')
    expect(line).not.toHaveClass('truncate')
    // Only the mobile variants hide pieces of the desktop line.
    expect(screen.getByText('·')).not.toHaveClass('hidden')

    // The §10.1 count line stays for desktop (role="status" preserved).
    const count = screen.getByText('1 peer')
    expect(count).toHaveClass('sm:inline')
    expect(count).toHaveAttribute('role', 'status')
  })

  it('drops the redundant single-peer count on phones but keeps the disconnected wording', () => {
    const { rerender } = render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    // In a 1:1 chat the count is always exactly 1 — mobile drops it.
    const count = screen.getByText('1 peer')
    expect(count).toHaveClass('hidden')
    expect(count).toHaveClass('sm:inline')

    // The disconnected state is critical wording: it stays visible on phones.
    rerender(<DmHeader channel={channel({ available: false })} onToggleSidebar={vi.fn()} />)
    expect(screen.getByText('The peer has disconnected')).not.toHaveClass('hidden')
  })
})

describe('DmHeader — tap-to-copy fingerprint (audit B3, toast via audit H2)', () => {
  it('copies the displayed spaced fingerprint on tap and confirms on the shared toast', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    render(
      <>
        <DmHeader channel={channel()} onToggleSidebar={vi.fn()} />
        <FeedbackToast />
      </>,
    )

    // The affordance carries an accessible name (RF-04 fingerprint stays
    // readable by assistive tech through the button's label).
    fireEvent.click(screen.getByRole('button', { name: 'Copy fingerprint' }))

    // Audit H2 — the pinned dm.fingerprintCopied wording rides the shared
    // toast (success kind), not an inline span inside the header.
    const toast = await screen.findByText('Fingerprint copied.')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(SPACED)
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
    expect(document.querySelector('header [aria-live]')).toBeNull()
  })

  it('a denied clipboard shows the honest warning toast (no crash, no success)', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    stubClipboard(writeText)
    render(
      <>
        <DmHeader channel={channel()} onToggleSidebar={vi.fn()} />
        <FeedbackToast />
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy fingerprint' }))

    const toast = await screen.findByText(COPY_FAILED)
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Fingerprint copied.')).not.toBeInTheDocument()
    // The fingerprint itself stays displayed either way.
    expect(screen.getByText(SPACED)).toBeInTheDocument()
  })

  it('offers no copy affordance while no fingerprint is known', () => {
    render(<DmHeader channel={channel({ peerFingerprint: null })} onToggleSidebar={vi.fn()} />)

    expect(screen.getByText('— — —')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy fingerprint' })).not.toBeInTheDocument()
  })
})

describe('DmHeader — icon button hit areas (audit A5)', () => {
  it('gives the ☰ and ⚙ icon buttons the shared ≥40 px hit area', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    const expected = 'inline-flex min-h-10 min-w-10 items-center justify-center'
    for (const name of ['Show or hide the sidebar', 'Settings']) {
      expect(screen.getByRole('button', { name })).toHaveClass(...expected.split(' '))
    }
  })
})
