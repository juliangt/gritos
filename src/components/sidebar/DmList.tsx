import { Badge } from '../common/Badge'
import { DmChannelMark } from '../common/DmChannelMark'
import { ACTION_AREA } from '../common/hitArea'
import { LatencyMark } from '../common/LatencyMark'
import { useT } from '../../i18n/index'
import { useSettingsStore } from '../../stores/useSettingsStore'
import type { DmChannel } from '../../stores/useAppStore'

/*
 * Audit A4 — visible selected state for sidebar rows: a 3px accent bar on
 * the leading edge, inset inside the rounded row (absolute, so layout is
 * unchanged) on top of the existing bold label. The accent clears 3:1
 * (WCAG 1.4.11) against the sidebar surface in both themes, unlike the old
 * `bg-surface` fill, which was the exact color of the sidebar. Hover uses
 * the page-background token for the same reason. Same treatment as
 * RoomList/PeerList.
 */
const SELECTED_ROW_CLASSES =
  'before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full before:bg-accent before:content-[""]'

/*
 * Audit E6 (P2, umbrella #166) — the DM twin of RoomList's unread emphasis:
 * a channel with pending messages renders bold, full-contrast text
 * (`font-semibold` + the `text-text` token, never muted) on top of the
 * count pill, so read vs unread rows differ by more than the badge alone.
 * The A4 selected treatment (bold + 3px accent bar) keeps layering over it:
 * opening the channel drains `unread` and the emphasis falls back to the
 * selected treatment in the same store write. A distinct marker for DMs
 * that arrived while mentioned is planned, NOT shipped — like rooms, the
 * store carries no per-channel mention flag (the DM notification path,
 * RF-09/§10.5, is the only mention-adjacent signal today).
 */
const UNREAD_ROW_CLASSES = 'font-semibold text-text'

/**
 * "Direct messages" section (RF-04, §10.1): one row per open DM channel
 * with the unread badge; clicking focuses the conversation, which clears
 * its badge. Channels whose peer left every shared room stay listed (their
 * history lives in memory) with a disconnected marker. With no channels the
 * section stays visible with a discrete empty state (M6) so the entry point
 * to DMs is discoverable. Issue #97 (§12.2): the header carries the
 * "+ Invite" entry to the manual-connection wizard, and trackerless
 * manual channels (room-backed rooms untouched) list with the manual
 * marker. Issue #105 (§12.5): signal-swarm channels list with the sibling
 * global marker, and the header carries the "+ Contact" entry to the
 * contact flow — visible ONLY while the global-DM opt-in (`Settings.globalDm`)
 * is on, with the enabling toggle reachable from the entry's hint in
 * Settings → Privacy. Audit I3 (§10.10): both markers were the frozen
 * English literals «(no room)»/«(global)» and are now the shared
 * DmChannelMark glyphs (chain link / globe) with translated tooltips.
 */
export function DmList(props: {
  channels: DmChannel[]
  activePeerId: string | null
  onOpenDm: (peerId: string) => void
  onOpenInvite?: () => void
  onOpenContact?: () => void
}) {
  // Issue #119 — locale subscription: the rendered strings resolve through
  // `t` (live snapshot), so a language switch re-renders the list.
  const t = useT()
  // The contact entry follows the opt-in directly from the settings store:
  // toggling the switch hides/reveals it with no further wiring.
  const globalDm = useSettingsStore((state) => state.settings.globalDm)
  return (
    <section aria-label={t('sidebar.dmSectionLabel')} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
          {t('sidebar.dmSectionLabel')}
        </h2>
        {/* Audit A5 — the '+ Contact'/'+ Invite' entries measured ~20 px
            tall; ACTION_AREA raises both to the ≥40 px hit-area floor. */}
        <span className="flex shrink-0 items-center gap-1">
          {globalDm && props.onOpenContact !== undefined && (
            <button
              type="button"
              onClick={props.onOpenContact}
              aria-label={t('contact.entry')}
              title={t('contact.entryTitle')}
              className={`rounded-md px-1.5 py-0.5 text-xs font-medium text-muted hover:bg-bg hover:text-text motion-safe:transition-colors ${ACTION_AREA}`}
            >
              {t('contact.entry')}
            </button>
          )}
          {props.onOpenInvite !== undefined && (
            <button
              type="button"
              onClick={props.onOpenInvite}
              aria-label={t('wizard.inviteEntry')}
              title={t('wizard.inviteEntryTitle')}
              className={`rounded-md px-1.5 py-0.5 text-xs font-medium text-muted hover:bg-bg hover:text-text motion-safe:transition-colors ${ACTION_AREA}`}
            >
              {t('wizard.inviteEntry')}
            </button>
          )}
        </span>
      </div>
      {props.channels.length === 0 ? (
        // Audit C7 — the empty-state helper rides the sidebar's 14px body
        // tier (not the 12px label tier): the short copy wraps to two
        // readable lines in the 256px column.
        <p className="text-sm text-muted">{t('feed.emptyDmList')}</p>
      ) : (
        <ul className="flex flex-col">
          {props.channels.map((channel) => (
            <li key={channel.peerId}>
              <button
                type="button"
                onClick={() => props.onOpenDm(channel.peerId)}
                aria-current={channel.peerId === props.activePeerId ? 'true' : undefined}
                title={
                  channel.available
                    ? undefined
                    : t('dm.peerDisconnectedHistory')
                }
                className={`relative flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-bg motion-safe:transition-colors ${
                  channel.peerId === props.activePeerId
                    ? `bg-bg/70 font-semibold ${SELECTED_ROW_CLASSES}`
                    : channel.unread > 0
                      ? UNREAD_ROW_CLASSES
                      : ''
                }`}
              >
                <span className="truncate">{channel.peerNick}</span>
                {channel.manual === true && (
                  // Audit I3 — the frozen «(no room)» literal became the
                  // chain-link glyph + translated tooltip (§10.10).
                  <DmChannelMark kind="manual" />
                )}
                {channel.global === true && (
                  // Audit I3 — the frozen «(global)» literal became the
                  // globe glyph + translated tooltip (§10.10).
                  <DmChannelMark kind="global" />
                )}
                {!channel.available && (
                  // Audit A8 — the disconnected marker joins the mark
                  // vocabulary: the old ⚪ was a hollow circle only the color
                  // of absence; the hollow LatencyMark pairs that shape with
                  // the textual state (same aria-label/title as before).
                  <LatencyMark
                    latencyMs={null}
                    label={t('sidebar.peerDisconnectedAria')}
                    title={t('dm.peerDisconnected')}
                  />
                )}
                <Badge count={channel.unread} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
