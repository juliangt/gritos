import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Modal } from '../common/Modal'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { useRoomManager } from '../../hooks/useRoomManager'
import { isValidNickname, normalizeNickname } from '../../lib/nickname'
import { useT, type TranslationKey } from '../../i18n/index'
import { useAppStore } from '../../stores/useAppStore'
import { AppearanceTab } from './AppearanceTab'
import { NetworkTab } from './NetworkTab'
import { PrivacyTab } from './PrivacyTab'

/**
 * Settings modal (RF-07, RNF-05): three tabs — Network / Privacy /
 * Appearance — inside a focus-trapped modal that closes with Esc, the ✕
 * button or a backdrop click, and restores focus to the opener. Every
 * change persists to its store instantly (spec: "All changes are
 * saved to localStorage instantly"). The nickname field at the top of
 * the modal applies on blur/Enter with the RF-01 validation, persists the
 * §8.2 identity record and re-announces presence (RF-01). Every rendered
 * string resolves through `t` (issue #119 — locale-live).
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

type SettingsTab = 'network' | 'privacy' | 'appearance'

export type { SettingsTab }

/** Stable DOM ids wiring the tabs pattern together (audit A6): all three
 * tabs control the ONE panel, whose content swaps with the selection. */
const TAB_PANEL_ID = 'settings-tabpanel'

const tabId = (id: SettingsTab): string => `settings-tab-${id}`

/** Labels are dictionary KEYS: they resolve through `t` at render time, so
 * a tab row is never frozen at module-load locale (issue #119). */
const TABS: { id: SettingsTab; labelKey: TranslationKey }[] = [
  { id: 'network', labelKey: 'settings.tabNetwork' },
  { id: 'privacy', labelKey: 'settings.tabPrivacy' },
  { id: 'appearance', labelKey: 'settings.tabAppearance' },
]

export function SettingsModal(props: {
  open: boolean
  onClose: () => void
  /** Tab shown on open (defaults to Network — the network-error banner shortcut). */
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
      className="flex w-full max-w-md flex-col rounded-lg border border-border-strong bg-surface p-4 outline-none"
    >
      <SettingsModalContent initialTab={props.initialTab ?? 'network'} onClose={props.onClose} />
    </Modal>
  )
}

function SettingsModalContent(props: { initialTab: SettingsTab; onClose: () => void }) {
  const t = useT()
  const identity = useAppStore((state) => state.identity)
  // The settings modal only MUTATES an existing session (nickname,
  // regeneration, reconnect): it must never bootstrap an identity as a
  // side effect of being opened.
  const { changeNickname } = useRoomManager({ ensureIdentity: false })
  const [activeTab, setActiveTab] = useState<SettingsTab>(props.initialTab)
  const [nicknameDraft, setNicknameDraft] = useState(identity?.nickname ?? '')
  const [nicknameError, setNicknameError] = useState<string | null>(null)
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

  const applyNickname = (): void => {
    const normalized = normalizeNickname(nicknameDraft)
    if (normalized === '') {
      setNicknameDraft(identity?.nickname ?? '')
      setNicknameError(null)
      return
    }
    if (!isValidNickname(normalized)) {
      setNicknameError(t('errors.nicknameInvalid'))
      return
    }
    setNicknameError(null)
    if (normalized !== identity?.nickname) {
      changeNickname(normalized)
    }
    setNicknameDraft(normalized)
  }

  const submitNickname = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    applyNickname()
  }

  return (
    <>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{t('common.settings')}</h2>
        {/* Audit A5 — the ✕ was a ~28 px target; HIT_AREA grows it to
            40×40 px around the same glyph. Audit C4 — the ghost variant
            (transparent; hover/press fills from the shared set). */}
        <button
          type="button"
          aria-label={t('settings.closeAria')}
          onClick={props.onClose}
          className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
        >
          <CloseIcon size={16} />
        </button>
      </div>

      <form
        aria-label={t('settings.changeNicknameLabel')}
        onSubmit={submitNickname}
        className="mt-3 flex flex-col gap-1"
      >
        <label className="text-xs font-medium text-muted" htmlFor="settings-nickname">
          {t('common.yourNickname')}
        </label>
        <div className="flex items-center gap-1">
          <input
            id="settings-nickname"
            value={nicknameDraft}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={nicknameError !== null}
            onChange={(event) => {
              setNicknameDraft(event.target.value)
              setNicknameError(null)
            }}
            onBlur={applyNickname}
            className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1.5 text-sm focus:border-accent"
          />
          {/* Audit C4 — the audit's hoverless "Save nickname" primary action
              is the secondary variant: hover/press/disabled states come with
              it, the compact label footprint is unchanged. */}
          <button
            type="submit"
            className={buttonStyle('secondary', 'shrink-0 px-2 py-1.5 text-xs') + ` ${ACTION_AREA}`}
          >
            {t('settings.saveNickname')}
          </button>
        </div>
        {nicknameError !== null && (
          <p role="alert" className="text-xs text-danger">
            {nicknameError}
          </p>
        )}
      </form>

      <div
        role="tablist"
        aria-label={t('settings.sectionsAria')}
        onKeyDown={onTablistKeyDown}
        className="mt-3 flex gap-1 border-b border-border"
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
              // underline and label styling are untouched.
              className={
                selected
                  ? `rounded-t-md border-b-2 border-accent px-3 py-1.5 text-sm font-semibold ${ACTION_AREA}`
                  : `rounded-t-md border-b-2 border-transparent px-3 py-1.5 text-sm text-muted hover:text-text ${ACTION_AREA}`
              }
            >
              {t(tab.labelKey)}
            </button>
          )
        })}
      </div>

      {/* Audit A6 — one panel labelled by the ACTIVE tab (aria-labelledby
          replaces the static aria-label), focusable per the APG so Tab
          lands inside the panel from the strip. */}
      <div
        role="tabpanel"
        id={TAB_PANEL_ID}
        aria-labelledby={tabId(activeTab)}
        tabIndex={0}
        className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1"
      >
        {activeTab === 'network' && <NetworkTab />}
        {activeTab === 'privacy' && <PrivacyTab />}
        {activeTab === 'appearance' && <AppearanceTab />}
      </div>
    </>
  )
}
