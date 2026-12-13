// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ConfirmDialog } from '../src/components/common/ConfirmDialog'
import { Modal } from '../src/components/common/Modal'

/**
 * M5 modal primitives (RNF-05): focus trap (Tab cycles inside), Esc closes,
 * backdrop click closes, focus restored to the opener, and stacked modals
 * close topmost-first.
 */

function Harness(props: { open: boolean; onClose: () => void }) {
  return (
    <div>
      <button type="button" onClick={() => props.onClose()}>
        abrir
      </button>
      <Modal open={props.open} onClose={props.onClose} label="prueba">
        <button type="button">primero</button>
        <button type="button">segundo</button>
      </Modal>
    </div>
  )
}

afterEach(() => {
  cleanup()
})

describe('Modal (RNF-05)', () => {
  it('renders role="dialog" with aria-modal and the accessible label', () => {
    render(
      <Modal open onClose={() => {}} label="Settings">
        <button type="button">x</button>
      </Modal>,
    )
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveAttribute('aria-modal', 'true')
  })

  it('renders nothing when closed', () => {
    render(
      <Modal open={false} onClose={() => {}} label="Settings">
        <button type="button">x</button>
      </Modal>,
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('caps the panel at 90dvh and scrolls internally, custom classNames included (audit B9)', () => {
    // Default panel: capped so a tall modal (/help on a small or landscape
    // phone) scrolls inside instead of overflowing the centered flex
    // wrapper with its top unreachable, and the C6 entrance class stays.
    render(
      <Modal open onClose={() => {}} label="capped">
        <button type="button">x</button>
      </Modal>,
    )
    expect(screen.getByRole('dialog', { name: 'capped' })).toHaveClass(
      'gritos-modal-in',
      'max-h-[90dvh]',
      'overflow-y-auto',
    )

    cleanup()

    // The cap rides the branch that prefixes consumer classNames too
    // (SettingsModal, FileSendDialog…), so custom panels are capped as well.
    render(
      <Modal open onClose={() => {}} label="capped custom" className="w-full max-w-md">
        <button type="button">x</button>
      </Modal>,
    )
    expect(screen.getByRole('dialog', { name: 'capped custom' })).toHaveClass(
      'gritos-modal-in',
      'max-h-[90dvh]',
      'overflow-y-auto',
      'max-w-md',
    )
  })

  it('elevates both panel branches with the shadow token and a findable border (audit C2)', () => {
    // Default panel: the lg elevation token replaces the old
    // `box-shadow: none` + 1.26:1 hairline combination (no elevation in
    // light theme, unfindable edges in dark theme), and the boundary uses
    // the strong border token from audit A2.
    render(
      <Modal open onClose={() => {}} label="elevated">
        <button type="button">x</button>
      </Modal>,
    )
    const dialog = screen.getByRole('dialog', { name: 'elevated' })
    expect(dialog).toHaveClass('shadow-elevated-lg', 'border-border-strong', 'rounded-xl')
    // The light-theme backdrop dims harder than the dark one (which keeps
    // its audited /50) and adds a subtle blur so the lifted panel separates from the page.
    expect(dialog.parentElement).toHaveClass('bg-black/60', 'backdrop-blur-[2px]', 'dark:bg-black/50')

    cleanup()

    // Custom-className panels get the same elevation from the shared prefix
    // (the C6/B9 prefix pattern) — consumers never declare the shadow.
    render(
      <Modal open onClose={() => {}} label="elevated custom" className="w-full max-w-md">
        <button type="button">x</button>
      </Modal>,
    )
    expect(screen.getByRole('dialog', { name: 'elevated custom' })).toHaveClass(
      'gritos-modal-in',
      'max-h-[90dvh]',
      'overflow-y-auto',
      'shadow-elevated-lg',
    )
  })

  it('moves the initial focus inside and traps Tab cycling', () => {
    render(<Harness open onClose={() => {}} />)
    const first = screen.getByText('primero')
    const second = screen.getByText('segundo')
    // Initial focus lands on the first focusable element.
    expect(document.activeElement).toBe(first)

    // Tab on the last element wraps to the first.
    second.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    // Shift+Tab on the first element wraps to the last.
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(second)
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<Harness open onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    // Other keys never close.
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on backdrop clicks but not on clicks inside the panel', () => {
    const onClose = vi.fn()
    render(<Harness open onClose={onClose} />)
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement
    fireEvent.mouseDown(backdrop, { target: backdrop })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.mouseDown(screen.getByText('primero'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('restores focus to the opener element on close', () => {
    const { rerender } = render(<Harness open={false} onClose={() => {}} />)
    const opener = screen.getByText('abrir')
    opener.focus()
    rerender(<Harness open onClose={() => {}} />)
    expect(document.activeElement).not.toBe(opener)
    rerender(<Harness open={false} onClose={() => {}} />)
    expect(document.activeElement).toBe(opener)
  })

  it('restores focus when the modal unmounts while open', () => {
    // The opener lives in a container that survives the modal's unmount.
    const openerRender = render(
      <button type="button" onClick={() => {}}>
        abrir externo
      </button>,
    )
    const opener = openerRender.getByText('abrir externo')
    opener.focus()
    const modalRender = render(
      <Modal open onClose={() => {}} label="prueba">
        <button type="button">dentro</button>
      </Modal>,
    )
    expect(document.activeElement).toBe(screen.getByText('dentro'))
    modalRender.unmount()
    expect(document.activeElement).toBe(opener)
    openerRender.unmount()
  })

  it('stacked modals: Esc closes only the topmost', () => {
    function Stack() {
      const [outer, setOuter] = useState(true)
      const [inner, setInner] = useState(true)
      return (
        <div>
          <Modal open={outer} onClose={() => setOuter(false)} label="exterior">
            <Modal open={inner} onClose={() => setInner(false)} label="interior">
              <button type="button">interior-boton</button>
            </Modal>
            <button type="button">exterior-boton</button>
          </Modal>
        </div>
      )
    }
    render(<Stack />)
    expect(screen.getByRole('dialog', { name: 'exterior' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'interior' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'interior' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'exterior' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'exterior' })).not.toBeInTheDocument()
  })
})

describe('ConfirmDialog (RF-07/RF-08)', () => {
  it('shows title and body, and confirms/cancels through the buttons', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(
      <ConfirmDialog
        open
        title="Regenerate identity"
        body="Continue?"
        confirmLabel="Regenerate"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('dialog', { name: 'Regenerate identity' })).toBeInTheDocument()
    expect(screen.getByText('Continue?')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Regenerate'))
    expect(onConfirm).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('marks the confirm button as the danger destructive action when danger', () => {
    render(
      <ConfirmDialog
        open
        title="Wipe everything and leave"
        body="Continue?"
        confirmLabel="Borrar todo"
        danger
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    const confirm = screen.getByTestId('confirm-dialog-confirm')
    // Audit C8 — the destructive fill ships through the --gritos-danger
    // token (text-accent-text keeps the label AA on both theme shades).
    expect(confirm).toHaveClass('bg-danger')
    expect(confirm).toHaveClass('text-accent-text')
    // Focus starts on the safe Cancel button.
    expect(document.activeElement).toBe(screen.getByText('Cancel'))
  })
})

describe('ConfirmDialog hit areas (audit A5)', () => {
  it('gives both dialog buttons a ≥40 px hit area without enlarging the labels', () => {
    render(
      <ConfirmDialog
        open
        title="Regenerate identity"
        body="Continue?"
        confirmLabel="Regenerate"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )

    // Both buttons measured ~32 px tall (px-3 py-1.5 text-sm).
    for (const button of [
      screen.getByRole('button', { name: 'Cancel' }),
      screen.getByTestId('confirm-dialog-confirm'),
    ]) {
      expect(button).toHaveClass('min-h-10', 'inline-flex', 'items-center')
    }
  })
})
