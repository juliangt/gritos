import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BOARD_PICKER_COLORS,
  decodeBoardPoint,
  encodeBoardPoint,
  fitBoardSize,
  type Stroke,
  type Tool,
} from '../../lib/p2p/board'
import { useBoard, type BoardConversation } from '../../hooks/useBoard'
import { BoardTools } from './BoardTools'

/**
 * Issue #300 (task 4) — the shared drawing board surface. Composition:
 * `BoardPanel` mounts the tools row (BoardTools) over the canvas, both reading
 * the SAME `useBoard` seam — the components never touch a transport seam
 * directly (R1).
 *
 * Responsive layout (issue #318, task 3): on desktop (outside `compact-shell`)
 * the panel sits as a `shrink-0` inline strip between the feed and the composer
 * with a clamped height (`h-[45dvh] min-h-[340px] max-h-[540px]`) so the flex
 * column cannot collapse it while the feed stays visible above. Under
 * `compact-shell` (`<=960 px` wide or `<=500 px` tall — portrait phones,
 * landscape phones, and narrow tablets) it expands into a full-viewport overlay
 * (`fixed inset-0 z-30`, strictly below `Modal` at `z-40` and toasts at `z-50`)
 * with safe-area padding and `overscroll-none`, while `MessageFeed` stays
 * mounted underneath so chat scroll position is preserved on close. Pressing
 * `Escape` closes the open board, except when a modal dialog
 * (`[role="dialog"][aria-modal="true"]`) is open above it or when the event
 * originates from an editable field outside the panel (e.g. `ChatInput` on
 * desktop).
 *
 * Rendering (R7 — identical geometry everywhere): the canvas maps the fixed
 * logical space 10000 × 7000 onto the element (the `decodeBoardPoint`
 * codec), with a DPR-aware backing store (the `qrCanvas` lessons) and a
 * ResizeObserver-driven repaint. The element itself is ASPECT-CONTAINED to
 * the fixed 10:7 (issue #318): `fitBoardSize` picks the largest 10:7 sheet
 * inside the available flex space and `render()` sizes the <canvas> to it
 * explicitly — the sheet centers in its wrapper and is never stretched to
 * the wrapper's own aspect. The stroke WIDTH scales with the sheet
 * (size × width/1000 — height/700 equals it on a 10:7 box; rendering scale
 * is local; the geometry of the stroke centers is what the fixed space
 * pins), floored at 1 px. The eraser is an ordinary order-sensitive stroke
 * composited `destination-out` — replay fidelity holds at any window size.
 *
 * Pointer pipeline (mouse/touch/pen — keyboard drawing is a documented
 * non-goal, like the file cards): pointerdown starts an in-progress stroke,
 * pointermove accumulates points, and every ~120 ms the accumulated stroke
 * is UPSERTED under the same id (the receivers see it grow — the live
 * `draw` contract); pointerup sends the final `done: true` upsert. Points
 * encode through the clamping fixed-space codec; the 512-point wire cap
 * trims the tail of a very long stroke (the wire would drop the whole
 * stroke otherwise — a trimmed stroke beats a lost one).
 */

/** The wire upsert cadence (~8/s — spec §12.7). */
const UPSERT_INTERVAL_MS = 120

/** The wire cap on one stroke's point count (spec §12.7, pinned in board.ts). */
const STROKE_MAX_POINTS = 512

/** The palette resolved for CANVAS paint (real colors, not var() tokens).
 * `getComputedStyle` resolves the live theme (light/dark); the fallbacks
 * mirror the §10.4 token values for jsdom/no-CSS contexts. */
const FALLBACK_PALETTE = [
  '#c92b2b', '#975c20', '#6d6d17', '#477619', '#1a7a1a', '#1a7949',
  '#197575', '#266cb2', '#5757db', '#8c42d7', '#b426b4', '#c22975',
]

/** Resolves a palette index to a paint-ready CSS color (theme-aware). */
function boardPaintColor(color: number): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return FALLBACK_PALETTE[color] ?? FALLBACK_PALETTE[0]
  }
  const scope = document.querySelector('.dark') ?? document.documentElement
  const raw = getComputedStyle(scope).getPropertyValue(`--gritos-author-${color}`).trim()
  return raw !== '' ? raw : (FALLBACK_PALETTE[color] ?? FALLBACK_PALETTE[0])
}

interface InProgressStroke {
  readonly id: string
  readonly tool: Tool
  readonly color: number
  readonly size: 2 | 4 | 8 | 16
  pts: number[]
}

export interface BoardPanelProps {
  /** The conversation this board belongs to (the hook's key space). */
  conversation: BoardConversation
  /** Accessible name for the panel and the canvas (the conversation label). */
  ariaLabel: string
  /** Open state — ChatLayout unmounts the panel when the board closes. */
  open: boolean
  onClose: () => void
}

export function BoardPanel({ conversation, ariaLabel, open, onClose }: BoardPanelProps) {
  const board = useBoard(conversation, open)
  const [tool, setTool] = useState<Tool>('pen')
  const [color, setColor] = useState<number>(BOARD_PICKER_COLORS[0])
  const [size, setSize] = useState<2 | 4 | 8 | 16>(4)
  const sectionRef = useRef<HTMLElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const inProgress = useRef<InProgressStroke | null>(null)
  const lastUpsert = useRef(0)
  const seqRef = useRef(0)
  const rafRef = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  // Issue #318 (task 3) — Escape closes the open board, yielding to any modal
  // dialog layered above it and to editable fields outside the panel (e.g.
  // ChatInput or its autocomplete popup on desktop).
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') &&
        !sectionRef.current?.contains(target)
      ) {
        return
      }
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  /** Full repaint of the committed board + the in-progress stroke. */
  const render = useCallback((): void => {
    const canvas = canvasRef.current
    const parent = canvas?.parentElement
    if (canvas === null || canvas === undefined || parent === null || parent === undefined) return
    // The largest 10:7 sheet inside the available flex space (issue #318):
    // the wrapper may be any aspect — the sheet centers inside it and is
    // never stretched to the wrapper's own proportions.
    const { width: cssWidth, height: cssHeight } = fitBoardSize(
      parent.clientWidth,
      parent.clientHeight,
    )
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const backingWidth = Math.round(cssWidth * dpr)
    const backingHeight = Math.round(cssHeight * dpr)
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth
      canvas.height = backingHeight
    }
    // render() owns the <canvas> box (no h-full/w-full class) — the style
    // writes are skipped when the fitted size is unchanged.
    if (canvas.style.width !== `${cssWidth}px`) canvas.style.width = `${cssWidth}px`
    if (canvas.style.height !== `${cssHeight}px`) canvas.style.height = `${cssHeight}px`
    const ctx = canvas.getContext('2d')
    if (ctx === null) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssWidth, cssHeight)
    // One uniform stroke scale on the 10:7 sheet (width/1000 == height/700).
    const lineWidthScale = cssWidth / 1000

    const paintStroke = (stroke: Stroke): void => {
      const pts = stroke.pts
      if (pts.length < 4) return
      ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'
      ctx.strokeStyle = boardPaintColor(stroke.color)
      ctx.lineWidth = Math.max(1, stroke.size * lineWidthScale)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      let started = false
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const point = decodeBoardPoint(pts[i] ?? 0, pts[i + 1] ?? 0, cssWidth, cssHeight)
        if (point === null) continue
        if (!started) {
          ctx.moveTo(point.x, point.y)
          started = true
        } else {
          ctx.lineTo(point.x, point.y)
        }
      }
      ctx.stroke()
      ctx.globalCompositeOperation = 'source-over'
    }

    for (const stroke of board.snapshot?.strokes ?? []) paintStroke(stroke)
    const progress = inProgress.current
    if (progress !== null) paintStroke(progress as Stroke)
  }, [board.snapshot])

  // Repaint on every committed snapshot, on open transitions and on resize (DPR-aware).
  useEffect(() => {
    if (!open) return
    render()
    const parent = canvasRef.current?.parentElement ?? null
    if (parent === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => render())
    observer.observe(parent)
    return () => observer.disconnect()
  }, [open, render])

  const scheduleRender = useCallback((): void => {
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      render()
    })
  }, [render])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  const pointerToLogical = useCallback((event: React.PointerEvent<HTMLCanvasElement>): {
    x: number
    y: number
  } | null => {
    const canvas = canvasRef.current
    if (canvas === null || canvas === undefined) return null
    const rect = canvas.getBoundingClientRect()
    return encodeBoardPoint(
      event.clientX - rect.left,
      event.clientY - rect.top,
      rect.width,
      rect.height,
    )
  }, [])

  /** Upserts the in-progress stroke (throttled to the wire cadence). */
  const upsertInProgress = useCallback(
    (done: boolean): void => {
      const stroke = inProgress.current
      if (stroke === null || stroke.pts.length < 2) return
      seqRef.current += 1
      board.sendOp({
        kind: 'draw',
        stroke: {
          id: stroke.id,
          seq: seqRef.current,
          tool: stroke.tool,
          color: stroke.color,
          size: stroke.size,
          pts: [...stroke.pts],
          done,
        },
      })
    },
    [board],
  )

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): void => {
      if (inProgress.current !== null || !event.isPrimary) return
      // jsdom (and some webviews) lack pointer capture — draw without it.
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      const point = pointerToLogical(event)
      if (point === null) return
      inProgress.current = {
        id: crypto.randomUUID(),
        tool,
        color,
        size,
        pts: [point.x, point.y],
      }
      lastUpsert.current = Date.now()
      scheduleRender()
    },
    [color, pointerToLogical, scheduleRender, size, tool],
  )

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): void => {
      const stroke = inProgress.current
      if (stroke === null) return
      const point = pointerToLogical(event)
      if (point === null) return
      stroke.pts.push(point.x, point.y)
      // The wire cap trims the tail of a very long stroke.
      if (stroke.pts.length > STROKE_MAX_POINTS * 2) {
        stroke.pts = stroke.pts.slice(-STROKE_MAX_POINTS * 2)
      }
      const now = Date.now()
      if (now - lastUpsert.current >= UPSERT_INTERVAL_MS) {
        lastUpsert.current = now
        upsertInProgress(false)
      }
      scheduleRender()
    },
    [pointerToLogical, scheduleRender, upsertInProgress],
  )

  /** Ends the in-progress stroke with its final point (the pointerup/leave
   * position — where the stroke actually stops) and sends the done upsert. */
  const finishStroke = useCallback(
    (event?: React.PointerEvent<HTMLCanvasElement>, recordPoint = false): void => {
      const stroke = inProgress.current
      if (stroke === undefined || stroke === null) return
      if (recordPoint) {
        const point = pointerToLogical(event as React.PointerEvent<HTMLCanvasElement>)
        if (point !== null) stroke.pts.push(point.x, point.y)
      }
      if (stroke.pts.length > STROKE_MAX_POINTS * 2) {
        stroke.pts = stroke.pts.slice(-STROKE_MAX_POINTS * 2)
      }
      // A single-point tap or pre-move pointercancel still paints as a dot.
      if (stroke.pts.length === 2) {
        stroke.pts.push(stroke.pts[0] ?? 0, stroke.pts[1] ?? 0)
      }
      upsertInProgress(true)
      inProgress.current = null
      scheduleRender()
    },
    [pointerToLogical, scheduleRender, upsertInProgress],
  )

  /** The local user's committed stroke ids, newest first (undo's target). */
  const ownStrokeIds = (): string[] => {
    const strokes = board.snapshot?.strokes ?? []
    const ids: string[] = []
    for (let index = strokes.length - 1; index >= 0; index--) {
      const stroke = strokes[index]
      if (stroke !== undefined && stroke.author === board.selfAuthorId) ids.push(stroke.id)
    }
    return ids
  }

  if (!open) return null

  return (
    <section
      ref={sectionRef}
      className="flex h-[45dvh] max-h-[540px] min-h-[340px] shrink-0 flex-col rounded-lg border border-border-strong bg-surface p-3 compact-shell:fixed compact-shell:inset-0 compact-shell:z-30 compact-shell:h-dvh compact-shell:max-h-none compact-shell:min-h-0 compact-shell:w-full compact-shell:overscroll-none compact-shell:rounded-none compact-shell:border-0 compact-shell:p-0 compact-shell:pt-safe-2 compact-shell:pr-safe compact-shell:pb-safe-2 compact-shell:pl-safe"
      aria-label={ariaLabel}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2 compact-shell:px-2">
        <BoardTools
          tool={tool}
          onToolChange={setTool}
          color={color}
          onColorChange={setColor}
          size={size}
          onSizeChange={setSize}
          strokeCount={board.snapshot?.strokes.length ?? 0}
          canUndo={ownStrokeIds().length > 0}
          onUndo={() => {
            const ids = ownStrokeIds().slice(0, 1)
            if (ids.length > 0) board.undoStrokes(ids)
          }}
          onClear={() => board.clearOwn()}
          onClose={onClose}
        />
        <div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={ariaLabel}
            className="block touch-none rounded-md border border-border bg-bg"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => finishStroke(event, true)}
            onPointerCancel={() => finishStroke()}
            onPointerLeave={(event) => finishStroke(event, true)}
          />
        </div>
      </div>
    </section>
  )
}
