// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { BoardPanel } from '../src/components/board/BoardCanvas'
import * as manager from '../src/lib/p2p/roomManager'
import { getBoardSnapshot } from '../src/lib/p2p/roomManager'
import { BOARD_PICKER_COLORS } from '../src/lib/p2p/board'
import { downloadBoardPng } from '../src/lib/boardExport'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'
import { INITIAL_APP_STATE, useAppStore } from '../src/stores/useAppStore'

/**
 * Issue #300 (task 4) — the board canvas UI over the REAL room engine (the
 * fakeTrystero mesh underneath, the QR-test canvas stub): the a11y surface
 * (role="img" labeled canvas, hit-area floors, radio-group tools), the
 * pointer pipeline producing real wire upserts through the engine (the
 * panel never touches a transport seam directly — R1), the undo/clear
 * buttons riding the author-scoped seams, and the closed panel mounting
 * nothing. Issue #318 (task 2) adds the 10:7 fit regressions: the sheet
 * `fitBoardSize`d inside wide/tall wrappers (CSS box + DPR backing store +
 * clearRect) and the fixed-space round trip through the real sheet geometry.
 * Issue #318 (task 4) pins the compact picker: the 6-color subset labeled by
 * picker position (clicks emit the underlying palette index), 40×40 px
 * swatches in an overflow-safe radiogroup, and the compact undo/clear
 * visible labels behind their full accessible names.
 * Issue #345 (task 2) — the tools-row PNG download button: only the
 * `downloadBoardPng` entry point is mocked (everything else in the exporter
 * stays real via `...actual`, so `paintBoardStroke` and the sheet geometry
 * keep their pinned behavior above); the tests pin the accessible name, the
 * compact "PNG" label, the hit-area floor, the honest empty-board disabled
 * state and the committed-snapshot-only handoff (kind/id included — never
 * the in-progress stroke).
 * jsdom: a recording canvas context, a stubbed canvas rect and a recording
 * ResizeObserver.
 */

const { downloadBoardPngMock } = vi.hoisted(() => ({ downloadBoardPngMock: vi.fn() }))

vi.mock('../src/lib/boardExport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/boardExport')>()
  return { ...actual, downloadBoardPng: downloadBoardPngMock }
})

/** The mocked exporter entry point (typed assertion surface). */
const downloadPng = vi.mocked(downloadBoardPng)

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  useAppStore.setState({ ...INITIAL_APP_STATE })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** jsdom has neither a canvas implementation nor a layout box. */
function stubCanvasEnvironment(): void {
  const recording = () => {
    const ctx: Record<string, unknown> = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    }
    return ctx
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    if (this.__ctx === undefined) {
      this.__ctx = recording() as unknown as CanvasRenderingContext2D
    }
    return this.__ctx
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
}

declare global {
  interface HTMLCanvasElement {
    __ctx?: CanvasRenderingContext2D
  }
}

function stubRect(element: Element, width = 800, height = 560): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    configurable: true,
  })
}

/** jsdom lays out nothing: pin the wrapper's flex-space box (clientWidth/
 * clientHeight) so the fitBoardSize containment can be asserted (issue #318). */
function stubClientSize(element: Element, width: number, height: number): void {
  Object.defineProperty(element, 'clientWidth', { value: width, configurable: true })
  Object.defineProperty(element, 'clientHeight', { value: height, configurable: true })
}

/** Overrides `window.devicePixelRatio` for DPR backing-store assertions
 * (configurable own property; `restoreDevicePixelRatio` drops it again). */
function stubDevicePixelRatio(value: number): void {
  Object.defineProperty(window, 'devicePixelRatio', { value, configurable: true })
}

function restoreDevicePixelRatio(): void {
  delete (window as { devicePixelRatio?: number }).devicePixelRatio
}

/** Installs a recording ResizeObserver (jsdom has none — the panel's guard
 * would skip observing) and returns a helper firing every captured callback,
 * so a test can drive the resize repaint on demand. */
function installRecordingResizeObserver(): { fireAll: () => void } {
  const captured: (() => void)[] = []
  class RecordingResizeObserver {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
      captured.push(() => this.callback([], this as unknown as ResizeObserver))
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', RecordingResizeObserver)
  return {
    fireAll: () => {
      for (const fire of captured) fire()
    },
  }
}

async function joinRoomWithCanvas(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  stubCanvasEnvironment()
  const connection = await manager.joinRoom('lobby')
  return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom }
}

describe('board canvas UI (issue #300, task 4)', () => {
  it('renders the labeled canvas, the tools row and the honesty hint when open; nothing and zero draw-req when closed', async () => {
    const { roomId, room } = await joinRoomWithCanvas()
    room.peerJoin('peer-1')

    const { unmount } = render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={false}
        onClose={() => {}}
      />,
    )
    expect(screen.queryByRole('img', { name: 'Shared board' })).toBeNull()
    expect(room.action('draw-req').sends).toHaveLength(0)
    unmount()

    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    expect(room.action('draw-req').sends).toHaveLength(1)
    // The §10.4-style a11y surface: a role="img" canvas with the label.
    const canvas = screen.getByRole('img', { name: 'Shared board' })
    expect(canvas.tagName).toBe('CANVAS')
    // The tools row: radio groups with their accessible names + hint.
    expect(screen.getByRole('radiogroup', { name: 'Drawing tool' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Stroke color' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Stroke size' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Pen' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Eraser' })).not.toBeChecked()
    expect(screen.getByRole('status')).toHaveTextContent('0 strokes')
    // The undo button is honestly disabled before the user draws.
    expect(screen.getByRole('button', { name: 'Undo my last stroke' })).toBeDisabled()
    // Hit-area floors on the tool buttons (ACTION_AREA's min-height class).
    expect(screen.getByRole('radio', { name: 'Pen' }).className).toContain('min-h-10')
  })

  it('the pointer pipeline produces real wire upserts through the room engine', async () => {
    const { roomId, room } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const canvas = screen.getByRole('img', { name: 'Shared board' })
    stubRect(canvas)

    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 100, clientY: 80 })
    fireEvent.pointerMove(canvas, { pointerId: 1, isPrimary: true, clientX: 200, clientY: 160 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 300, clientY: 240 })
    await Promise.resolve()

    // The engine holds ONE committed stroke (the final done upsert replaced
    // the in-progress one in place), authored by the local transport id.
    const snapshot = getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(1)
    expect(snapshot?.strokes[0]?.done).toBe(true)
    expect(snapshot?.strokes[0]?.pts.length).toBeGreaterThanOrEqual(6)
    expect(snapshot?.strokes[0]?.author).toBe(manager.getSelfPeerId())
    // The wire carried the upserts under the SAME stroke id (the live
    // `draw` contract; the ~120 ms cadence throttle may collapse an instant
    // gesture into one send — the throttle is time-based, so the assertion
    // holds for any gesture speed: every send re-upserts the one id, and
    // the last one is the `done` commit).
    const sends = room.action('draw').sends
    expect(sends.length).toBeGreaterThanOrEqual(1)
    const ids = sends.map((s) => (s.data as { stroke: { id: string } }).stroke.id)
    expect(new Set(ids).size).toBe(1)
    expect((sends[sends.length - 1]?.data as { stroke: { done: boolean } }).stroke.done).toBe(true)
  })

  it('undo and clear ride the author-scoped seams; the eraser switches the tool', async () => {
    const { roomId, room } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const canvas = screen.getByRole('img', { name: 'Shared board' })
    stubRect(canvas)

    // Draw two strokes.
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 60, clientY: 40 })
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 30, clientY: 30 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 90, clientY: 70 })
    await Promise.resolve()
    expect(getBoardSnapshot(roomId)?.strokes).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Undo my last stroke' })).toBeEnabled()

    // The eraser radio switches the active tool (the next stroke is an
    // eraser stroke — an ordinary stroke, order-sensitive).
    fireEvent.click(screen.getByRole('radio', { name: 'Eraser' }))
    expect(screen.getByRole('radio', { name: 'Eraser' })).toBeChecked()
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 50, clientY: 50 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 120, clientY: 90 })
    await Promise.resolve()
    expect(getBoardSnapshot(roomId)?.strokes[2]?.tool).toBe('eraser')

    // Undo drops the newest OWN stroke (the eraser one), then clear drops
    // the rest — the author-scoped seams behind the buttons.
    fireEvent.click(screen.getByRole('button', { name: 'Undo my last stroke' }))
    expect(getBoardSnapshot(roomId)?.strokes).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Clear my strokes' }))
    expect(getBoardSnapshot(roomId)?.strokes).toHaveLength(0)
    expect(room.action('draw-clear').sends).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('0 strokes')
  })
})

describe('board canvas 10:7 fit (issue #318, task 2)', () => {
  it('fits a wide wrapper to the centered 10:7 sheet: CSS box, DPR backing store and clearRect', async () => {
    const { roomId } = await joinRoomWithCanvas()
    const { fireAll } = installRecordingResizeObserver()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const canvas = screen.getByRole('img', { name: 'Shared board' }) as HTMLCanvasElement
    // A wide desktop wrapper, far from 10:7 (1000 × 280).
    stubClientSize(canvas.parentElement as HTMLElement, 1000, 280)

    // dpr 1: fitBoardSize(1000, 280) = 400 × 280 — the sheet never fills the
    // wrapper, and the backing store matches the CSS box 1:1.
    stubDevicePixelRatio(1)
    fireAll()
    expect(canvas.style.width).toBe('400px')
    expect(canvas.style.height).toBe('280px')
    expect(canvas.width).toBe(400)
    expect(canvas.height).toBe(280)
    const ctx = canvas.__ctx as unknown as { clearRect: Mock }
    expect(ctx.clearRect).toHaveBeenLastCalledWith(0, 0, 400, 280)

    // dpr 2: the backing store doubles (800 × 560) while the CSS box — and
    // the clearRect's CSS-space rect — stay 400 × 280.
    stubDevicePixelRatio(2)
    fireAll()
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(560)
    expect(canvas.style.width).toBe('400px')
    expect(canvas.style.height).toBe('280px')
    expect(ctx.clearRect).toHaveBeenLastCalledWith(0, 0, 400, 280)
    restoreDevicePixelRatio()
  })

  it('fits a tall portrait wrapper without stretching; the sheet center round-trips at a uniform stroke width', async () => {
    const { roomId } = await joinRoomWithCanvas()
    const { fireAll } = installRecordingResizeObserver()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const canvas = screen.getByRole('img', { name: 'Shared board' }) as HTMLCanvasElement
    // A tall portrait phone wrapper (350 × 520) — nowhere near 10:7.
    stubClientSize(canvas.parentElement as HTMLElement, 350, 520)
    // The rendered sheet IS the pointer rect: 350 × 245, centered.
    stubRect(canvas, 350, 245)
    fireAll()
    // 10:7 containment: 350 × 245, never stretched to the wrapper's 350 × 520.
    expect(canvas.style.width).toBe('350px')
    expect(canvas.style.height).toBe('245px')

    // A tap at the sheet's CSS center encodes to the fixed-space center…
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 175, clientY: 122.5 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 175, clientY: 122.5 })
    await Promise.resolve()
    const stroke = getBoardSnapshot(roomId)?.strokes[0]
    expect(stroke?.pts).toEqual([5000, 3500, 5000, 3500])

    // …and renders back at the canvas center, with the stroke WIDTH scaled
    // uniformly on the 10:7 sheet (4 × 350/1000, floored at 1).
    fireAll()
    const ctx = canvas.__ctx as unknown as { moveTo: Mock; lineTo: Mock; lineWidth: number }
    expect(ctx.moveTo).toHaveBeenCalledWith(175, 122.5)
    expect(ctx.lineTo).toHaveBeenCalledWith(175, 122.5)
    expect(ctx.lineWidth).toBe(1.4)
  })
})

describe('board canvas responsive layout and Escape handling (issue #318, task 3)', () => {
  it('uses clamped desktop strip classes with no inline height and full-viewport compact-shell overlay classes', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )

    const panel = screen.getByRole('region', { name: 'Shared board' })
    expect(panel.tagName).toBe('SECTION')
    expect(panel.style.height).toBe('')
    expect(panel.getAttribute('style')).toBeNull()

    // Clamped desktop strip between MessageFeed and ChatInput.
    expect(panel).toHaveClass('shrink-0', 'h-[45dvh]', 'min-h-[340px]', 'max-h-[540px]')

    // Full-viewport overlay under compact-shell with safe-area insets.
    expect(panel).toHaveClass(
      'compact-shell:fixed',
      'compact-shell:inset-0',
      'compact-shell:z-30',
      'compact-shell:h-dvh',
      'compact-shell:min-h-0',
      'compact-shell:max-h-none',
      'compact-shell:w-full',
      'compact-shell:rounded-none',
      'compact-shell:border-0',
      'compact-shell:overscroll-none',
      'compact-shell:p-0',
      'compact-shell:pt-safe-2',
      'compact-shell:pb-safe-2',
      'compact-shell:pl-safe',
      'compact-shell:pr-safe',
    )

    // Inner wrapper provides compact-shell horizontal breathing room inside safe-area insets.
    expect(panel.firstElementChild).toHaveClass('compact-shell:px-2')

    const canvas = screen.getByRole('img', { name: 'Shared board' })
    expect(canvas).toHaveClass('touch-none')
  })

  it('closes on Escape when open, unless a modal dialog is open or Escape comes from an outside editable field', async () => {
    const { roomId } = await joinRoomWithCanvas()
    const onClose = vi.fn()
    const { rerender } = render(
      <div>
        <textarea aria-label="Outside composer" />
        <BoardPanel
          conversation={{ kind: 'room', id: roomId }}
          ariaLabel="Shared board"
          open={true}
          onClose={onClose}
        />
      </div>,
    )

    // Pressing Escape inside an editable field outside the panel does not close the board.
    const textarea = screen.getByLabelText('Outside composer')
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    // Pressing Escape while a modal dialog is mounted above the board does not close the board.
    rerender(
      <div>
        <textarea aria-label="Outside composer" />
        <div role="dialog" aria-modal="true" aria-label="Settings" />
        <BoardPanel
          conversation={{ kind: 'room', id: roomId }}
          ariaLabel="Shared board"
          open={true}
          onClose={onClose}
        />
      </div>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    // Once no modal is mounted and focus is not in an outside field, Escape closes the board.
    rerender(
      <div>
        <textarea aria-label="Outside composer" />
        <BoardPanel
          conversation={{ kind: 'room', id: roomId }}
          ariaLabel="Shared board"
          open={true}
          onClose={onClose}
        />
      </div>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('board tools compact picker and labels (issue #318, task 4)', () => {
  it('renders exactly the 6-color picker subset with 40×40 swatches inside an overflow-safe radiogroup', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )

    const colorGroup = screen.getByRole('radiogroup', { name: 'Stroke color' })
    // Exactly six swatches, named by picker position 1..6 — never the
    // underlying 12-entry palette (BOARD_PICKER_COLORS is the UI subset).
    expect(within(colorGroup).getAllByRole('radio')).toHaveLength(6)
    const swatches = ['Color 1', 'Color 2', 'Color 3', 'Color 4', 'Color 5', 'Color 6'].map(
      (name) => within(colorGroup).getByRole('radio', { name }),
    )
    expect(swatches).toHaveLength(6)
    // The default color is the subset's first entry (palette index 0).
    expect(swatches[0]).toBeChecked()
    expect(swatches[5]).not.toBeChecked()
    // Every swatch meets the 40×40 px hit-area floor…
    for (const swatch of swatches) {
      expect(swatch.className).toContain('min-h-10')
      expect(swatch.className).toContain('min-w-10')
    }
    // …and the radiogroup degrades to horizontal scrolling inside its
    // min-w-0 wrapper instead of clipping a 320–430 px shell.
    expect(colorGroup.className).toContain('overflow-x-auto')
    expect(colorGroup.parentElement).toHaveClass('min-w-0', 'max-w-full')
  })

  it('maps picker position to the underlying palette index: Color 4 paints strokes with color 7', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const canvas = screen.getByRole('img', { name: 'Shared board' })
    stubRect(canvas)

    // BOARD_PICKER_COLORS[3] === 7: the 4th swatch emits the wire palette
    // index, not its picker position.
    expect(BOARD_PICKER_COLORS[3]).toBe(7)
    fireEvent.click(screen.getByRole('radio', { name: 'Color 4' }))
    expect(screen.getByRole('radio', { name: 'Color 4' })).toBeChecked()

    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 100, clientY: 80 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 160, clientY: 120 })
    await Promise.resolve()

    expect(getBoardSnapshot(roomId)?.strokes[0]?.color).toBe(7)
  })

  it('renders compact undo/clear visible labels while keeping the full accessible names', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )

    // The phone-sized toolbar shows the short copy; the full descriptive
    // sentences stay on aria-label (which also wins the accessible name).
    const undo = screen.getByRole('button', { name: 'Undo my last stroke' })
    expect(undo).toHaveAttribute('aria-label', 'Undo my last stroke')
    expect(undo).toHaveTextContent('Undo')
    expect(undo.textContent).not.toContain('my last stroke')

    const clear = screen.getByRole('button', { name: 'Clear my strokes' })
    expect(clear).toHaveAttribute('aria-label', 'Clear my strokes')
    expect(clear).toHaveTextContent('Clear')
    expect(clear.textContent).not.toContain('my strokes')
  })
})

describe('board PNG download button (issue #345, task 2)', () => {
  beforeEach(() => {
    downloadPng.mockClear()
  })

  it('renders grouped with undo/clear: the full accessible name, the compact PNG label and the hit-area floor', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )

    // aria-label wins the accessible name; the visible label stays compact.
    const download = screen.getByRole('button', { name: 'Download the board as a PNG image' })
    expect(download).toHaveAttribute('aria-label', 'Download the board as a PNG image')
    expect(download).toHaveAttribute('title', 'Download the board as a PNG image')
    expect(download).toHaveTextContent('PNG')
    expect(download.textContent).not.toContain('Download the board')
    // The shared ACTION_AREA hit-area floor, exactly like undo/clear.
    expect(download.className).toContain('inline-flex')
    expect(download.className).toContain('min-h-10')
    expect(download.className).toContain('items-center')
    // Same secondary styling family as the undo/clear group it sits with;
    // nothing renders calls the exporter — only a click does (pinned below).
    expect(downloadPng).not.toHaveBeenCalled()
  })

  it('is honestly disabled on an empty board and enables once strokes commit', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const download = screen.getByRole('button', { name: 'Download the board as a PNG image' })
    // Nothing committed = nothing to export.
    expect(screen.getByRole('status')).toHaveTextContent('0 strokes')
    expect(download).toBeDisabled()

    // Commit one stroke through the real pointer pipeline.
    const canvas = screen.getByRole('img', { name: 'Shared board' })
    stubRect(canvas)
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 100, clientY: 80 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 160, clientY: 120 })
    await Promise.resolve()

    expect(getBoardSnapshot(roomId)?.strokes).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('1 strokes')
    expect(download).toBeEnabled()
  })

  it('hands the exporter exactly the committed snapshot strokes plus the kind/id — never the in-progress stroke', async () => {
    const { roomId } = await joinRoomWithCanvas()
    render(
      <BoardPanel
        conversation={{ kind: 'room', id: roomId }}
        ariaLabel="Shared board"
        open={true}
        onClose={() => {}}
      />,
    )
    const canvas = screen.getByRole('img', { name: 'Shared board' })
    stubRect(canvas)

    // Commit one stroke through the real pointer pipeline.
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 100, clientY: 80 })
    fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 160, clientY: 120 })
    await Promise.resolve()

    // Start a second stroke and leave it IN PROGRESS (pointerdown without
    // pointerup — the local accumulator, outside any snapshot).
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, clientX: 300, clientY: 200 })

    fireEvent.click(screen.getByRole('button', { name: 'Download the board as a PNG image' }))
    expect(downloadPng).toHaveBeenCalledTimes(1)

    // EXACTLY the committed snapshot: same length and contents as the
    // engine's snapshot — the in-progress accumulator never rides along.
    const snapshot = getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(1)
    const [strokes, kind, id] = downloadPng.mock.calls[0] ?? []
    expect(strokes).toEqual(snapshot?.strokes)
    expect(strokes).toHaveLength(1)
    // The stroke fixture matches the committed one (an authored, done
    // upsert), not the pending gesture.
    expect(strokes?.[0]).toMatchObject({
      author: manager.getSelfPeerId(),
      done: true,
    })
    expect(strokes?.[0]?.id).toBe(snapshot?.strokes[0]?.id)
    // The conversation descriptor passes straight through (the kind unions
    // are the identical four-member table — tsc pins the mapping).
    expect(kind).toBe('room')
    expect(id).toBe(roomId)

    // Only the click downloads — the draws and renders never touch the exporter.
    expect(downloadPng).toHaveBeenCalledTimes(1)
  })
})
