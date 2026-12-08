// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { BoardPanel } from '../src/components/board/BoardCanvas'
import * as manager from '../src/lib/p2p/roomManager'
import { getBoardSnapshot } from '../src/lib/p2p/roomManager'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'
import { INITIAL_APP_STATE, useAppStore } from '../src/stores/useAppStore'

/**
 * Issue #300 (task 4) — the board canvas UI over the REAL room engine (the
 * fakeTrystero mesh underneath, the QR-test canvas stub): the a11y surface
 * (role="img" labeled canvas, hit-area floors, radio-group tools), the
 * pointer pipeline producing real wire upserts through the engine (the
 * panel never touches a transport seam directly — R1), the undo/clear
 * buttons riding the author-scoped seams, and the closed panel mounting
 * nothing. jsdom: a recording canvas context, a stubbed canvas rect and a
 * ResizeObserver no-op.
 */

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
