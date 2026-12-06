import { useEffect, useState } from 'react'
import { acceptKnock, getPendingKnocks, onKnock, rejectKnock } from '../../lib/p2p/signalChannel'
import { useAppStore } from '../../stores/useAppStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useT } from '../../i18n/index'
import {
  knockCardLabel,
  knockConsentText,
  knockPillCountText,
  knockPillMoreText,
} from '../settings/messages'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { ArrowDownIcon } from '../common/icons'

/**
 * Audit G7 (issue #272) — how many cards the expanded list shows at once.
 * The queue itself stays unbounded (the manager's mute gate and 5/min/peer
 * knock cap are the spam mitigation); this cap is presentation only: the
 * first five cards render, the rest collapse into a '+N more' line that
 * shrinks as the visible cards are resolved.
 */
const MAX_VISIBLE_CARDS = 5

/**
 * Issue #105 phase 3 (spec §12.5) — the inbound-knock consent cards: one
 * non-blocking card per sender, rendered at the top of the chat area so the
 * request is answerable wherever the user is (the issue's "@nick wants to
 * open a DM with you — [Accept] [Decline] [Mute]"). Inline cards
 * rather than a Modal on purpose: knocks are session-only, may queue (one
 * card per DISTINCT sender fingerprint, stacked; the manager already
 * collapses re-knocks from the same sender to the latest), and must never
 * trap the user inside a dialog a spammer can open — the manager's rate cap
 * (5/min/peer) and the mute gate are the spam mitigation, the card stays a
 * status region (role="status", politely announced), not a focus trap.
 *
 * Audit G7 (issue #272) — the queue no longer renders bare: the collapsed
 * default is ONE pill ("N contact requests") so a burst of knocks cannot
 * push the feed down. Expanding it (a click, `aria-expanded` on the pill)
 * reveals the per-sender cards, capped at `MAX_VISIBLE_CARDS` with a
 * '+N more' line for the rest. Per-card semantics are untouched — each
 * visible card keeps its [Accept] [Decline] [Mute] wiring; only the
 * presentation collapses. The pill's wrapper stays a role="status" live
 * region, so arrivals and resolutions still surface as the count changing
 * (the polite announcement the bare cards used to carry), while the
 * expanded list lives OUTSIDE that region so toggling it does not re-read
 * every card.
 *
 * Actions: [Accept] answers knock-ack(true) and opens the DM view (the
 * manager opens the «(global)» channel on both sides' convention); [Decline]
 * answers knock-ack(false) and forgets the sender (per-session state, no
 * contact store); [Mute] rejects AND persists a fingerprint into the
 * issue #95 mute list, whose gate drops every future knock from that sender
 * before any parse — the card simply never appears again. Issue #149 — the
 * mute keys ONLY on the sender's keys-derived fingerprint (`identityFp`,
 * resolved by the manager off the announced `keys`). Issue #150 reconciled
 * the seam by construction: the manager keys the WHOLE card by that
 * keys-derived fingerprint and drops knocks whose keys have not landed, so
 * `identityFp` is always non-null and equal to the card's `fp` — the field
 * stays on the seam as the explicit mute key. A knock declaring a third
 * party's fingerprint surfaces under the SENDER's own (derived) identity and
 * can never silence that third party: no declared value survives reception.
 *
 * Cards render ONLY while `Settings.globalDm` is on: flipping it off tears
 * the swarm down (the manager drops every inbound knock) and this clears the
 * pill and the displayed cards in the same breath.
 */

/** One displayed knock (the manager's validated, mute-gated payload). */
interface CardKnock {
  /** Issue #150 — the keys-derived fp; `identityFp` below is the same value. */
  readonly fp: string
  /** Issue #149 — the [Mute] key: the sender's keys-derived fingerprint. */
  readonly identityFp: string
  readonly nick: string
  readonly note?: string
}

export function KnockConsentCards() {
  const t = useT()
  const globalDm = useSettingsStore((state) => state.settings.globalDm)
  // Seeded ONCE at mount from the manager's pending map (covers knocks that
  // landed before the mount). ChatLayout keys this component by the opt-in,
  // so an off→on flip remounts it against the freshly emptied manager state
  // instead of resurfacing stale cards.
  const [knocks, setKnocks] = useState<CardKnock[]>(() =>
    useSettingsStore.getState().settings.globalDm ? getPendingKnocks() : [],
  )
  // Audit G7 — the collapsed pill is the default: a fresh batch of knocks
  // announces itself as a count, never as a stack of cards. The state is
  // intentionally component-local (presentation only, like the queue itself
  // — which lives in the manager) and resets with the component's keyed
  // remount on the opt-in flip.
  const [expanded, setExpanded] = useState(false)

  // Live subscription while the channel is on: the manager's validated,
  // mute-gated listener is the only state writer from here on.
  useEffect(() => {
    if (!globalDm) return
    return onKnock((knock) => {
      // Latest-wins per sender, matching the manager's inboundKnocks map.
      setKnocks((current) => [...current.filter((entry) => entry.fp !== knock.fp), knock])
    })
  }, [globalDm])

  if (!globalDm || knocks.length === 0) return null

  const resolve = (fp: string) => {
    setKnocks((current) => current.filter((entry) => entry.fp !== fp))
  }

  // Audit G7 — the visible window over the queue: the first cards render,
  // the rest collapse into the '+N more' line (shrinking as the visible
  // ones are resolved, so nothing ever becomes unreachable).
  const visibleKnocks = knocks.slice(0, MAX_VISIBLE_CARDS)
  const hiddenCount = knocks.length - visibleKnocks.length

  return (
    <section
      aria-label={t('contact.knockCardsRegionLabel')}
      className="flex flex-col gap-2 border-b border-border bg-surface px-3 py-2"
    >
      {/* role="status" — the polite announcement the bare cards carried:
          arrival/resolution surface as the pill's count changing. Contains
          ONLY the pill button; the expanded list below stays outside so
          expanding never re-reads every card. */}
      <div role="status" className="flex">
        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
          className={
            buttonStyle(
              'secondary',
              'inline-flex items-center gap-1.5 self-start rounded-full px-3 py-1.5 text-xs font-medium',
            ) + ` ${ACTION_AREA}`
          }
        >
          {knockPillCountText(knocks.length)}
          <ArrowDownIcon
            size={14}
            className={expanded ? 'rotate-180 transition-transform' : 'transition-transform'}
          />
        </button>
      </div>
      {expanded && (
        <div className="flex flex-col gap-2">
          {visibleKnocks.map((knock) => (
            <div
              key={knock.fp}
              role="status"
              aria-label={knockCardLabel(knock.nick)}
              className="flex flex-col gap-2 rounded-lg border border-border bg-bg p-3"
            >
              <p className="text-sm font-medium">{knockConsentText(knock.nick)}</p>
              {knock.note !== undefined && (
                <p className="break-words text-xs text-muted">
                  {t('contact.knockNotePrefix')}
                  {knock.note}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    acceptKnock(knock.fp)
                    // Land the accepted contact straight into their DM view.
                    useAppStore.getState().setActiveView({ kind: 'dm', peerId: knock.fp })
                    resolve(knock.fp)
                  }}
                  className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
                >
                  {t('common.accept')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    rejectKnock(knock.fp)
                    resolve(knock.fp)
                  }}
                  className={
                    buttonStyle('secondary', 'px-3 py-1.5 text-sm font-medium') + ` ${ACTION_AREA}`
                  }
                >
                  {t('common.decline')}
                </button>
                <button
                  type="button"
                  // Issue #149 + #150 — reject AND mute the sender's keys-derived
                  // fingerprint: the persistent issue #95 list silences every
                  // future knock (and DM) from THAT fingerprint. The manager
                  // guarantees `identityFp` (=== `fp`) on every card — a knock
                  // whose keys have not landed never becomes a card, and a knock
                  // declaring a third party's fingerprint surfaces under the
                  // sender's own derived identity, so the third party can never
                  // be muted through it.
                  onClick={() => {
                    rejectKnock(knock.fp)
                    useSettingsStore.getState().muteFingerprint(knock.identityFp, knock.nick)
                    resolve(knock.fp)
                  }}
                  className={
                    buttonStyle('secondary', 'px-3 py-1.5 text-sm font-medium') + ` ${ACTION_AREA}`
                  }
                >
                  {t('common.mute')}
                </button>
              </div>
            </div>
          ))}
          {hiddenCount > 0 && (
            <p className="text-xs text-muted">{knockPillMoreText(hiddenCount)}</p>
          )}
        </div>
      )}
    </section>
  )
}
