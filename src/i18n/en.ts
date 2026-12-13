/**
 * Issue #119 — i18n source of truth (English).
 *
 * Every user-facing string in gritos eventually lives here, keyed by flat
 * dotted literals with one namespace per surface (phase 2 moved the
 * centralized copy in — settings/messages.ts, lib/feed.ts, lib/rooms.ts,
 * lib/notifications.ts, lib/nickname.ts, the §10.3 status templates and the
 * slash-command help strings; sidebar/chat inline literals follow in
 * phase 3):
 *
 *   common.*        shared verbs/labels reused across surfaces
 *   settings.*      the settings modal (validation, disclosures, mute list)
 *   chat.*          the chat header/composer (§10.3 status, banners)
 *   feed.*          room feed rows and separators
 *   dm.*            direct-message surfaces
 *   sidebar.*       the sidebar sections (rooms, peers, DM list, join form)
 *   slash.*         slash-command docs, feedback and error lines
 *   files.*         file-transfer UI (§12.4)
 *   qr.*            the QR share overlay
 *   wizard.*        the manual-DM wizard (§12.2)
 *   contact.*       the contact/invite surface (§12.5)
 *   onboarding.*    first-visit onboarding
 *   notifications.* desktop notification bodies (§10.5)
 *   panic.*         the panic-button confirmations
 *   errors.*        generic error lines
 *   call.*          peer voice & video calls (§12.8)
 *   voice.*         voice-note recording in the composer (issue #391)
 *   export.*        the header transcript export (issue #390)
 *
 * Phase 3 moved the remaining inline component literals in: every aria-label,
 * title, placeholder and JSX string of the sidebar, the settings tabs, the
 * chat chrome, onboarding and the panic flow now resolve through `t` at
 * render time, and the engine-thrown UI errors (the room-cap/invalid-name
 * messages surfacing verbatim in the join popover and /room lines) are
 * single-sourced here too.
 *
 * EXACT-TEXT CONTRACT: components AND tests import the same keys — tests
 * assert the `en` strings verbatim through `t`, so a copy change here is a
 * compile-visible test change, never a silent one. `./es` is typed against
 * `Translations = Record<TranslationKey, string>`, so a key added here and
 * missing there (or an extra one on either side) is a `tsc -b` build error:
 * key parity is compile-enforced, not convention.
 *
 * Placeholder convention: `{name}`-style tokens (`'Copied {what}'`) are
 * filled by `t`'s `params` argument; unknown params leave the token as-is.
 * Plural convention: a countable concept gets a `…One`/`…Other` key pair
 * (`common.peerCountOne`/`common.peerCountOther`) — English and Spanish
 * only distinguish those two CLDR forms — selected by `tPlural`.
 *
 * Grammar/protocol fragments that stay English inside every locale (the
 * migration audit's freeze list): slash `usage` strings (`{usage}` content,
 * e.g. '/nick <name>') and the '#room-name' pieces of /rooms output — they
 * are protocol-shaped tokens, not prose. (The DmList channel markers were
 * on this freeze list as the literals '(no room)'/'(global)' until audit
 * I3 replaced them with icons + translated tooltips — §10.10; no other
 * UI text is frozen anymore.)
 */

/**
 * The English dictionary, grouped by surface. Key names derive from the
 * original export names with the redundant `_TEXT/_LABEL/_HINT/_TITLE`
 * suffixes dropped; the doc comments keep the spec references (§ tags,
 * issue numbers, privacy/consent nuances) the phase-4 translation review
 * needs.
 */
export const en = {
  // -------------------------------------------------------------------------
  // common — shared verbs/labels reused across surfaces.
  // -------------------------------------------------------------------------

  'common.cancel': 'Cancel',
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  /** Interpolation seed: `{what}` is filled from `t` params. */
  'common.copiedWith': 'Copied {what}',
  /**
   * Audit H2 — the shared feedback toast's honest clipboard-failure wording:
   * the copy paths (room-link share fallback, the fingerprint copies) used
   * to swallow clipboard denial silently; the warning toast now says so.
   */
  'common.copyFailed': 'Copy failed — the browser blocked clipboard access.',
  /** Plural seed — `tPlural('common.peerCount', n)` picks the right form.
   * Phase 3: ChatHeader's header count and DmHeader's fixed single-peer line
   * render through this pair too (the hardcoded '1 peer' is gone). */
  'common.peerCountOne': '{count} peer',
  'common.peerCountOther': '{count} peers',
  /** Plural pair — the unread pill next to every sidebar row (Badge). */
  'common.unreadCountOne': '{count} unread',
  'common.unreadCountOther': '{count} unread',

  /** Shared chrome reused across surfaces (phase 3 inline-literal harvest). */
  'common.continue': 'Continue',
  'common.join': 'Join',
  /** Audit D17 — the JoinRoomPopover submit button's busy label: shown with
   * the shared Spinner while the join runs (password rooms pay the PBKDF2
   * derivation here, so the wait is user-noticeable). */
  'common.joining': 'Joining…',
  'common.send': 'Send',
  /** The settings entry: ChatHeader/DmHeader ⚙ aria + title and the modal's
   * accessible name and heading — one wording everywhere. */
  'common.settings': 'Settings',
  /** The ✕ dismiss control of the network banners (aria + title, ×2 spots). */
  'common.dismissNotice': 'Dismiss the notice',
  /** The 🔒 marker on a password room (RoomList row, ChatHeader title,
   * JoinRoomPopover toggle): accessible name and tooltip. Audit I2 —
   * sentence case (docs/copy-style.md rule 1). */
  'common.encryptedRoomAria': 'Encrypted room',
  'common.encryptedRoomTitle': 'Password-protected room',
  /** Onboarding + settings nickname fields: the label and the field's
   * accessible name are the same wording (one key). */
  'common.yourNickname': 'Your nickname',

  /** Shared destructive/safe verbs: PeerList menu, knock cards, file cards. */
  'common.mute': 'Mute',
  'common.unmute': 'Unmute',
  'common.accept': 'Accept',
  'common.decline': 'Decline',

  /**
   * Audit D2 — the undo toast every mute path shows (message-row inline
   * button, the D1 touch-menu entry, the PeerList menu and its DM-channel
   * confirm). The confirmation names the peer the way its row does
   * (@nickname), the verb undoes the mute by fingerprint; the toast's ✕
   * reuses the shared `common.dismissNotice` wording. The Undo pairing is
   * transient (5 s) and always backs the SAME action, so one key each.
   */
  'common.mutedToast': 'Muted @{nickname}',
  'common.undo': 'Undo',

  /**
   * Issue #96 — composer TTL selector (room and DM modes). Only the wording
   * lives here: the selection itself is memory-only component state and is
   * never persisted.
   */
  'common.ttlSelectLabel': 'Message expiry',
  /** Default option: the message lives for the session (no ttl on the wire). */
  'common.noExpiryLabel': 'No expiry',
  /** Per-message expiry choices offered by the selector. */
  'common.ttl30Seconds': '30 seconds',
  'common.ttl5Minutes': '5 minutes',
  'common.ttl1Hour': '1 hour',

  /**
   * Audit D7 (P1) — the composer's armed-expiry chip: while a non-default
   * expiry pick is armed, a visible accent chip rides beside the select so
   * the silent persistence of the choice is no longer the only signal. The
   * chip label renders the picked option's EXACT copy ({choice} ← the same
   * `common.ttl*` label the select's option uses, resolved at render time),
   * and the ✕ resets the select to the 'No expiry' default.
   */
  'common.ttlChipLabel': 'Expiry: {choice}',
  /** Accessible name and tooltip of the chip's ✕ (resets the select). */
  'common.ttlChipDismiss': 'Clear the message expiry',

  /**
   * Issue #98 — message reactions (MessageItem quick-pick bar and aggregated
   * chips row). All English wording shared by components and tests.
   */

  /** Accessible name and tooltip of the row affordance that opens the quick-pick bar. */
  'common.reactionAdd': 'React',
  /** Accessible label of the quick-pick bar container (the 7-whitelist row). */
  'common.reactionBar': 'Quick reactions',
  /** Accessible label of the aggregated chips row under the bubble. */
  'common.reactionsRow': 'Reactions',
  /** Accessible name and tooltip of one quick-pick button. */
  'common.reactQuickPick': 'React with {emo}',
  /** Audit D1 — accessible name/tooltip of the touch ⋯ trigger on a message
   * row and the accessible name of the per-row menu it opens: the same
   * actions the hover-revealed inline buttons offer on fine pointers. */
  'common.messageActions': 'Message actions',
  /**
   * Audit D13 — accessible name/tooltip of the row copy affordance and its
   * touch-menu entry: copies the message body's RAW markdown source, with
   * the `common.copied`/`common.copyFailed` toast pair as feedback.
   */
  'common.copyMessage': 'Copy message',

  /**
   * Issue #388 (task 2) — the reply affordances: the row action (MessageItem
   * hover-rail button AND ⋯ touch-menu entry, the `common.reactionAdd` mold
   * of one key for both surfaces), the composer preview chip's
   * full-context accessible name (the chip shows only the truncated
   * plain-text excerpt) and the chip's ✕.
   */

  /** Accessible name and tooltip of the row Reply affordance and its touch-menu entry. */
  'common.replyAction': 'Reply',
  /**
   * The reply chip's accessible name: the FULL context (who is being
   * answered and what the row said), spoken instead of the truncated
   * visible fragment.
   */
  'common.replyChipLabel': 'Replying to {nick}: {excerpt}',
  /** Accessible name and tooltip of the chip's ✕ (cancels the reply). */
  'common.replyChipDismiss': 'Cancel the reply',

  /**
   * Issue #104 — the service-worker update toast (App-level, bottom corner):
   * a waiting worker means a deployed new version is ready behind this page,
   * and «Reload» is the reload that swaps it in. Component-local state only:
   * dismissing hides the toast for the session (a NEWER waiting worker
   * notifies afresh), nothing persists, and the toast never implies push —
   * it is a local same-origin artifact (§10.9).
   */

  /** The toast text: a new version waits behind this page. */
  'common.updateAvailable': 'New version available',
  /** The action: reload so the waiting worker activates (the swap). */
  'common.updateReload': 'Reload',
  /** Accessible name and tooltip of the dismiss control (session-only). */
  'common.updateToastDismiss': 'Dismiss the notice',
  /** The toast region's accessible name (UpdateToast role="status"). */
  'common.updateToastLabel': 'New app version',

  // -------------------------------------------------------------------------
  // settings — the settings modal: Network-tab validation (RF-07), the
  // TURN/P2P storage & exposure disclosures (#30/#35), the mute list (#95),
  // the history-gossip consent (#102) and its in-feed request card, and the
  // join-form texts (RF-02/RF-05).
  // -------------------------------------------------------------------------

  /** Network tab — inline validation (RF-07). */
  'settings.trackerError': 'Relay URLs must start with wss://',
  'settings.iceError': 'ICE servers must start with stun: or turn:',
  'settings.maxRoomsError': 'The active-room limit must be between 1 and 6.',

  /**
   * Issue #288 — the new relay-entry refusals: one honest line per
   * `validateRelayEntry` reason beyond `malformed` (which keeps the
   * `settings.trackerError` wss:// rule text above — the whole story for an
   * unparseable entry). Surfaced through `relayEntryErrorText`
   * (settings/messages.ts); `{max}` is MAX_RELAYS (validateSettings) — a
   * param, never typed into the copy.
   */
  'settings.relayErrorNotAllowed': "Relay URLs can't include a #fragment or a user:password part.",
  'settings.relayErrorLegacyTracker':
    "That address isn't a Nostr relay: it belongs to the old BitTorrent network.",
  'settings.relayErrorDuplicate': 'That relay is already in your list.',
  'settings.relayErrorFull': 'You can add up to {max} relays.',

  /** Network tab — empty-config hints and the reconnect semantics note. */
  'settings.emptyTrackersHint': 'Empty list: Trystero’s default Nostr relays are used.',
  'settings.emptyIceHint': 'Empty list: Trystero’s default ICE configuration is used.',
  'settings.reconnectNote': 'Network changes are applied when the rooms reconnect.',

  /**
   * Issue #30 — persistent-storage disclosures shown next to the TURN
   * credential fields. The storage variant is shared by the Network tab and
   * the Privacy-tab at-rest note; the memory variant shows while
   * «Remember TURN credentials» is off.
   */
  'settings.turnCredentialStorageHint': 'TURN credentials are stored unencrypted in this browser.',
  'settings.turnCredentialMemoryHint':
    'TURN credentials are kept in memory only and are lost when the tab closes.',
  /**
   * Privacy tab — the at-rest note: the storage disclosure above glued (in
   * the pre-i18n markup) to the pointer at the Network-tab toggle. ONE
   * template so a locale can reflow the whole sentence.
   */
  'settings.turnCredentialAtRestNote':
    'TURN credentials are stored unencrypted in this browser. They are configured in the Network tab; turn off «Remember TURN credentials in this browser» there so they only live in the session’s memory.',

  /**
   * Issue #35 — P2P exposure disclosures (onboarding line and Privacy-tab
   * note): direct WebRTC connections reveal the IP to room peers (and, in
   * less detail, to relay operators); a configured TURN does not hide it
   * (the browser still announces the public address among the ICE candidates).
   */
  'settings.p2pDisclosure':
    'Connections are P2P: whoever shares a room with you can see your IP address.',
  'settings.p2pIpExposureNote':
    'Connections are P2P by design: whoever shares a room with you can see your IP address, and configuring TURN does not hide it from peers (the browser keeps announcing your public address). Relay operators see connection metadata in less detail: your IP, opaque ids and join instants.',

  /**
   * Audit E5 — the Privacy-tab "Your identity" section: the user's own
   * fingerprint in the spaced 8×4 display form with a Copy button. It is
   * NOT gated behind the Global-DM opt-in (or any other setting) — the
   * identity belongs to the user, so it renders unconditionally and can be
   * shared for verification without first enabling the global-DM channel.
   */
  /** The section heading. */
  'settings.identityHeading': 'Your identity',
  /** The one-line helper under the heading: why the fingerprint matters. */
  'settings.identityShareHint': 'Share it so others can verify your messages.',

  /**
   * Issue #95 — local moderation: peer mute controls. The dialog discloses
   * (before acting) that muting a peer with an open DM channel also ignores
   * their future DMs (phase 2 receive-path enforcement).
   */
  /** Accessible name of the MessageItem inline affordance on an author row. */
  'settings.muteAuthorAction': 'Mute @{nickname}',
  /** ConfirmDialog title/body shown by the PeerList for the DM-loss consent. */
  'settings.muteDmDialogTitle': 'Mute peer',
  'settings.muteDmDialogBody':
    'You have a direct conversation open with this peer: muting them stops their room messages from reaching you and their direct messages will be ignored. You can undo this in Settings → Privacy. Continue?',

  /** Privacy tab — the local mute list: what it does, and why nicknames may
   * be missing (they ride memory-only next to the persisted fingerprints).
   * Issue #149 — the hint also states the keys-only keying rule: entries are
   * added from a verified (keys-derived) fingerprint only, so a peer whose
   * keys have not been received cannot be muted. */
  'settings.mutedPeersHeading': 'Muted peers',
  'settings.mutedPeersHint':
    "These peers cannot send you room messages or direct messages. An entry is only ever added from a peer's verified fingerprint — the one derived from their announced keys — never from a self-declared one, so a peer whose keys have not been received cannot be muted. The nickname is only shown if you muted them in this session.",
  /** Privacy tab — empty state when no fingerprint is muted. */
  'settings.emptyMutedPeers': 'You have not muted any peer.',
  /** Accessible name of a mute-list row's unmute button; the identifier is
   * the @nickname or the truncated fingerprint. */
  'settings.unmutePeerAction': 'Unmute {identifier}',

  /**
   * Issue #102 — opt-in history gossip: the Privacy-tab consent toggle (the
   * label is the issue's exact string). The hint discloses what a consented
   * share covers (only on an explicit request, at most the last 50 chat
   * messages held in memory, nothing persisted, password-room bodies
   * re-sealed so only peers with the same password can read them).
   */
  'settings.shareHistoryLabel': 'Share my recent history with late joiners',
  'settings.shareHistoryHint':
    'Only if you turn it on, whoever joins a room late and explicitly asks for it may receive up to the last 50 chat messages this tab holds in memory. Nothing is stored or sent without a request; in password rooms the bodies travel re-sealed with the room key, so only someone who knows it can read them.',

  /**
   * Issue #405 (task 1) — the DM acceptance gate, the Privacy-tab toggle in
   * the global-DM toggle's shape. The hint under the label names the CURRENT
   * option of the two (`dmPolicyOption*`); the long disclosure below is
   * load-bearing trust copy (pinned verbatim in the es/pt suites): what a
   * contact is, the silent drop of a stranger's first room-shared DM, the
   * always-flowing replies inside conversations the user opened, the
   * session-scoped contact set (the gate re-arms on reload) and the
   * untouched knock consent + manual DMs.
   */
  'settings.dmPolicyLabel': 'Direct messages',
  'settings.dmPolicyOptionEveryone': 'Everyone',
  'settings.dmPolicyOptionContacts': 'Only verified & accepted contacts',
  'settings.dmPolicyHint':
    'With contacts-only, a first direct message from a peer who shares a room with you is dropped silently unless they are a contact: someone whose fingerprint you verified with the ✓ mark, someone whose knock you accepted this session, or anyone with whom you already have a conversation open — replies in conversations you started always arrive. Contacts are remembered for this session only: after a reload, first messages are blocked again until your conversations are re-established. Knocks on the global channel keep their consent card, and manual DMs are unaffected.',

  /**
   * Issue #102 phase 3 — the in-feed history-request card (empty room feed):
   * one explicit tap asks the room for its recent messages, the other
   * dismisses the offer for this join. Repeated asks are rate-limited by the
   * manager's per-room budget; nothing is ever asked automatically.
   */
  /** Accessible name of the inline card region. */
  'settings.historyAskLabel': 'Request recent messages',
  /** The offer text (exact issue string). */
  'settings.historyAskText': 'Ask the room for the latest messages?',
  /** Confirm button: dispatches one hist-req (n = 50). Verb-first, it names
   * the action being confirmed. */
  'settings.historyAskConfirm': 'Ask',
  /** Dismiss button: declines the offer for this join (memory-only).
   * Audit I2 — the shared consent verb `common.decline`, not a bare "No"
   * (docs/copy-style.md rule 2). */
  'settings.historyAskDismiss': 'Decline',

  /**
   * Issue #347 (task 3) — the asker's transient feedback lines over an
   * accepted ask, rendered in the dismissed request card's slot: the
   * in-flight line announces the ask (ellipsis per docs/copy-style.md
   * rule 6), and the honest outcome replaces it when no peer answered
   * within the local 10 s window (the line then clears itself, the shared
   * toast discipline). Purely local presentation — no protocol change, the
   * 1/min ask budget untouched.
   */
  /** In-flight line shown while the ask waits for recovered rows. */
  'settings.historyAskAsking': 'Asking the room for recent messages…',
  /** The honest timeout outcome: no consenting peer answered in time. */
  'settings.historyAskNobodyShared': 'Nobody shared recent messages',

  /**
   * Issue #347 (task 2) — the receiver-side consent card, same in-feed slot
   * and geometry as the request card above: a peer's validated hist-req that
   * arrived while the standing shareHistory toggle was off (the default).
   * Three actions — answer exactly this request once, adopt the standing
   * consent (the Privacy-tab toggle) and answer, or ignore (answers
   * nothing); the card never pre-answers and nothing is ever shared
   * automatically.
   */
  /** Accessible name of the inline card region. */
  'settings.historyShareAskLabel': 'Incoming request for recent messages',
  /** The prompt line; {nickname} resolves from the room's peer list,
   * falling back to the truncated peer id. */
  'settings.historyShareAskText': '{nickname} asks for the recent messages',
  /** Button: answers exactly this request once via the ordinary share path;
   * the setting stays untouched. */
  'settings.historyShareAskOnce': 'Share once',
  /** Button: flips shareHistory on (the Privacy tab's standing toggle) AND
   * answers this request. */
  'settings.historyShareAskAlways': 'Always share',
  /** Button: clears the card, answers nothing (the default silence stands). */
  'settings.historyShareAskIgnore': 'Ignore',

  /** Join form (RF-02/RF-05): inline validation, the encrypted-room hint
   * (issue #31: a password room's name is never saved in this browser) and
   * the empty-password error. Issue #313, task 7 — this hint is the ONE
   * Private statement: the join popover and the onboarding RoomPicker render
   * the same key (single-sourced, zero drift), and the picker's dedicated
   * `onboarding.roomPrivateHint` is gone with this upgrade. */
  'settings.invalidRoomName':
    'Only lowercase letters, numbers, hyphens and underscores (1–32 characters)',
  'settings.encryptedRoomHint':
    'Only people with the password can find this room; messages travel encrypted, and its name is never saved in this browser.',
  'settings.emptyRoomPassword': 'Write a password for the encrypted room',

  /**
   * Phase 3 — the inline literals of the modal itself and its tabs
   * (issue #289 added About; issue #342 task 1 added the FIRST tab,
   * General). The modal label/heading render the shared `common.settings`
   * wording.
   */

  /** Modal chrome: the ✕ control and the tabs. The nickname editor moved
   * into the Appearance tab's Profile section (audit F2) but keeps these
   * RF-01 keys (`settings.changeNicknameLabel` form label, `settings.saveNickname`
   * submit button, `common.yourNickname` field label). */
  'settings.closeAria': 'Close settings',
  'settings.changeNicknameLabel': 'Change nickname',
  'settings.saveNickname': 'Save nickname',
  'settings.sectionsAria': 'Settings sections',
  'settings.tabGeneral': 'General',
  'settings.tabNetwork': 'Network',
  'settings.tabPrivacy': 'Privacy',
  'settings.tabAppearance': 'Appearance',
  'settings.tabAbout': 'About',
  /** Audit F2 — the Appearance-tab «Profile» section heading over the
   * nickname editor that moved here from the above-tabs strip. */
  'settings.profileHeading': 'Profile',

  /**
   * Audit F1 — Privacy-tab section headings: the tab groups into titled
   * sections (the E5 heading vocabulary: `h3 text-sm font-semibold`)
   * instead of a wall of ungrouped toggles and muted notes. «Your identity»
   * (`settings.identityHeading`) and «Muted peers»
   * (`settings.mutedPeersHeading`) already had keys.
   */
  /** The desktop-notifications toggle with its permission-request flow. */
  'settings.notificationsHeading': 'Notifications',
  /** The global-DM opt-in, the history-gossip consent and the P2P IP note. */
  'settings.networkExposureHeading': 'Network exposure',
  /** What the app keeps on this device: remembered rooms and the at-rest notes. */
  'settings.localDataHeading': 'Data on this device',
  /** The LAST section, in the C8 danger box: regenerate / transport reset / panic. */
  'settings.dangerZoneHeading': 'Danger zone',
  /** Audit F1 — the collapsed-disclosure control: the long disclosures stay
   * complete behind a native <details>/<summary> «Read more». */
  'settings.readMore': 'Read more',
  /**
   * Issue #411 — the short topic named on every collapsed Privacy-tab
   * disclosure's summary ("Read more: <topic>"), so adjacent collapsed rows
   * are distinguishable before opening. Eight topics, one per Disclosure.
   */
  'settings.disclosureMutedRules': 'How the mute list works',
  'settings.disclosureHistoryShare': 'What sharing history covers',
  'settings.disclosureGlobalDm': 'What the global DM channel exposes',
  'settings.disclosureDmPolicy': 'Who can DM you',
  'settings.disclosureP2pIp': 'What room peers can see',
  'settings.disclosureTurnAtRest': 'TURN credentials on this device',
  'settings.disclosureIdentityAtRest': 'Your identity key on this device',
  'settings.disclosureTransportReset': 'What the transport reset clears',

  /** Privacy tab — the notifications toggle with its permission-request flow.
   * The hint mirrors the browser's NotificationPermission state. */
  'settings.notificationsLabel': 'Desktop notifications',
  'settings.allowNotifications': 'Allow notifications',
  'settings.permissionGranted': 'Permission granted.',
  'settings.permissionDefault': 'Permission not requested.',
  /** Audit F6 — the denied hint stays honest AND becomes actionable: it
   * names WHERE to look (the address-bar padlock or site-settings icon,
   * which every major browser uses for per-site permissions — Chrome's is
   * the tune icon since v117). Deliberately no external link: `chrome://`/
   * `about:` settings URLs cannot be opened from a page, vendor support
   * deep links rot and are per-locale, and the repo ships no served help
   * surface (`docs/` is in-repo only). */
  'settings.permissionDenied':
    'Permission denied. Open the padlock or site-settings icon in the address bar and allow notifications there.',
  'settings.permissionUnsupported': 'Your browser does not support notifications.',
  /** Privacy tab — remember-recents toggle. */
  'settings.rememberRoomsLabel': 'Remember recent rooms',

  /**
   * Privacy tab — identity regeneration (issue #24 context): the at-rest
   * note for the wrapped private key, the ECDH pointer above the button, and
   * the confirm dialog. The button label doubles as the dialog title (one
   * wording, as before the migration).
   */
  'settings.identityKeyAtRestNote':
    'Your private key is stored encrypted in this browser: the key that decrypts it lives in IndexedDB and nothing travels over the network. Even so, if something fully compromises this origin (a malicious extension, malware on your computer) it could use that key to impersonate you.',
  /**
   * Privacy tab — the degraded-storage notice (issue #155): shown only
   * while the persisted identity record holds the private key UNENCRYPTED
   * (a transient IndexedDB failure fell back to plaintext storage and the
   * record has not been re-wrapped yet). The recovery is automatic on the
   * next start with working browser storage; the notice clears once the
   * record is wrapped again.
   */
  'settings.identityPlaintextNotice':
    'Right now your private key is stored UNENCRYPTED in this browser: encrypted storage (IndexedDB) was unavailable the last time it was saved, so a full compromise of this origin could read it. The app will encrypt it again automatically the next time it starts with working browser storage.',
  'settings.regenerateHint':
    'Generate a new ECDH key pair: your fingerprint will change for all your peers.',
  'settings.regenerateIdentity': 'Regenerate identity',
  'settings.regenerateDialogBody':
    'A new key pair will be generated: your fingerprint will change and the DM channels with your peers will stop matching. Continue?',
  'settings.regenerateConfirm': 'Regenerate',
  /** Audit H5 — busy label while regeneration runs (D17 idiom). */
  'settings.regeneratingBusy': 'Regenerating…',

  /**
   * Privacy tab — the transport-identity reset (issue #154): clears the
   * device signing key the P2P library may persist in IndexedDB and reloads,
   * so rooms and the signal swarm see a fresh transport identity. Distinct
   * from "Regenerate identity" (the ECDH key behind your fingerprint) and
   * from the panic button (everything).
   */
  'settings.transportIdentityNote':
    'The P2P layer keeps a transport signing key in this browser that may persist between visits. Resetting it deletes that key and reloads the app: rooms and the signaling channel will see you as a new peer. Your nickname and fingerprint are not affected.',
  'settings.transportIdentityAction': 'Reset transport identity',
  'settings.transportIdentityDialogBody':
    'The transport signing key stored in this browser will be deleted and the app will reload: rooms and the signaling channel will see you as a new peer. Continue?',
  'settings.transportIdentityConfirm': 'Reset',
  /** Audit H5 — busy label while the record clears, before the reload. */
  'settings.transportResetBusy': 'Resetting…',

  /** Network tab — auto-join (RF-02) and the custom-relay list. */
  'settings.autoJoinLobbyLabel': 'Auto-join #lobby on start',
  'settings.customTrackersHeading': 'Custom relays',
  'settings.addTracker': 'Add relay',
  /** Per-row accessible names; `{index}` is the 1-based row number. */
  'settings.trackerRowLabel': 'Relay {index}',
  'settings.removeTrackerRowLabel': 'Remove relay {index}',
  'settings.removeTrackerTitle': 'Remove relay',

  /**
   * Issue #291 (R7) — the Settings → Network direct-mode switch, rendered
   * under the relay list (both answer "which relays am I using"). The hint
   * states the honest cost of the mode; the locked hint replaces the
   * relay-list editor and the reconnect/apply control while the mode is on
   * (edits made while the relays are parked could not reach the woken
   * sockets of the already-open rooms).
   */
  'settings.directModeLabel': 'Direct mode (P2P only)',
  'settings.directModeHint':
    'Disconnects all relays. Current conversations continue peer-to-peer; no new peer can find you until you turn it off.',
  'settings.directModeLockedHint': 'Turn off direct mode to edit the relay list.',

  /**
   * Issue #295 — the Settings → Network live-status section (Task 5 renders
   * it): the section heading under the relay list and the per-relay row
   * vocabulary (a parked or absent socket renders as "offline" — the R8
   * resolution of #288, read-only polling that never opens sockets). The
   * section's per-room rows REUSE the `chat.link*` transport keys, and the
   * blocked banner's manual-connect action reuses the existing
   * `wizard.bannerShortcut` — no duplicates added here.
   */
  'settings.liveStatusTitle': 'Live status',
  'settings.relayRowOpen': 'connected',
  'settings.relayRowClosed': 'offline',
  /**
   * Issue #295 (task 5) — the muted per-room diagnostic next to the room
   * row: how many `handshake-failed` errors Task 2's memory-only counter
   * recorded for the room. Diagnostics, not alarm — it renders only when
   * the count is above 0, through the `…One`/`…Other` `tPlural` convention
   * (`{count}` token, `common.peerCount` style).
   */
  'settings.handshakeFailuresCountOne': '{count} handshake failure',
  'settings.handshakeFailuresCountOther': '{count} handshake failures',

  /**
   * Issue #321 (task 3) — the floating stats HUD's settings toggle, living
   * in Settings → General since issue #342 task 1 (it started at the top of
   * Network, directly above the live-status section). The label is the plain
   * "Statistics" since issue #342 task 2 — the widget itself keeps the
   * "floating stats HUD" name internally. The hint states the widget
   * honestly: a local read-out of the session's own statistics — counts and
   * sizes, never message content — with zero network effect; off means off
   * (no timers, no sampling, R4).
   */
  'settings.statsHudLabel': 'Statistics',
  'settings.statsHudHint':
    "Shows a small on-screen panel with this session's live statistics: relays, peers, latency, messages, files and bytes. Local read-out only — it sends nothing and shows counts, never message content.",

  /**
   * Issue #320 (task 5) — the Settings → Network call-quality picker (the
   * manual tier preference). The label names the control; the helper line
   * states the honest default ('auto' adapts to the connection). The four
   * tier option labels REUSE the existing `call.quality.*` keys (no forks);
   * only 'auto' needs its own word here.
   */
  'settings.callQualityLabel': 'Call quality',
  'settings.callQualityAuto': 'Auto',
  'settings.callQualityHelp': 'Auto adapts the quality to your connection.',

  /**
   * Issue #400 (task 4) — the Settings → Network pre-call "Media devices"
   * section beside the call-quality picker. The heading names the section;
   * the hint states the honest pre-call semantics: this surface only
   * PREFERS (the choice applies at the next capture — place/accept/
   * upgrade), and the in-call Devices popover is the live path. The two
   * select labels and every option label REUSE the `call.device.*` keys —
   * the same vocabulary the in-call popover renders (no forks).
   */
  'settings.mediaDevicesTitle': 'Media devices',
  'settings.mediaDevicesHint':
    'Applies to your next call. You can also switch devices during a call from the call controls.',

  /** Network tab — the ICE server list (STUN/TURN). The option values
   * ('stun'/'turn') are persisted data and stay literal; only the labels
   * and the per-row accessible names live here. */
  'settings.iceServersHeading': 'ICE servers (STUN/TURN)',
  'settings.stunOption': 'STUN',
  'settings.turnOption': 'TURN',
  'settings.addIceServer': 'Add ICE server',
  'settings.iceTypeRowLabel': 'ICE server type {index}',
  'settings.iceUrlRowLabel': 'ICE server URL {index}',
  'settings.removeIceRowLabel': 'Remove ICE server {index}',
  'settings.removeIceTitle': 'Remove ICE server',
  'settings.turnUsernameLabel': 'TURN username {index}',
  'settings.turnPasswordLabel': 'TURN password {index}',
  'settings.turnUsernamePlaceholder': 'username',
  'settings.turnPasswordPlaceholder': 'password',
  /** Issue #30 — the toggle deciding TURN-credential persistence. The same
   * wording is quoted inside `settings.turnCredentialAtRestNote`. */
  'settings.rememberTurnCredentialsLabel': 'Remember TURN credentials in this browser',

  /** Network tab — the 1–6 active-room cap and the reconnect-all action. */
  'settings.maxActiveRoomsLabel': 'Active room limit',
  'settings.reconnectAll': 'Reconnect all',
  /** Audit H5 — busy label while the leave→rejoin sweep runs (D17 idiom). */
  'settings.reconnectingBusy': 'Reconnecting…',
  /** Audit F3 — the reconnect-all confirmation (shown while any room/DM is
   * connected; the title and confirm button reuse `settings.reconnectAll`/
   * `settings.reconnectConfirm`) and the pending-changes notice for
   * uncommitted draft edits while live. */
  'settings.reconnectConfirm': 'Reconnect',
  'settings.reconnectConfirmBody':
    'This drops every active connection and reconnects from the new settings. Continue?',
  'settings.pendingChangesNotice': 'Changes pending — reconnect to apply.',

  /** Appearance tab — the theme radio group (labels only: the persisted
   * ThemeChoice VALUES 'light'/'dark'/'system' are data, never translated). */
  'settings.themeLabel': 'Theme',
  'settings.themeLight': 'Light',
  'settings.themeDark': 'Dark',
  'settings.themeSystem': 'System',
  'settings.collapseSidebarLabel': 'Collapse sidebar on start',

  /** Appearance tab — the text-size radio group (audit C10, umbrella
   * #166): labels only; the persisted TextSizeChoice VALUES 's'/'m'/'l'
   * are data, never translated. The steps re-scale the UI text via the
   * `data-textsize` attribute on <html>; Medium is the default scale. */
  'settings.textSizeLabel': 'Text size',
  'settings.textSizeSmall': 'Small',
  'settings.textSizeMedium': 'Medium',
  'settings.textSizeLarge': 'Large',

  /** Appearance tab — the composer Enter-key radio group (audit D15,
   * umbrella #166): labels only; the persisted ComposerEnterChoice VALUES
   * 'send'/'newline' are data, never translated. 'send' is the untouched
   * Enter-sends behavior; 'newline' gives Shift-less touch keyboards a
   * plain line break, with Ctrl/Cmd+Enter or the Send button as the send
   * paths. */
  'settings.composerEnterLabel': 'Enter key',
  'settings.composerEnterSend': 'Send message',
  'settings.composerEnterNewline': 'Insert a line break',

  /** Appearance tab — the UI-language picker (issue #119). 'English' and
   * 'Español' are endonyms: they render in their own language under every
   * locale (the standard for language menus) and therefore stay literal in
   * both dictionaries; only the group label and the 'Auto' option
   * translate. */
  'settings.languageLabel': 'Language',
  'settings.languageAuto': 'Auto',

  /** Appearance tab — the in-app install entry (audit J3, umbrella #166):
   * rendered only while a captured `beforeinstallprompt` exists
   * (hooks/useInstallPrompt), the button triggers the native install
   * dialog; the hint names what installing buys — own window and icon —
   * and nothing more (no offline promises: the shell boots offline, but
   * P2P still needs connectivity). The browser's own UI stays the fallback
   * when the event never fires. */
  'settings.installApp': 'Install app',
  'settings.installAppHint': 'It opens in its own window with its own icon, like a native app.',

  // -------------------------------------------------------------------------
  // about — the About tab of the settings modal (issue #289, task 3): the
  // philosophy, the honest limits, the library catalogue rendered from
  // components/about/aboutCatalog.ts and the license notice. The
  // `about.lib*Role` keys are named by the catalogue's plain `roleKey`
  // strings — they must match it exactly; tests/aboutCatalog.test.ts pins
  // the namespace and tests/aboutTab.test.tsx pins that every key resolves.
  // -------------------------------------------------------------------------

  /** Philosophy — six claim-sized rows (bold lead over its one-line claim);
   * the wording never claims more than the README does. */
  'about.philosophyHeading': 'What gritos is',
  'about.principleNoServerTitle': 'No server',
  'about.principleNoServer':
    'The static bundle is the whole app — no operator sits between the people who talk.',
  'about.principleNoAccountsTitle': 'No accounts',
  'about.principleNoAccounts': 'Identity is a keypair generated in your browser plus a nickname.',
  'about.principleEphemeralTitle': 'Ephemeral',
  'about.principleEphemeral': 'Messages live in memory and disappear when the tabs close.',
  'about.principleEncryptedTitle': 'Encrypted',
  'about.principleEncrypted':
    'Encrypted browser-to-browser transport, plus end-to-end encryption for password rooms and direct messages.',
  'about.principleOpenWebTitle': 'Open web',
  'about.principleOpenWeb':
    'Built on WebRTC, Web Crypto and service workers: installable, no app store.',
  'about.principleOpenSourceTitle': 'Open source',
  'about.principleOpenSource': 'MIT licensed, standing on libraries maintained by other people.',

  /** Honest limits — each trade-off stated plainly (one line of
   * docs/limitations.md and docs/security.md each), with its own document
   * link beside it. */
  'about.limitsHeading': 'Honest limits',
  'about.limitRelays':
    'Peers are introduced through third-party public Nostr relays: they never carry message content, but relay operators see your IP address and join timing.',
  'about.limitMeshSize':
    'A room is comfortable up to about 15 peers — every extra person multiplies the full mesh.',
  'about.limitNoOffline':
    'No offline delivery: a closed tab is a closed conversation, and nothing is stored for later.',
  'about.limitNotPostQuantum':
    'Direct messages are not post-quantum yet: a future quantum computer could decrypt sessions recorded today.',
  'about.limitLinkSecurity': 'Read the security model',
  'about.limitLinkLimits': 'Read the known limitations',

  /** Libraries — two real tables over the catalogue scopes (shipped vs
   * build tooling): column headers, the not-shipped intro and the one-line
   * roles. The 27 `about.lib*Role` lines follow the catalogue's order. */
  'about.librariesHeading': 'Libraries',
  'about.librariesRuntimeHeading': 'In the app',
  'about.librariesBuildHeading': 'Build and development',
  'about.librariesBuildIntro':
    'These build and verify the bundle — they never run in your browser.',
  'about.libColumnLibrary': 'Library',
  'about.libColumnVersion': 'Version',
  'about.libColumnRole': 'What it does here',
  'about.libColumnCopyright': 'License and copyright',
  'about.libColumnLicense': 'License',

  /** The shipped libraries' roles (runtime scope, catalogue order). */
  'about.libReactRole': 'Renders the interface.',
  'about.libReactDomRole': 'Connects React to the browser DOM.',
  'about.libSchedulerRole': 'Schedules the rendering work React hands it.',
  'about.libZustandRole': 'Keeps the app state in small separate stores.',
  'about.libTrysteroRole':
    'Introduces peers over public Nostr relays and carries the WebRTC rooms.',
  'about.libTrysteroCoreRole': 'The peer-to-peer engine under the Nostr strategy.',
  'about.libNobleSecp256k1Role': 'Signs Nostr events (Schnorr signatures over secp256k1).',
  'about.libQrcodeGeneratorRole': 'Produces the invite QR matrices.',
  'about.libJsqrRole': 'Decodes the verification QR from camera frames.',

  /** The build and development tooling's roles (build scope, catalogue
   * order; the About tab does not render these — but every key still
   * resolves, so a catalogue rename cannot point at dead copy). */
  'about.libViteRole': 'Builds the production bundle.',
  'about.libVitePluginReactRole': 'Teaches the bundler the React fast refresh.',
  'about.libTypescriptRole': 'Typechecks the sources.',
  'about.libTailwindcssRole': 'Generates the utility styles.',
  'about.libTailwindcssViteRole': 'Wires Tailwind into the build.',
  'about.libEsbuildRole': 'Transpiles and minifies code during the build.',
  'about.libVitestRole': 'Runs the test suite.',
  'about.libTestingLibraryReactRole': 'Renders the components under test.',
  'about.libTestingLibraryJestDomRole': 'Provides the DOM matchers the tests assert with.',
  'about.libJsdomRole': 'Simulates a browser for the tests.',
  'about.libEslintRole': 'Lints the sources.',
  'about.libTypescriptEslintRole': 'Brings TypeScript rules to the linter.',
  'about.libEslintPluginReactHooksRole': 'Enforces the rules of React hooks.',
  'about.libEslintPluginReactRefreshRole': 'Validates the fast-refresh boundaries.',
  'about.libGlobalsRole': 'Supplies the environment globals the linter checks against.',
  'about.libPrettierRole': 'Formats the code.',
  'about.libTypesReactRole': 'Type definitions for React.',
  'about.libTypesReactDomRole': 'Type definitions for react-dom.',

  /** Build identity (issue #384) — the facts vite.config.ts bakes from git
   * (`__GRITOS_BUILD_INFO__`; the sidebar's BuildStamp shows the same
   * facts in the shell's bottom-left corner). Only the labels translate:
   * the values are raw facts, and a build with no git facts omits the
   * whole section — never a placeholder. */
  'about.buildHeading': 'This build',
  'about.buildVersionLabel': 'Deployed version',
  'about.buildCommitLabel': 'Commit',

  /** License notice — the shared permission text renders verbatim from the
   * catalogue (`MIT_PERMISSION_TEXT`); only the intro and gritos' own line
   * translate. Since issue #392 the intro states the one Apache-2.0
   * exception (jsqr) honestly instead of claiming an all-MIT bundle. */
  'about.licenseHeading': 'License',
  'about.licenseIntro':
    'Every library above ships under the MIT license, with one exception: the QR scanner (jsqr) is Apache-2.0-licensed. Both grants are printed below.',
  'about.licenseOwnLine':
    'gritos itself is licensed under the MIT License — Copyright (c) 2026 Julián Garcia Tuñón.',

  /** Project links — the three base URLs, each with a discernible name. */
  'about.linksHeading': 'Project links',
  'about.linksRepository': 'Source repository',
  'about.linksSecurity': 'Security policy',
  'about.linksLicense': 'License',

  // -------------------------------------------------------------------------
  // chat — the chat header/composer: the §10.3 connection-status templates,
  // the network banners (RNF-07, issue #43, issue #125) and the password-room
  // not-found status (§10.3/RF-05, routed through errors.roomNotFound).
  // -------------------------------------------------------------------------

  /**
   * §10.3 header status: searching with no peers discovered yet. Audit H4 —
   * the visible line is human-first; the technical "on the Nostr relays"
   * disclosure moved to the status dot's tooltip
   * (`chat.statusSearchingDetail`), one hover away.
   */
  'chat.searchingStatus': 'Looking for people…',
  /** §10.3 transition state: peers discovered, no DataChannel yet (2–6 s). */
  'chat.connectingStatusOne': 'Found {count} person — connecting…',
  'chat.connectingStatusOther': 'Found {count} people — connecting…',
  /**
   * §10.3 connected: at least one active DataChannel. The count is the OTHER
   * people in the room, so "with you" keeps it honest ("N people here" would
   * read as including the local user).
   */
  'chat.connectedStatusOne': 'Connected · {count} person with you',
  'chat.connectedStatusOther': 'Connected · {count} people with you',

  /**
   * RNF-07 — text of the non-blocking banner shown at the top of the chat
   * area while any active room sits in the `error` state (§10.3 wording).
   * Audit H4 — the jargon-free first clause names what failed in human
   * terms; the second keeps the honest, actionable disclosure. Audit I1 —
   * "relays" is the ONE user-facing discovery term: it matches the status
   * line's "Nostr relays" wording and the Settings Network tab labels
   * ("Custom relays" / "Add relay"), so the instruction stays followable.
   */
  'chat.networkErrorBanner':
    "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",

  /**
   * Issue #125 — subtle hint riding the header status dot while a room
   * latched the peerless state: the §10.3 heuristic expired over REACHABLE
   * trackers with zero peers, so the room stays `searching` (an empty room
   * is not a broken network) and this says so without the error banner's
   * wording.
   */
  'chat.peerlessHint': 'No one here yet — the room may be empty',

  /**
   * Audit H4 — the plain `searching` dot's tooltip: the technical detail
   * the visible status line dropped ("on the Nostr relays") survives here,
   * on demand, one hover away. The peerless latch overrides it with
   * `chat.peerlessHint` (the more urgent nuance wins the tooltip).
   */
  'chat.statusSearchingDetail': 'Looking for people on the Nostr relays…',

  /**
   * Issue #43 — text of the non-blocking banner shown at the top of the chat
   * area when the page runs outside a secure context (plain HTTP on a LAN IP):
   * Web Crypto and WebRTC are unavailable, so the #lobby auto-join is skipped
   * up front instead of rejecting silently. The '(insecure context)' phrasing
   * matches the onboarding error.
   */
  'chat.insecureContextBanner':
    'Could not connect — WebRTC and encryption require HTTPS or localhost (insecure context). See the README for serving the app over HTTPS.',

  /**
   * Issue #291 — the direct-mode indicators (Tasks 4–5 render these): the
   * header chip shown while the mode parks the relays (`directChip` visible
   * label, `directChipAria` its accessible name/title), and the calm,
   * neutral peer-lost banner that replaces the red network banner while the
   * mode is on and the active room runs peerless (R5 — a disconnection the
   * user chose is never a network error), with its re-enable action.
   */
  'chat.directChip': 'Direct',
  'chat.directChipAria': 'Direct mode: relays disconnected. You only talk with your current peers.',
  'chat.directPeerLostBanner':
    'Direct mode: relays are off and nobody is connected. Re-enable relays to find people again.',
  'chat.directPeerLostReenable': 'Re-enable relays',

  /**
   * Issue #295 — the network-diagnostics copy (Tasks 4–5 render these): the
   * per-room transport fact riding the header status line (`linkDirect`/
   * `linkRelay`/`linkMixed`, also reused by the Network tab's live-status
   * room rows), the blocked dot fragment (`statusIceBlocked`, the spinner
   * shape kept) and its tooltip (`iceBlockedTooltip`), the calm blocked
   * banner's two variants discriminated by the library's `turnConfigured`
   * flag (R8 — plumbed, not inferred), and the banner's add-TURN action.
   * The banner's manual-connect action reuses `wizard.bannerShortcut` — no
   * new key here.
   */
  'chat.linkDirect': 'direct P2P',
  'chat.linkRelay': 'via TURN',
  'chat.linkMixed': 'direct + TURN',
  'chat.statusIceBlocked': 'connection attempts failing',
  'chat.iceBlockedTooltip':
    'People are found but the connections keep failing — your network may block direct P2P (CGNAT or firewall).',
  'chat.iceBlockedBannerNoTurn':
    'People are being found, but the connections keep failing — your network may block direct P2P (CGNAT or corporate firewall). Adding a TURN server usually fixes it.',
  'chat.iceBlockedBannerWithTurn':
    "People are being found, but the connections keep failing — check your TURN server's URLs and credentials in Settings → Network.",
  'chat.iceBlockedAddTurn': 'Add a TURN server',

  /**
   * Issue #301 — the silent-recovery fragment (Tasks 2 render these): while
   * a `searching` room latches the network-recovery flag (`netRecovering`,
   * the browser fired `offline`), the dot keeps its spinner — it IS still
   * trying — and swaps its accessible name for `statusNetRecovering` with
   * the honest tooltip sentence (`netRecoveringTooltip`). The banner slot
   * renders nothing NEW for a recovering room (the red banner keeps meaning
   * "relays unreachable"); the slot priority reads
   * error > iceBlocked > netRecovering > peerless.
   */
  'chat.statusNetRecovering': 'Reconnecting…',
  'chat.netRecoveringTooltip':
    'Your connection just dropped or switched — gritos re-checks this room automatically once it is back.',

  /**
   * Issue #386 (task 3) — the room-mode convergence hint: one calm sentence
   * naming the FACT only (someone joined this swarm from a different room
   * mode and was blocked locally), no protocol details, no derivation talk —
   * the iceBlocked copy's register. `modeMismatchDismiss` is the dismiss
   * button's accessible name (the `common.dismissNotice` mold, specialized).
   */
  'chat.modeMismatchBanner':
    'Someone joined from an incompatible room mode. They have been blocked for your safety.',
  'chat.modeMismatchDismiss': 'Dismiss the incompatible-room-mode notice',

  /**
   * Issue #386 (task 6) — the persistent chat-header mode badge. The visible
   * word follows the join popover's segments verbatim (Public/Private reuse
   * onboarding.roomModePublic/roomModePrivate; Sealed is
   * sidebar.sealedRoomLabel), so no surface renames a mode. Each `*Title`
   * is the mode's honest one-line contract — the badge's title AND its
   * accessible name (role="img", the DirectModeChip/lock-marker pattern;
   * never aria-hidden: the mode is metadata the popover already announces).
   * Copy notes: no «swarm» in visible strings (audit I4); the mode words
   * stay apart — private = encrypted (the settings.encryptedRoomHint
   * family), sealed = sealed (the sidebar.sealedRoomHint family).
   */
  'chat.modeBadgePublic': 'Public',
  'chat.modeBadgePrivate': 'Private',
  'chat.modeBadgeSealed': 'Sealed',
  'chat.modeBadgePublicTitle': 'Anyone who knows or guesses the name can join.',
  'chat.modeBadgePrivateTitle':
    'Messages travel encrypted under a password — only people who entered it can read them.',
  'chat.modeBadgeSealedTitle': 'The room is findable by name; the messages stay sealed under the password.',

  /**
   * Issue #396 (task 3) — the persistent one-line mode legend under the
   * header (the #386 badge was reported as too small to be noticed): each
   * sentence names the mode AND states its honest meaning — the same
   * contracts the `chat.modeBadge*Title` tooltips carry, spelled out as a
   * visible line. A status line, not a banner: always visible while a room
   * is active, no dismissal, calm wording. The legend derives from the same
   * `roomModeBadge` precedence as the badge (sealed beats a malformed
   * `hasPassword` marker), so the two can never disagree.
   */
  'chat.modeLegendPublic': 'This room is public: anyone who knows or guesses its name can join.',
  'chat.modeLegendPrivate':
    'This room is private: messages travel encrypted under the password — only people who entered it can read them.',
  'chat.modeLegendSealed':
    'This room is sealed: the room is findable by name, messages stay sealed under the passphrase.',

  /**
   * Issue #389 (task 2) — the session topic line's marker prefix, rendered
   * before the truncated topic value in the room header (a status line like
   * the #396 mode legend above, same calm `text-xs text-muted` register).
   * The topic TEXT itself is peer content — never localized, rendered
   * verbatim — and rides the line's `title` AND accessible name in full, so
   * truncation loses nothing. Room-only: topics are a room concept, so
   * DmHeader never renders this.
   */
  'chat.topicLabel': 'Topic:',

  /**
   * Phase 3 — the header/composer inline chrome: sidebar toggle (header +
   * DmHeader twin), share affordance (issue #41), room-status dot a11y
   * labels (§10.1), the composer (RF-03), the password-recovery offer
   * (issue #41/§10.3) and the RNF-07 banner chrome.
   */

  /** ☰ toggle (ChatHeader AND DmHeader — one wording). */
  'chat.toggleSidebarAria': 'Show or hide the sidebar',
  'chat.toggleSidebarTitle': 'Show or hide the sidebar (Ctrl/Cmd+B)',

  /** Issue #425 (task 5) — contextual Participants panel/drawer chrome. */
  'chat.participantsToggleAria': 'Participants ({count})',
  'chat.participantsPanelLabel': 'Participants',
  'chat.participantsCloseAria': 'Close participants',

  /**
   * Audit E2 — the compact header room switcher, rendered only while the
   * desktop sidebar is collapsed. The trigger's accessible name and
   * tooltip (the aggregated unread total is appended at render time
   * through the shared `common.unreadCount` plural pair), the menu's
   * accessible label and the menu's empty state (no active rooms or DM
   * channels to switch to).
   */
  'chat.switcherTriggerAria': 'Switch room or direct message',
  'chat.switcherMenuLabel': 'Rooms and direct messages',
  'chat.switcherEmpty':
    'No open rooms or direct messages yet — join one from the sidebar (Ctrl/Cmd+B).',

  /**
   * Audit E3 — the Ctrl/Cmd+K quick switcher modal: the dialog's accessible
   * name, the filter input's accessible name and placeholder, and the
   * no-match empty state ({query} carries the trimmed filter text). With
   * nothing open at all, the empty state reuses `chat.switcherEmpty`.
   */
  'chat.quickSwitcherLabel': 'Quick switcher',
  'chat.quickSwitcherInputAria': 'Filter rooms and direct messages',
  'chat.quickSwitcherPlaceholder': 'Filter rooms and messages…',
  'chat.quickSwitcherNoMatch': 'No rooms or messages match "{query}"',

  /** Issue #41 — share affordance: button accessible name, the Web Share
   * sheet title ({name} is the room name; 'gritos' is the brand, kept) and
   * the clipboard-fallback feedback. */
  'chat.shareRoomAria': 'Share room',
  'chat.shareTitle': 'Room #{name} on gritos',
  'chat.linkCopied': 'Link copied',

  /** StatusDot a11y labels per §10.3 room status (resolve at render). */
  'chat.statusSearching': 'looking for people',
  /**
   * Audit H1 — StatusDot accessible name while a peerless room stays
   * `searching` (the issue #125 hint latched): the "may be empty" nuance
   * rides the dot's accessible name/title instead of stacking a second
   * alarm line under the status text. One template per locale; audit H4
   * humanized the pinned wordings, keeping the composition intact.
   */
  'chat.statusSearchingPeerless': 'looking for people — the room may be empty',
  'chat.statusConnected': 'connected',
  /** Audit H4 — generic dot label (the header's error dot carries the full §10.3 sentence via `errorDetail` instead). */
  'chat.statusError': 'connection problem',
  /**
   * Audit E1 — the visible header status line while a public room sits in
   * the `error` state: a SHORT label, because the §10.3 sentence
   * (`chat.networkErrorBanner`) would repeat the NetworkErrorBanner below
   * verbatim. The banner keeps owning the detail; the header dot's
   * tooltip/accessible name carries the full sentence instead.
   */
  'chat.statusErrorShort': 'Connection problem',

  /** Composer (RF-03): form/textarea accessible names; the counter
   * (`{length}/{cap}`) stays literal data. Audit D12 —
   * `chat.queuedHint` ('Queued until connected…') was removed together with
   * its render: one static note had to cover a healthy empty room, the
   * connecting-with-peers handshake and a real network error, and read as a
   * permanent error in the first. The state already lives in the header
   * status line, the feed's empty-state narrative (D11) and the per-row
   * queued markers (D9); the DM disconnected/legacy hints keep their accent.
   * Issue #346 — `chat.markdownHint` and the «(Markdown)» placeholder
   * advertising (`chat.messagePlaceholderPlain`) were removed with their
   * render: the placeholder is the plain copy everywhere. */
  'chat.composerLabel': 'Message',
  'chat.messageAria': 'Write a message',
  'chat.messagePlaceholder': 'Message…',
  /**
   * Audit D15 — the composer's helper line in the 'newline' Enter mode:
   * names the send paths (Ctrl/Cmd+Enter, plus the always-visible Send
   * button) that replace plain Enter. Issue #346 — it is the only helper
   * text the bar renders: in 'send' mode the slot stays empty (the
   * always-on Markdown hint was removed).
   */
  'chat.enterNewlineHint': 'Ctrl/Cmd+Enter sends · Shift+Enter adds a line break',

  /**
   * Issue #346 (task 2) — the composer's floating Markdown help: the helper
   * bar's toggle (accessible name and tooltip are the same phrase) and the
   * non-modal cheat-sheet panel's accessible label. The eight row keys
   * translate ONLY the effect descriptions — the syntax column stays literal
   * markdown text (it is the thing being taught) and is rendered by
   * ChatInput straight from its row table. Calm register; the panel lists
   * exactly the parser's subset (src/lib/markdown/parse.ts), nothing more.
   */
  'chat.markdownHelpToggle': 'Markdown help',
  'chat.markdownHelpPanelLabel': 'Markdown formatting',
  'chat.markdownHelpBold': 'Bold text',
  'chat.markdownHelpItalic': 'Italic text',
  'chat.markdownHelpCode': 'Inline code',
  'chat.markdownHelpFence': 'Code block, kept verbatim',
  'chat.markdownHelpLink': 'Link (http/https only)',
  'chat.markdownHelpAutolink': 'A bare URL becomes a link',
  'chat.markdownHelpMention': 'Highlights that person',
  'chat.markdownHelpBreak': 'Starts a new line',

  /**
   * Issue #349 (task 2) — the composer's collapsible TTL picker: the timer
   * icon button that reveals the native expiry select (accessible name and
   * tooltip are the same phrase). The wording reuses the revealed select's
   * own `common.ttlSelectLabel` vocabulary, so the trigger and the control
   * it opens can never disagree.
   */
  'chat.ttlToggle': 'Message expiry',

  /**
   * Audit D13 — accessible name of the composer's @-mention popup (the
   * second inline listbox: the slash-popup pattern over the conversation
   * roster — the room's peers or the DM peer; never the user's own nick).
   */
  'chat.mentionPopupLabel': 'Mention suggestions',

  /**
   * Audit D14 — accessible name and tooltip of a code block's copy button:
   * the clipboard receives the block's raw source (what the wire carried),
   * and the shared H2 toast confirms (`common.copied`) or honestly reports
   * a denied clipboard (`common.copyFailed`) — the copy-message pattern.
   */
  'chat.copyCode': 'Copy code',

  /** Password-recovery offer over a not-found room (issue #41, RF-05). */
  'chat.joinWithPasswordLabel': 'Join with password',
  'chat.passwordJoinPrompt': 'If the room has a password, join with it:',

  /**
   * Issue #294 — the sealed-room deep-link copy (Task 5 renders these): the
   * prompt shown BEFORE any connection when a flagged (&s=1) share link
   * opens — the room's password is asked up front, strictly better than the
   * password room's deep link (which joins an empty swarm and only then
   * offers the recovery form above) — and the dismissible inline hint for a
   * wrong-password join (the sealed swarm is public by design, so the join
   * succeeds: sealed rows render as placeholders and this calm hint — never
   * a blocking error — points to re-entering the password). The passphrase
   * row itself reuses the password-room keys verbatim
   * (sidebar.roomPassword*, sidebar.show/hidePasswordAria,
   * settings.emptyRoomPassword) — no re-wording of load-bearing strings.
   */
  'chat.sealedDeepLinkPrompt':
    'The messages of this room are sealed: enter the room password to join and read them.',
  'chat.sealedWrongPassphraseHint':
    'Your password is not opening the sealed messages: check it and enter it again.',

  /**
   * Issue #386 (task 4, GAP B) — the public-branch disclosure for a
   * NAME-ONLY '#room' deep link: the link never carries the password
   * (RF-05), so the join lands in the public derivation branch even when
   * the sender meant a private room — and a populated public namesake
   * looks exactly like the private room that was expected. One calm
   * sentence naming the fact and the way out ({name} carries the
   * RF-02-normalized linked name, the `chat.roomFeedLabel` interpolation):
   * `linkedPublicJoinOpenForm` mounts the password-recovery section above
   * regardless of the room's status, `linkedPublicJoinDismiss` is the
   * dismiss button's accessible name (the `common.dismissNotice` mold,
   * specialized, like `chat.modeMismatchDismiss`).
   */
  'chat.linkedPublicJoinBanner':
    'You joined #{name} as a public room. If you expected a private (password) room, open the password join form below.',
  'chat.linkedPublicJoinOpenForm': 'Password join form',
  'chat.linkedPublicJoinDismiss': 'Dismiss the public-room notice',

  /**
   * Issue #396 (task 2) — the same-name coexistence hint: a KEYED join
   * (password or sealed) resolved while an ACTIVE PUBLIC room of the same
   * name stayed joined, so the session holds two same-named rooms whose
   * sidebar rows read identically. One calm sentence naming the fact and
   * the way out ({name} carries the shared normalized name, the
   * `chat.roomFeedLabel` interpolation; {mode} reuses the header badge's
   * `chat.modeBadge*` word for the ACTIVE keyed room, so the banner and the
   * badge it sits under can never disagree): `sameNameTwinLeave` is the
   * leave button's visible label (verb-first; the click is the explicit
   * user action — the leave is never automatic), `sameNameTwinLeaveAria`
   * its accessible name (spells out which room the press exits),
   * `sameNameTwinDismiss` the ✕'s accessible name and tooltip (the
   * `common.dismissNotice` mold, specialized, like
   * `chat.linkedPublicJoinDismiss`).
   */
  'chat.sameNameTwinBanner':
    'You are in two rooms named #{name}: this one is {mode}; the other is the public one joined earlier.',
  'chat.sameNameTwinLeave': 'Leave public #{name}',
  'chat.sameNameTwinLeaveAria': 'Leave the public room #{name}',
  'chat.sameNameTwinDismiss': 'Dismiss the same-name room notice',

  /** Room feed accessible name (MessageFeed label; {name} stays literal). */
  'chat.roomFeedLabel': 'Messages in #{name}',

  /**
   * Audit E9 — the empty-layout state is actionable: this muted hint sits
   * above a «Join a room» primary CTA (opening the inline join form) and
   * the suggested rooms as direct-join buttons. Touch-appropriate on
   * purpose: no keyboard-shortcut references — the old hint sent touch
   * users to Ctrl/Cmd+B, a combo a phone will never press. The mobile
   * drawer's accessible name follows.
   */
  'chat.noActiveRoomHint': 'No active room yet. Pick a suggested room or join one by name.',
  'chat.noActiveRoomJoinCta': 'Join a room',
  'chat.sidebarDrawerLabel': 'Sidebar',

  /** Audit B6 — the drawer header ✕: the panel's first in-drawer close control. */
  'chat.sidebarDrawerClose': 'Close sidebar',

  /** RNF-07 banner chrome: the region label and the settings shortcut. */
  'chat.networkStatusAria': 'Network status',
  'chat.openSettings': 'Open settings',

  /** Own-message receipt markers (✓/✓✓) accessible labels. */
  'chat.receiptDelivered': 'delivered',
  'chat.receiptPending': 'sent, pending receipt',

  /**
   * Issue #298 (spec RF-04) — the muted receipt-window marker of an own DM
   * still `'sent'` past `DM_RECEIPT_WINDOW_MS`: the ✓ glyph stays (the
   * message WAS handed to the transport) and `receiptUnconfirmed` is the
   * visible lowercase fragment beside it (copy-style rule 4, the receipts
   * "delivered" family), while `receiptUnconfirmedAria` is the span's
   * aria-label and title — "sent but never confirmed", neither an error nor
   * a loss claim. Non-latching: a late receipt still flips the row to ✓✓
   * (the cue renders only while the status is 'sent', the `queued`
   * discipline).
   */
  'chat.receiptUnconfirmed': 'not confirmed',
  'chat.receiptUnconfirmedAria': 'Sent — not confirmed yet',

  /**
   * Issue #388 (task 4) — the quoted context line of a reply row
   * (MessageItem, above the body): `quoteGoTo` is the jump button's
   * accessible name and tooltip (shown only while the original message is
   * still in the feed's in-memory window), and `quoteUnavailable` is the
   * honest fallback line for a reply that lost BOTH its original and its
   * shipped excerpt — lowercase like the receipts family (copy-style rule
   * 4), a state description rather than a sentence.
   */
  'chat.quoteGoTo': 'Go to the replied message',
  'chat.quoteUnavailable': 'original message no longer available',

  // -------------------------------------------------------------------------
  // feed — system lines, separators and empty states (RF-03/RF-06, §10.4).
  // Local-only lines (mute, separators) are never sent over the wire.
  // -------------------------------------------------------------------------

  /** RF-03 — separator shown when the 500-message cap has trimmed history. */
  'feed.fifoSeparator': '— earlier messages discarded —',
  /**
   * Issue #96 — local separator for TTL messages the expiry sweep has removed
   * from this feed. Mirrors the FIFO separator: one line above the history,
   * memory-only; the count accumulates for the feed's lifetime (same latched
   * semantics as the FIFO trim flag).
   */
  'feed.expiredSeparatorOne': '— {count} expired message —',
  'feed.expiredSeparatorOther': '— {count} expired messages —',
  /**
   * Issue #102 — local separator above history recovered through opt-in
   * history gossip. Exact issue string, no count: it labels PROVENANCE (these
   * rows are a peer's replay, not live arrivals), not a quantity. Latched per
   * feed like the FIFO/expired lines, memory-only, never sent over the wire.
   * FROZEN verbatim by tests/historyGossipDocs.test.ts.
   */
  'feed.recoveredSeparator': '— messages recovered from peers —',
  /**
   * Issue #153 — visible per-row provenance marker on recovered rows (they
   * ride the separator AND carry this badge): a replayed row's author
   * attribution (`from`/`nick`) is whatever the sharing peer declared, so the
   * badge keeps a forged attribution from passing as an ordinary row of the
   * peer it names. The badge is the visible text; the title (tooltip +
   * accessible description) states why.
   */
  'feed.recoveredRowBadge': 'recovered',
  'feed.recoveredRowNote':
    'Replayed from a peer’s shared history: the author attribution is unverified',

  /**
   * Audit D7 (P1) — the timer badge on a row carrying `expiresAt`: the
   * span's aria-label and title (tooltip + accessible description) state
   * WHEN the message will vanish — the expiry's absolute local HH:MM, the
   * same clock render as the row time ({time} stays literal data). The
   * icon inside is the aria-hidden TimerIcon; no countdown (the audit's
   * optional extra) is built here.
   */
  'feed.ttlRowHint': 'Disappears at {time}',

  /**
   * Audit D9 (P2) — the pending marker of a queued own message (appended
   * while the room was still searching, envelope parked in the manager's
   * pendingChats queue): `queuedLabel` is the visible muted text next to the
   * hollow clock glyph, `queuedAria` is the marker span's aria-label and
   * title — distinct from the ✓ receipt's delivered/pending labels, since
   * the message has not been sent to anyone yet. Cleared by the manager's
   * flush (markQueuedSent), after which the ordinary receipt renders.
   */
  'feed.queuedLabel': 'Queued',
  'feed.queuedAria': 'Queued — not sent yet',

  /**
   * Issue #405 (task 4) — the DM variant of the per-row sealed badge
   * (MessageItem's metadata row): the span's aria-label and title over the
   * aria-hidden lock glyph. DM rows speak the E2EE fact — every DM's
   * content travels under the v3 sealed derivation. The room variants reuse
   * the room-header mode badge tooltips verbatim
   * (`chat.modeBadgePrivateTitle` / `chat.modeBadgeSealedTitle`) — one
   * vocabulary per context, no wording fork; public-room rows carry no
   * badge at all. Wording aligned with the established E2EE family
   * (`files.encStateSealed`), minus that key's trailing period: a badge
   * label, not a sentence.
   */
  'feed.sealedRowDm': 'End-to-end encrypted',

  // Empty states (M6, spec §10.4 — discrete).
  /**
   * Empty room feed (RF-02). Audit H1 — the default first-run state (empty
   * `#lobby`, still searching) reads as a calm narrative, not a problem:
   * being first is normal, and the invitation to share the room name is the
   * same ask as before, folded into one line.
   */
  'feed.emptyRoom': "You're the first one here — share the room name so people can join.",
  /**
   * Audit D11 — the discovery sentence of the room empty-state block: ONE
   * factual line on how joining works (serverless P2P — the link IS the
   * room), so the two CTAs below it read as the natural next step rather
   * than a workaround.
   */
  'feed.emptyRoomDiscovery':
    "Gritos has no server — anyone who opens this room's link joins directly.",
  /** Audit D11 — the empty room's two CTAs (the header's share/QR seam). */
  'feed.emptyRoomShareCta': 'Share link',
  'feed.emptyRoomQrCta': 'Show QR',
  /** Empty DM feed (RF-04): the conversation exists but has no messages yet. */
  'feed.emptyDm': 'No messages yet. Write the first one.',
  /** Empty *Direct messages* section (RF-04): no open DM channels. Audit
   * C7 — short helper sentence, so it wraps to two lines in the 256px
   * sidebar instead of three. */
  'feed.emptyDmList': 'No direct messages yet. Open a peer’s menu to start one.',
  /** Empty *Recents* section (RF-02): nothing remembered yet. */
  'feed.emptyRecents': 'No recent rooms yet.',

  /** RF-06 — system feed lines for peer joins/leaves. */
  'feed.joinLine': '— {nickname} joined —',
  'feed.leaveLine': '— {nickname} left —',

  /**
   * Issue #95 — local-only feed lines for a UI mute/unmute of a peer (never
   * sent over the wire). The @-prefixed nickname identifies the affected
   * identity; it is display text, not a mention.
   */
  'feed.muteLine': '@{nickname} was muted',
  'feed.unmuteLine': '@{nickname} is no longer muted',

  /**
   * Typing indicator line (RF-03): one known nick → 'nick is typing…',
   * several → 'N people are typing…', none → null (bar hidden).
   */
  'feed.typingOne': '{nickname} is typing…',
  'feed.typingOther': '{count} people are typing…',

  /** Floating new-messages button label (RF-03: '↓ N new messages'). */
  'feed.newMessagesOne': '↓ {count} new message',
  'feed.newMessagesOther': '↓ {count} new messages',

  /**
   * Audit D6 (P2) — day-separator labels between rows of different local
   * calendar days. Older days use the short date builder (lib/feed's
   * `daySeparatorLabel`), which — like the whole i18n runtime — avoids
   * `Intl` by design: a day-first 'day month' shape ('5 Dec') with the year
   * appended only when it differs from the current one. The short month
   * names get their own keys, so en/es parity stays compile-enforced.
   */
  'feed.dayToday': 'Today',
  'feed.dayYesterday': 'Yesterday',
  /** Audit D6 — short month names for day-separator dates ('5 Dec'). */
  'feed.monthJan': 'Jan',
  'feed.monthFeb': 'Feb',
  'feed.monthMar': 'Mar',
  'feed.monthApr': 'Apr',
  'feed.monthMay': 'May',
  'feed.monthJun': 'Jun',
  'feed.monthJul': 'Jul',
  'feed.monthAug': 'Aug',
  'feed.monthSep': 'Sep',
  'feed.monthOct': 'Oct',
  'feed.monthNov': 'Nov',
  'feed.monthDec': 'Dec',

  /**
   * Audit D6 (P2) — the unread divider rendered before the first unread row
   * of a feed opened with unread > 0 (the position is captured in the store
   * BEFORE the badge clears — see `lastReadCount`). Accent variant of the
   * day separators; `role="separator"` plus this text keep it sensible to
   * assistive tech.
   */
  'feed.unreadDivider': 'New messages',

  /**
   * RF-05 — placeholder stored/rendered when a room chat arrives encrypted
   * and cannot be opened (theoretical no-key/derivation-collision case): the
   * raw ciphertext must NEVER reach the feed as text.
   */
  'feed.encryptedPlaceholder': '🔒 encrypted message',

  // -------------------------------------------------------------------------
  // dm — direct-message surfaces (RF-04, TOFU/issue #22, compat gates #93/#298).
  // -------------------------------------------------------------------------

  /** RF-04 — header state when the peer shares no active room anymore. Also
   * the manual wizard's drop text (§12.2, RF-04 vocabulary) — one wording. */
  'dm.peerDisconnected': 'The peer has disconnected',

  /**
   * Issue #93 (spec §12.1) — composer hint when the connected peer runs a
   * legacy build (no session-ephemeral `ephkeys` announce): DMs are
   * impossible until it updates, and the honest state replaces the silent
   * message loss of the mixed-version degradation. FROZEN WORDING: quoted
   * verbatim in docs/spec.md (§9.2 migration note and §12.1 deviation 2).
   */
  'dm.legacyPeer': 'This peer runs an older version without per-session encrypted DMs',

  /**
   * Issue #298 task 4 (spec §12.1) — composer hint for the OTHER blocked
   * compat state: the peer's app is outdated in a way the legacy state
   * cannot describe — it announces a DM format version foreign to ours
   * (e.g. a #138-era v3 build against our v4), so every DM would die
   * silently at the §7.3 `v` gate in both directions. Actionable and
   * honest: their app is the thing to fix, the way out is theirs (reload
   * or update) — never a crypto error. Distinct from `dm.legacyPeer`;
   * exactly one of the two renders in the composer bar.
   */
  'dm.incompatiblePeer':
    'This peer runs an outdated app that cannot open our DMs — ask them to reload or update.',

  /**
   * Issue #405 (task 3) — composer hint for the cold gate-announcing target:
   * the peer announced the contacts-only `dmGate` caps bit and no contact
   * channel exists yet, so this send would be dropped whole and silently by
   * their receiver gate (task 2) — the composer blocks it and names the
   * REAL ways in, each an actual contact path of the gate (their knock
   * consent, an out-of-band verified exchange — which creates a manual
   * channel — or a room conversation they reply in, whose reply materializes
   * their-side channel). Rides the one blocked-status slot; a
   * formatIncompatible verdict keeps precedence (its fix is the
   * precondition anyway).
   */
  'dm.gatedPeer':
    'This peer only accepts direct messages from their accepted contacts — open a channel first (their knock consent, a verification, or a room conversation they reply in).',

  /**
   * Audit G2 (issue #267) — the verified state of a fingerprint; since
   * issue #348 it is the ✓ mark's TOOLTIP on the fingerprint row, not a
   * rendered line (the string is unchanged). The `dm.keyChangedWarning`
   * ALWAYS outranks it (a verified pin whose live key rotated still shows
   * only the warning).
   */
  'dm.verifiedNotice': 'You marked this fingerprint as verified',
  /**
   * Audit G2 — the "Mark as verified" control (DM header). Since issue #348
   * it is the icon-only ✓ riding the fingerprint row: this key stays the
   * control's accessible name (the action), while the compare guidance
   * lives in `dm.markVerifiedHint`, the tooltip.
   */
  'dm.markVerified': 'Mark as verified',
  /**
   * Issue #348 (task 1, RF-04) — the verify control's tooltip: the compare
   * guidance that used to be an always-visible notice line, rendered since
   * task 2 on the icon-only ✓ control riding the fingerprint row.
   */
  'dm.markVerifiedHint': 'Mark this fingerprint as verified after comparing it with your contact.',
  /** Audit G2 — accessible name of the ✓ mark on the fingerprint row. */
  'dm.verifiedAria': 'Fingerprint verified',
  /**
   * Audit G2 — the disconnected composer status is no longer a dead end:
   * it names BOTH ways back (a shared room again, or a manual DM) instead
   * of restating the block. The manual-DM path is wired by the companion
   * button below.
   */
  'dm.disconnectedHint':
    'You share no room with this peer right now. Reopen this conversation when you are both in a shared room again, or start a manual DM.',
  /** Audit G2 — the composer action next to the hint: opens the contact flow. */
  'dm.manualDmAction': 'Start a manual DM',

  /**
   * Issue #22 — TOFU divergence warning: the peer's live fingerprint differs
   * from the pinned first-seen one. Advisory only (messages keep flowing);
   * the hint tells the user what to do about it.
   */
  'dm.keyChangedWarning': '⚠ The fingerprint changed since your last verification',
  'dm.keyChangedHint':
    'The peer may have reinstalled the app or could be an impersonation: verify their identity through another channel before trusting them.',

  /** Accessible label of the DM message feed. */
  'dm.feedLabel': 'Direct messages with {peerNick}',

  /**
   * Phase 3 — the peer menu (PeerList) and the DmList disconnected chrome.
   * The ⚠ rotation warning line collapses onto `dm.keyChangedWarning`.
   */
  'dm.directMessageAction': 'Direct message',
  'dm.copyFingerprint': 'Copy fingerprint',
  'dm.fingerprintCopied': 'Fingerprint copied.',
  /** DmList row tooltip while the peer is away — the `dm.peerDisconnected`
   * wording plus the history-retention clause. */
  'dm.peerDisconnectedHistory': 'The peer has disconnected — the history remains',

  /**
   * Audit I3 (spec §10.10) — the DmList channel-kind markers: the frozen
   * English literals '(no room)' (manual, §12.2) and '(global)' (global,
   * §12.5) became the shared DmChannelMark glyphs (chain link / globe) and
   * these translated strings. The aria key names the mark for screen
   * readers; the title key is the pointer tooltip with the fuller clause.
   * Rendered by DmList and the collapsed-header RoomSwitcher alike.
   */
  'dm.manualMarkAria': 'Manual DM — no shared room',
  'dm.manualMarkTitle': 'No shared room — direct conversation created manually via invitation',
  'dm.globalMarkAria': 'Global DM channel — no shared room',
  'dm.globalMarkTitle':
    'No shared room — direct conversation opened by fingerprint through the global channel (opt-in)',

  // -------------------------------------------------------------------------
  // dm.qrVerify — the two-pane QR verify modal (issue #392, task 2): the
  // out-of-band fingerprint check where both sides show and scan each
  // other's contact code. Trust copy lives at the privacy-disclosure bar —
  // the local-processing line is pinned verbatim in tests/qrVerifyModal.
  // -------------------------------------------------------------------------

  /** The dialog's accessible name AND visible title — both name the peer. */
  'dm.qrVerify.dialogLabel': 'Verify {nick} with a QR code',
  /** The ✕ button's accessible name (Esc/backdrop are the other close paths). */
  'dm.qrVerify.closeAria': 'Close the verification dialog',

  // The DmHeader entry (issue #392, task 3): the accessible name states the
  // ACTION (the dm.markVerified mold); the tooltip carries the ritual
  // guidance — both codes shown and scanned in person, the match marks the
  // pin (the same promise the compare hint makes, via the camera).
  /** The fingerprint-row entry's accessible name (the action). */
  'dm.qrVerify.entryAria': 'Verify by QR code',
  /** The entry's tooltip — the ritual guidance. */
  'dm.qrVerify.entryHint':
    'Show your QR code and scan your contact’s in person — when the fingerprints match, the scan marks them verified.',

  // The "this is you" pane: my contact QR + the spaced analog fallback.
  'dm.qrVerify.showHeading': 'This is you',
  /** The QR-reading note: any camera app works — no gritos install needed. */
  'dm.qrVerify.showNote':
    'Any camera app can read this code — the fingerprint below spells out the same identity.',

  // The "scan theirs" pane: gesture-gated camera + the honest states.
  'dm.qrVerify.scanHeading': 'Scan your contact',
  'dm.qrVerify.scanHint': 'Ask your contact to open this same dialog and show you their code.',
  /** The explicit gesture button — the camera never auto-starts on open. */
  'dm.qrVerify.startButton': 'Start camera',
  /** In-progress states of the scan (ellipsis per copy rule 6). */
  'dm.qrVerify.startingNote': 'Starting the camera…',
  'dm.qrVerify.scanningNow': 'Looking for a gritos contact code…',
  /** Accessible name of the live preview. */
  'dm.qrVerify.videoLabel': 'Camera preview — point it at your contact’s QR code',
  /** A foreign (non-Gritos) QR: calm, non-terminal — the camera keeps running. */
  'dm.qrVerify.foreignNotice': 'This QR is not a gritos contact code — point the camera at your contact’s code.',
  /** Trust copy (pinned verbatim in all three locales): local processing only. */
  'dm.qrVerify.localProcessingNote':
    'The camera runs locally — frames are decoded on this device and never sent.',

  // The match: success stays visible until dismissed (auto-dismissal is the
  // parent's business — the modal reports, the parent lights the ✓).
  'dm.qrVerify.matchTitle': 'Verified — the fingerprint matches',
  'dm.qrVerify.matchNote': 'The fingerprint you scanned matches the one pinned for this conversation.',

  // The mismatch: the key-changed guidance tone. Both fingerprints render in
  // the spaced display form; the promise is that NOTHING was changed.
  'dm.qrVerify.mismatchTitle': 'The scanned fingerprint does not match',
  'dm.qrVerify.mismatchExplain':
    'This can be a different identity — or an interception attempt. Nothing was changed: the fingerprint pinned for this conversation stays as it was.',
  'dm.qrVerify.scannedLabel': 'Scanned',
  'dm.qrVerify.pinnedLabel': 'Pinned',

  // Honest error states — each a visible scan-pane line, never a browser alert.
  'dm.qrVerify.errorDenied':
    'Camera access was denied. You can allow it in your browser’s site settings and try again.',
  'dm.qrVerify.errorNoCamera':
    'No camera was found on this device. You can still verify by comparing the fingerprints by eye.',
  'dm.qrVerify.errorUnavailable':
    'Scanning is unavailable on this device: the QR decoder is not working. You can still verify by comparing the fingerprints by eye.',
  'dm.qrVerify.errorCameraFailed':
    'The camera could not be started. Close other apps that may be using it and try again.',

  // -------------------------------------------------------------------------
  // sidebar — the sidebar sections (RF-02/RF-06, §10.1): room lists, the
  // peers section, the DM list and the join-by-name form. Phase 3 namespace.
  // -------------------------------------------------------------------------

  /** Quick Switcher trigger button at the top of the sidebar (issue #425, task 4). */
  'sidebar.quickSearch': 'Quick search…',

  /** '+ Join' entry button. Audit I2 — the '[+ Join]' bracket chrome is
   * gone: the plain '+ ' affordance, sentence case after it, matching the
   * '+ Invite' / '+ Contact' siblings (docs/copy-style.md rule 3). */
  'sidebar.joinEntry': '+ Join',

  /** Room sections: accessible names, headings and the empty state. */
  'sidebar.activeRoomsLabel': 'Active rooms',
  'sidebar.activeHeading': 'Active',
  'sidebar.emptyActive': 'No active rooms yet.',
  'sidebar.suggestedRoomsLabel': 'Suggested rooms',
  'sidebar.suggestedHeading': 'Suggested',
  /**
   * Audit E10 — the Suggested section's disclosure: the heading button's
   * accessible name (the visible "Suggested" stays as the label text; the
   * expanded/collapsed state rides `aria-expanded`, and the choice
   * persists as the `showSuggestedRooms` setting).
   */
  'sidebar.suggestedToggleAria': 'Show or hide suggested rooms',
  /** Audit E10 — the growing-list filter input (label + placeholder). The
   * ellipsis follows copy-style rule 6: a truncated picker, not a progress
   * state. `{query}` in the empty line is the user's raw text. */
  'sidebar.roomSearchAria': 'Filter rooms',
  'sidebar.roomSearchPlaceholder': 'Filter rooms…',
  'sidebar.roomSearchEmpty': 'No rooms match "{query}"',
  'sidebar.recentRoomsLabel': 'Recent rooms',
  'sidebar.recentHeading': 'Recent',
  /** Per-row ✕ control: aria and tooltip share the template ({name} is the
   * room name — a protocol token, never translated). */
  'sidebar.leaveRoom': 'Leave {name}',
  /** Audit B7 — ConfirmDialog shown by the RoomList when the ✕ targets a
   * room that still holds messages (leaving destroys its in-memory history
   * with no undo; empty rooms leave without it). The confirm button reuses
   * `sidebar.leaveRoom` verbatim. */
  'sidebar.leaveConfirmTitle': 'Leave {name}?',
  'sidebar.leaveConfirmBody':
    'This room has messages: leaving clears its history from this device. You can rejoin later, but the messages will be gone.',

  /** Peers section: accessible name, count heading (tPlural pair) and the
   * empty state. */
  'sidebar.peersSectionLabel': 'Peers',
  'sidebar.peerCountOne': 'Peer ({count})',
  'sidebar.peerCountOther': 'Peers ({count})',
  'sidebar.emptyPeers': 'No peers yet. Share the room name so others can join.',
  /** Per-peer affordances: latency mark, rotation ⚠, and the menu. */
  /**
   * Audit A8 — per-peer latency band names (LatencyMark): the shape/color
   * mark pairs with the TEXTUAL state in its accessible name, and the
   * measured value rides the same name + tooltip ('good latency · 84 ms').
   * The bands are RF-06's thresholds via `latencyMarkKind`.
   */
  'sidebar.latencyGood': 'good latency',
  'sidebar.latencyMid': 'fair latency',
  'sidebar.latencyPoor': 'poor latency',
  'sidebar.latencyNone': 'no latency data',
  'sidebar.fingerprintChangedAria': 'fingerprint changed',
  'sidebar.peerActionsLabel': 'Actions for {nickname}',
  /** DmList disconnected-marker accessible name (the tooltip is `dm.peerDisconnected`). */
  'sidebar.peerDisconnectedAria': 'peer disconnected',

  /** DM section heading and its section accessible name (one wording). */
  'sidebar.dmSectionLabel': 'Direct messages',

  /** Audit E4 — the identity footer: the ⋯ trigger's aria-label/title and
   * the account menu's accessible name (one wording). The menu entries reuse
   * `common.settings` and `dm.copyFingerprint`. */
  'sidebar.accountActionsLabel': 'Account and settings',

  /** Join-by-name popover (RF-02/RF-05): the form, the name field (the
   * placeholder is a normalized-room-name hint — translated) and the live
   * join preview (the '#{name}' token stays protocol-shaped). */
  'sidebar.joinByNameLabel': 'Join by name',
  'sidebar.roomNameAria': 'Room name',
  'sidebar.roomNamePlaceholder': 'room-name',
  'sidebar.joinPreview': 'You will join',
  // Issue #294 (task 5) — the old checkbox label `sidebar.encryptedRoomText`
  // is gone: the checkbox became the SegmentedControl's Private segment
  // (labels reuse onboarding.roomModePublic/roomModePrivate; the Sealed
  // segment is sidebar.sealedRoomLabel below).
  'sidebar.roomPasswordAria': 'Room password',
  'sidebar.roomPasswordPlaceholder': 'Room password',
  /** Audit G8 — the password field's show/hide eye toggle: the accessible
   * name (and tooltip) states the ACTION the tap performs, flipping with the
   * field's visibility. */
  'sidebar.showPasswordAria': 'Show password',
  'sidebar.hidePasswordAria': 'Hide password',

  /**
   * Issue #294 — the sealed room (the third join kind: the link finds the
   * room, the messages travel sealed under a password that never travels —
   * RF-05): the mode label (open decision 3), the honest picker hint
   * (findability vs content sealing, echoing the metadata trade-off) and
   * THE load-bearing disclosure — sealed ≠ hidden: presence, nickname,
   * join/leave, typing and IP stay visible to anyone in the swarm; only
   * message content, files and recovered history are sealed (pinned
   * verbatim in tests/i18nSpanish.test.ts, like the #292 room hints). The
   * share/QR caveat nuance (Task 6): the link carries no password, whoever
   * opens it is asked for the room password to read. The passphrase row
   * reuses the password-room keys above (sidebar.roomPassword*,
   * sidebar.show/hidePasswordAria) — the row reads the same in both modes.
   * `settings.encryptedRoomHint` deliberately does NOT carry over: its
   * first clause (only people with the password can find the room) is the
   * password room's promise and is false in this mode.
   */
  'sidebar.sealedRoomLabel': 'Sealed',
  'sidebar.sealedRoomHint':
    'The link or the name finds the room; the messages stay sealed under a password that never travels.',
  'sidebar.sealedMetadataNote':
    'A sealed room is not hidden: whoever has the link (or guesses the name) sees your nickname, when you join or leave, when you type and your IP address — only messages, files and recovered history stay sealed.',
  'sidebar.sealedShareCaveat':
    'The link contains no password: whoever opens it will be asked for the room password to read the messages.',

  /** Audit E7 (RF-02) — at the active-room cap the popover offers the
   * one-step swap under the cap notice: the helper line names the pending
   * room ({name} is a normalized protocol token, hence the '#' glued to
   * the placeholder), each active-room row carries the 'Leave & join'
   * button (verb-first, docs/copy-style.md rule 2) and its accessible name
   * names BOTH rooms — the one left and the one joined. The busy label
   * follows the D17 pattern: the ellipsis marks the in-progress swap. */
  'sidebar.leaveJoinHint': 'Leave one of your active rooms to join #{name}:',
  'sidebar.leaveJoin': 'Leave & join',
  'sidebar.leaveJoinAria': 'Leave {room} and join {name}',
  'sidebar.leaveJoinBusy': 'Leaving & joining…',

  // -------------------------------------------------------------------------
  // slash — slash-command docs and local feedback/error lines (issue #99).
  // Feedback lines are local-only (never sent over the wire). The `usage`
  // strings ('/nick <name>') stay English grammar inside every locale: they
  // are the parser's protocol-shaped grammar tokens.
  // -------------------------------------------------------------------------

  /** /help overlay — dialog accessible name and heading. */
  'slash.helpLabel': 'Slash commands',
  'slash.helpTitle': 'Commands',
  /**
   * /help overlay — the escape hatch for literal messages starting with '/',
   * documented here per the issue ("Documented in /help").
   */
  'slash.helpEscapeHint':
    'To send a text that starts with "/", prefix a backslash: \\/hello sends "/hello".',

  /**
   * Audit E3 — the /help overlay's keyboard-shortcuts block, documenting the
   * navigation layer (sidebar toggle, quick switcher, room cycling). The key
   * combos are literal chrome in both locales (the `chat.toggleSidebarTitle`
   * precedent — a key name is not prose); only the descriptions translate.
   * Issue #394 adds the panic combo as a fourth row: its description carries
   * the safety property — the shortcut only OPENS the double-confirmation
   * chain, the wipe itself still requires both explicit confirms.
   */
  'slash.helpShortcutsTitle': 'Keyboard shortcuts',
  'slash.shortcutSidebarKey': 'Ctrl/Cmd+B',
  'slash.shortcutSidebarDesc': 'Show or hide the sidebar',
  'slash.shortcutSwitcherKey': 'Ctrl/Cmd+K',
  'slash.shortcutSwitcherDesc':
    'Open the quick switcher and jump to any open room or direct message',
  'slash.shortcutCycleKey': 'Alt+↑/↓',
  'slash.shortcutCycleDesc': 'Cycle through your open rooms',
  'slash.shortcutPanicKey': 'Ctrl/Cmd+Shift+P',
  'slash.shortcutPanicDesc':
    "Open the panic wipe's double-confirmation chain — the wipe itself still requires both confirms",

  /** /clear — ConfirmDialog: what is (and is not) destroyed. */
  'slash.clearDialogTitle': 'Clear local history',
  'slash.clearDialogBody':
    'The messages of this room will be cleared from your browser only. The connection is not closed and your peers keep their history. Continue?',
  'slash.clearDialogConfirm': 'Clear',

  /** Slash-candidate popup (issue #99 Phase 3) — accessible name of the
   * composer's inline listbox. */
  'slash.popupLabel': 'Command suggestions',

  /** Inline hint for an unknown verb — never sent, points at /help. */
  'slash.unknownCommand': 'Unknown command — /help',
  /** Error line when a room-scoped command (/clear, /leave) has no target. */
  'slash.noActiveRoom': 'No active room.',

  /** Confirmation line after a successful /nick (the manager re-announced presence). */
  'slash.nicknameChanged': 'Nickname changed to "{nickname}"',

  /**
   * /rooms output: one line listing the active rooms in join order, each with
   * its unread badge when it has pending messages. `#{name}` stays literal
   * (a room name is a protocol token, not prose).
   */
  'slash.activeRooms': 'Active rooms: {rooms}',
  'slash.roomUnreadOne': '#{name} ({count} unread)',
  'slash.roomUnreadOther': '#{name} ({count} unread)',
  /** /rooms with no active rooms (plural — distinct from slash.noActiveRoom). */
  'slash.noActiveRooms': 'No active rooms.',

  /** /dm error: no current peer carries that nickname (case-insensitive match). */
  'slash.dmPeerNotFound': 'Nobody among your peers is named "{nickname}".',
  /** /dm error: several peers share the nickname; the peer list disambiguates. */
  'slash.dmAmbiguous':
    'Several peers are named "{nickname}": open the conversation from the peer list.',
  /** /topic error: the topic exceeds the wire cap (TOPIC_MAX_LENGTH) after trim (issue #389). */
  'slash.topicTooLong': 'The topic is too long (200 characters max).',

  /**
   * 'Usage: /nick <name>' — prefix for arity and validation error lines. The
   * `Usage: ` prefix is UI chrome (translates); `{usage}` is injected
   * parser-grammar English in every locale.
   */
  'slash.usageLine': 'Usage: {usage}',
  /** Validation error + usage in ONE template (Spanish word order may move
   * the usage clause; the two placeholders are injected strings). */
  'slash.errorWithUsage': '{error} {usage}',

  // The v1 command set's one-line help texts (issue #99; English verbs per
  // the issue-#112 rename). Rendered by the /help overlay and the composer's
  // slash popup straight from SLASH_COMMANDS (getter-backed, live locale).
  'slash.nickHelp':
    'Changes your nickname (2–24 characters: letters, numbers, spaces, hyphens and underscores).',
  'slash.roomHelp': 'Joins a room by its name (normalized to lowercase with hyphens).',
  'slash.dmHelp': 'Opens an encrypted direct conversation with a peer.',
  'slash.meHelp': 'Sends an action: rendered in italics as "* nickname action".',
  'slash.topicHelp':
    'Sets the topic line shown in the room header (200 characters max); run it with no text to clear it.',
  'slash.roomsHelp': 'Lists the active rooms and their unread counts.',
  'slash.clearHelp': 'Clears the local history of this room (your browser only).',
  'slash.leaveHelp': 'Leaves the active room.',
  'slash.helpHelp': 'Shows this command list.',

  // -------------------------------------------------------------------------
  // files — P2P file transfer UI (issue #103, spec §12.4): the composer's
  // pre-send dialog, the consent/progress/result cards and the honest
  // terminal-state texts.
  // -------------------------------------------------------------------------

  /** Composer attachment button (accessible name; issue #349 made the button icon-only). */
  'files.attachLabel': 'Attach a file',
  /** Tooltip of that icon-only button (issue #349; the name is files.attachLabel). */
  'files.attachButton': 'Attach',
  /** Pre-send dialog accessible name (the Modal label). */
  'files.dialogLabel': 'Send a file',
  /** Visible text and accessible name of the styled file-picker affordance. */
  'files.pickLabel': 'Choose a file…',
  /** Recipient scope selector (room mode) accessible name. */
  'files.recipientLabel': 'Recipient',
  /** Recipient scope in DM mode: a fixed line (the peer cannot change). */
  'files.recipientDm': 'Recipient: {peerNick}',

  /** Pre-send encryption notices: room key (§9.3), DM key v2 (§9.2, always
   * sealed) and the §12.4 DTLS-only warning for public rooms (the disclosure,
   * plain-language since audit I4: the honest "not protected end-to-end"
   * leads, DTLS survives as the technical parenthetical). */
  'files.encNoticeRoom':
    'It will be encrypted with the room key: only someone with the password will be able to read it.',
  'files.encNoticeDm': 'It will be encrypted end-to-end with this conversation’s DM key.',
  'files.encWarningPublic':
    'Public room: this file will not be protected end-to-end. It only travels with the connection’s standard encryption (DTLS).',

  /**
   * Card encryption lines. The wire cannot say whether the key is the room's
   * or the DM's (§12.4's one ambiguity — GCM resolves it per chunk), so
   * incoming cards stay honest with the generic sealed line; the clear line
   * is the public-room DTLS-only state (audit I4: spelled out, DTLS as the
   * parenthetical).
   */
  'files.encStateSealed': 'End-to-end encrypted.',
  'files.encStateClear': 'Not end-to-end encrypted — standard connection encryption (DTLS) only.',

  /** Dialog buttons. */
  'files.sendButton': 'Send file',

  /** Room mode with no connected peers: there is nobody to address the offer to. */
  'files.noPeers': 'No connected peers: there is no recipient for the offer.',
  /** Display-only placeholder when the File carries no mime (legitimate, §12.4). */
  'files.unknownMime': 'unknown type',

  /**
   * Inline refusals for the pre-send dialog, keyed by the engine's
   * SendFileRefusal: every local rejection surfaces with its own honest line
   * before anything hits the wire.
   */
  'files.refusalUnknownRoom': 'The room is no longer connected: the file cannot be sent.',
  'files.refusalNotConnected': 'No connection: the offer could not be sent.',
  'files.refusalPeerNotInRoom': 'The recipient is not connected to the room.',
  'files.refusalInvalidFile': 'The file is not valid.',
  'files.refusalFileTooBig': 'The file exceeds the 20 MB limit.',
  'files.refusalNameRequired': 'The file name is not valid.',
  'files.refusalConcurrencyCap':
    'The recipient already has 3 transfers in progress: wait for one to finish.',
  'files.refusalDmKeyUnavailable': 'No DM key available: the file never travels unencrypted.',
  'files.refusalKeyResolutionFailed': 'The encryption key could not be resolved: nothing was sent.',

  /** Transfer cards area accessible name (one region per room/DM view). */
  'files.cardsRegionLabel': 'File transfers',
  /** One card's accessible name, built from the file name and the peer nick. */
  'files.cardLabel': 'Transfer of {fileName}',
  'files.cardLabelWithPeer': 'Transfer of {fileName} with {peerNick}',

  /** Consent card (incoming offer): the question, with the sender's nick. */
  'files.offerText': '{peerNick} wants to send you a file:',
  /** Sender-side pending offer line (waiting for the peer's consent). */
  'files.offerPending': 'Offer sent: waiting for the peer to accept it.',

  /**
   * Issue #299 (task 3) — the content-hash disclosure: the row label of the
   * receiver's consent card and the sender's pre-send preview (the value
   * renders truncated, `a1b2c3d4…fedcba98`, in monospace beside a Copy
   * button whose clipboard and tooltip carry the FULL 64 chars), and the
   * done card's verified cue — shape (✓) + text, its accessible line naming
   * exactly what matched. R4 honesty: the hash proves integrity and enables
   * out-of-band comparison; it never claims safety or authenticity.
   */
  'files.hashLabel': 'Content hash (SHA-256)',
  'files.copyHash': 'Copy hash',
  'files.hashVerified': 'Hash verified',
  'files.hashVerifiedAria':
    'Hash verified: the received content matches the hash announced in the offer.',

  /** In-flight lines, per direction; progress bar accessible name. */
  'files.progressSending': 'Sending…',
  'files.progressReceiving': 'Receiving…',
  'files.progressLabel': 'Transfer progress',
  /** Audit G6 — the transferring line's human units: the percent and the
   * transferred/total bytes. The engine's chunk count stays on the
   * progressbar's aria values, where the honest §12.4 unit belongs. */
  'files.progressDetail': '{percent}% · {transferred} of {total}',

  /** Done card text, and the terminal declined/cancelled states. */
  'files.done': 'Completed',
  'files.rejected': 'Declined',
  'files.aborted': 'Cancelled',

  /** Failed-transfer lines per the engine's FileFailureReason (honest states). */
  'files.failureStall': 'Failed: the transfer stalled.',
  'files.failurePeerDrop': 'Failed: the peer has disconnected.',
  'files.failureRoomGone': 'Failed: the room has closed.',
  'files.failureSizeLimit': 'Failed: the file exceeds the allowed size.',
  'files.failureBadFrame': 'Failed: corrupt data was received.',
  'files.failureCrypto': 'Failed: the content could not be decrypted.',
  'files.failureCompleteness': 'Failed: the file arrived incomplete.',
  'files.failureIdentityRegenerated': 'Failed: the session identity was regenerated.',
  /**
   * Issue #299 — the received content does not match the hash announced in
   * the offer (a corrupted transfer or wrong metadata): the file is refused
   * whole and the honest way out is a resend.
   */
  'files.failureChecksumMismatch':
    'Failed: the received content does not match the hash announced for the file — the transfer may have arrived corrupted or the metadata was wrong. Ask the sender to resend it.',

  /** Download affordance on a done, non-image transfer (receiver side). */
  'files.downloadButton': 'Download',
  /** Dismiss control of a terminal card; revokes the object URL (§12.4). */
  'files.dismissButton': 'Dismiss',

  /** Audit G6 — the done image's enlarge control (the opener's accessible
   * name) and the image viewer's ✕ close control (the viewer is the base
   * Modal with the filename as its title). */
  'files.enlargeImage': 'Enlarge image',
  'files.viewerCloseAria': 'Close the image viewer',

  // -------------------------------------------------------------------------
  // qr — the QR invite (issue #100, ChatHeader 'QR' button → popover over
  // the share affordance). The QR encodes exactly buildRoomLink's output
  // (room name only, never the password — RF-05).
  // -------------------------------------------------------------------------

  /** Header entry button: accessible name and tooltip (visible text is 'QR'). */
  'qr.buttonLabel': 'Room QR code',
  /** Popover dialog accessible name (Modal label). */
  'qr.dialogLabel': 'Room QR code',
  /** Canvas role="img" label: describes what the QR encodes. */
  'qr.canvasLabel': 'QR code with the link of room {roomName}',
  /** Button that downloads the QR as a PNG file (also the contact QR). */
  'qr.downloadButton': 'Download PNG',
  /**
   * Same-deployment disclosure (issue #100 Risks): a QR from another install
   * joins nothing. Audit I4 — plain contact-link first clause, the scope
   * disclosure second ("app", not "installation" — the same term both QR
   * notes use now).
   */
  'qr.sameInstallNote': 'This code carries your contact link: it only works within this same app.',
  /** Audit G5 — visible modal title: the room being joined, `#`-prefixed. */
  'qr.title': 'Scan to join #{roomName}',
  /** Audit G5 — the ✕ close control's accessible name (the modal also
   * closes on Esc and backdrop clicks). */
  'qr.closeAria': 'Close the QR code',
  /** Audit G5 — plain scan instruction replacing the old link-topology
   * wording for the room QR, keeping the same-install disclosure. Audit I4 —
   * the disclosure clause says "app" instead of "installation" (pinned in
   * spec §10.8 / QA-100-7, updated in the same commit). */
  'qr.scanNote':
    "Point another phone's camera at this code to open the room. It only works within this same app.",
  /** Issue #341 (task 1) — the standard QR view's secondary entry to the
   * setup step: opens the Setup QR form in place of the scan view, inside
   * the same dialog. */
  'qr.configureButton': 'Configure QR',
  /** Issue #341 (task 1) — the setup step's visible back control, returning
   * to the standard QR view inside the same dialog. */
  'qr.backToQr': 'Back to QR',

  // -------------------------------------------------------------------------
  // setupQr — setup-link & QR generator, mounted as the room QR dialog's
  // «Configure QR» step (issue #279; moved out of Settings in issue #341).
  // Static link/QR that preloads relays, ICE URLs (never TURN credentials),
  // auto-join preference and an optional room name (never a password — RF-05).
  // -------------------------------------------------------------------------

  'setupQr.heading': 'Setup QR',
  'setupQr.description':
    'Generate a static link or QR code to preload these settings on another device. Settings are only applied after confirmation.',
  'setupQr.includeRelays': 'Include current relays ({count})',
  'setupQr.noCustomRelaysHint':
    'Using the app’s default relays — add custom relays above to include them.',
  'setupQr.includeIce': 'Include ICE servers ({count})',
  'setupQr.noIceHint': 'No ICE servers configured above.',
  /**
   * Load-bearing privacy disclosure (issue #279): TURN credentials never enter
   * setup links or QR codes (stripped on both builder and parser paths).
   * Pinned verbatim in tests/i18nSpanish.test.ts.
   */
  'setupQr.credentialsExcludedNote':
    'TURN credentials are never included in setup links or QR codes.',
  'setupQr.includeAutoJoin': 'Include auto-join #lobby ({state})',
  'setupQr.stateOn': 'on',
  'setupQr.stateOff': 'off',
  'setupQr.roomLabel': 'Optional room name',
  'setupQr.roomPlaceholder': 'e.g. lobby',
  'setupQr.roomPreview': 'Will open #{name}',
  /**
   * Load-bearing privacy disclosure (RF-05, issue #279): room passwords have
   * no parameter by construction and never travel in links or QR codes.
   * Pinned verbatim in tests/i18nSpanish.test.ts.
   */
  'setupQr.noPasswordNote': 'Passwords are never included in links or QR codes.',
  'setupQr.emptyHint': 'Select at least one setting or enter a room name to generate a setup QR.',
  'setupQr.canvasAria': 'Setup QR code',
  'setupQr.sizeInfo': '{chars} characters · QR version {version}',
  'setupQr.denseWarning':
    'This code is getting dense and may be harder to scan from a printout — consider including fewer servers.',
  'setupQr.tooLargeError':
    'This configuration is too large for a setup link (max {max} encoded characters). Uncheck some servers to fit.',
  /**
   * Load-bearing scope disclosure (adapted from qr.scanNote): a setup QR only
   * works within this same deployment/app. Pinned verbatim in
   * tests/i18nSpanish.test.ts.
   */
  'setupQr.sameInstallNote':
    'Point another device’s camera at this code to open this setup link. It only works within this same app.',
  'setupQr.downloadButton': 'Download PNG',
  'setupQr.shareButton': 'Share link',
  'setupQr.shareTitle': 'gritos — setup link',
  'setupQr.copied': 'Link copied',
  'setupQr.copyFailed': 'Could not copy link',
  /**
   * Load-bearing consumer disclosures (issue #279, task 3): setup links NEVER
   * apply silently; the disclosure names every included setting upfront and
   * states wholesale replacement before the user confirms. Pinned verbatim in
   * tests/i18nSpanish.test.ts.
   */
  'setupQr.disclosureTitle': 'Apply configuration from this link?',
  'setupQr.disclosureHint':
    'Review what this link wants to configure. Nothing changes unless you confirm.',
  'setupQr.disclosureRelaysOne': '{count} relay (replaces your current list)',
  'setupQr.disclosureRelaysOther': '{count} relays (replaces your current list)',
  'setupQr.disclosureIceOne': '{count} ICE server (replaces your current list)',
  'setupQr.disclosureIceOther': '{count} ICE servers (replaces your current list)',
  'setupQr.disclosureAutoJoin': 'Auto-join #lobby: {state}',
  'setupQr.applyButton': 'Apply',
  'setupQr.dismissButton': 'Not now',
  'setupQr.appliedNotice': 'Configuration applied.',

  // -------------------------------------------------------------------------
  // wizard — the trackerless manual-DM wizard (issue #97, spec §12.2):
  // sidebar entry points and the two-role invite/answer exchange. (The
  // DmList marker lived here as the spec-frozen '(no room)' literal until
  // audit I3 moved it to the translated `dm.*Mark*` keys — §10.10.)
  // -------------------------------------------------------------------------

  /** Sidebar DM section entry button (visible text and accessible name).
   * Audit I2 — sentence case, the '+ Join' sibling pattern (rule 3). */
  'wizard.inviteEntry': '+ Invite',
  /** Tooltip of the sidebar entry button. */
  'wizard.inviteEntryTitle': 'Start a direct conversation without relays by exchanging invitations',
  /** Relay-error banner shortcut (visible text and accessible name).
   * Audit I2 — it renders as its own button (not inline in a sentence), so
   * it is capitalized (docs/copy-style.md rule 4). */
  'wizard.bannerShortcut': 'Or connect without relays',

  /** Wizard dialog accessible name, role-pick intro and role buttons. */
  'wizard.label': 'Manual connection without relays',
  'wizard.intro':
    'Create a direct conversation without relays: you exchange two invitations over any channel (email, another messenger) and the connection is direct between you.',
  'wizard.roleInviteButton': 'Create invitation',
  'wizard.roleAnswerButton': 'Answer invitation',

  /** Exact §12.2 warning shown wherever a blob is displayed for copying. */
  'wizard.networkWarning': 'The invitation may contain information about your network',

  /** Role A — accessible name of the readonly textarea holding the invite blob. */
  'wizard.inviteBlobLabel': 'Your invitation: copy it and send it to your contact',
  /** Role B — accessible name of the paste textarea for A's invite. */
  'wizard.pasteInviteLabel': 'Paste here the invitation you were sent',
  /** Role B — button that validates the pasted invite and produces the answer. */
  'wizard.generateAnswerButton': 'Generate answer',
  /** Role A — accessible name of the paste textarea for B's answer. */
  'wizard.pasteAnswerLabel': 'Paste here your contact’s answer',
  /** Role A — button that validates the pasted answer and starts connecting. */
  'wizard.connectButton': 'Connect',

  /** Progress: the invite/answer is being generated (ICE gathering, §12.2). */
  'wizard.progressGenerating': 'Generating invitation…',
  /** Progress: waiting for the WebRTC handshake to finish. */
  'wizard.progressEstablishing': 'Establishing P2P channel…',
  /** Progress/connection status vocabulary (§10.3) reused at wizard connect
   * (the peer-counted header form lives in chat.connectedStatus…). */
  'wizard.progressConnected': 'P2P channel established',
  /** Retry control after a guard failure (visible error + retry, RNF-07). */
  'wizard.retryButton': 'Start over',

  // Audit G3 (issue #268) — wizard usability: visible title, step indicator,
  // numbered instructions and field hints. Every pinned string above stays
  // untouched; this block only ADDS keys.

  /** Step indicator: the two blob exchanges every role walks (badge shown
   * above the section of the exchange the user is in). */
  'wizard.stepOf': 'Step {step} of {total}',

  /** Step section headings — what the user is looking at in each exchange. */
  'wizard.stepInviteTitle': 'Your invitation',
  'wizard.stepPasteAnswerTitle': 'Your contact’s answer',
  'wizard.stepPasteInviteTitle': 'The invitation you received',
  'wizard.stepAnswerTitle': 'Your answer',

  /** Numbered instructions, create role: the invite-blob section (1–2) and
   * the answer-paste section (3–4), one short sentence per action in order. */
  'wizard.createStep1':
    'Copy this invitation and send it to your contact over any channel (email, another messenger…).',
  'wizard.createStep2': 'Your contact generates their answer and sends it back to you.',
  'wizard.createStep3': 'Paste the answer you received below.',
  'wizard.createStep4': 'Press “Connect”: when the channel is ready, the conversation opens.',

  /** Numbered instructions, answer role: the invite-paste screen (1–2) and
   * the answer-blob screen (3–4). */
  'wizard.answerPasteStep1': 'Paste the invitation you received below.',
  'wizard.answerPasteStep2': 'Press “Generate answer”: you will get an answer to send back.',
  'wizard.answerReadyStep1': 'Copy this answer and send it back to your contact.',
  'wizard.answerReadyStep2':
    'Keep this window open: the channel establishes when your contact connects.',

  /** Field placeholders are short format hints; the visible labels carry the
   * full text (audit G3: labels visible, placeholders stay hints). */
  'wizard.pasteInvitePlaceholder': 'Paste the invitation here…',
  'wizard.pasteAnswerPlaceholder': 'Paste the answer here…',
  'wizard.expectedFingerprintPlaceholder': 'e.g. 1A2B 3C4D 5E6F 7890 12AB 34CD 56EF 7890',

  /**
   * Inline errors for a rejected paste, keyed by the engine's ManualBlobError
   * reason (§12.2 validation order). The wizard stays open: the paste can be
   * corrected and retried.
   */
  'wizard.blobErrorEncoding': 'The pasted text is not a valid invitation.',
  'wizard.blobErrorVersion': 'The invitation uses an unknown format version.',
  'wizard.blobErrorRole': 'The pasted text is not of the expected type (invitation or answer).',
  'wizard.blobErrorKeys': 'The invitation contains invalid keys.',
  'wizard.blobErrorFingerprint':
    'The fingerprint does not match the key: the invitation is corrupt or tampered with.',
  'wizard.blobErrorSdp': 'The invitation contains an invalid connection description.',
  // Issue #152 — the blob's signature (SDP bound to the identity key).
  'wizard.blobErrorSignature':
    'The invitation’s signature does not match its content: it has been tampered with.',

  // Issue #152 — optional expected-fingerprint input on the paste screens.
  'wizard.expectedFingerprintLabel': 'Expected fingerprint of your contact (optional)',

  /** Inline errors for engine rejections beyond the blob parse. */
  'wizard.peerErrorBadBlob': 'The pasted text is not a valid answer for this invitation.',
  'wizard.peerErrorFingerprintMismatch':
    'The answer’s fingerprint does not match the expected one.',
  'wizard.peerErrorConnectTimeout': 'The connection was not established in time. Try again.',
  'wizard.peerErrorIllegalTransition': 'The wizard is no longer in the expected state. Start over.',
  'wizard.peerErrorNotConnected': 'The channel is not connected.',
  'wizard.peerErrorTooLong': 'The message exceeds the 4000-character limit.',

  // -------------------------------------------------------------------------
  // contact — the global-DM contact flow (issue #105, spec §12.5): the
  // Privacy opt-in toggle, the DmList «+ Contact» entry, the «My contact»
  // share screen (fingerprint + QR via the #100 machinery) and the «Contact
  // by fingerprint» knock flow, plus the inbound consent card. (The DmList
  // marker lived here as the spec-frozen '(global)' literal until audit I3
  // moved it to the translated `dm.*Mark*` keys — §10.10.)
  // -------------------------------------------------------------------------

  /** Privacy tab — the global-DM opt-in toggle (Settings → Privacy). */
  'contact.toggleLabel': 'Global DM channel',
  /**
   * Privacy tab — the honest §9.5 disclosure under the toggle: what joining
   * exposes, what the off-by-default mitigation means, and that leaving is
   * instant. Also the hint that explains where the «+ Contact» entries come
   * from while the setting is off. Audit I4 — plain language: the off-by-
   * default opener replaces the "Opt-in:" label and the "well-known swarm"
   * becomes the public channel everyone with the setting shares; every
   * disclosure (IP/fingerprint/nickname exposure, knocks, instant leave,
   * the '+ Contact' gating) survives.
   */
  'contact.toggleHint':
    'This channel is off by default. Turning it on puts you in a public channel shared with everyone who has it on: they can see your IP address, your fingerprint and your nickname, and knock you by fingerprint to open a DM with you. Turning it off leaves the channel instantly and closes the direct conversations it carries. The sidebar’s ‘+ Contact’ entries only appear while the channel is active.',

  /** Sidebar DM section entry (visible text and accessible name), sibling of «+ Invite». */
  'contact.entry': '+ Contact',
  /** Tooltip of the sidebar entry button. */
  'contact.entryTitle':
    'Share your fingerprint (‘My contact’) or knock another peer by fingerprint (‘Contact by fingerprint’)',

  /** Contact dialog accessible name (the Modal label) and pick-screen intro
   * (the manual-wizard intro precedent). */
  'contact.dialogLabel': 'Contact by fingerprint',
  'contact.intro':
    'The global channel connects two fingerprints without a shared room: both sides must have it enabled in Settings → Privacy. It carries no messages: only knocks, and the conversation starts when the other side accepts.',

  /** Pick-screen buttons: share YOUR fingerprint, or knock by pasted fingerprint. */
  'contact.shareButton': 'My contact',
  'contact.knockEntryButton': 'Contact by fingerprint',

  // Share screen («My contact»).
  /** Accessible name of the readonly field holding the own fingerprint. */
  'contact.fpLabel': 'Your identity fingerprint: copy it and send it to your contact',
  /** Canvas role="img" label: describes what the QR encodes (the #100 wording). */
  'contact.qrCanvasLabel': 'QR code with your contact link',

  // Knock screen («Contact by fingerprint»).
  /** Intro line: what a knock is and what it needs (presence on the swarm). */
  'contact.knockIntro':
    'Paste your contact’s fingerprint: if they are present on the global channel they will receive your knock and decide whether to accept. While you wait, you can add an optional note.',
  /** Accessible name of the paste textarea for the peer's fingerprint. */
  'contact.knockPasteLabel': 'Paste here your contact’s fingerprint',
  /** Accessible name of the optional note textarea (capped at 140 chars). */
  'contact.knockNoteLabel': 'Optional note for your knock',
  /** Character counter of the note field (aria-live). */
  'contact.noteCounter': '{length}/140',
  /** Button that validates the pasted fingerprint and knocks. */
  'contact.knockSendButton': 'Send knock',
  /** Progress: the knock is out, waiting for the peer's consent (live region).
   * Audit G4 — the fallback wording when the peer's presence nick is unknown;
   * with a known nick the `knockWaitingFor` line renders instead. */
  'contact.knockWaiting': 'Knock sent: waiting for an answer…',
  /** Audit G4 — waiting line with the peer's announced nick (issue #153's
   * display authority). The elapsed count rides the line visually only. */
  'contact.knockWaitingFor': 'Waiting for @{nick}…',
  /** Audit G4 — display-only elapsed counter, visually appended to the
   * waiting line and aria-hidden there (a `{length}/140`-style numeric
   * fragment: identical in both locales, keyed so they could diverge). */
  'contact.knockWaitingElapsed': '({seconds}s)',
  /** Audit G4 — after 60 s of silence: a gentle note suggesting to cancel
   * (the dialog's Cancel button stays visible throughout; no wire timeout). */
  'contact.knockWaitingLong':
    'No answer yet: the peer may have stepped away. You can cancel and try again later.',
  /** Inline terminal state when the peer answered knock-ack(false). */
  'contact.knockRejected': 'Declined: the peer has not accepted your contact.',
  /** Inline error for a paste that is not a fingerprint (the local form check). */
  'contact.fpInvalid':
    'That is not a valid fingerprint: it must be 8 groups of 4 hexadecimal characters.',

  /** Inline errors for a typed KnockError rejection, keyed by its reason. */
  'contact.knockErrorSignalOff': 'The global channel is disabled: enable it in Settings → Privacy.',
  'contact.knockErrorPeerNotPresent':
    'That fingerprint is not present on the global channel right now.',
  'contact.knockErrorInvalid': 'The knock is not valid: check the fingerprint and the note.',

  /** Back control to the pick screen (both screens keep the dialog open). */
  'contact.backButton': 'Back',

  // Inbound consent card (the «door» rendered wherever the user is).
  /** The card's question line (the exact §12.5 shape, with the sender's nick). */
  'contact.knockConsent': '@{nick} wants to open a DM with you',
  /** Accessible name of one consent card region. */
  'contact.knockCardLabel': 'Contact request from @{nick}',
  /** Accessible name of the consent-cards strip (one region, N cards). */
  'contact.knockCardsRegionLabel': 'Contact requests',
  /** Prefix of the optional note line rendered on the card. */
  'contact.knockNotePrefix': 'Note: ',
  /** Audit G7 (issue #272) — the collapsed strip's ONE pill: the pending
   * count as the …One/…Other plural pair (the pill is the disclosure
   * trigger, `aria-expanded`, expanding to the per-sender cards). */
  'contact.knockPillCountOne': '{count} contact request',
  'contact.knockPillCountOther': '{count} contact requests',
  /** Audit G7 — the line under the capped (5) expanded list counting the
   * requests still queued beyond the cap. */
  'contact.knockPillMore': '+{count} more',

  /** Phase 3 — the share screen's empty-session guard (no identity yet). */
  'contact.noIdentity': 'No identity in this session.',

  // -------------------------------------------------------------------------
  // panic — the panic-button flow (RF-08, Privacy tab): the red entry button
  // (its label doubles as both dialog titles and the final confirm label),
  // the last-resort note above it and the two confirmation bodies. Phase 3
  // namespace; the double confirmation order is the component's, not this
  // dictionary's.
  // -------------------------------------------------------------------------

  'panic.buttonLabel': 'Wipe everything and leave',
  'panic.lastResortNote':
    'Last resort: wipes the nickname, keys, settings and every local trace in this browser.',
  'panic.dialogBody': 'Nickname, keys, settings and every local trace will be wiped. Continue?',
  'panic.finalDialogBody':
    'This action is definitive: every connection will be closed and the app will reload to start from scratch.',

  // -------------------------------------------------------------------------
  // onboarding — first-visit onboarding (RF-01, spec §10.2): the nickname
  // form and its hints. Phase 3 namespace. The placeholder's
  // 'zorro-bravo' example is DATA (an English-wordlist pair, like anything
  // `generateNickname` may produce) — only the surrounding label translates.
  // -------------------------------------------------------------------------

  /** The form's accessible name. Audit I2 — a real label, not the old
   * lowercase 'enter' (docs/copy-style.md rules 1–2). */
  'onboarding.formAria': 'Enter the room',
  /** The nickname field: label (shared `common.yourNickname` for the visible
   * label) and the example placeholder. */
  'onboarding.nicknamePlaceholder': 'e.g. zorro-bravo',
  /** The two actions: the random generator and the submit. Audit G1 — the
   * generator label reads as a sentence ("Surprise me"), no longer all
   * lowercase. */
  'onboarding.surpriseButton': 'Surprise me',
  'onboarding.enterButton': 'Enter →',
  /** Audit G1 — the submit's busy label while the identity generates
   * (keypair + fingerprint), shown disabled until the chat shell takes
   * over. */
  'onboarding.enteringButton': 'Entering…',
  /** Deep-link join hint: '#room' note (prefix/suffix around the mono-styled
   * '#{name}' token). Issue #313, task 12 removed `onboarding.lobbyHint`. */
  'onboarding.linkedRoomPrefix': 'You will join the room',
  'onboarding.linkedRoomSuffix': 'from the shared link.',
  /** Web Crypto unavailable (non-secure context): the honest inline error. */
  'onboarding.insecureContextError': 'Could not create the local identity (insecure context).',

  /**
   * Issue #292 — the room section of the enter form (between the nickname
   * field and the action row): the destination room's name (arriving
   * written with the shared lobby default, redrawn as a four-word name by
   * the inline dice control) and its visibility — Public (today's plain
   * named room) or Private (the existing §9.3/§9.4 password room). The
   * Private password row REUSES the join popover's keys
   * (sidebar.roomPassword*, sidebar.show/hidePasswordAria,
   * settings.emptyRoomPassword, settings.encryptedRoomHint) — no re-wording
   * of load-bearing privacy strings.
   */

  /** Issue #425, task 7 — quiet muted heading above the progressive-disclosure
   * customization section (Room configuration + Relay configuration) below the
   * primary Enter CTA inside the hero card. */
  'onboarding.customizeHeading': 'Customize',

  /** Issue #313, task 6 — the collapsed disclosure's heading button: the
   * whole room configuration folds behind it by default (the relay
   * picker's APG pattern), so this toggle IS the section's visible title.
   * Sentence case per docs/copy-style.md rule 1. */
  'onboarding.roomConfigToggle': 'Room configuration',
  /** The visible label; the accessible name (roomNameAria) carries the
   * destination context instead, so the field cannot be confused with the
   * sidebar join form's room-name input. */
  'onboarding.roomLabel': 'Room name',
  /** Example placeholder — a REAL generator draw (nouns `fog`/`fox`,
   * adjectives `still`/`bold` of lib/nickname's wordlists), identical in
   * both locales like 'zorro-bravo': generated names are protocol data,
   * only the frame translates. tests/i18nSpanish.test.ts pins the example
   * honest. */
  'onboarding.roomPlaceholder': 'e.g. fog-still-fox-bold',
  /** Accessible name: two room-name inputs exist in the app (this one and
   * the sidebar join form), so this names its onboarding role. */
  'onboarding.roomNameAria': 'Room name for your first chat',
  /** Accessible name of the section's dice control (a glyph, aria-hidden —
   * this name IS the control for screen readers) — it distinguishes the
   * room draw from the nickname generator's own inline control. */
  'onboarding.roomSurpriseAria': 'Generate another room name',
  /** The visibility pick: the labels name the two REAL kinds — Private IS
   * the existing password room, no third kind hides behind them. */
  'onboarding.roomModePublic': 'Public',
  'onboarding.roomModePrivate': 'Private',
  /** R7 — the honest-privacy contract in plain language, pinned verbatim in
   * tests/i18nSpanish.test.ts: a public room is a namespace (its name IS the
   * address; the random prefill only makes an accidental meeting unlikely,
   * never impossible). Issue #313, task 7 — the minimal one-liner; the
   * Private counterpart (`onboarding.roomPrivateHint`) is gone: the
   * single-sourced `settings.encryptedRoomHint` under the password row is
   * the whole Private contract now. */
  'onboarding.roomPublicHint': 'Anyone who knows or guesses this name can join the room.',

  /**
   * Issue #288 — the relay picker on the onboarding screen: the disclosure
   * toggle, the group legend and the default/custom mode labels, the two
   * honest hints, the privacy note, and the custom-list chrome (both group
   * legends, the empty state, the add form, the per-row remove control and
   * the cap hint). `{max}` and `{url}` are params (`{max}` is `MAX_RELAYS`
   * from validateSettings) — never typed into the copy.
   *
   * Issue #313, task 8 — the streamlined pass: the mode pick reads
   * Default/Custom, the catalog legend and the add button shorten to
   * "Public relays" / "Add", and the two hints tighten to one sentence each
   * (the empty hint follows).
   *
   * Issue #313, task 11 — the disclosure toggle is renamed to
   * "Relay configuration" (`onboarding.relayConfigToggle`), matching
   * "Room configuration" (`onboarding.roomConfigToggle`); the old
   * `onboarding.relaysSummaryDefault` / `One` / `Other` keys are removed.
   */
  'onboarding.relayConfigToggle': 'Relay configuration',
  'onboarding.relaysLegend': 'Relays used to find people',
  'onboarding.relaysModeDefault': 'Default',
  'onboarding.relaysModeCustom': 'Custom',
  'onboarding.relaysDefaultHint':
    'The bundled public relays are used; they only help peers find each other and never carry your messages.',
  'onboarding.relaysCustomHint':
    'Only the relays you choose are contacted: agree on one with the people you want to meet.',
  'onboarding.relaysPrivacyNote':
    'Relay operators see your IP address and when you connect, never the content of your messages.',
  'onboarding.relaysYoursLegend': 'Your relays',
  'onboarding.relaysCatalogLegend': 'Public relays',
  'onboarding.relaysEmptyHint': "No relay added yet: the app's defaults are used.",
  'onboarding.relaysAddLabel': 'Relay URL',
  'onboarding.relaysAddPlaceholder': 'wss://relay.example',
  'onboarding.relaysAddButton': 'Add',
  'onboarding.relaysRemoveButton': 'Remove {url}',
  'onboarding.relaysCapHint': 'You can choose up to {max} relays.',

  /**
   * Issue #313, task 14 — minimalist live configuration summary panel
   * (`OnboardingSummary`) positioned beside the onboarding form on desktop
   * (stacked below on narrow mobile viewports). Shows the active nickname,
   * room, mode, relays and (when configured) custom ICE servers — never
   * passwords or passphrases (R8).
   */
  'onboarding.summaryHeading': 'Summary',
  'onboarding.summaryNickname': 'Nickname',
  'onboarding.summaryRoom': 'Room',
  'onboarding.summaryMode': 'Mode',
  'onboarding.summaryRelays': 'Relays',
  'onboarding.summaryIce': 'ICE',
  'onboarding.summaryRandom': 'Random',
  'onboarding.summaryNone': 'None',
  'onboarding.summaryCustomCountOne': '{count} custom',
  'onboarding.summaryCustomCountOther': '{count} custom',

  // -------------------------------------------------------------------------
  // notifications — desktop notifications (spec §10.5/RF-09): the exact
  // §10.5 title/body formats. Only two triggers exist: a room mention and an
  // incoming DM; both fire for hidden tabs only.
  // -------------------------------------------------------------------------

  /** §10.5 — exact DM title format. */
  'notifications.dmTitle': 'gritos — DM from {nick}',
  /** §10.5 — exact mention title format. */
  'notifications.mentionTitle': 'gritos — mention in #{room}',
  /** §10.5 — exact body format. */
  'notifications.body': '{nick}: {text}',

  // -------------------------------------------------------------------------
  // errors — generic error lines.
  // -------------------------------------------------------------------------

  'errors.unknown': 'Unknown error',

  /** RF-01 — inline validation message for an invalid nickname. */
  'errors.nicknameInvalid':
    'Use 2 to 24 characters: letters, numbers, spaces, hyphens and underscores.',

  /**
   * Issue #38/#119 — the top-level crash fallback (ErrorBoundary), the
   * phase-3 census's one missed surface. Consumed through plain `t`: a
   * class component cannot call the `useT` hook, so the fallback reads the
   * live locale snapshot once per render without subscribing — while
   * crashed nothing re-renders on a locale switch, and the crash screen's
   * only way out is the reload, which re-mounts everything in the chosen
   * locale anyway.
   */
  'errors.crashTitle': 'Something went wrong',
  'errors.crashBody': 'An unexpected error occurred. Reload the page to start over.',
  'errors.crashReload': 'Reload',

  /**
   * Phase 3 — the engine-thrown rejections that surface verbatim in the UI
   * (JoinRoomPopover/ChatLayout alert lines, the /room and /nick system
   * lines). They interpolate the offending value; the templates here are the
   * single source (roomManager throws through `t`, locale-live at throw
   * time). Note the distinction: `errors.nicknameInvalid` is the RULE text,
   * `errors.invalidNickname` the quoted-value rejection.
   */
  'errors.roomLimitReached': 'Active room limit reached ({count})',
  'errors.roomNameInvalid': 'Invalid room name: "{name}"',
  'errors.invalidNickname': 'Invalid nickname: "{nickname}"',

  /**
   * Issue #291 (R4) — the fail-fast refusal when a join (or a reconnect of
   * every room) is attempted while direct mode parks the relays. Thrown by
   * roomManager as the typed DirectModeError, before any state change.
   */
  'errors.directModeJoinBlocked':
    'Direct mode is on: relays are disconnected. Turn it off in Settings → Network to join rooms.',

  /**
   * §10.3/RF-05 — a password room that exhausted the error heuristic without
   * finding any peer shows the single not-found message (wrong password and
   * nonexistent room are indistinguishable by design, so one wording covers
   * both). Rendered by roomStatusText.
   */
  'errors.roomNotFound': 'Room #{name} not found with that password',

  // Issue #300 (§12.7) — the shared drawing board. es tuteo; the hint and
  // labels speak the memory-only honesty (the board dies with the tab).
  // Issue #318 — the *Short keys are the compact phone visible labels; the
  // full sentences stay on aria-label/title.
  'board.toolLabel': 'Drawing tool',
  'board.tool.pen': 'Pen',
  'board.tool.eraser': 'Eraser',
  'board.colorLabel': 'Stroke color',
  'board.colorName': 'Color {n}',
  'board.sizeLabel': 'Stroke size',
  'board.undo': 'Undo my last stroke',
  'board.clear': 'Clear my strokes',
  'board.undoShort': 'Undo',
  'board.clearShort': 'Clear',
  /** Issue #345 (task 2) — the tools-row PNG download button: the compact
   * visible label ('PNG' in both locales — a file-format name, never
   * translated) rides next to the full descriptive accessible name. */
  'board.download': 'Download the board as a PNG image',
  'board.downloadShort': 'PNG',
  'board.close': 'Close the board',
  'board.hint': '{n} strokes · memory-only — lost when the tab closes',
  'board.open': 'Drawing board',
  'board.openAria': 'Open the shared drawing board',

  // -------------------------------------------------------------------------
  // stats — the floating stats HUD (issue #321, spec §12.9): the opt-in
  // widget's chrome and its per-row labels. Counts and sizes only — this
  // namespace never names a message, a file or a peer beyond the labels the
  // app already shows (peer nicknames). Reused vocabulary, never duplicated:
  // the transport path reuses `chat.linkDirect`/`chat.linkRelay` ('unknown'
  // renders nothing), peers ride the `common.peerCount` pair, handshake
  // failures ride the `settings.handshakeFailuresCount` pair and the relay
  // rows reuse `settings.relayRowOpen`/`relayRowClosed` +
  // `settings.emptyTrackersHint`. Uptime is rendered as literal `d/h/m/s`
  // units (the feed's HH:MM precedent — numeric formatting, not prose).
  // Issue #342 (task 4): the call counters and the live-call section — the
  // media and quality VALUES reuse the `call.*` vocabulary verbatim
  // (CallBar's naming, no forks); only the genuinely new labels live here.
  // -------------------------------------------------------------------------

  /** The collapsed chip: visible text and the base of its accessible name. */
  'stats.chipTitle': 'Stats',
  /** The chip toggle's accessible name and tooltip, collapsed / expanded
   * (aria-expanded carries the state; these name the ACTION). */
  'stats.expandTitle': 'Show session statistics',
  'stats.collapseTitle': 'Hide session statistics',
  /** The chip's aggregate-latency fragment (the mean over the peers with a
   * measured RTT; the fragment renders only when at least one is known). */
  'stats.chipLatency': 'avg {ms} ms',
  /** The expanded panel's accessible name (region label). */
  'stats.panelLabel': 'Session statistics',
  /** The honest netWatch state (snapshot.online === false): a visible note,
   * rendered instead of pretending the numbers are still live. */
  'stats.offlineNote': 'Offline — counters pause until the connection returns.',
  /** The relay section heading; the rows reuse the live-status vocabulary. */
  'stats.relaysHeading': 'Relays',
  /** Session summary rows ({count} are params through tPlural). */
  'stats.roomsCountOne': '{count} room joined',
  'stats.roomsCountOther': '{count} rooms joined',
  'stats.dmsCountOne': '{count} DM open',
  'stats.dmsCountOther': '{count} DMs open',
  'stats.uptimeLabel': 'Session uptime',
  /** Message counters (open decision 2 — totals + DM split; the DM rows are
   * a SUBSET of the message totals, control traffic its own pair). */
  'stats.messagesInLabel': 'Messages in',
  'stats.messagesOutLabel': 'Messages out',
  'stats.dmInLabel': 'DMs in',
  'stats.dmOutLabel': 'DMs out',
  'stats.controlInLabel': 'Control in',
  'stats.controlOutLabel': 'Control out',
  /** File counters: completed transfers with their APPLICATION bytes
   * (rendered through `formatByteCount`); aborted/failed are count-only
   * endings and render above zero only (diagnostics, not alarm). */
  'stats.filesSentLabel': 'Files sent',
  'stats.filesReceivedLabel': 'Files received',
  'stats.filesAbortedLabel': 'Transfers aborted',
  'stats.filesFailedLabel': 'Transfers failed',
  /** Call counters (issue #342 task 4): the session's call transitions.
   * Unlike the count-only file endings these render at zero too — zeros are
   * facts for event-driven counters. */
  'stats.callPlacedLabel': 'Calls placed',
  'stats.callAnsweredLabel': 'Calls answered',
  'stats.callDeclinedLabel': 'Calls declined',
  'stats.callMissedLabel': 'Calls missed',
  'stats.callFailedLabel': 'Calls failed',
  /** The engine's measured talk-time sum over ACTIVE calls, rendered in the
   * uptime format (`d/h/m/s` units — no prose round-trip). */
  'stats.callTalkLabel': 'Total talk time',
  /** The live-call section (rendered only while a call is live). The media
   * value reuses `call.action.voiceCall`/`call.action.videoCall` verbatim
   * (CallBar's naming — no fork) and the quality value reuses the
   * `call.quality.*` tier labels; the direction words are the section's
   * own. */
  'stats.callLiveHeading': 'Live call',
  'stats.callDirectionLabel': 'Direction',
  'stats.callDirectionOut': 'Outgoing',
  'stats.callDirectionIn': 'Incoming',
  'stats.callMediaLabel': 'Media',
  'stats.callDurationLabel': 'Duration',
  'stats.callQualityLabel': 'Quality',
  /** The wire-byte section (ICE-level totals, overhead honestly included);
   * the whole section renders nothing when no reading is determinable, and
   * the reset note renders when any peer's latest reading is a post-reset
   * basis — the reconnect is shown, never smoothed over (R3). */
  'stats.wireInLabel': 'Bytes in',
  'stats.wireOutLabel': 'Bytes out',
  'stats.wireResetNote': 'reset on reconnect',
  /** Per-peer detail fragments: the wire totals of one peer ({bytes} are
   * `formatByteCount` values), inside its expandable row. */
  'stats.wireInFragment': '{bytes} in',
  'stats.wireOutFragment': '{bytes} out',
  /** The per-peer section heading and the expandable peer row's toggle
   * titles (the row's visible label is the nickname; the collapsed detail
   * is open decision 5). */
  'stats.peersHeading': 'Peers',
  'stats.peerExpandTitle': 'Show peer statistics',
  'stats.peerCollapseTitle': 'Hide peer statistics',

  // -------------------------------------------------------------------------
  // call — peer voice & video calls (issue #320, spec §12.8): the inbound
  // consent card, the per-conversation call bar, the expanded overlay and
  // the entry points (DM header button, peer menu). Honest-state copy: the
  // quality lines render from MEASURED evidence only (the ladder's parked
  // flag and verdicts — an unknown verdict renders the tier alone), the
  // timeout line renders from the engine's recorded ring-timeout hint, and
  // the ended line is session-only (memory-only, dies with the tab).
  // -------------------------------------------------------------------------

  /** Entry-point actions (the DmHeader button and the peer menu items). */
  'call.action.voiceCall': 'Voice call',
  'call.action.videoCall': 'Video call',
  /** The inbound card's consent pair. */
  'call.accept': 'Accept',
  'call.decline': 'Decline',
  /** The live call's controls (visible text AND accessible names). */
  'call.hangup': 'Hang up',
  'call.muteMic': 'Mute',
  'call.unmuteMic': 'Unmute',
  'call.cameraOn': 'Turn camera on',
  'call.cameraOff': 'Turn camera off',
  'call.expand': 'Expand call',
  'call.expandVideo': 'Show video',
  'call.collapse': 'Collapse call',
  /** The screen-share control (issue #395): the start label renders while
   * nothing is shared; while the share is live the control becomes the
   * prominent Stop and the honest one-liner renders beside it — LIVE and
   * OUTBOUND, nothing recorded (the state is visible at all times, AC4). */
  'call.screenShare.start': 'Share screen',
  'call.screenShare.stop': 'Stop sharing',
  'call.screenShare.live':
    'You are sharing your screen — visible live to your peer; nothing is recorded.',
  /** The viewer-side share marker (an sr-only live region in the expanded
   * view; {nick} is the peer's display name). */
  'call.screenShare.peerLive': '{nick} is sharing their screen',
  /** Live state lines of the call bar ({nick} is the peer's display name). */
  'call.state.ringingOut': 'Ringing…',
  'call.state.connecting': 'Connecting…',
  /** The expanded overlay's accessible name (the dialog label). */
  'call.state.active': 'Call with {nick}, active',
  /** The inbound card's wording ({nick} interpolated; icon + text together). */
  'call.state.incomingVoice': '{nick} is calling you — voice call',
  'call.state.incomingVideo': '{nick} is calling you — video call',
  /** The session-only ended line ({duration} is mm:ss; plain when the call
   * never connected, so no duration is determinable). */
  'call.ended.duration': 'Call ended · {duration}',
  'call.ended.plain': 'Call ended',
  /** End reasons of the ended-line slot (one honest line each). */
  'call.reason.declined': 'Call declined',
  'call.reason.busy': 'Busy',
  'call.reason.unsupported': 'Their device could not share audio or video',
  'call.reason.failed': 'Call failed',
  /** The ring-timeout hint's line (the engine's recorded 'timeout' hint). */
  'call.reason.timeout': 'No answer — the call was not accepted',
  /** The quality indicator: the tier label plus, only on measured evidence,
   * the honest reason. The 3-segment glyph is the shape; this text is the
   * label — never color alone. */
  'call.quality.high': 'High',
  'call.quality.medium': 'Medium',
  'call.quality.low': 'Low',
  'call.quality.audioOnly': 'Audio-only',
  /** The parked floor's honest reason (ladder.parked). */
  'call.quality.weakConnection': 'Their connection is weak — switched to audio-only',
  /** The sustained-strain reason (verdict 'bad'; generic two-word wording —
   * the engine's verdict is a single flag, so no richer claim is made). */
  'call.quality.strain': 'High packet loss or latency',
  /** The honest offline hint (the engine's `'offline'` hint on the live
   * call during a network outage): a visible warning, never an
   * auto-cancel — the call may drop, and the peer-leave 'failed' end is
   * the honest terminator if it does. */
  'call.quality.offline': "You're offline — the call may drop",
  /** The relayed media path line (room DMs only, from the store's measured
   * linkPaths — omitted rather than guessed on signal DMs). */
  'call.onTurn': "You're on TURN",
  /** The hidden-tab incoming-call notification (RF-09 gate; locale-live). */
  'call.notification.title': 'gritos — incoming call',
  'call.notification.bodyVoice': '{nick} is calling you — voice call',
  'call.notification.bodyVideo': '{nick} is calling you — video call',
  /** Accessible names: the icon-only controls and the card's live region. */
  'call.aria.incomingVoice': 'Incoming voice call from {nick}',
  'call.aria.incomingVideo': 'Incoming video call from {nick}',
  'call.aria.voiceCall': 'Start voice call with {nick}',
  'call.aria.videoCall': 'Start video call with {nick}',
  'call.aria.mic': 'Toggle microphone',
  'call.aria.camera': 'Toggle camera',
  /** The screen-share control's action hints (the row pattern: the title
   * names the ACTION — one per state, start and stop). */
  'call.aria.screenShare': 'Share your screen',
  'call.aria.screenShareStop': 'Stop sharing your screen',
  /** The return-to-call chip's accessible name (issue #327; {nick} is the
   * peer's display name — the Unknown fallback renders when no seam
   * resolves one, never an invented name). */
  'call.aria.returnToCall': 'Return to the call with {nick}',
  'call.aria.returnToCallUnknown': 'Return to the active call',
  /** Typed refusals surfaced at the entry points (never silently swallowed). */
  'call.error.peerUnavailable': 'Peer unavailable right now',
  'call.error.mediaUnavailable': 'Microphone or camera unavailable — the call was not started',
  'call.error.inCall': 'You are already in a call',
  'call.error.cooldown': 'They declined a recent call — try again in a minute',

  // -------------------------------------------------------------------------
  // device — the in-call devices popover (issue #400, task 3): the control
  // row's "Devices" affordance and its anchored two-select surface (Camera
  // / Microphone, "Default" first). Live switching writes the preference
  // BEFORE the switch call (the engine reads the preference at switch
  // time) and reverts honestly on a failed switch — the warning toast
  // states the failure and the call continues on the previous device.
  // Enumeration honesty: a device the browser has not named yet renders
  // numbered by its list position ("Camera 2"); the preferred device the
  // enumeration no longer shows renders with the "(unavailable)" marker
  // instead of silently vanishing from the select.
  // -------------------------------------------------------------------------

  /** The row affordance's visible label — also its accessible name (the
   * row's documented pattern: no aria-label override; the title carries
   * the ACTION hint). */
  'call.device.button': 'Devices',
  /** The affordance's title: names the ACTION (the row's pattern). */
  'call.device.title': 'Choose camera and microphone',
  /** The popover surface's accessible name (role="dialog"). */
  'call.device.popoverAria': 'Call devices',
  /** The two group labels: each select's visible <label> text and, by
   * association, its accessible name. */
  'call.device.camera': 'Camera',
  'call.device.microphone': 'Microphone',
  /** The first option of both selects: clears the preference — the next
   * capture carries no deviceId and the browser default is used. */
  'call.device.default': 'Default',
  /** Honest fallback naming for a device the browser has not named yet
   * (pre-permission labels may be empty): numbered by its 1-based position
   * in the enumeration — the only fact available, never an invented name. */
  'call.device.cameraFallback': 'Camera {position}',
  'call.device.micFallback': 'Microphone {position}',
  /** The stale-preference marker: the preferred device is no longer in the
   * enumeration (unplugged). The option stays in the select — rendered as
   * the kind noun plus this marker — so the current preference remains
   * visible and revertible (AC2's honest staleness). */
  'call.device.unavailable': '(unavailable)',
  /** The failed live-switch toast (warning): the preference reverted, the
   * call continues on the previous device. */
  'call.device.switchFailed':
    'The device could not be switched — the call continues on the previous one.',
  // -------------------------------------------------------------------------
  // voice — voice-note recording in the composer (issue #391, task 2): the
  // mic button's name, the recording bar (timer + cap note + the two exits)
  // and the clip preview (audio playback, the three exits, the honest cap
  // marker). Memory-only honesty: a discarded or re-recorded take is gone;
  // nothing persists until the user sends.
  // -------------------------------------------------------------------------

  /** The mic button's accessible name AND tooltip (one wording, the #349
   * icon-only pattern). Verb-first (copy-style rule 2). */
  'voice.micAria': 'Record a voice note',
  /** The recording bar's visible title and its group accessible name. */
  'voice.recordingTitle': 'Recording voice note',
  /** The bar's static cap note: the recording ends by itself at the cap. */
  'voice.capNote': 'Stops automatically at 5 minutes',
  /** The recording bar's two exits: discard the take, or finalize it. */
  'voice.cancel': 'Cancel',
  'voice.stop': 'Stop',
  /** The sr-only polite announce's template: repeated every ~15 s while
   * recording ({duration} is mm:ss) — never per 1 s tick (no spam). */
  'voice.recordingAnnounce': 'Recording, {duration}',
  /** The preview bar's visible heading and its group accessible name. */
  'voice.previewTitle': 'Voice note ready',
  /** The honest cap marker that replaces the plain heading when the cap
   * auto-stopped the take (task 1's onAutoStop). */
  'voice.autoStopped': 'Stopped — 5-minute limit reached',
  /** The preview's duration: the <audio> element's accessible name
   * ({duration} is mm:ss; the same figure renders as visible text). */
  'voice.durationAria': 'Voice note, {duration}',
  /** The preview bar's three exits: hand the File to the send flow, discard
   * to rest to record again, or discard plain. */
  'voice.send': 'Send voice note',
  'voice.rerecord': 'Re-record',
  'voice.discard': 'Discard',
  /** The honest failure lines: a rejected mic start (denied/absent mic —
   * the raw getUserMedia rejection is never shown) and a mid-take recorder
   * error (nothing is kept). */
  'voice.startFailed': 'The microphone could not be started — check the permission and try again.',
  'voice.recordFailed': 'The recording failed — nothing was kept.',

  // -------------------------------------------------------------------------
  // export — the header transcript export (issue #390, task 2): the ghost
  // icon trigger in the ChatHeader/DmHeader action clusters and the two-
  // action anchored menu (Markdown / JSON) it opens, plus the honest
  // read-only subline. Memory-only honesty: the export reads the on-screen
  // feed and nothing else — the file exists only once the user picks a
  // format and downloads it.
  // -------------------------------------------------------------------------

  /** The trigger's accessible name AND tooltip (one wording, the #349
   * icon-only pattern), reused as the menu's accessible name. Verb-first
   * (copy-style rule 2); "conversation" covers room, DM and manual DM. */
  'export.buttonAria': 'Export the conversation',
  /** The two menu actions: the export formats, verb-first. */
  'export.markdownAction': 'Download as Markdown',
  'export.jsonAction': 'Download as JSON',
  /** The menu's honest subline (issue #390, AC4): the export reads the
   * in-memory session feed only — no storage, no network — and a file is
   * written solely when the user picks a format and downloads it. */
  'export.memoryNote': 'Read-only — nothing is saved until you download a file.',
} as const

/** Every legal dictionary key — the flat dotted literal union above. */
export type TranslationKey = keyof typeof en

/** One complete dictionary: every `en` key present, string-valued. */
export type Translations = Record<TranslationKey, string>
