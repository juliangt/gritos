/**
 * Issue #434 — the documented default `Settings` record (spec §8.1),
 * extracted from the SPA's `useSettingsStore` into the pure core module so
 * BOTH hosts share one implementation: the SPA store (which re-exports the
 * constant unchanged) and the SDK headless client (whose memory-only
 * settings start from exactly these defaults, see `src/lib/client`).
 *
 * This is a PURE code move — the values are byte-identical, and every
 * existing consumer keeps importing the name from the store. Pure module:
 * no runtime imports, no DOM, no React, no Zustand, no i18n.
 */

import type { Settings } from './types'

/** Documented defaults — spec §8.1. */
export const DEFAULT_SETTINGS: Settings = {
  autoJoinLobby: true,
  trackers: [],
  iceServers: [],
  maxActiveRooms: 4,
  theme: 'system',
  notifications: false,
  rememberRooms: true,
  // Issue #30: credentials persist by default; false keeps them session-only.
  rememberTurnCredentials: true,
  // Issue #95: the mute list persists inside this same record (spec §8.2,
  // no sixth `gritos:*` key) and is therefore wiped by the panic button.
  mutedFingerprints: [],
  // Issue #102: history gossip is strictly opt-in — the default is silence;
  // only an explicit peer request can ever pull history, and only while
  // this consent flag is on.
  shareHistory: false,
  // Issue #105 (spec §12.5): the global DM signaling channel is strictly
  // opt-in — joining the well-known swarm exposes IP, fingerprint and
  // nickname to every opt-in peer, so the default is OFF and leaving wipes
  // every piece of signal-swarm state.
  globalDm: false,
  // Issue #119: 'auto' follows the browser language (Portuguese for pt*,
  // Spanish for es*, English otherwise); the i18n runtime resolves it on
  // boot and on change.
  language: 'auto',
  // Audit C10: 'm' is the untouched Tailwind text scale; 's'/'l' re-scale
  // the `--text-*` variables via the data-textsize attribute on <html>.
  textSize: 'm',
  // Audit D15: 'send' is the untouched RF-03 behavior (Enter sends,
  // Shift+Enter breaks the line); 'newline' swaps plain Enter to a line
  // break, with Ctrl/Cmd+Enter and the Send button as the send paths.
  composerEnter: 'send',
  // Audit E10: the Suggested section starts expanded — the untouched
  // sidebar; collapsing it is the user's explicit, persisted choice.
  showSuggestedRooms: true,
  // Issue #321: the floating stats HUD is strictly opt-in — a pure local
  // diagnostic never runs silently, and off means zero timers/sampling
  // (R4). Rides inside this same record (spec §8.2: no sixth
  // `gritos:*` key), so the panic button wipes it with the rest.
  statsHud: false,
  // Issue #320: the peer-call quality preference — 'auto' follows the
  // engine's adaptive ladder (open decision 4's ladder starts at `medium`);
  // a named tier pins the sending tier exactly. Rides inside this same
  // record (spec §8.2: no sixth `gritos:*` key), so the panic button wipes
  // it with the rest.
  callQuality: 'auto',
  // Issue #400: the preferred capture devices — null is the browser default
  // (null is a VALUE here: the engine only pins a `deviceId: { exact }` when
  // a device was chosen, and keeps the pin across its stale-device fallback).
  // Rides inside this same record (spec §8.2: no sixth `gritos:*` key), so
  // the panic button wipes it with the rest.
  preferredCameraId: null,
  preferredMicId: null,
  // Issue #405: the DM acceptance gate — 'everyone' is the untouched
  // behavior (any peer sharing a room can open a room-backed DM cold);
  // 'contacts' is an explicit, persisted privacy decision, never a silent
  // default. Rides inside this same record (spec §8.2: no sixth
  // `gritos:*` key), so the panic button wipes it with the rest.
  dmPolicy: 'everyone',
}
