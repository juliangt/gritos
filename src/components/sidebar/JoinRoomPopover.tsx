import { useEffect, useId, useState, type FormEvent } from 'react'
import { normalizeRoomName, type SealedJoinOptions } from '../../lib/p2p/roomManager'
import { MAX_ACTIVE_ROOMS, MIN_ACTIVE_ROOMS } from '../../lib/validateSettings'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { Spinner } from '../common/Spinner'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { SegmentedControl } from '../common/SegmentedControl'
import { EyeIcon, EyeOffIcon } from '../common/icons'
import { useT } from '../../i18n/index'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useAppStore, type Room } from '../../stores/useAppStore'

/**
 * '[+ Unirse]' popover (RF-02/RF-05): free-name join with live normalization
 * preview and inline validation (no error modal). The join MODE is a 3-way
 * SegmentedControl (issue #294, open decision 1 — the #288/#292 precedent):
 * Public (today's plain named room), Private (the existing §9.3/§9.4
 * password room — the old checkbox, restated as the middle segment with its
 * row and hint unchanged) and Sealed (the passphrase room whose link finds
 * the swarm while only the passphrase opens the messages). Both secret
 * modes reveal the SAME password row (the reused sidebar.roomPassword*
 * keys, the G8 show/hide eye); Private keeps `settings.encryptedRoomHint`,
 * while Sealed renders the honest Task-3 pair — `sidebar.sealedRoomHint`
 * (the link finds the room, the passphrase never travels) and the
 * load-bearing `sidebar.sealedMetadataNote` (sealed ≠ hidden) — directly
 * under the control, visible at pick time exactly like #292's picker shows
 * its privacy note. A non-empty secret is required in both secret modes
 * (the reused `settings.emptyRoomPassword` inline error); a sealed submit
 * calls the manager's options-object join (`{ mode: 'sealed', passphrase }`)
 * so the id and the content key derive under the sealed prefixes. In every
 * other respect the modes join alike: a wrong secret is NOT a join error
 * (the room simply never finds peers — for sealed rooms the wrong-passphrase
 * hint in the room view covers it). Room-cap rejections
 * surface the exact manager message ('Active room limit reached (N)' under
 * the en locale — the errors.* templates): the popover's own submit sets it as the local error, and `managerError`
 * carries one raised outside (issue #87: a suggested-room join rejected by
 * the sidebar reuses this open popover instead of a hidden paragraph).
 * A wrong password is NOT a join error: the room simply never finds peers,
 * and the not-found message appears in the room view once the error
 * heuristic exhausts (lib/rooms roomStatusText). Esc dismisses the popover
 * when an onDismiss handler exists (RNF-05). `initialName` prefills the
 * field (issue #41: the deep-link password recovery form).
 *
 * Audit D17 — the submit gives visible busy feedback while the join runs:
 * password rooms spend a user-noticeable PBKDF2 derivation inside `submit`
 * (a sealed join costs one PBKDF2 pass — the same window), so the button
 * swaps to the shared G4 Spinner + 'Joining…' on top of its
 * disabled dim. The same `busy` flag gates re-entrant submits (an early
 * return before any manager call), so the join can never double-fire;
 * failure restores the resting button under the error line, success hands
 * the roomId to onJoined and the popover closes.
 *
 * Audit E7 (RF-02) — a cap rejection no longer dead-ends in the error
 * string: when the surfaced message IS the manager's `RoomLimitError`
 * rendering (matched exactly against the single-sourced
 * `errors.roomLimitReached` template for every legal cap — settings clamp
 * to MIN..MAX_ACTIVE_ROOMS — so the check is locale-consistent), the
 * popover offers the spec's one-step swap under the notice: the active
 * rooms listed with a 'Leave & join' button each, which leaves that room
 * and joins the pending one SEQUENTIALLY (the manager's leaveRoom is
 * awaited before joinRoomFocused re-checks the cap). The pending room is
 * the typed name/password after the popover's own capped submit, or the
 * `attemptedName` the sidebar hands over when a suggested/recent join was
 * rejected outside (issue #87 path — that join carries no password). A room
 * whose feed still holds messages asks the B7 leave confirmation first
 * (the swap destroys its history just like the ✕ control does); the busy
 * row reuses the D17 pattern (spinner + 'Leaving & joining…', every row
 * disabled) for the async sequence. Success closes the popover through
 * onJoined (joinRoomFocused already focused the new room); failure
 * surfaces through the same alert line. If the list cannot render honestly
 * (zero active rooms cannot happen at the cap — `maxActiveRooms ≥ 1` and
 * every connection upserts a store room — or the pending room is unknown),
 * the plain error string stays as the fallback.
 *
 * Audit G8 — two details. The password field gains a show/hide toggle (the
 * eye / slashed-eye ghost button at the row's end): `type` flips
 * password/text so the browser only renders the secret when asked, and the
 * accessible name states the ACTION ("Show password" / "Hide password",
 * i18n'd, en/es compile-enforced) with the row holding the A5 40 px floor.
 * The sidebar renders THIS component through the shared anchored-popover
 * contract (hooks/useAnchoredPopover — Sidebar owns the anchor, the portal
 * and the dismissals); the two standalone ChatLayout mounts (the deep-link
 * recovery form and the no-active-room empty state) stay inline — they are
 * page content, not sidebar floats. The E7 offer list caps at a max-height
 * and scrolls internally (the shared hook ignores scrolls scoped to the
 * popover itself), so a big cap cannot stretch the popover past the
 * viewport. Issue #294 — the swap target carries the picked MODE too (the
 * typed secret object): a capped sealed submit swaps back into the SEALED
 * swarm, never the public namespace a bare name would reach.
 */

/**
 * Issue #294 — a swap target (and generally "a join to redo") carries the
 * picked MODE: `sealed` rides the passphrase as the manager's options
 * object, otherwise the legacy positional password (undefined = public).
 */
interface SwapTarget {
  name: string
  password?: string
  sealed?: boolean
}

function joinSecretOf(target: SwapTarget): string | SealedJoinOptions | undefined {
  return target.sealed === true
    ? { mode: 'sealed', passphrase: target.password ?? '' }
    : target.password
}

export function JoinRoomPopover(props: {
  /** Called with the joined roomId; joinRoomFocused already focuses it. */
  onJoined?: (roomId: string) => void
  onDismiss?: () => void
  /** Prefilled room name (issue #41 deep-link password recovery). */
  initialName?: string
  /**
   * Manager rejection raised outside the popover (issue #87: the sidebar's
   * joinByName). Shown in the same alert line as the local validation
   * error, which keeps precedence when both exist (an in-popover submit at
   * the cap re-derives the same message).
   */
  managerError?: string | null
  /**
   * Audit E7 — the name of the join rejected OUTSIDE the popover (the
   * sidebar's suggested/recents click), so a cap rejection on that path
   * can offer 'Leave & join' with a known target too (public join, no
   * password exists there).
   */
  attemptedName?: string
}) {
  const t = useT()
  // Issue #294 — the per-instance radio-group name (two popover mounts can
  // coexist: the sidebar's and ChatLayout's inline ones), so the arrows
  // rove inside THIS control only.
  const modeControlName = useId()
  const [name, setName] = useState(props.initialName ?? '')
  // Issue #294 (decision 1) — the join mode: Public | Private (password) |
  // Sealed. 'private' is the old checkbox's on state (the §9.3/§9.4
  // password room), 'sealed' the new third mode.
  const [mode, setMode] = useState<'public' | 'private' | 'sealed'>('public')
  const [password, setPassword] = useState('')
  // Audit G8 — the password field's visibility (the eye toggle): false
  // renders `type="password"`, true `type="text"`. Independent of `password`
  // itself, so a flip never touches what is typed. Shared by the Private and
  // Sealed rows (the same reused row), so a re-entry of either mode keeps
  // the field's last visibility — the popover-level precedent.
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Audit E7 — the pending room to swap in after the popover's own submit
  // hit the cap (name already normalized; the secret carries the MODE —
  // a sealed submit must swap back into the sealed swarm). Null unless the
  // LAST own error was the cap error.
  const [typedTarget, setTypedTarget] = useState<SwapTarget | null>(null)
  // The swap in flight: id + name of the room being left (drives the busy
  // row). The name is captured at click time because the leave drops the
  // room from the store mid-sequence — the busy row must survive it (the
  // D17 contract: the wait stays visible until the whole sequence ends).
  // Null = no swap running.
  const [swapRoom, setSwapRoom] = useState<{ id: string; name: string } | null>(null)
  // B7 consent — id of the room whose 'Leave & join' was tapped while its
  // feed still holds messages; the ConfirmDialog holds the swap until it
  // resolves. Null = no dialog.
  const [confirmSwapId, setConfirmSwapId] = useState<string | null>(null)
  const { joinRoomFocused, leaveRoom } = useRoomManager()
  const managerError = props.managerError ?? null
  const rooms = useAppStore((state) => state.rooms)
  const activeRooms = Object.values(rooms)

  const onDismiss = props.onDismiss
  // RNF-05 — Esc closes the popover (the Modal, the peer menu and the mobile
  // drawer cover the rest of the floating surfaces).
  useEffect(() => {
    if (onDismiss === undefined) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismiss()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onDismiss])

  // Live normalization preview: '#my-room' while typing, '—' when invalid.
  const normalized = normalizeRoomName(name)

  // Audit E7 — cap-rejection detection: the RoomLimitError message is the
  // single-sourced `errors.roomLimitReached` template resolved through `t`
  // AT THROW TIME inside the manager. Matching the surfaced string against
  // the live template for every legal cap (settings clamp to
  // MIN..MAX_ACTIVE_ROOMS) is exact — no other error can collide — and
  // locale-consistent, with no new seam through the manager's return type.
  const isRoomCapError = (message: string): boolean => {
    for (let count = MIN_ACTIVE_ROOMS; count <= MAX_ACTIVE_ROOMS; count += 1) {
      if (message === t('errors.roomLimitReached', { count })) return true
    }
    return false
  }

  // The alert line keeps the local-error precedence (`error ?? managerError`);
  // the offer reads the same winner, so the list can never contradict the
  // message above it.
  const displayError = error ?? managerError
  const capError = displayError !== null && isRoomCapError(displayError) ? displayError : null

  // The room a 'Leave & join' row swaps in. Same precedence as the alert:
  // the popover's own capped submit swaps in the typed name/secret (mode
  // included); a cap rejection raised outside (managerError) swaps in the
  // attempted suggested/recents name (a public join — no secret exists
  // there).
  const attempted =
    props.attemptedName !== undefined ? normalizeRoomName(props.attemptedName) : null
  const leaveJoinTarget =
    capError === null
      ? null
      : error !== null
        ? typedTarget
        : attempted !== null
          ? { name: attempted, password: undefined }
          : null

  // The B7 pair: a swap targeting a room that still holds messages must ask
  // before destroying its history, exactly like the list's ✕ control.
  const confirmSwapRoom =
    confirmSwapId !== null ? activeRooms.find((room) => room.id === confirmSwapId) : undefined

  // The offer rows: the live active rooms, plus the in-flight room pinned
  // while its leave has already removed it from the store but the join is
  // still running (otherwise the busy feedback would vanish mid-sequence).
  const swapRows: { id: string; name: string; swapping: boolean }[] = activeRooms.map((room) => ({
    id: room.id,
    name: room.name,
    swapping: swapRoom?.id === room.id,
  }))
  if (swapRoom !== null && swapRows.every((row) => row.id !== swapRoom.id)) {
    swapRows.push({ id: swapRoom.id, name: swapRoom.name, swapping: true })
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || swapRoom !== null) return
    if (normalized === null) {
      setError(t('settings.invalidRoomName'))
      setTypedTarget(null)
      return
    }
    // Both secret modes require a non-empty secret — the same reused inline
    // error the password room always raised.
    if (mode !== 'public' && password === '') {
      setError(t('settings.emptyRoomPassword'))
      setTypedTarget(null)
      return
    }
    setBusy(true)
    const { roomId, error: joinError } = await joinRoomFocused(
      normalized,
      mode === 'sealed'
        ? { mode: 'sealed', passphrase: password }
        : mode === 'private'
          ? password
          : undefined,
    )
    setBusy(false)
    if (joinError !== null) {
      setError(joinError)
      // Audit E7 — remember what the capped submit was trying to join, so
      // the offer rows can carry the typed name/secret through the swap
      // (mode included — issue #294).
      setTypedTarget(
        isRoomCapError(joinError)
          ? {
              name: normalized,
              password: mode === 'public' ? undefined : password,
              sealed: mode === 'sealed',
            }
          : null,
      )
      return
    }
    if (roomId !== null) props.onJoined?.(roomId)
  }

  // Audit E7 — the sequential swap: leave frees the slot (the manager
  // deletes the connection before its first await, but the await keeps the
  // store writes ordered — the same leave→join discipline reconnectAll
  // uses), then the pending join runs through the same focused join the
  // submit uses. Success hands the roomId to onJoined (popover closes,
  // room focused); failure surfaces through the existing alert path, where
  // the offer list yields to the non-cap error — the slot is free, so the
  // typed join can simply be retried.
  const runSwap = async (room: { id: string; name: string }, target: SwapTarget) => {
    if (busy || swapRoom !== null) return
    setSwapRoom(room)
    await leaveRoom(room.id)
    const { roomId: joinedId, error: joinError } = await joinRoomFocused(
      target.name,
      joinSecretOf(target),
    )
    setSwapRoom(null)
    if (joinError !== null) {
      setError(joinError)
      return
    }
    if (joinedId !== null) props.onJoined?.(joinedId)
  }

  const requestSwap = (room: Room, target: SwapTarget) => {
    if (busy || swapRoom !== null) return
    // B7 — the swap's leave is as destructive as the list's ✕: a room that
    // still holds messages asks first, an empty one swaps immediately.
    if (room.messages.length > 0) {
      setConfirmSwapId(room.id)
      return
    }
    void runSwap(room, target)
  }

  return (
    <form
      aria-label={t('sidebar.joinByNameLabel')}
      onSubmit={(event) => void submit(event)}
      // Audit C2 — floating-panel elevation: shadow-elevated-md token and
      // the strong border token, so the popover edge stays findable in
      // dark theme (the old hairline measured ≈ 1.15:1 against surface).
      className="flex flex-col gap-2 rounded-lg border border-border-strong bg-surface p-2 shadow-elevated-md"
    >
      <input
        aria-label={t('sidebar.roomNameAria')}
        autoFocus
        placeholder={t('sidebar.roomNamePlaceholder')}
        spellCheck={false}
        value={name}
        onChange={(event) => {
          setName(event.target.value)
          setError(null)
        }}
        className="w-full rounded-md border border-border-strong bg-bg px-2 py-1.5 text-sm focus:border-accent"
      />
      {name.trim() !== '' && (
        <p className="text-xs text-muted">
          {t('sidebar.joinPreview')}{' '}
          <span className="font-mono text-text">#{normalized ?? '—'}</span>
        </p>
      )}
      {/* Issue #294 (decision 1) — the 3-way mode pick on the shared
          SegmentedControl (the #288/#292 precedent; audit D16 — never a
          native select). Native radio semantics: the segments are real
          inputs in one named group, only the checked one joins the Tab
          order, and the visible cue is the peer-focus outline the component
          draws itself. The old 'encrypted room' checkbox is the Private
          segment now. */}
      <SegmentedControl
        name={modeControlName}
        value={mode}
        onChange={(next) => {
          setMode(next)
          setError(null)
        }}
        options={[
          { value: 'public', label: t('onboarding.roomModePublic') },
          { value: 'private', label: t('onboarding.roomModePrivate') },
          { value: 'sealed', label: t('sidebar.sealedRoomLabel') },
        ]}
      />
      {mode === 'sealed' && (
        <>
          {/* Issue #294 — BOTH honest disclosures render at pick time,
              directly under the control (the #292 picker's privacy-note
              presentation): what the mode does, then the load-bearing
              sealed ≠ hidden line. `settings.encryptedRoomHint` is
              deliberately NOT carried over — its first clause (whoever
              lacks the password cannot find the room) is the password
              room's promise and is false in this mode. */}
          <p className="text-xs text-muted">{t('sidebar.sealedRoomHint')}</p>
          <p className="text-xs text-muted">{t('sidebar.sealedMetadataNote')}</p>
        </>
      )}
      {mode !== 'public' && (
        <>
          {/* Audit G8 — the password row: the field plus the show/hide eye
              toggle (the glyph swaps with the state and is aria-hidden
              decoration; the accessible name — and tooltip — state the
              ACTION, flipping with the visibility, and `type` flips
              password/text so the browser never renders the secret unless
              asked). The row holds the A5 40 px floor (min-h-10), with the
              toggle carrying the shared HIT_AREA box. The SAME row serves
              the Private and Sealed modes (the reused sidebar.roomPassword*
              keys verbatim — issue #294). */}
          <div className="flex min-h-10 items-center gap-1">
            <input
              aria-label={t('sidebar.roomPasswordAria')}
              type={showPassword ? 'text' : 'password'}
              placeholder={t('sidebar.roomPasswordPlaceholder')}
              spellCheck={false}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value)
                setError(null)
              }}
              className="min-w-0 flex-1 rounded-md border border-border-strong bg-bg px-2 py-1.5 text-sm focus:border-accent"
            />
            <button
              type="button"
              onClick={() => setShowPassword((shown) => !shown)}
              aria-label={
                showPassword ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')
              }
              title={showPassword ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')}
              className={buttonStyle('ghost', 'px-1.5 text-muted hover:text-text') + ` ${HIT_AREA}`}
            >
              {showPassword ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
          {mode === 'private' && <p className="text-xs text-muted">{t('settings.encryptedRoomHint')}</p>}
        </>
      )}
      {(error !== null || managerError !== null) && (
        <p role="alert" className="text-xs text-danger">
          {error ?? managerError}
        </p>
      )}
      {/* Audit E7 — the RF-02 one-step offer: under a cap rejection, each
          active room gets a 'Leave & join' row (room name + the swap
          button, whose accessible name names BOTH rooms). Rendered only
          when the offer can be honest: a known pending room AND at least
          one active room (zero cannot happen at the cap — maxActiveRooms
          ≥ 1 and every connection upserts a store room — but if state was
          mutated underneath us the plain error string above stays as the
          fallback). The busy row swaps to the D17 pattern (spinner + state
          label); every row and the submit disable for the whole sequence. */}
      {capError !== null && leaveJoinTarget !== null && activeRooms.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted">
            {t('sidebar.leaveJoinHint', { name: leaveJoinTarget.name })}
          </p>
          {/* Audit G8 — the list caps at a max-height and scrolls
              internally, so a high cap cannot stretch the popover past the
              viewport (the anchored popover ignores scrolls scoped to
              itself, so this scroller never trips the close-on-scroll). */}
          <ul className="flex max-h-40 flex-col overflow-y-auto">
            {swapRows.map((row) => (
              <li key={row.id} className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">#{row.name}</span>
                <button
                  type="button"
                  disabled={busy || swapRoom !== null}
                  aria-label={
                    row.swapping
                      ? undefined
                      : t('sidebar.leaveJoinAria', {
                          room: row.name,
                          name: leaveJoinTarget.name,
                        })
                  }
                  onClick={() => {
                    const room = activeRooms.find((candidate) => candidate.id === row.id)
                    if (room !== undefined) requestSwap(room, leaveJoinTarget)
                  }}
                  className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
                >
                  {row.swapping ? (
                    <span className="flex items-center gap-1.5">
                      <Spinner className="h-3 w-3 shrink-0 border-current" />
                      {t('sidebar.leaveJoinBusy')}
                    </span>
                  ) : (
                    t('sidebar.leaveJoin')
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex items-center gap-2">
        {/* Audit C4 — both actions from the shared variants (primary had no
            active state and the cancel none at all before). Audit D17 — the
            busy swap: the G4 spinner (aria-hidden; the label carries the
            state) + 'Joining…' ride the disabled dim, and the early return
            on `busy` in submit keeps double-submits from reaching the
            manager. Audit E7 — the submit also rests while a Leave & join
            sequence runs. */}
        <button
          type="submit"
          disabled={busy || swapRoom !== null}
          className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
        >
          {busy ? (
            <span className="flex items-center gap-1.5">
              <Spinner className="h-3 w-3 shrink-0 border-current" />
              {t('common.joining')}
            </span>
          ) : (
            t('common.join')
          )}
        </button>
        {props.onDismiss !== undefined && (
          <button
            type="button"
            onClick={props.onDismiss}
            className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
          >
            {t('common.cancel')}
          </button>
        )}
      </div>
      {/* Audit E7 — B7 consent rides along: the swap's leave destroys the
          chosen room's in-memory history exactly like the ✕ control, so a
          room holding messages asks first (the dialog's Esc is captured by
          the Modal, so it never dismisses the popover underneath). Cancel
          keeps the popover with its error and the offer list intact; the
          pending room vanishing while open closes the dialog (RoomList's
          contract). */}
      {confirmSwapRoom !== undefined && leaveJoinTarget !== null && (
        <ConfirmDialog
          open
          title={t('sidebar.leaveConfirmTitle', { name: confirmSwapRoom.name })}
          body={t('sidebar.leaveConfirmBody')}
          confirmLabel={t('sidebar.leaveJoin')}
          danger
          onConfirm={() => {
            setConfirmSwapId(null)
            void runSwap(confirmSwapRoom, leaveJoinTarget)
          }}
          onCancel={() => setConfirmSwapId(null)}
        />
      )}
    </form>
  )
}
