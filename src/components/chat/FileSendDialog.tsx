import { useEffect, useState } from 'react'
import { Modal } from '../common/Modal'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { StyledSelect } from '../common/StyledSelect'
import { formatFileSize } from '../../lib/fileSize'
import { useT } from '../../i18n/index'
import { fileRecipientDmText, fileRefusalText } from '../settings/messages'
import { MAX_FILE_BYTES, type SendFileOutcome } from '../../lib/p2p/fileTransfer'
import { sha256Hex } from '../../lib/crypto/hashes'
import { FileHashLine } from './FileTransferCards'

/**
 * Issue #103 phase 4 — the pre-send dialog behind the composer's attachment
 * button (room and DM modes, §12.4's explicit consent on the SENDING side
 * too): a styled file picker, then the file's name/size/mime, the content
 * hash (issue #299, task 3 — the same truncated + full-copy disclosure the
 * receiver's consent card shows, so the sender can read it out or compare
 * out of band BEFORE sending), the encryption notice — room key for a
 * password room, the exact §12.4 DTLS-only warning for a public room, DM key
 * in DM mode — and the recipient scope: a native select (the TTL-selector
 * precedent, keyboard-operable by construction) limited to the room's
 * connected peers in room mode, the fixed peer in DM mode. Send delegates to
 * the caller's seam (the real engine through `useFileTransfers`) and closes
 * on success; a local refusal surfaces inline with the engine's own reason
 * wording and the dialog stays open to correct the pick. Cancel, Esc and the
 * backdrop all close without sending anything. Manual (trackerless) DM
 * channels never open this dialog: the file engine rides Trystero rooms only
 * (issue #97 separation). Issue #391 (task 3) — the dialog can also open
 * PRELOADED (`presetFile`, the composer's voice-note hand-off): the picker
 * is hidden and every other disclosure runs on the preset as on a pick.
 */
export function FileSendDialog(props: {
  open: boolean
  onClose: () => void
  /**
   * Sends the chosen file to `peerId`. Resolves the engine's outcome: `ok`
   * closes the dialog, a refusal shows its inline line.
   */
  onSend: (peerId: string, file: File) => Promise<SendFileOutcome>
  /** Room mode: the swarm to offer on. */
  roomId?: string
  /** Room mode: connected peers only (§12.4 — directed 1:1, no broadcast). */
  peers?: ReadonlyArray<{ id: string; nickname: string }>
  /** Room mode: true for a password room (room-key notice), false = public. */
  encryptedRoom?: boolean
  /** DM mode: the fixed recipient; no selector, DM-key notice. */
  dmPeer?: { peerId: string; nickname: string }
  /**
   * Issue #391 (task 3) — a pre-chosen file (the composer's voice-note
   * hand-off): when present at open, the dialog initializes with it and the
   * picker is HIDDEN — the clip is already chosen, and a picker inside the
   * voice-note flow would invite replacing a recorded take with a random
   * file. Everything else is identical: the meta line, the SHA-256 hash
   * preview, the encryption notice, the recipient scope and the send gate
   * run on the preset exactly as on a picked file. The dialog only RENDERS
   * the preset; its OWNER (the composer, which owns the clip blob) discards
   * it via `onClose`.
   */
  presetFile?: File
}) {
  const t = useT()
  const [pickedFile, setPickedFile] = useState<File | null>(null)
  // Issue #391 (task 3) — the effective file: the dialog's own pick, or —
  // when no pick has been made — the preset the caller handed in at open
  // (the voice-note clip). The preset is RENDERED, never owned: no dialog
  // state holds it and no effect seeds it, so the fresh-decision reset
  // below needs no preset-specific handling — the owner discards the
  // preset through `onClose` (clearing the prop), and its absence falls
  // back to the plain null.
  const file = pickedFile ?? props.presetFile ?? null
  const [refusal, setRefusal] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [peerId, setPeerId] = useState<string | null>(props.peers?.[0]?.id ?? null)
  // Issue #299 (task 3) — the preview's content hash, null until digested.
  const [hash, setHash] = useState<string | null>(null)

  // Every open is a fresh decision: the previous file, refusal and peer
  // pick never survive a close (memory-only, like the TTL selector). Every
  // exit path — the Cancel button, Esc and the backdrop — funnels through
  // here, so resetting on close is complete without an open-transition
  // effect.
  const resetAndClose = () => {
    setPickedFile(null)
    setRefusal(null)
    setSending(false)
    setHash(null) // issue #299 — the preview hash dies with the dialog
    setPeerId(props.peers?.[0]?.id ?? null)
    props.onClose()
  }

  const dmMode = props.dmPeer !== undefined
  const encryptionNotice = dmMode
    ? t('files.encNoticeDm')
    : props.encryptedRoom === true
      ? t('files.encNoticeRoom')
      : t('files.encWarningPublic')

  const noPeers = !dmMode && (props.peers === undefined || props.peers.length === 0)

  // Issue #299 (task 3) — the pre-send hash: computed on file selection the
  // same way the engine computes it at offer time (one read of the chosen
  // File into a bounded buffer, digested through the §9.1 crypto LEAF
  // `sha256Hex` — the component never touches `crypto.subtle`, R1). The
  // reset itself lives in the change/close handlers (no setState inside the
  // effect); the 20 MB cap gates the read — an oversized file is refused on
  // send anyway, so its hash is never needed. A failed read leaves the line
  // honestly absent (the engine ships its own freshly computed hash on send
  // regardless); the stale flag drops a slow read of a replaced file.
  useEffect(() => {
    if (file === null || file.size > MAX_FILE_BYTES) return
    let stale = false
    void file
      .arrayBuffer()
      .then((buffer) => sha256Hex(new Uint8Array(buffer)))
      .then((digest) => {
        if (!stale) setHash(digest)
      })
      .catch(() => {
        // No digest, no line — never a placeholder hash.
      })
    return () => {
      stale = true
    }
  }, [file])

  const handleSend = async () => {
    const target = dmMode ? props.dmPeer?.peerId : peerId
    if (file === null || target === undefined || target === null || sending) return
    setSending(true)
    try {
      const outcome = await props.onSend(target, file)
      if (outcome.ok) {
        resetAndClose()
      } else {
        setRefusal(fileRefusalText(outcome.reason))
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <Modal
      open={props.open}
      onClose={resetAndClose}
      label={t('files.dialogLabel')}
      // Audit C2 — the panel boundary uses the strong border token; the
      // elevation shadow comes from the base Modal class prefix.
      className="w-full max-w-md rounded-lg border border-border-strong bg-surface p-4 outline-none"
    >
      <h2 className="text-base font-semibold">{t('files.dialogLabel')}</h2>

      {/* The picker rides first (the meta below appears once a file is
          chosen); the input is sr-only and the styled label is the
          affordance — keyboard users reach the real input directly.
          Issue #391 (task 3) — a preset hand-off renders NO picker: the
          clip is already chosen, and a picker inside the voice-note flow
          would invite replacing a recorded take with a random file. */}
      {props.presetFile === undefined && (
        <label className="mt-3 flex cursor-pointer items-center justify-center rounded-md border border-dashed border-border-strong px-3 py-3 text-sm hover:border-accent">
          <input
            type="file"
            aria-label={t('files.pickLabel')}
            className="sr-only"
            onChange={(event) => {
              const chosen = event.target.files?.[0]
              if (chosen !== undefined) {
                setPickedFile(chosen)
                setRefusal(null)
                setHash(null) // issue #299 — a re-pick restarts the digest
              }
              // Picking the same file again must re-fire the change.
              event.target.value = ''
            }}
          />
          <span aria-hidden="true">{t('files.pickLabel')}</span>
        </label>
      )}

      {file !== null && (
        <p data-testid="file-meta-line" className="mt-2 text-sm">
          <span className="font-medium">{file.name}</span>{' '}
          <span className="text-xs text-muted">{formatFileSize(file.size)}</span>
          {' · '}
          <span className="text-xs text-muted">
            {file.type !== '' ? file.type : t('files.unknownMime')}
          </span>
        </p>
      )}

      {/* Issue #299 (task 3) — the hash line appears once digested (after
          size/mime): the same FileHashLine as the receiver's consent card,
          so the sender can read the hash out or copy it for out-of-band
          comparison BEFORE anything is sent. */}
      {file !== null && hash !== null && (
        <div className="mt-1">
          <FileHashLine hash={hash} />
        </div>
      )}

      <p className="mt-2 text-xs text-muted">{encryptionNotice}</p>

      {dmMode ? (
        <p className="mt-2 text-sm">{fileRecipientDmText(props.dmPeer?.nickname ?? '')}</p>
      ) : noPeers ? (
        <p className="mt-2 text-xs text-accent">{t('files.noPeers')}</p>
      ) : (
        // Audit D16 — the themed StyledSelect chrome (native semantics
        // kept, OS artwork stripped); layout classes ride the wrapper.
        <StyledSelect
          aria-label={t('files.recipientLabel')}
          value={peerId ?? ''}
          onChange={(event) => setPeerId(event.target.value)}
          className="mt-2 w-full text-sm"
        >
          {props.peers?.map((peer) => (
            <option key={peer.id} value={peer.id}>
              {peer.nickname}
            </option>
          ))}
        </StyledSelect>
      )}

      {refusal !== null && (
        <p role="status" className="mt-2 text-xs text-accent">
          {refusal}
        </p>
      )}

      {/* Audit A5 — Cancel was measured below the 40 px floor; both dialog
          buttons and the recipient select carry `min-h-10` now. Audit C4 —
          both actions from the shared variants. */}
      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={resetAndClose}
          className={buttonStyle('secondary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          data-testid="file-dialog-send"
          disabled={file === null || noPeers || sending}
          onClick={() => void handleSend()}
          className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('files.sendButton')}
        </button>
      </div>
    </Modal>
  )
}
