import { useState } from 'react'
import { useT } from '../../i18n/index'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CheckIcon, CloseIcon } from '../common/icons'
import { showToast } from '../common/toastStore'
import { Modal } from '../common/Modal'
import {
  FILE_ENLARGE_IMAGE,
  FILE_VIEWER_CLOSE_ARIA,
  fileCardLabel,
  fileFailureText,
  fileOfferText,
} from '../settings/messages'
import { formatFileSize } from '../../lib/fileSize'
import { FILE_CHUNK_PAYLOAD_BYTES, type FileTransferRecord } from '../../lib/p2p/fileTransfer'

/**
 * Issue #103 phase 4 — the transfer-cards area (spec §12.4): consent before
 * any byte, progress, honest terminal states. Files are NOT feed rows (the
 * §12.4 store note) and otherwise carry no arrival effects — audit G6
 * (issue #271) added exactly ONE, outside this component: an offer landing
 * in a non-active conversation raises that conversation's unread badge
 * (`useFileTransferUnread` → the store's `incrementFileOfferUnread`), since
 * these cards only render in the ACTIVE view's strip. The cards render in
 * their own strip below the feed and above the typing bar/composer — where
 * the user is looking when an offer or a progress bar needs a decision —
 * instead of inside the role="log" feed. Each card renders straight from
 * its engine record: the card lives and dies with the §12.4 map entry, and
 * dismissal is the explicit `revokeTransferUrl` of the spec.
 */

// Audit A5 — the card buttons (accept/decline/cancel/dismiss/download) were
// ~28 px tall; ACTION_AREA raises every one of them to a ≥40 px hit area.
// Audit C4 — both classes come from the shared variants (the download anchor
// reuses the primary string; its disabled rules are inert on <a>).
// Audit G6 (issue #271) — the transferring line reads percent +
// transferred/total bytes (the chunk count stays on the progressbar's aria
// values), and a done image opens THE base Modal as a titled image viewer.
const cardActionButtonClass = buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`
const cardSecondaryButtonClass = buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`

/**
 * Audit G6 — the byte mark a human reads off the transferring line. Exact,
 * not an estimate: `transferred` is CONTIGUOUS chunks (the receiver's
 * `contiguousNext − 1` or the sender's acked-through mark, §12.4), so every
 * full chunk carries exactly FILE_CHUNK_PAYLOAD_BYTES plaintext bytes and
 * the clamp renders the exact total on the last chunk.
 */
function transferredBytesOf(transferred: number, size: number): number {
  return Math.min(transferred * FILE_CHUNK_PAYLOAD_BYTES, size)
}

/** The rounded percent for the same line (0..100, never over on rounding). */
function progressPercent(transferred: number, chunks: number): number {
  return Math.min(100, Math.round((transferred / chunks) * 100))
}

function MetaLine({ record }: { record: FileTransferRecord }) {
  const t = useT()
  return (
    <p className="truncate text-sm">
      <span className="font-medium">{record.meta.name}</span>{' '}
      <span className="text-xs text-muted">{formatFileSize(record.meta.size)}</span>
      {' · '}
      <span className="text-xs text-muted">
        {record.meta.mime !== '' ? record.meta.mime : t('files.unknownMime')}
      </span>
    </p>
  )
}

/**
 * Issue #299 (task 3) — the card form of the 64-char content hash: first 8
 * + `…` + last 8 (`a1b2c3d4…fedcba98`, copy-style rule 6's ellipsis). The
 * truncated form is what renders on the card; the FULL 64 chars ride the
 * `title` tooltip of the `code` element and the copy button, so the value
 * a user compares out of band is always one tap away. Module-private: the
 * only cross-file surface is the `FileHashLine` component below.
 */
function shortFileHash(hash: string): string {
  return `${hash.slice(0, 8)}…${hash.slice(-8)}`
}

/**
 * Issue #299 (task 3) — the hash line of the §12.4 consent disclosure,
 * shared by the receiver's offer card (rendered BEFORE the Accept button:
 * the hash is part of what the consent discloses) and the sender's pre-send
 * preview. Label + truncated monospace value + a labeled Copy button that
 * puts the FULL 64 chars on the clipboard — the copy feedback rides the
 * shared H2 toast (the MessageItem/PeerList/PrivacyTab pattern: success
 * «Copied», honest warning on a denied clipboard), and the button keeps the
 * A5 ≥40 px hit-area floor. Absent hash (a legacy sender) → no line at all:
 * the callers gate on `meta.hash`, no placeholder is invented. R4 honesty:
 * the hash proves INTEGRITY and enables out-of-band comparison — no
 * "safe"/"authentic" claims anywhere in its copy.
 */
export function FileHashLine({ hash }: { hash: string }) {
  const t = useT()
  const copyHash = () => {
    void navigator.clipboard
      ?.writeText(hash)
      .then(() => {
        showToast({ kind: 'success', message: t('common.copied') })
      })
      .catch(() => {
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span className="shrink-0">{t('files.hashLabel')}</span>
      <code title={hash} className="min-w-0 font-mono break-all">
        {shortFileHash(hash)}
      </code>
      <button
        type="button"
        aria-label={t('files.copyHash')}
        title={t('files.copyHash')}
        onClick={copyHash}
        className={buttonStyle('secondary', 'shrink-0 px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        {t('common.copy')}
      </button>
    </div>
  )
}

function DismissButton({ onDismiss }: { onDismiss: () => void }) {
  const t = useT()
  return (
    <button type="button" onClick={onDismiss} className={`self-start ${cardSecondaryButtonClass}`}>
      {t('files.dismissButton')}
    </button>
  )
}

/** One transfer's card: consent, progress, result or failure — never a row. */
function FileTransferCard(props: {
  record: FileTransferRecord
  nick: string | null
  onAccept: (key: string) => void
  onDecline: (key: string) => void
  onCancel: (key: string) => void
  onDismiss: (key: string) => void
}) {
  const t = useT()
  const { record, nick } = props
  const { meta, state } = record
  const incoming = record.direction === 'receive'
  const doneUrl = state === 'done' && incoming && record.url !== null ? record.url : null
  // Audit G6 — the image viewer's open flag (done images only): the inline
  // preview is the opener, the base Modal is the viewer.
  const [viewerOpen, setViewerOpen] = useState(false)

  return (
    <article
      aria-label={fileCardLabel(meta.name, nick)}
      className="rounded-lg border border-border bg-bg px-3 py-2"
    >
      <div className="flex items-baseline justify-between gap-2">
        <MetaLine record={record} />
        <span className="shrink-0 text-xs text-muted">{nick ?? record.peerId}</span>
      </div>
      <p className="mt-0.5 text-xs text-muted">
        {meta.enc ? t('files.encStateSealed') : t('files.encStateClear')}
      </p>

      {state === 'offer' && incoming && (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-sm">{fileOfferText(nick ?? record.peerId)}</p>
          {/* Issue #299 (task 3) — the content hash joins the consent
              disclosure: truncated + copyable BEFORE the Accept button, so
              the receiver can verify or compare out of band while deciding.
              A legacy sender (no hash) gets NO row — the disclosure stays
              honest about what the offer carries. */}
          {meta.hash !== undefined && <FileHashLine hash={meta.hash} />}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => props.onAccept(record.key)}
              className={cardActionButtonClass}
            >
              {t('common.accept')}
            </button>
            <button
              type="button"
              onClick={() => props.onDecline(record.key)}
              className={cardSecondaryButtonClass}
            >
              {t('common.decline')}
            </button>
          </div>
        </div>
      )}

      {state === 'offer' && !incoming && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-muted">{t('files.offerPending')}</p>
          <button
            type="button"
            onClick={() => props.onCancel(record.key)}
            className={cardSecondaryButtonClass}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}

      {state === 'transferring' && (
        <div className="mt-2 flex flex-col gap-1">
          <p className="text-xs text-muted">
            {incoming ? t('files.progressReceiving') : t('files.progressSending')}{' '}
            {t('files.progressDetail', {
              percent: progressPercent(record.transferred, meta.chunks),
              transferred: formatFileSize(transferredBytesOf(record.transferred, meta.size)),
              total: formatFileSize(meta.size),
            })}
          </p>
          {/* §12.4 — chunk counts are the honest ENGINE unit: `transferred`
              is the receiver's contiguous chunks or the sender's acked ones,
              and they stay on the progressbar's aria values. Audit G6 — the
              line a human reads is percent + transferred/total bytes (exact:
              contiguity makes chunk count × payload the real byte mark, the
              last chunk clamped to `size`), and the same text rides
              aria-valuetext for screen readers. */}
          <div
            role="progressbar"
            aria-label={t('files.progressLabel')}
            aria-valuemin={0}
            aria-valuemax={meta.chunks}
            aria-valuenow={record.transferred}
            aria-valuetext={t('files.progressDetail', {
              percent: progressPercent(record.transferred, meta.chunks),
              transferred: formatFileSize(transferredBytesOf(record.transferred, meta.size)),
              total: formatFileSize(meta.size),
            })}
            className="h-1.5 w-full overflow-hidden rounded-full bg-border"
          >
            <div
              className="h-full bg-accent"
              style={{ width: `${Math.min(100, (record.transferred / meta.chunks) * 100)}%` }}
            />
          </div>
          <button
            type="button"
            onClick={() => props.onCancel(record.key)}
            className={`self-start ${cardSecondaryButtonClass}`}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}

      {state === 'done' && (
        <>
          <p className="mt-1 text-xs text-muted">{t('files.done')}</p>
          {/* Issue #299 (task 3) — the receiver's verified cue, only when the
              engine actually verified (receiver + announced hash + match;
              senders and legacy completions stay cue-less). Shape (✓) + text
              — never color alone — with the accessible line saying exactly
              what matched: the received content vs. the announced hash. The
              copy states integrity, not safety or authenticity (R4). */}
          {record.hashVerified && (
            <span
              role="img"
              aria-label={t('files.hashVerifiedAria')}
              title={t('files.hashVerifiedAria')}
              className="mt-0.5 inline-flex items-center gap-1 text-xs text-accent"
            >
              <CheckIcon size={12} />
              <span>{t('files.hashVerified')}</span>
            </span>
          )}
          {/* Images (mime image/*, within the engine's 20 MB cap by
              construction) render inline from the revocable blob URL with
              the sanitized name as alt; everything else gets a download
              anchor. Senders keep their original file: no URL, no download.
              Audit G6 — the inline preview doubles as the enlarge control:
              it opens THE base Modal as a titled viewer (the G5 header row —
              filename as the visible title mirroring the dialog's accessible
              name, the ✕ ghost close with its A5 hit area; Esc and backdrop
              close too, focus returns to the opener) where the same blob URL
              renders at up to 90vw/80dvh. The URL's ownership is untouched:
              the viewer is just another <img> on the engine's revocable URL. */}
          {doneUrl !== null &&
            (meta.mime.startsWith('image/') ? (
              <>
                <button
                  type="button"
                  aria-label={FILE_ENLARGE_IMAGE}
                  onClick={() => setViewerOpen(true)}
                  className="mt-2 block cursor-zoom-in overflow-hidden rounded-md"
                >
                  <img src={doneUrl} alt={meta.name} className="max-h-64" />
                </button>
                <Modal
                  open={viewerOpen}
                  onClose={() => setViewerOpen(false)}
                  label={meta.name}
                  className="max-w-[90vw] rounded-lg border border-border-strong bg-surface p-3"
                >
                  <div className="flex flex-col items-center gap-3">
                    <div className="flex items-center justify-between gap-2 self-stretch">
                      <h2 className="truncate text-base font-semibold leading-tight">
                        {meta.name}
                      </h2>
                      <button
                        type="button"
                        aria-label={FILE_VIEWER_CLOSE_ARIA}
                        onClick={() => setViewerOpen(false)}
                        className={
                          buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') +
                          ` ${HIT_AREA}`
                        }
                      >
                        <CloseIcon size={16} />
                      </button>
                    </div>
                    <img
                      src={doneUrl}
                      alt={meta.name}
                      className="max-h-[80dvh] w-auto max-w-full"
                    />
                  </div>
                </Modal>
              </>
            ) : (
              <a
                href={doneUrl}
                download={meta.name}
                className={`mt-2 inline-block ${cardActionButtonClass}`}
              >
                {t('files.downloadButton')}
              </a>
            ))}
          <div className="mt-2">
            <DismissButton onDismiss={() => props.onDismiss(record.key)} />
          </div>
        </>
      )}

      {state === 'rejected' && (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-sm">{t('files.rejected')}</p>
          <DismissButton onDismiss={() => props.onDismiss(record.key)} />
        </div>
      )}

      {state === 'aborted' && (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-sm">{t('files.aborted')}</p>
          <DismissButton onDismiss={() => props.onDismiss(record.key)} />
        </div>
      )}

      {state === 'failed' && (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-sm">{fileFailureText(record.failureReason ?? 'stall')}</p>
          <DismissButton onDismiss={() => props.onDismiss(record.key)} />
        </div>
      )}
    </article>
  )
}

/**
 * The cards strip of one active view (room or DM). Hidden entirely while no
 * transfer is live for the view; the caller scopes the records (the hook's
 * `visibleInRoom`/`visibleWithPeer`) and owns the callbacks.
 */
export function FileTransferCards(props: {
  records: readonly FileTransferRecord[]
  peerNick: (peerId: string) => string | null
  onAccept: (key: string) => void
  onDecline: (key: string) => void
  onCancel: (key: string) => void
  onDismiss: (key: string) => void
}) {
  const t = useT()
  if (props.records.length === 0) return null
  return (
    <section
      aria-label={t('files.cardsRegionLabel')}
      className="border-t border-border bg-surface py-2"
    >
      {/* Issue #312 — the border/surface strip stays full-bleed while the
          cards center in the feed's reading column (`px-3` keeps their
          inset on the strip). */}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-3">
        {props.records.map((record) => (
          <FileTransferCard
            key={record.key}
            record={record}
            nick={props.peerNick(record.peerId)}
            onAccept={props.onAccept}
            onDecline={props.onDecline}
            onCancel={props.onCancel}
            onDismiss={props.onDismiss}
          />
        ))}
      </div>
    </section>
  )
}
