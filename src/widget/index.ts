/**
 * Issue #437 — `@gritos/widget` package build placeholder: a minimal,
 * working embed that proves the widget pipeline end to end (ESM + IIFE
 * `<script>` bundle + SRI manifest), to be replaced by the real widget
 * component in issue #438. The build, the budgets and the integrity
 * manifest established HERE are the deliverable; the guts below are
 * deliberately small and honest: mount a headless client, join one room,
 * and render the connection state with a tiny DOM writer — nothing more.
 *
 * Usage (IIFE build, `window.GritosWidget`):
 *
 *     <script src="https://cdn.example/gritos-widget.iife.js"
 *             integrity="sha384-…" crossorigin="anonymous"></script>
 *     <div id="gritos"></div>
 *     <script>
 *       GritosWidget.mountGritosWidget('#gritos', { room: 'standup' })
 *     </script>
 *
 * The ESM build exposes the same two functions for bundler embedders.
 */

import { createGritosClient } from '../lib/client/client'
import type { GritosClient } from '../lib/client/types'

/** The mount options the placeholder accepts (#438 replaces the surface). */
export interface GritosWidgetOptions {
  /** The room to join on mount (required — the widget is a room embed). */
  room: string
  /** Optional password join (`mode: 'private'`); absent = public join. */
  password?: string
  /** Optional Trystero appId (the swarm namespace); absent = engine default. */
  appId?: string
}

/** The handle returned by `mountGritosWidget` (idempotent `destroy`). */
export interface GritosWidgetHandle {
  /** Leaves the room, destroys the client and removes the rendered DOM. */
  destroy(): void
}

/**
 * Mounts the placeholder widget into `target` (a CSS selector or an
 * element), creating one headless client and joining `options.room`.
 * Throws when the target matches nothing or the room name is blank —
 * mounting is an explicit embedder action, never a silent no-op.
 */
export function mountGritosWidget(
  target: string | HTMLElement,
  options: GritosWidgetOptions,
): GritosWidgetHandle {
  const host = resolveTarget(target)
  const room = options.room.trim()
  if (room === '') throw new Error('[gritos-widget] options.room is required')

  let client: GritosClient | null = null
  let destroyed = false
  let roomId = ''

  const root = host.ownerDocument.createElement('div')
  root.setAttribute('data-gritos-widget', '')
  root.style.cssText =
    'font:14px/1.5 system-ui,sans-serif;padding:12px;border:1px solid #d4d4d8;border-radius:8px;max-width:360px'
  host.appendChild(root)

  const render = (status: string, detail: string): void => {
    if (destroyed) return
    root.textContent = ''
    const title = root.ownerDocument.createElement('strong')
    title.textContent = `Gritos · ${room}`
    const line = root.ownerDocument.createElement('div')
    line.textContent = `${status}${detail === '' ? '' : ` — ${detail}`}`
    root.append(title, line)
  }

  render('connecting', 'starting the P2P client')
  client = createGritosClient(options.appId !== undefined ? { appId: options.appId } : {})
  const offStatus = client.on('room:status', (event) => {
    if (event.roomId === roomId) render(event.status, '')
  })
  const offPeers = client.on('peer:joined', () => render('connected', peerCountLine()))
  const offPeerLeft = client.on('peer:left', () => render('connected', peerCountLine()))
  const offError = client.on('error', (event) => render('error', event.code))

  const joined = client
    .joinRoom(room, options.password !== undefined ? { mode: 'private', password: options.password } : undefined)
    .then((handle) => {
      roomId = handle.roomId
      render(handle.status, peerCountLine())
    })
    .catch((error: unknown) => {
      render('error', error instanceof Error ? error.message : 'join failed')
    })

  function peerCountLine(): string {
    const room = client?.getRoom(roomId)
    const peers = room?.peers.length ?? 0
    return `${peers} peer${peers === 1 ? '' : 's'} in the room`
  }

  return {
    destroy(): void {
      if (destroyed) return
      destroyed = true
      void joined.finally(() => {
        offStatus()
        offPeers()
        offPeerLeft()
        offError()
        client?.leaveRoom(roomId).catch(() => {})
        client?.destroy()
        client = null
        root.remove()
      })
    },
  }
}

/** Resolves the mount target (selector or element); throws when absent. */
function resolveTarget(target: string | HTMLElement): HTMLElement {
  if (typeof target !== 'string') return target
  const found = document.querySelector<HTMLElement>(target)
  if (found === null) throw new Error(`[gritos-widget] no element matches '${target}'`)
  return found
}
