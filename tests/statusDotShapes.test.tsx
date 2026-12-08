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

describe('StatusDot — the blocked verdict and the transport detail (issue #295)', () => {
  const BLOCKED_NAME = 'connection attempts failing'
  const BLOCKED_TOOLTIP =
    'People are found but the connections keep failing — your network may block direct P2P (CGNAT or firewall).'

  it('the blocked latch swaps the searching dot name/tooltip for the blocked fragments', () => {
    render(<StatusDot status="searching" iceBlocked />)
    const dot = screen.getByRole('img', { name: BLOCKED_NAME })
    // The pinned sentence rides the tooltip (the #125 latch's exact pattern:
    // name states the composed state, tooltip the full sentence).
    expect(dot).toHaveAttribute('title', BLOCKED_TOOLTIP)
    // Open question 2 — the spinner shape is KEPT: it IS still trying; the
    // text layers carry the verdict, no new dot shape.
    expect(dot.firstElementChild).toHaveClass(
      'rounded-full',
      'border-[1.5px]',
      'border-warning',
      'border-t-transparent',
      'motion-safe:animate-spin',
    )
    expect(dot.firstElementChild).not.toHaveClass('bg-success')
  })

  it('blocked outranks peerless when both flags somehow arrive (defensive)', () => {
    // The store latches them apart in both directions (issue #295 task 2);
    // the dot still pins the precedence so the blocked verdict can never be
    // masked by a stale hint.
    render(<StatusDot status="searching" iceBlocked peerless />)
    const dot = screen.getByRole('img', { name: BLOCKED_NAME })
    expect(dot).toHaveAttribute('title', BLOCKED_TOOLTIP)
    expect(screen.queryByRole('img', { name: 'looking for people — the room may be empty' })).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'looking for people' })).not.toBeInTheDocument()
  })

  it('without the latch every dot stays byte-identical to the pre-#295 rendering', () => {
    render(<StatusDot status="searching" />)
    expect(screen.getByRole('img', { name: 'looking for people' })).toHaveAttribute(
      'title',
      'Looking for people on the Nostr relays…',
    )
    render(<StatusDot status="connected" />)
    expect(screen.getByRole('img', { name: 'connected' })).toBeInTheDocument()
  })

  it('the transport detail overrides the connected dot name/tooltip (R6)', () => {
    // The composed per-peer counts (lib/rooms roomLinkDetail's exact output).
    render(<StatusDot status="connected" linkDetail="2 direct P2P · 1 via TURN" />)
    const dot = screen.getByRole('img', { name: '2 direct P2P · 1 via TURN' })
    expect(dot).toHaveAttribute('title', '2 direct P2P · 1 via TURN')
    // The shape language is untouched: still the solid success dot.
    expect(dot.firstElementChild).toHaveClass('rounded-full', 'bg-success')
    expect(dot.firstElementChild).not.toHaveClass('motion-safe:animate-spin')
  })

  it('the transport detail never leaks outside the connected state', () => {
    render(<StatusDot status="searching" linkDetail="2 direct P2P · 1 via TURN" />)
    // The detail is ignored while searching: the honest state stands.
    expect(screen.getByRole('img', { name: 'looking for people' })).toBeInTheDocument()
  })
})

describe('StatusDot — the recovering fragment (issue #301)', () => {
  const RECOVERING_NAME = 'Reconnecting…'
  const RECOVERING_TOOLTIP =
    'Your connection just dropped or switched — gritos re-checks this room automatically once it is back.'

  it('the recovering latch swaps the searching dot name/tooltip, spinner kept', () => {
    render(<StatusDot status="searching" netRecovering />)
    const dot = screen.getByRole('img', { name: RECOVERING_NAME })
    // The pinned sentence rides the tooltip (the #295 latch fragments'
    // exact pattern: name states the composed state, tooltip the sentence).
    expect(dot).toHaveAttribute('title', RECOVERING_TOOLTIP)
    // The spinner shape is KEPT: it IS still trying; the text layers carry
    // the recovery, no new dot shape.
    expect(dot.firstElementChild).toHaveClass(
      'rounded-full',
      'border-[1.5px]',
      'border-warning',
      'border-t-transparent',
      'motion-safe:animate-spin',
    )
    expect(dot.firstElementChild).not.toHaveClass('bg-success')
  })

  it('recovering outranks peerless (the store latches them apart; defensive)', () => {
    render(<StatusDot status="searching" netRecovering peerless />)
    const dot = screen.getByRole('img', { name: RECOVERING_NAME })
    expect(dot).toHaveAttribute('title', RECOVERING_TOOLTIP)
    expect(screen.queryByRole('img', { name: 'looking for people — the room may be empty' })).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'looking for people' })).not.toBeInTheDocument()
  })

  it('iceBlocked outranks recovering — the banner slot priority on the dot', () => {
    render(<StatusDot status="searching" iceBlocked netRecovering />)
    const dot = screen.getByRole('img', { name: 'connection attempts failing' })
    expect(dot).toHaveAttribute(
      'title',
      'People are found but the connections keep failing — your network may block direct P2P (CGNAT or firewall).',
    )
    expect(screen.queryByRole('img', { name: RECOVERING_NAME })).not.toBeInTheDocument()
  })

  it('an error room keeps the error dot even while latched (error outranks)', () => {
    render(<StatusDot status="error" netRecovering />)
    expect(screen.getByRole('img', { name: 'connection problem' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: RECOVERING_NAME })).not.toBeInTheDocument()
  })

  it('without the flag every dot stays byte-identical to the pre-#301 rendering', () => {
    render(<StatusDot status="searching" />)
    expect(screen.getByRole('img', { name: 'looking for people' })).toHaveAttribute(
      'title',
      'Looking for people on the Nostr relays…',
    )
    render(<StatusDot status="connected" />)
    expect(screen.getByRole('img', { name: 'connected' })).toBeInTheDocument()
  })

  it('the es fragment is the tuteo "Reconectando…" (§10.10 parity at render time)', () => {
    setLocale('es')
    render(<StatusDot status="searching" netRecovering />)
    const dot = screen.getByRole('img', { name: 'Reconectando…' })
    expect(dot).toHaveAttribute(
      'title',
      'Tu conexión se cortó o cambió — gritos vuelve a comprobar esta sala automáticamente en cuanto regrese.',
    )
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
