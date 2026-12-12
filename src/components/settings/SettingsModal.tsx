import { useRef, useState, type KeyboardEvent } from 'react'
import { Modal } from '../common/Modal'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { useT, type TranslationKey } from '../../i18n/index'
import { AboutTab } from '../about/AboutTab'
import { AppearanceTab } from './AppearanceTab'
import { GeneralTab } from './GeneralTab'
import { NetworkTab } from './NetworkTab'
import { PrivacyTab } from './PrivacyTab'

/**
 * Settings modal (RF-07, RNF-05): five tabs — General / Network / Privacy /
 * Appearance / About (issue #289 added About; issue #342 task 1 added
 * General, the new default) — inside a focus-trapped modal that closes
 * with Esc, the ✕ button or a backdrop click, and restores focus to the
 * opener. Every
 * change persists to its store instantly (spec: "All changes are
 * saved to localStorage instantly"). The nickname editor is NOT modal
 * chrome (audit F2): it lives in the Appearance tab's «Profile» section,
 * with the same RF-01 validation, §8.2 identity persistence and presence
 * re-announce as the above-tabs strip it replaces. Every rendered string
 * resolves through `t` (issue #119 — locale-live).
 *
 * Audit A6 — the tab strip is a complete APG tabs pattern: `role="tab"`
 * buttons with stable ids wired to the single `role="tabpanel"` through
 * `aria-controls`/`aria-labelledby`, roving `tabIndex` (selected tab 0,
 * the rest −1) and arrow/Home/End keyboard support on the tablist with
 * automatic activation (selection and focus move together). Initial
 * focus stays on the ✕ (the base trap's first-focusable rule): moving
 * modal-level initial focus to the active tab would change the shared
 * `useFocusTrap` semantics pinned by the E3/drawer tests, and the tab
 * strip sits only a few Tab stops into the dialog, so the APG entry
 * preference is traded for trap stability here.
 */

type SettingsTab = 'general' | 'network' | 'privacy' | 'appearance' | 'about'

export type { SettingsTab }

/** Stable DOM ids wiring the tabs pattern together (audit A6): all five
 * tabs control the ONE panel, whose content swaps with the selection. */
const TAB_PANEL_ID = 'settings-tabpanel'

const tabId = (id: SettingsTab): string => `settings-tab-${id}`

/** Labels are dictionary KEYS: they resolve through `t` at render time, so
 * a tab row is never frozen at module-load locale (issue #119). */
const TABS: { id: SettingsTab; labelKey: TranslationKey }[] = [
  { id: 'general', labelKey: 'settings.tabGeneral' },
  { id: 'network', labelKey: 'settings.tabNetwork' },
  { id: 'privacy', labelKey: 'settings.tabPrivacy' },
  { id: 'appearance', labelKey: 'settings.tabAppearance' },
  { id: 'about', labelKey: 'settings.tabAbout' },
]

export function SettingsModal(props: {
  open: boolean
  onClose: () => void
  /** Tab shown on open (defaults to General — issue #342 task 1). The
   * network-error / ICE-blocked banner shortcuts still deep-link to
   * Network by passing initialTab="network" explicitly. */
  initialTab?: SettingsTab
}) {
  const t = useT()
  // The content mounts only while open, so its drafts and tab start fresh
  // on every open without any reset effects.
  if (!props.open) return null
  return (
    <Modal
      open
      onClose={props.onClose}
      label={t('common.settings')}
      // Audit B9 — the height cap comes from the base Modal panel
      // (max-h-[90dvh] overflow-y-auto); this panel stays a `flex flex-col`
      // so the `min-h-0 flex-1 overflow-y-auto` tabpanel below is the only
      // scroll region (the panel itself never overflows). Audit C2 — the
      // boundary uses the strong border token; the elevation shadow comes
      // from the same base prefix.
      //
      // Issue #341 (task 3) — Modal survey conclusion: the base panel's own
      // `overflow-y-auto` STAYS. Every default-panel consumer depends on it
      // for tall content with no inner scroller of its own (/help on small
      // screens — the case Modal's B9 docblock cites, QuickSwitcher, the DM
      // wizard and contact flows, the setup-link disclosure), and so do the
      // custom-className ones (FileSendDialog, the file image viewer). Only
      // this dialog keeps the tabpanel as the sole inner scroller, so the
      // gutter is reserved on the tabpanel (below), not by touching Modal.
      className="flex w-full max-w-md flex-col rounded-lg border border-border-strong bg-surface p-4 outline-none"
    >
      <SettingsModalContent initialTab={props.initialTab ?? 'general'} onClose={props.onClose} />
    </Modal>
  )
}

function SettingsModalContent(props: { initialTab: SettingsTab; onClose: () => void }) {
  const t = useT()
  const [activeTab, setActiveTab] = useState<SettingsTab>(props.initialTab)
  // Audit A6 — roving focus: the tab buttons register here so the tablist
  // keyboard handler can move focus together with the selection.
  const tabRefs = useRef(new Map<SettingsTab, HTMLButtonElement>())

  // Audit A6 — APG tabs keyboard interaction: Left/Right walk the tabs with
  // wrapping (the strip is horizontal; the app renders LTR only), Home/End
  // jump to the ends, and activation is automatic — the selection follows
  // focus in the same keystroke. preventDefault keeps the arrows from
  // scrolling the modal's inner overflow panel.
  const onTablistKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = TABS.findIndex((tab) => tab.id === activeTab)
    let next: SettingsTab
    switch (event.key) {
      case 'ArrowRight':
        next = TABS[(currentIndex + 1) % TABS.length].id
        break
      case 'ArrowLeft':
        next = TABS[(currentIndex - 1 + TABS.length) % TABS.length].id
        break
      case 'Home':
        next = TABS[0].id
        break
      case 'End':
        next = TABS[TABS.length - 1].id
        break
      default:
        return
    }
    event.preventDefault()
    tabRefs.current.get(next)?.focus()
    setActiveTab(next)
  }

  return (
    <>
      {/* Issue #410 — `shrink-0` on every fixed-height row: when a tab's
          content is taller than the capped panel, the flex column must take
          the overflow out of the tabpanel ALONE (`min-h-0 flex-1` below).
          Without these, the shrink distribution also squeezed the header
          (~17 px) and this tablist (40 → ~13 px) — the strip rendered cut
          in half at every viewport, and the squeezed rows' computed
          `overflow: auto` made wheel gestures over them micro-scroll the
          clipped chrome instead of the content. */}
      <div className="flex shrink-0 items-center justify-between">
        <h2 className="text-base font-semibold">{t('common.settings')}</h2>
        {/* Audit A5 — the ✕ was a ~28 px target; HIT_AREA grows it to
            40×40 px around the same glyph. Audit C4 — the ghost variant
            (transparent; hover/press fills from the shared set). */}
        <button
          type="button"
          aria-label={t('settings.closeAria')}
          onClick={props.onClose}
          className={
            buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`
          }
        >
          <CloseIcon size={16} />
        </button>
      </div>

      {/* Issue #342 (task 1) — the fifth tab outgrows narrow viewports: five
          text-sm labels with the A5 padding total ~400 px while the max-w-md
          panel only offers ~296 px at a 360 px screen, so the strip scrolls
          horizontally (overflow-x-auto) and each tab is shrink-0 to keep its
          full label and ≥40 px hit area instead of being squeezed. The A6
          keyboard pattern is untouched — arrows/Home/End still walk the TABS
          array, preventDefault keeps the keystrokes from scrolling this
          scroller, and focus() brings an off-screen tab into view. */}
      <div
        role="tablist"
        aria-label={t('settings.sectionsAria')}
        onKeyDown={onTablistKeyDown}
        className="mt-3 flex shrink-0 gap-1 overflow-x-auto border-b border-border"
      >
        {TABS.map((tab) => {
          const selected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              ref={(node) => {
                if (node === null) tabRefs.current.delete(tab.id)
                else tabRefs.current.set(tab.id, node)
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              aria-controls={TAB_PANEL_ID}
              aria-selected={selected}
              // Audit A6 — roving tabindex: only the selected tab is in the
              // Tab order; the arrows carry focus across the strip instead.
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              // Audit A5 — the ~32 px tab rows grow a ≥40 px hit area; the
              // underline and label styling are untouched. Issue #342 (task
              // 1) — shrink-0 keeps the label at its natural width inside the
              // now-scrollable strip (see the tablist comment above).
              className={
                selected
                  ? `shrink-0 rounded-t-md border-b-2 border-accent px-3 py-1.5 text-sm font-semibold ${ACTION_AREA}`
                  : `shrink-0 rounded-t-md border-b-2 border-transparent px-3 py-1.5 text-sm text-muted hover:text-text ${ACTION_AREA}`
              }
            >
              {t(tab.labelKey)}
            </button>
          )
        })}
      </div>

      {/* Audit A6 — one panel labelled by the ACTIVE tab (aria-labelledby
          replaces the static aria-label), focusable per the APG so Tab
          lands inside the panel from the strip.

          Issue #341 (task 3) — reserve a scroll gutter under macOS Safari's
          overlay scrollbars: they take no layout space and are composited
          OVER this edge, so their ~10-15 px hit region sat on the right end
          of the full-width option rows (SegmentedControl labels, Toggle
          glyphs) and swallowed the clicks. `pr-3` (12 px) clears that strip
          as the fallback for Safari versions without `scrollbar-gutter`;
          `[scrollbar-gutter:stable]` is the durable fix — the gutter is
          reserved even while the scrollbar is hidden, so the layout never
          shifts and no scrollbar ever covers the rows. The scroll contract
          is otherwise unchanged: `min-h-0 flex-1 overflow-y-auto` keeps this
          panel the only inner scroller of the flex column (single-scrollbar
          AC7). */}
      <div
        role="tabpanel"
        id={TAB_PANEL_ID}
        aria-labelledby={tabId(activeTab)}
        tabIndex={0}
        className="mt-3 min-h-0 flex-1 overflow-y-auto pr-3 [scrollbar-gutter:stable]"
      >
        {activeTab === 'general' && <GeneralTab />}
        {activeTab === 'network' && <NetworkTab />}
        {activeTab === 'privacy' && <PrivacyTab />}
        {activeTab === 'appearance' && <AppearanceTab />}
        {activeTab === 'about' && <AboutTab />}
      </div>
    </>
  )
}
