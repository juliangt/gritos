import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { useT } from '../../i18n/index'
import { normalizeRoomName } from '../../lib/p2p/roomManager'
import { buildQrMatrix, QrCapacityError, type QrMatrix } from '../../lib/qr'
import {
  downloadSetupQrPng,
  paintQr,
  qrDevicePixelRatio,
  qrOnscreenCssSize,
  qrOnscreenModulePx,
} from '../../lib/qrCanvas'
import {
  buildSetupLink,
  SETUP_LINK_DENSE_WARN_CHARS,
  SETUP_PARAM_MAX_CHARS,
  SetupPayloadTooLargeError,
  type SetupConfig,
} from '../../lib/setupLinks'
import { stripIceCredentials } from '../../lib/validateSettings'
import { Toggle } from '../settings/Toggle'

/**
 * Issue #279 (task 2) — "Setup QR" generator, now mounted as the room QR
 * dialog's «Configure QR» step (issue #341): a secondary step inside the
 * existing dialog, never a nested modal and no longer a Settings section.
 *
 * Lets a host compose a static setup deep link and scannable QR code
 * (`#setup=<b64>` or `#room=<name>&setup=<b64>`) from their live settings
 * (custom relays, ICE/STUN/TURN server URLs, `autoJoinLobby`) plus an
 * optional room name. All UI toggles and room drafts are component-local and
 * never persisted.
 *
 * Security & rendering invariants:
 * - Zero secrets ever enter the link: room passwords have no input or wire
 *   channel (RF-05), and TURN `credential` fields are stripped via
 *   `stripIceCredentials` before calling `buildSetupLink` (belt-and-braces
 *   alongside `buildSetupParam`'s `normalizeIceServers(..., false)`), with an
 *   explicit disclosure surfaced whenever any stored ICE server carries a
 *   credential.
 * - On-screen QR canvas follows Audit G5 integer DPR-aware scaling (`paintQr`,
 *   `qrOnscreenCssSize`, `qrOnscreenModulePx`, `qrDevicePixelRatio`) with the
 *   theme-independent black-on-white scannability palette from `lib/qrCanvas`.
 * - Oversize payloads (`SetupPayloadTooLargeError` or `QrCapacityError`) render
 *   an inline `role="alert"` cleanly without throwing; dense links above
 *   `SETUP_LINK_DENSE_WARN_CHARS` surface a calm non-blocking warning.
 */

type SetupQrResult =
  | { kind: 'empty' }
  | { kind: 'invalid-room' }
  | { kind: 'too-large' }
  | { kind: 'ready'; link: string; matrix: QrMatrix; version: number }

type ShareFeedback = { link: string; status: 'copied' | 'failed' }

/** True when a Web Share rejection came from the user dismissing the sheet. */
function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name: unknown }).name === 'AbortError'
  )
}

export function SetupQrSection() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const headingId = useId()
  const roomInputId = useId()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  // Local-only composer state (never persisted to localStorage).
  const [includeRelays, setIncludeRelays] = useState(() => settings.trackers.length > 0)
  const [includeIce, setIncludeIce] = useState(false)
  const [includeAutoJoin, setIncludeAutoJoin] = useState(false)
  const [roomDraft, setRoomDraft] = useState('')
  const [shareFeedback, setShareFeedback] = useState<ShareFeedback | null>(null)

  const relayCount = settings.trackers.length
  const iceCount = settings.iceServers.length
  const relaysChecked = includeRelays && relayCount > 0
  const iceChecked = includeIce && iceCount > 0
  const hasTurnCredentials = settings.iceServers.some(
    (server) => typeof server.credential === 'string' && server.credential !== '',
  )

  const trimmedRoom = roomDraft.trim()
  const normalizedRoom = trimmedRoom === '' ? null : normalizeRoomName(trimmedRoom)
  const roomInvalid = trimmedRoom !== '' && normalizedRoom === null

  const result = useMemo<SetupQrResult>(() => {
    if (roomInvalid) return { kind: 'invalid-room' }

    const config: SetupConfig = {
      ...(relaysChecked ? { relays: settings.trackers } : {}),
      // Belt-and-braces: strip TURN credentials before handing off to
      // buildSetupLink, which also runs normalizeIceServers(..., false).
      ...(iceChecked ? { iceServers: stripIceCredentials(settings.iceServers) } : {}),
      ...(includeAutoJoin ? { autoJoinLobby: settings.autoJoinLobby } : {}),
    }

    let link: string | null
    try {
      link = buildSetupLink(normalizedRoom, config)
    } catch (err) {
      if (err instanceof SetupPayloadTooLargeError) return { kind: 'too-large' }
      throw err
    }

    if (link === null) return { kind: 'empty' }

    let matrix: QrMatrix
    try {
      matrix = buildQrMatrix(link)
    } catch (err) {
      if (err instanceof QrCapacityError) return { kind: 'too-large' }
      throw err
    }

    const version = (matrix.moduleCount - 17) / 4
    return { kind: 'ready', link, matrix, version }
  }, [
    roomInvalid,
    normalizedRoom,
    relaysChecked,
    iceChecked,
    includeAutoJoin,
    settings.trackers,
    settings.iceServers,
    settings.autoJoinLobby,
  ])

  const activeFeedback =
    result.kind === 'ready' && shareFeedback !== null && shareFeedback.link === result.link
      ? shareFeedback.status
      : null

  // Paint the QR matrix onto the canvas using Audit G5 integer DPR scaling.
  // Without a 2D context (jsdom without stub) paintQr no-ops cleanly.
  useEffect(() => {
    if (result.kind !== 'ready') return
    const canvas = canvasRef.current
    if (canvas === null) return
    const deviceModulePx =
      qrOnscreenModulePx(result.matrix.moduleCount) * qrDevicePixelRatio(window.devicePixelRatio)
    paintQr(canvas, result.matrix, deviceModulePx)
  }, [result])

  const copyToClipboard = async (url: string): Promise<void> => {
    try {
      const clipboard = navigator.clipboard
      if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
        setShareFeedback({ link: url, status: 'failed' })
        return
      }
      await clipboard.writeText(url)
      setShareFeedback({ link: url, status: 'copied' })
    } catch {
      setShareFeedback({ link: url, status: 'failed' })
    }
  }

  const handleShare = async (url: string): Promise<void> => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: t('setupQr.shareTitle'), url })
        return
      } catch (err) {
        if (isAbortError(err)) return
        // Non-abort share rejection falls back to copying the link.
      }
    }
    await copyToClipboard(url)
  }

  const cssSize = result.kind === 'ready' ? qrOnscreenCssSize(result.matrix.moduleCount) : 0
  const isDense = result.kind === 'ready' && result.link.length > SETUP_LINK_DENSE_WARN_CHARS

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t border-border pt-3"
    >
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-semibold">
          {t('setupQr.heading')}
        </h3>
        <p className="text-xs text-muted">{t('setupQr.description')}</p>
      </div>

      <div className="flex flex-col gap-1">
        <Toggle
          label={t('setupQr.includeRelays', { count: relayCount })}
          checked={relaysChecked}
          disabled={relayCount === 0}
          hint={relayCount === 0 ? t('setupQr.noCustomRelaysHint') : undefined}
          onChange={setIncludeRelays}
        />

        <Toggle
          label={t('setupQr.includeIce', { count: iceCount })}
          checked={iceChecked}
          disabled={iceCount === 0}
          hint={iceCount === 0 ? t('setupQr.noIceHint') : undefined}
          onChange={setIncludeIce}
        />

        {hasTurnCredentials && (
          <p className="border-l-2 border-warning pl-2 text-xs text-muted">
            {t('setupQr.credentialsExcludedNote')}
          </p>
        )}

        <Toggle
          label={t('setupQr.includeAutoJoin', {
            state: settings.autoJoinLobby ? t('setupQr.stateOn') : t('setupQr.stateOff'),
          })}
          checked={includeAutoJoin}
          onChange={setIncludeAutoJoin}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-sm font-medium" htmlFor={roomInputId}>
          {t('setupQr.roomLabel')}
        </label>
        <input
          id={roomInputId}
          type="text"
          value={roomDraft}
          placeholder={t('setupQr.roomPlaceholder')}
          aria-invalid={roomInvalid}
          autoComplete="off"
          onChange={(event) => setRoomDraft(event.target.value)}
          className="rounded-md border border-border-strong bg-surface px-2 py-1 text-xs focus:border-accent"
        />
        {roomInvalid && (
          <p role="alert" className="text-xs text-danger">
            {t('settings.invalidRoomName')}
          </p>
        )}
        {normalizedRoom !== null && (
          <p className="text-xs text-muted">
            {t('setupQr.roomPreview', { name: normalizedRoom })}
          </p>
        )}
        <p className="text-xs text-muted">{t('setupQr.noPasswordNote')}</p>
      </div>

      {result.kind === 'empty' && (
        <p className="text-xs text-muted">{t('setupQr.emptyHint')}</p>
      )}

      {result.kind === 'too-large' && (
        <p role="alert" className="text-xs text-danger">
          {t('setupQr.tooLargeError', { max: SETUP_PARAM_MAX_CHARS })}
        </p>
      )}

      {result.kind === 'ready' && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-border p-3">
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={t('setupQr.canvasAria')}
            style={{ width: cssSize, height: cssSize }}
            className="rounded-lg border border-border bg-surface"
          />
          <p className="text-xs text-muted">
            {t('setupQr.sizeInfo', { chars: result.link.length, version: result.version })}
          </p>
          {isDense && (
            <p className="self-stretch border-l-2 border-warning pl-2 text-xs text-muted">
              {t('setupQr.denseWarning')}
            </p>
          )}
          <p className="select-all break-all text-center font-mono text-xs text-muted">
            {result.link}
          </p>
          <p className="text-center text-xs text-muted">{t('setupQr.sameInstallNote')}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => downloadSetupQrPng(result.link, normalizedRoom)}
              className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
            >
              {t('setupQr.downloadButton')}
            </button>
            <button
              type="button"
              onClick={() => void handleShare(result.link)}
              className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
            >
              {t('setupQr.shareButton')}
            </button>
          </div>
          {activeFeedback !== null && (
            <p role="status" aria-live="polite" className="text-center text-xs text-muted">
              {activeFeedback === 'copied' ? t('setupQr.copied') : t('setupQr.copyFailed')}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
