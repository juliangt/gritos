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
 * Audit item B3 (P0) + issue #348 (task 2) — the DM header on a phone vs
 * desktop. jsdom has no viewport, so the breakpoints are asserted through
 * the Tailwind classes that implement them (the chatHeaderMobile.test.tsx
 * precedent). The audit measured the fingerprint and the old RF-04
 * verification notice sharing ONE truncated line (580 px of text in a
 * 281 px header — the notice was not visible at all); B3 made phones wrap,
 * and #348 finished the job: the always-visible notice line (and the
 * standalone [Mark as verified] button row) is RETIRED. The calm header is
 * now ONE content row at ≥640 px — the nickname/status row and the
 * fingerprint row collapsed side by side onto a grid line, the nickname
 * truncating, the fingerprint never (`sm:shrink-0`, no `sm:truncate`
 * anywhere on its row) — and at most two compact rows on phones: row 1 the
 * nickname/status group (with ☰ 📞 ⚙), row 2 the fingerprint row wrapping
 * at the 8×4 group spaces (`max-sm:break-words`) with the icon-only verify
 * control riding it. The compare guidance lives in that control's tooltip
 * (`dm.markVerifiedHint`), not in a rendered line. The key-CHANGED
 * warning + `role="alert"` hint rows keep their own rows at EVERY viewport
 * — a security alarm may grow the header; a calm state may not.
 *
 * Audit H2 — the copy confirmation moved off the inline span onto the
 * shared feedback toast (rendered here by the App-level `<FeedbackToast />`
 * mount): success on a success toast, and the previously silent clipboard
 * denial on an honest warning toast. The span was never part of the wrap
 * group, so the row structure above is untouched.
 */

const SPACED = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
const RETIRED_NOTICE = 'Compare it with your contact to verify their identity'
const VERIFY_HINT = 'Mark this fingerprint as verified after comparing it with your contact.'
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

/** The fingerprint row: the flex group wrapping the copy button. */
function fingerprintRow(): HTMLElement | null {
  return screen.getByRole('button', { name: 'Copy fingerprint' }).closest('div')
}

describe('DmHeader — mobile layout (audit B3, single-line since #348)', () => {
  it('wraps the fingerprint on phones with the verify control riding the row — no notice row', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    // The flanking icon buttons top-align with the nickname row: phone row 1
    // owns ☰ 📞 ⚙, row 2 is the fingerprint row.
    expect(document.querySelector('header')).toHaveClass('max-sm:items-start')

    // The fingerprint row group is a plain flex row at every width; the
    // single-line collapse happens on the parent grid (`sm:grid`).
    const row = fingerprintRow()
    expect(row).not.toBeNull()
    expect(row).toHaveClass('flex', 'items-center')
    expect(row).not.toHaveClass('sm:truncate')
    expect(row).not.toHaveClass('truncate')

    // The fingerprint never truncates on phones (the audit measured it cut
    // at '…7777 88…'): it wraps at the 8×4 group spaces instead.
    const fingerprint = screen.getByRole('button', { name: 'Copy fingerprint' })
    expect(fingerprint).toHaveTextContent(SPACED)
    expect(fingerprint).toHaveClass('max-sm:break-words')
    expect(fingerprint).not.toHaveClass('truncate')

    // The icon-only verify control rides the same row group, with the
    // compare guidance as its tooltip (RF-04 guidance moved IN, #348).
    const control = screen.getByRole('button', { name: 'Mark as verified' })
    expect(control.parentElement).toBe(row)
    expect(control).toHaveAttribute('title', VERIFY_HINT)

    // The retired notice line and its '·' desktop separator render nowhere.
    expect(screen.queryByText(RETIRED_NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByText('·')).not.toBeInTheDocument()
  })

  it('gives the key-changed warning and its alert hint their own rows at every width', () => {
    render(<DmHeader channel={channel({ keyChanged: true })} onToggleSidebar={vi.fn()} />)

    // The warning is OUTSIDE the fingerprint row group: a full-width row of
    // its own (its `sm:col-span-2` keeps that at ≥640 px too — the alarm may
    // grow the header, the calm state may not).
    const warning = screen.getByText('⚠ The fingerprint changed since your last verification')
    const row = fingerprintRow()
    expect(row).not.toBeNull()
    expect(row?.contains(warning)).toBe(false)
    expect(warning).toHaveTextContent('⚠')
    expect(warning).toHaveClass('sm:col-span-2')

    // The advisory hint keeps its alert line, also its own row.
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('The peer may have reinstalled the app or could be an impersonation')
    expect(alert).toHaveClass('sm:col-span-2')
    expect(row?.contains(alert)).toBe(false)

    // Nothing left to mark while a rotation is flagged (#22/#267).
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
  })

  it('keeps the ≥640 px calm layout: ONE row, nickname truncates, fingerprint never', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    // The nickname row and the fingerprint row collapse onto one grid line:
    // `1fr` column (the nickname truncates under width pressure) + `auto`
    // column (the fingerprint keeps its full 8×4 width).
    const wrapper = fingerprintRow()?.parentElement
    expect(wrapper).not.toBeNull()
    expect(wrapper).toHaveClass('flex', 'flex-col')
    expect(wrapper).toHaveClass('sm:grid', 'sm:grid-cols-[minmax(0,1fr)_auto]')

    const nickname = screen.getByRole('heading', { level: 1, name: 'zorro-b' })
    expect(nickname).toHaveClass('min-w-0', 'truncate')

    const fingerprint = screen.getByRole('button', { name: 'Copy fingerprint' })
    expect(fingerprint).toHaveClass('sm:shrink-0')
    expect(fingerprint).not.toHaveClass('truncate')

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

describe('DmHeader — icon button hit areas (audit A5) & hideSettings (issue #425)', () => {
  it('gives the ☰/⚙ header icons and the icon-only verify control the shared ≥40 px hit area', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)

    expect(document.querySelector('header')).toHaveClass('bg-surface-glass')
    const expected = 'inline-flex min-h-10 min-w-10 items-center justify-center'
    for (const name of ['Show or hide the sidebar', 'Settings', 'Mark as verified']) {
      expect(screen.getByRole('button', { name })).toHaveClass(...expected.split(' '))
    }
  })

  it('omits the settings button when hideSettings is true (open desktop sidebar)', () => {
    const { rerender } = render(
      <DmHeader channel={channel()} onToggleSidebar={vi.fn()} hideSettings />,
    )
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show or hide the sidebar' })).toBeInTheDocument()

    rerender(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} hideSettings={false} />)
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })
})
