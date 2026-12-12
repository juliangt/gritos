import { useRef, useState } from 'react'
import { renderInPortal, useAnchoredPopover } from '../../hooks/useAnchoredPopover'
import { useT } from '../../i18n/index'
import {
  downloadTranscript,
  transcriptFilename,
  transcriptToJson,
  transcriptToMarkdown,
  type TranscriptExt,
  type TranscriptKind,
} from '../../lib/transcriptExport'
import type { Message } from '../../stores/useAppStore'
import { buttonStyle } from '../common/buttonStyles'
import { DownloadIcon } from '../common/icons'
import { ACTION_AREA } from '../common/hitArea'

/**
 * Issue #390 (task 2) — the header export entry, ONE shared component
 * mounted by BOTH conversation headers (AC1 covers the room, the DM and the
 * manual DM, so ChatHeader and DmHeader each render it): a ghost icon
 * trigger in the host's action cluster opening a small anchored popover
 * (the hooks/useAnchoredPopover contract — portal to body, fixed under the
 * trigger, Esc/outside/scroll/resize dismissals, Esc hands the focus back)
 * with exactly TWO explicit actions, Markdown and JSON, plus the honest
 * read-only subline.
 *
 * READ-ONLY OVER MEMORY (AC4) — the component's whole contract: it exports
 * EXACTLY the `messages` array it was handed (the store's in-memory feed,
 * verbatim, so TTL-expired and FIFO-trimmed rows are absent like on screen)
 * and nothing else. It performs NO store writes, touches NO clipboard, NO
 * network and NO storage — the only side effect is the file download the
 * user explicitly fires ("nothing is saved until you choose to save", the
 * popover's subline). Everything heavy stays in `lib/transcriptExport.ts`
 * (task 1): this component only reads the conversation facts and hands them
 * over — build the content (timestamped `new Date()` at click time),
 * compute `transcriptFilename`, `downloadTranscript`.
 *
 * Styling follows the host cluster's idiom: the ghost base is shared, and
 * the host passes its hit-area constant as `className` (ChatHeader's
 * phone-scoped `MOBILE_HIT_AREA`, DmHeader's always-on `HIT_AREA`) so each
 * cluster keeps its floors without this component knowing about viewports.
 *
 * The portaled surface RIGHT-ALIGNS under the trigger
 * (`-translate-x-full` on the fixed wrapper): both hosts pin this entry to
 * the right edge of the header (the `ml-auto` cluster), so the hook's
 * left-edge anchor would push a left-growing popover past the phone
 * viewport — the floating-menu convention (MessageItem's own-side
 * `right-0` rows, UpdateToast's translate idiom) applied to the fixed
 * anchor. jsdom rects are all-zero, which is harmless: the suites assert
 * behavior, not coordinates.
 */
export function TranscriptExportButton(props: {
  /** Which conversation kind rides the export (the filename + both formats). */
  kind: TranscriptKind
  /** The conversation's display label verbatim (`#room` / the peer nick). */
  label: string
  /** The RF-02 room name for the filename; null on DM surfaces. */
  roomName: string | null
  /** The active feed verbatim, straight from the store (read-only, AC4). */
  messages: Message[]
  /** The host cluster's hit-area classes for the trigger (see docblock). */
  className?: string
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { popoverRef, pos, openAt } = useAnchoredPopover({
    open,
    onClose: () => setOpen(false),
    insideRefs: [triggerRef],
    returnFocusRef: triggerRef,
    // Keyboard entry lands on the first action (audit A7; a focus-induced
    // scroll is prevented inside the hook).
    focusOnOpen: true,
  })

  // The trigger click anchors and toggles (the Sidebar join-popover toggle:
  // the trigger counts as "inside" for the outside-close, so its own click
  // stays the one open/close handler).
  const toggle = () => {
    if (triggerRef.current !== null) openAt(triggerRef.current)
    setOpen((value) => !value)
  }

  // The one export path for both formats (issue #390 task 1): content from
  // the handed-in feed with the click-time timestamp, filename from the
  // kind/roomName facts, then the download — and close, handing the focus
  // back to the trigger (the clicked item leaves the DOM with the menu).
  const exportAs = (ext: TranscriptExt) => {
    const exportedAt = new Date()
    const conversation = { kind: props.kind, label: props.label }
    const content =
      ext === 'md'
        ? transcriptToMarkdown(conversation, props.messages, exportedAt)
        : transcriptToJson(conversation, props.messages, exportedAt)
    downloadTranscript(content, transcriptFilename(props.kind, props.roomName, ext))
    setOpen(false)
    triggerRef.current?.focus()
  }

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        onClick={toggle}
        aria-label={t('export.buttonAria')}
        title={t('export.buttonAria')}
        aria-expanded={open}
        aria-haspopup="menu"
        className={
          buttonStyle('ghost', 'px-1.5 py-1') +
          (props.className === undefined ? '' : ` ${props.className}`)
        }
      >
        <DownloadIcon />
      </button>
      {open &&
        renderInPortal(
          // The fixed wrapper from the hook (positioned, z-indexed, and the
          // outside-close's "inside" element) with the right-alignment shift
          // from the docblock.
          <div
            ref={popoverRef}
            style={{ position: 'fixed', top: pos.top, left: pos.left }}
            className="z-10 w-52 -translate-x-full"
          >
            {/* The floating surface: the account-actions/PeerList menu mold
                (strong border, md elevation, plain stacked items). The honest
                subline leads — context before actions — and the two export
                formats follow, each with the A5 40 px floor. */}
            <div
              role="menu"
              aria-label={t('export.buttonAria')}
              className="flex flex-col gap-1 rounded-lg border border-border-strong bg-surface p-1 text-sm shadow-elevated-md"
            >
              <p className="px-2 pb-1 pt-2 text-xs leading-snug text-muted">
                {t('export.memoryNote')}
              </p>
              <button
                type="button"
                role="menuitem"
                onClick={() => exportAs('md')}
                className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
              >
                {t('export.markdownAction')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => exportAs('json')}
                className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
              >
                {t('export.jsonAction')}
              </button>
            </div>
          </div>,
        )}
    </>
  )
}
