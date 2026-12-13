// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import {
  ArrowDownIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DoubleCheckIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  GearIcon,
  HashIcon,
  InfoIcon,
  LockIcon,
  MarkdownIcon,
  MenuIcon,
  MutedSpeakerIcon,
  PaletteIcon,
  PaperclipIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
  ShareIcon,
  ShieldIcon,
  SlidersIcon,
  SmileIcon,
  TimerIcon,
  UsersIcon,
  WarningIcon,
  WifiIcon,
} from '../src/components/common/icons'

/**
 * Audit C1 — the shared inline SVG icon set. The suite pins the house
 * rules once at the module level (the per-control migrations live next to
 * each component suite): every icon is a 20×20 monochrome `currentColor`
 * stroke SVG, hidden from the accessibility tree (controls keep their own
 * aria-labels) and unsquashable in flex rows.
 */

const ICONS = [
  MenuIcon,
  ShareIcon,
  GearIcon,
  CloseIcon,
  LockIcon,
  SmileIcon,
  MutedSpeakerIcon,
  WarningIcon,
  CheckIcon,
  DoubleCheckIcon,
  EllipsisIcon,
  ArrowDownIcon,
  TimerIcon,
  HashIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  RefreshIcon,
  PaperclipIcon,
  PencilIcon,
  MarkdownIcon,
  SearchIcon,
  UsersIcon,
  SlidersIcon,
  WifiIcon,
  ShieldIcon,
  PaletteIcon,
  InfoIcon,
] as const

describe('icon set (audit C1)', () => {
  it('every icon renders an svg rooted on the 20×20 grid', () => {
    for (const Icon of ICONS) {
      const { container } = render(<Icon />)
      const svg = container.querySelector('svg')
      expect(svg).toBeInTheDocument()
      expect(svg).toHaveAttribute('viewBox', '0 0 20 20')
      expect(svg).toHaveAttribute('width', '20')
      expect(svg).toHaveAttribute('height', '20')
    }
  })

  it('icons are decorations: aria-hidden + not focusable', () => {
    for (const Icon of ICONS) {
      const { container } = render(<Icon />)
      const svg = container.querySelector('svg')
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg).toHaveAttribute('focusable', 'false')
    }
  })

  it('monochrome: the root strokes through currentColor with no fills', () => {
    for (const Icon of ICONS) {
      const { container } = render(<Icon />)
      const svg = container.querySelector('svg')
      expect(svg).toHaveAttribute('stroke', 'currentColor')
      expect(svg).toHaveAttribute('fill', 'none')
    }
  })

  it('currentColor inherits from the parent (theme tokens flip the color)', () => {
    const { container } = render(
      <span style={{ color: 'rgb(1, 2, 3)' }}>
        <MenuIcon />
      </span>,
    )
    const svg = container.querySelector('svg') as SVGElement
    expect(svg).toHaveAttribute('stroke', 'currentColor')
    expect(getComputedStyle(svg).color).toBe('rgb(1, 2, 3)')
  })

  it('the size prop scales both sides from the 20px default', () => {
    const { container, rerender } = render(<CloseIcon />)
    expect(container.querySelector('svg')).toHaveAttribute('width', '20')

    rerender(<CloseIcon size={14} />)
    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('width', '14')
    expect(svg).toHaveAttribute('height', '14')
  })

  it('flex rows never squash the artwork: shrink-0 ships by default', () => {
    for (const Icon of ICONS) {
      const { container } = render(<Icon />)
      expect(container.querySelector('svg')).toHaveClass('shrink-0')
    }
  })

  it('extra className rides after the shared shrink-0', () => {
    const { container } = render(<LockIcon className="text-danger" />)
    const svg = container.querySelector('svg')
    expect(svg).toHaveClass('shrink-0')
    expect(svg).toHaveClass('text-danger')
  })
})
