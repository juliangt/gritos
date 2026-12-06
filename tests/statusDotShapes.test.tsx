// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { LatencyMark } from '../src/components/common/LatencyMark'
import { StatusDot } from '../src/components/common/StatusDot'
import { setLocale } from '../src/i18n/index'

/**
 * Audit A8 (WCAG 1.4.1) — connection/latency state is no longer conveyed by
 * color alone. StatusDot speaks a shape language (searching = spinner ring,
 * connected = solid dot, error = warning triangle) and the per-peer latency
 * marks (LatencyMark, replacing the 🟢🟡🔴⚪ emoji circles) speak the same
 * vocabulary (solid dot good/mid/poor, hollow ring no-data). Every mark
 * carries the TEXTUAL state in its accessible name and tooltip, and the
 * latency mark is focusable so keyboard users reach the measured ms.
 *
 * The band mapping itself (latencyMarkKind thresholds) is pinned in
 * tests/chatState.test.ts; this suite pins the RENDERING per state —
 * classes and structure per the established pin style.
 */

afterEach(() => {
  cleanup()
  setLocale('en')
})

describe('StatusDot — shape language (audit A8)', () => {
  it('searching renders the spinning warning ring (static ring when motion-reduced)', () => {
    render(<StatusDot status="searching" />)
    const dot = screen.getByRole('img', { name: 'looking for people' })
    // Audit H4 — the tooltip carries the relay detail the visible §10.3
    // line dropped (the honest technical disclosure, on demand).
    expect(dot).toHaveAttribute('title', 'Looking for people on the Nostr relays…')
    // The wrapper announces the state; the inner shape is decoration.
    const ring = dot.firstElementChild
    expect(ring).toHaveClass(
      'rounded-full',
      'border-[1.5px]',
      'border-warning',
      'border-t-transparent',
      'motion-safe:animate-spin',
    )
    // A hollow ring, never a filled circle: shape-distinct from `connected`.
    expect(ring).not.toHaveClass('bg-success')
    expect(ring).not.toHaveClass('bg-warning')
  })

  it('connected renders the solid success dot — the only filled circle', () => {
    render(<StatusDot status="connected" />)
    const dot = screen.getByRole('img', { name: 'connected' })
    const shape = dot.firstElementChild
    expect(shape).toHaveClass('rounded-full', 'bg-success')
    expect(shape).not.toHaveClass('border-warning')
  })

  it('error renders the warning triangle in danger, not a colored dot', () => {
    render(<StatusDot status="error" />)
    const dot = screen.getByRole('img', { name: 'connection problem' })
    // Audit C1 — the artwork is the shared WarningIcon svg (aria-hidden);
    // the wrapper carries role="img" + the danger token via currentColor.
    expect(dot.querySelector('svg')).toBeInTheDocument()
    expect(dot).toHaveClass('text-danger')
    expect(dot.firstElementChild).not.toHaveClass('rounded-full')
  })

  it('keeps the three shapes pairwise distinct (the 1.4.1 contract)', () => {
    const shapes = (['searching', 'connected', 'error'] as const).map((status) => {
      const { container, unmount } = render(<StatusDot status={status} />)
      const inner = (container.firstElementChild as HTMLElement).innerHTML
      unmount()
      return inner
    })
    expect(new Set(shapes).size).toBe(3)
  })

  it('composes the peerless accessible name on the searching ring (audit H1 intact)', () => {
    render(<StatusDot status="searching" peerless />)
    const dot = screen.getByRole('img', {
      name: 'looking for people — the room may be empty',
    })
    expect(dot).toHaveAttribute('title', 'No one here yet — the room may be empty')
    expect(dot.firstElementChild).toHaveClass('motion-safe:animate-spin')
  })
})

describe('LatencyMark — per-peer latency marks (audit A8, RF-06)', () => {
  it.each([
    [100, false, 'good latency · 100 ms', '100 ms', ['bg-success']],
    [200, false, 'fair latency · 200 ms', '200 ms', ['bg-warning']],
    [500, false, 'poor latency · 500 ms', '500 ms', ['bg-danger']],
    [null, false, 'no latency data', 'no latency data', ['border-muted']],
    [300, true, 'no latency data', 'no latency data', ['border-muted']],
  ] as const)(
    'latencyMs=%p degraded=%p renders %s with a distinct mark',
    (latencyMs, degraded, label, title, classes) => {
      render(<LatencyMark latencyMs={latencyMs} degraded={degraded} />)
      const mark = screen.getByRole('img', { name: label })
      expect(mark).toHaveAttribute('title', title)
      expect(mark).toHaveClass('rounded-full', ...classes)
      // The no-data member is the hollow ring; measured bands are solid.
      if (classes[0] === 'border-muted') {
        expect(mark).toHaveClass('border-[1.5px]')
        expect(mark.className).not.toMatch(/bg-(success|warning|danger)/)
      } else {
        expect(mark).not.toHaveClass('border-muted')
      }
    },
  )

  it('is keyboard-reachable when focusable: state + ms ride the focus target', () => {
    render(<LatencyMark latencyMs={84} focusable />)
    const mark = screen.getByRole('img', { name: 'good latency · 84 ms' })
    expect(mark).toHaveAttribute('tabindex', '0')
    expect(mark).toHaveAttribute('title', '84 ms')
  })

  it('is not a tab stop by default', () => {
    render(<LatencyMark latencyMs={84} />)
    expect(screen.getByRole('img', { name: 'good latency · 84 ms' })).not.toHaveAttribute('tabindex')
  })

  it('accepts a textual override for non-latency states (DmList disconnected peer)', () => {
    render(
      <LatencyMark
        latencyMs={null}
        label="peer disconnected"
        title="The peer has disconnected"
      />,
    )
    const mark = screen.getByRole('img', { name: 'peer disconnected' })
    // Same hollow shape as the no-data band, its own pinned text.
    expect(mark).toHaveClass('border-muted', 'border-[1.5px]', 'rounded-full')
    expect(mark).toHaveAttribute('title', 'The peer has disconnected')
  })
})
