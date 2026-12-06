import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Modal } from '../common/Modal'
import { Badge } from '../common/Badge'
import { useT } from '../../i18n/index'
import { switcherEntries } from '../../lib/rooms'
import {
  useAppStore,
  type ActiveView,
  type DmChannel,
  type Room,
} from '../../stores/useAppStore'

/**
 * Audit E3 (P1) — the Ctrl/Cmd+K quick switcher: a type-to-filter modal over
 * the SAME listing seam as the header RoomSwitcher (`switcherEntries`,
 * lib/rooms — active rooms first, DM channels after). Case-insensitive
 * substring over the display labels (a room's label embeds its `#name`, so
 * both "dev" and "#dev" find #dev); ArrowDown/ArrowUp move the highlight
 * cyclically, Enter activates the highlighted row and Esc/backdrop close
 * through the shared Modal base. Activation fires the SAME store action the
 * sidebar rows and the header switcher use (`setActiveView`, which clears
 * the target's unread badge, RF-02/RF-04) and closes the dialog — switching
 * never touches the room connections.
 *
 * The input is the panel's first focusable element, so the Modal focus trap
 * drops the focus on it at open (verified by tests/quickSwitcher.test.tsx)
 * and returns it to the opener on close — no autoFocus needed (an explicit
 * autofocus would also poison the trap's "opener" capture, which must keep
 * remembering the element to restore).
 *
 * Pattern is the slash-candidate popup of the composer (issue #99, ARIA
 * combobox): the input is `role="combobox"`, announces the highlighted row
 * through `aria-activedescendant` and never loses the focus to the options
 * (`onMouseDown` preventDefault) — so typing keeps working while the arrows
 * walk the list. Content mounts only while open (SettingsModal precedent):
 * the query and the highlight start fresh on every open, no reset effects.
 */

/** DOM id of the option listbox (the input's aria-controls target). */
const LISTBOX_ID = 'quick-switcher-listbox'

/** DOM id prefix of one option (the aria-activedescendant target). */
const OPTION_ID_PREFIX = 'quick-switcher-option'

/** One flat switcher row: rooms first, DMs after (the switcherEntries order). */
interface SwitcherOption {
  /** Stable React key: the conversation's own id, namespaced by kind. */
  key: string
  /** The view the sidebar rows would activate for this conversation. */
  view: ActiveView
  /** Display label — `#name` for rooms, the announced nick for DMs. */
  label: string
  unread: number
  /** Decoration only: this conversation is the view behind the modal. */
  current: boolean
}

/** Flattens the switcherEntries listing into filterable rows. */
function collectOptions(
  roomRows: Room[],
  dmRows: DmChannel[],
  view: ActiveView | null,
): SwitcherOption[] {
  return [
    ...roomRows.map((room) => ({
      key: `room:${room.id}`,
      view: { kind: 'room', id: room.id } as ActiveView,
      label: `#${room.name}`,
      unread: room.unread,
      current: view?.kind === 'room' && view.id === room.id,
    })),
    ...dmRows.map((channel) => ({
      key: `dm:${channel.peerId}`,
      view: { kind: 'dm', peerId: channel.peerId } as ActiveView,
      label: channel.peerNick,
      unread: channel.unread,
      current: view?.kind === 'dm' && view.peerId === channel.peerId,
    })),
  ]
}

export function QuickSwitcher(props: { open: boolean; onClose: () => void }) {
  const t = useT()
  if (!props.open) return null
  return (
    <Modal open onClose={props.onClose} label={t('chat.quickSwitcherLabel')}>
      <QuickSwitcherContent onClose={props.onClose} />
    </Modal>
  )
}

function QuickSwitcherContent(props: { onClose: () => void }) {
  const t = useT()
  const rooms = useAppStore((state) => state.rooms)
  const dms = useAppStore((state) => state.dms)
  const manualDms = useAppStore((state) => state.manualDms)
  const activeView = useAppStore((state) => state.activeView)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const { rooms: roomRows, dms: dmRows } = switcherEntries({ rooms, dms, manualDms })
  // Substring filter over the display labels; trimmed so a trailing space
  // can't hide a match. Empty query (or only spaces) lists everything.
  const needle = query.trim().toLowerCase()
  const options = useMemo(
    () =>
      collectOptions(roomRows, dmRows, activeView).filter(
        (option) => needle === '' || option.label.toLowerCase().includes(needle),
      ),
    [roomRows, dmRows, activeView, needle],
  )

  // The same store action the sidebar rows fire (Sidebar.openRoom/openDm):
  // setActiveView switches AND clears the target's unread badge (RF-02/04).
  const activate = (option: SwitcherOption): void => {
    useAppStore.getState().setActiveView(option.view)
    props.onClose()
  }

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((index) => (index + delta + options.length) % options.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const option = options[activeIndex]
      if (option === undefined) return
      activate(option)
    }
  }

  const hasOptions = options.length > 0

  return (
    <>
      <input
        type="text"
        role="combobox"
        aria-expanded={hasOptions}
        aria-controls={hasOptions ? LISTBOX_ID : undefined}
        aria-activedescendant={hasOptions ? `${OPTION_ID_PREFIX}-${activeIndex}` : undefined}
        aria-autocomplete="list"
        aria-label={t('chat.quickSwitcherInputAria')}
        placeholder={t('chat.quickSwitcherPlaceholder')}
        value={query}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setQuery(event.target.value)
          // The highlight restarts on every keystroke (slash-popup precedent).
          setActiveIndex(0)
        }}
        onKeyDown={onInputKeyDown}
        className="w-full rounded-md border border-border-strong bg-surface px-2 py-1.5 text-sm focus:border-accent"
      />

      {hasOptions ? (
        <ul
          id={LISTBOX_ID}
          role="listbox"
          aria-label={t('chat.switcherMenuLabel')}
          className="mt-2 flex max-h-72 flex-col overflow-y-auto"
        >
          {options.map((option, index) => (
            <li
              key={option.key}
              id={`${OPTION_ID_PREFIX}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              // Hover only syncs the highlight; picking happens on click,
              // and the mousedown preventDefault keeps the focus in the
              // input (the slash-popup contract).
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => activate(option)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm ${
                index === activeIndex ? 'bg-bg' : ''
              } ${index === activeIndex || option.current ? 'font-semibold' : ''}`}
            >
              <span className="truncate">{option.label}</span>
              {/* The sidebar row's own Badge (renders nothing at 0 unread). */}
              <Badge count={option.unread} />
            </li>
          ))}
        </ul>
      ) : (
        // Two honest empties: nothing open at all reuses the header
        // switcher's wording; a query that matches nothing says so.
        <p className="mt-3 text-sm text-muted">
          {needle === ''
            ? t('chat.switcherEmpty')
            : t('chat.quickSwitcherNoMatch', { query: query.trim() })}
        </p>
      )}
    </>
  )
}
