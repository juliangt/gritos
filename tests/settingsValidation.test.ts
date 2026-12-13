// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DM_POLICIES,
  isValidRelayUrl,
  LEGACY_WEBTORRENT_TRACKERS,
  MAX_MUTED_FINGERPRINTS,
  MAX_RELAYS,
  normalizeSettings,
  relayIdentityKey,
  validateRelayEntry,
} from '../src/lib/validateSettings'
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../src/stores/useSettingsStore'

/**
 * Issue #29: the raw `gritos:settings` JSON is schema-validated on load.
 * Hostile/corrupt payloads must never reach the store — every field falls
 * back to the documented defaults (spec §8.1) — while the valid parts of a
 * mixed record survive. Covers both the pure pass and the rehydration path.
 * Issue #132: since the signaling transport swapped from
 * `@trystero-p2p/torrent` to `@trystero-p2p/nostr`, the persisted `trackers`
 * list means Nostr relays. The five retired WebTorrent default trackers are
 * evicted from stored/imported lists (they are BitTorrent servers and must
 * never receive NIP-01 signaling traffic), user-configured relays survive,
 * and a `relays` input alias hydrates settings that speak the new vocabulary.
 * Issue #288: the relay rule is tightened (no fragments, no credentials,
 * non-empty host) and the list gains a single-entry gate
 * (`validateRelayEntry`), an identity key (`relayIdentityKey`) collapsing
 * the equivalent spellings of one relay, and a MAX_RELAYS cap applied last
 * in the `normalizeSettings` rehydration pass.
 */

/** Fresh baseline for the pure pass (normalizeSettings never mutates it). */
const FALLBACK: typeof DEFAULT_SETTINGS = { ...DEFAULT_SETTINGS }

/** Issue #95 — a fingerprint in the 8×4 display form and its canonical form. */
const FP_DISPLAY = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
const FP_CANONICAL = 'A31F09BC77D24E5A51C0FFEE12345678'

/** `count` distinct canonical fingerprints, index-encoded in the low digits. */
function mutedList(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `A31F09BC77D24E5A51C0FFEE${index.toString(16).padStart(8, '0').toUpperCase()}`,
  )
}

/** Re-imports the store so it rehydrates from the current localStorage. */
async function rehydrate(): Promise<ReturnType<typeof useSettingsStore.getState>> {
  vi.resetModules()
  const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
  return freshStore.getState()
}

describe('normalizeSettings (issue #29 schema validation)', () => {
  it('returns full defaults for non-object payloads', () => {
    expect(normalizeSettings(null, FALLBACK)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings(42, FALLBACK)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings('[]', FALLBACK)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings(true, FALLBACK)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings([1, 2], FALLBACK)).toEqual(DEFAULT_SETTINGS)
  })

  it('clamps maxActiveRooms to 1–6 and defaults non-numbers', () => {
    expect(normalizeSettings({ maxActiveRooms: 1e9 }, FALLBACK)).toEqual({
      ...DEFAULT_SETTINGS,
      maxActiveRooms: 6,
    })
    expect(normalizeSettings({ maxActiveRooms: -3 }, FALLBACK).maxActiveRooms).toBe(1)
    expect(normalizeSettings({ maxActiveRooms: 3.9 }, FALLBACK).maxActiveRooms).toBe(3)
    expect(normalizeSettings({ maxActiveRooms: '3' }, FALLBACK).maxActiveRooms).toBe(4)
    expect(normalizeSettings({ maxActiveRooms: NaN }, FALLBACK).maxActiveRooms).toBe(4)
    expect(normalizeSettings({ maxActiveRooms: null }, FALLBACK).maxActiveRooms).toBe(4)
  })

  it('coerces booleans by type only', () => {
    expect(
      normalizeSettings({ autoJoinLobby: false, notifications: 1, rememberRooms: 'yes' }, FALLBACK),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      autoJoinLobby: false,
      notifications: false,
      rememberRooms: true,
    })
  })

  it('coerces rememberTurnCredentials by type only (issue #30)', () => {
    expect(normalizeSettings({ rememberTurnCredentials: false }, FALLBACK)).toEqual({
      ...DEFAULT_SETTINGS,
      rememberTurnCredentials: false,
    })
    // Only the exact `false` boolean turns it off; anything else falls back.
    expect(
      normalizeSettings({ rememberTurnCredentials: 0 }, FALLBACK).rememberTurnCredentials,
    ).toBe(true)
    expect(
      normalizeSettings({ rememberTurnCredentials: 'no' }, FALLBACK).rememberTurnCredentials,
    ).toBe(true)
    expect(normalizeSettings({}, FALLBACK).rememberTurnCredentials).toBe(true)
  })

  it('defaults shareHistory to silence and coerces it by type only (issue #102)', () => {
    // Absent or hostile → the documented default: false (the default is
    // silence — no history ever leaves without explicit consent).
    expect(DEFAULT_SETTINGS.shareHistory).toBe(false)
    expect(normalizeSettings({}, FALLBACK).shareHistory).toBe(false)
    expect(normalizeSettings({ shareHistory: 1 }, FALLBACK).shareHistory).toBe(false)
    expect(normalizeSettings({ shareHistory: 'yes' }, FALLBACK).shareHistory).toBe(false)
    expect(normalizeSettings({ shareHistory: null }, FALLBACK).shareHistory).toBe(false)
    // Only a real boolean survives, in either direction.
    expect(normalizeSettings({ shareHistory: true }, FALLBACK).shareHistory).toBe(true)
    expect(normalizeSettings({ shareHistory: false }, FALLBACK).shareHistory).toBe(false)
  })

  it('defaults globalDm to off and coerces it by type only (issue #105)', () => {
    // Absent or hostile → the documented default: false (joining the signal
    // swarm is a visible privacy decision, never a silent default — §12.5).
    expect(DEFAULT_SETTINGS.globalDm).toBe(false)
    expect(normalizeSettings({}, FALLBACK).globalDm).toBe(false)
    expect(normalizeSettings({ globalDm: 1 }, FALLBACK).globalDm).toBe(false)
    expect(normalizeSettings({ globalDm: 'yes' }, FALLBACK).globalDm).toBe(false)
    expect(normalizeSettings({ globalDm: null }, FALLBACK).globalDm).toBe(false)
    // Only a real boolean survives, in either direction.
    expect(normalizeSettings({ globalDm: true }, FALLBACK).globalDm).toBe(true)
    expect(normalizeSettings({ globalDm: false }, FALLBACK).globalDm).toBe(false)
  })

  it('defaults the Suggested disclosure to expanded and coerces it by type only (audit E10)', () => {
    // Absent or hostile → the documented default: true (the untouched
    // sidebar — collapsing is the user's explicit, persisted choice).
    expect(DEFAULT_SETTINGS.showSuggestedRooms).toBe(true)
    expect(normalizeSettings({}, FALLBACK).showSuggestedRooms).toBe(true)
    expect(normalizeSettings({ showSuggestedRooms: 1 }, FALLBACK).showSuggestedRooms).toBe(true)
    expect(normalizeSettings({ showSuggestedRooms: 'no' }, FALLBACK).showSuggestedRooms).toBe(true)
    expect(normalizeSettings({ showSuggestedRooms: null }, FALLBACK).showSuggestedRooms).toBe(true)
    // Only a real boolean survives, in either direction.
    expect(normalizeSettings({ showSuggestedRooms: true }, FALLBACK).showSuggestedRooms).toBe(true)
    expect(normalizeSettings({ showSuggestedRooms: false }, FALLBACK).showSuggestedRooms).toBe(
      false,
    )
  })

  it('defaults statsHud to off and coerces it by type only (issue #321)', () => {
    // Absent or hostile → the documented default: false (the floating
    // stats HUD is a pure local diagnostic — it never runs silently; off
    // means zero timers/sampling/counters, R4).
    expect(DEFAULT_SETTINGS.statsHud).toBe(false)
    expect(normalizeSettings({}, FALLBACK).statsHud).toBe(false)
    expect(normalizeSettings({ statsHud: 1 }, FALLBACK).statsHud).toBe(false)
    expect(normalizeSettings({ statsHud: 'yes' }, FALLBACK).statsHud).toBe(false)
    expect(normalizeSettings({ statsHud: null }, FALLBACK).statsHud).toBe(false)
    expect(normalizeSettings({ statsHud: undefined }, FALLBACK).statsHud).toBe(false)
    // Only a real boolean survives, in either direction.
    expect(normalizeSettings({ statsHud: true }, FALLBACK).statsHud).toBe(true)
    expect(normalizeSettings({ statsHud: false }, FALLBACK).statsHud).toBe(false)
  })

  it('allows only the real theme enum', () => {
    expect(normalizeSettings({ theme: 'purple' }, FALLBACK).theme).toBe('system')
    expect(normalizeSettings({ theme: 42 }, FALLBACK).theme).toBe('system')
    expect(normalizeSettings({ theme: 'dark' }, FALLBACK).theme).toBe('dark')
    expect(normalizeSettings({ theme: 'light' }, FALLBACK).theme).toBe('light')
  })

  it('accepts only the language enum and falls back to auto (issue #119)', () => {
    // Absent or hostile → the documented default: 'auto' (follow the
    // browser language). Same enum pass as `theme`.
    expect(DEFAULT_SETTINGS.language).toBe('auto')
    expect(normalizeSettings({}, FALLBACK).language).toBe('auto')
    // The valid values survive verbatim ('pt' joins with issue #393).
    expect(normalizeSettings({ language: 'en' }, FALLBACK).language).toBe('en')
    expect(normalizeSettings({ language: 'es' }, FALLBACK).language).toBe('es')
    expect(normalizeSettings({ language: 'pt' }, FALLBACK).language).toBe('pt')
    expect(normalizeSettings({ language: 'auto' }, FALLBACK).language).toBe('auto')
    // Anything else — unknown string, wrong type — falls back.
    expect(normalizeSettings({ language: 'fr' }, FALLBACK).language).toBe('auto')
    expect(normalizeSettings({ language: 42 }, FALLBACK).language).toBe('auto')
    expect(normalizeSettings({ language: null }, FALLBACK).language).toBe('auto')
    expect(normalizeSettings({ language: true }, FALLBACK).language).toBe('auto')
  })

  it('accepts only the text-size enum and falls back to medium (audit C10)', () => {
    // Absent or hostile → the documented default: 'm' (the untouched
    // Tailwind text scale). Same enum pass as `theme`/`language`.
    expect(DEFAULT_SETTINGS.textSize).toBe('m')
    expect(normalizeSettings({}, FALLBACK).textSize).toBe('m')
    // The three valid values survive verbatim.
    expect(normalizeSettings({ textSize: 's' }, FALLBACK).textSize).toBe('s')
    expect(normalizeSettings({ textSize: 'm' }, FALLBACK).textSize).toBe('m')
    expect(normalizeSettings({ textSize: 'l' }, FALLBACK).textSize).toBe('l')
    // Anything else — unknown string, wrong type — falls back.
    expect(normalizeSettings({ textSize: 'xl' }, FALLBACK).textSize).toBe('m')
    expect(normalizeSettings({ textSize: 'SMALL' }, FALLBACK).textSize).toBe('m')
    expect(normalizeSettings({ textSize: 42 }, FALLBACK).textSize).toBe('m')
    expect(normalizeSettings({ textSize: null }, FALLBACK).textSize).toBe('m')
    expect(normalizeSettings({ textSize: true }, FALLBACK).textSize).toBe('m')
  })

  it('accepts only the composer-Enter enum and falls back to send (audit D15)', () => {
    // Absent or hostile → the documented default: 'send' (the untouched
    // Enter-sends behavior — an upgrade never silently rewrites the
    // composer). Same enum pass as `theme`/`language`/`textSize`.
    expect(DEFAULT_SETTINGS.composerEnter).toBe('send')
    expect(normalizeSettings({}, FALLBACK).composerEnter).toBe('send')
    // The two valid values survive verbatim.
    expect(normalizeSettings({ composerEnter: 'send' }, FALLBACK).composerEnter).toBe('send')
    expect(normalizeSettings({ composerEnter: 'newline' }, FALLBACK).composerEnter).toBe('newline')
    // Anything else — unknown string, wrong type — falls back.
    expect(normalizeSettings({ composerEnter: 'break' }, FALLBACK).composerEnter).toBe('send')
    expect(normalizeSettings({ composerEnter: 'NEWLINE' }, FALLBACK).composerEnter).toBe('send')
    expect(normalizeSettings({ composerEnter: 42 }, FALLBACK).composerEnter).toBe('send')
    expect(normalizeSettings({ composerEnter: null }, FALLBACK).composerEnter).toBe('send')
    expect(normalizeSettings({ composerEnter: true }, FALLBACK).composerEnter).toBe('send')
  })

  it('accepts only the call-quality enum and falls back to auto (issue #320)', () => {
    // Issue #320 (task 5) — same enum pass as `theme`/`language`/`textSize`
    // /`composerEnter`: only 'auto' plus the four exact ladder tiers
    // survive verbatim; anything else — a guessed neighbor, a number, null
    // — falls back to 'auto' (the ladder-following default), never to a
    // tier the user did not type.
    expect(DEFAULT_SETTINGS.callQuality).toBe('auto')
    expect(normalizeSettings({}, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: 'auto' }, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: 'audio-only' }, FALLBACK).callQuality).toBe(
      'audio-only',
    )
    expect(normalizeSettings({ callQuality: 'low' }, FALLBACK).callQuality).toBe('low')
    expect(normalizeSettings({ callQuality: 'medium' }, FALLBACK).callQuality).toBe('medium')
    expect(normalizeSettings({ callQuality: 'high' }, FALLBACK).callQuality).toBe('high')
    expect(normalizeSettings({ callQuality: 'ultra' }, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: 'LOW' }, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: 42 }, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: null }, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: true }, FALLBACK).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: undefined }, FALLBACK).callQuality).toBe('auto')
  })

  it('accepts only the DM-policy enum and falls back to everyone (issue #405)', () => {
    // Issue #405 (task 1) — same enum pass as `theme`/`language`/`textSize`
    // /`composerEnter`/`callQuality`: only the two DM_POLICIES literals
    // survive verbatim; anything else — a guessed neighbor, a number, a
    // boolean, an object — falls back to 'everyone', the untouched
    // behavior. An unknown value is never promoted to the stricter gate:
    // the default stays open, the restriction is always the user's
    // explicit choice.
    expect(DM_POLICIES).toEqual(['everyone', 'contacts'])
    expect(DEFAULT_SETTINGS.dmPolicy).toBe('everyone')
    expect(normalizeSettings({}, FALLBACK).dmPolicy).toBe('everyone')
    // Both valid values survive verbatim.
    expect(normalizeSettings({ dmPolicy: 'everyone' }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: 'contacts' }, FALLBACK).dmPolicy).toBe('contacts')
    // Junk of every shape falls back to 'everyone'.
    expect(normalizeSettings({ dmPolicy: 'junk' }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: 'CONTACTS' }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: 'contact' }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: 42 }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: true }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: null }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: {} }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: ['contacts'] }, FALLBACK).dmPolicy).toBe('everyone')
    expect(normalizeSettings({ dmPolicy: undefined }, FALLBACK).dmPolicy).toBe('everyone')
  })

  it('accepts null or a non-empty device id and nulls junk (issue #400)', () => {
    // Absent or hostile → the documented default: null (the browser default
    // — no deviceId on the capture constraints). null is a VALUE here, the
    // one field pair where null survives the pass instead of meaning junk.
    expect(DEFAULT_SETTINGS.preferredCameraId).toBeNull()
    expect(DEFAULT_SETTINGS.preferredMicId).toBeNull()
    expect(normalizeSettings({}, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({}, FALLBACK).preferredMicId).toBeNull()
    expect(normalizeSettings({ preferredCameraId: null }, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({ preferredMicId: null }, FALLBACK).preferredMicId).toBeNull()
    // A non-empty string survives verbatim (an opaque MediaDeviceInfo id the
    // app never inspects).
    expect(normalizeSettings({ preferredCameraId: 'cam-1' }, FALLBACK).preferredCameraId).toBe(
      'cam-1',
    )
    expect(normalizeSettings({ preferredMicId: 'mic-7' }, FALLBACK).preferredMicId).toBe('mic-7')
    // Junk of every shape falls back to null — number, boolean, object,
    // array, undefined. The EMPTY STRING is junk too, never "default": it
    // must not survive to pin a `deviceId: { exact: '' }` no device matches.
    expect(normalizeSettings({ preferredCameraId: '' }, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({ preferredCameraId: 42 }, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({ preferredCameraId: true }, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({ preferredCameraId: {} }, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({ preferredCameraId: ['c'] }, FALLBACK).preferredCameraId).toBeNull()
    expect(normalizeSettings({ preferredMicId: '' }, FALLBACK).preferredMicId).toBeNull()
    expect(normalizeSettings({ preferredMicId: 0 }, FALLBACK).preferredMicId).toBeNull()
    expect(normalizeSettings({ preferredMicId: false }, FALLBACK).preferredMicId).toBeNull()
    expect(normalizeSettings({ preferredMicId: [] }, FALLBACK).preferredMicId).toBeNull()
    expect(normalizeSettings({ preferredMicId: undefined }, FALLBACK).preferredMicId).toBeNull()
  })

  it('keeps only well-formed wss:// trackers', () => {
    expect(
      normalizeSettings(
        { trackers: ['not a url', 'http://x', 'wss://', 42, 'wss://tracker.example:443'] },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://tracker.example:443'])
    expect(normalizeSettings({ trackers: 'wss://solo' }, FALLBACK).trackers).toEqual([])
    expect(normalizeSettings({ trackers: [] }, FALLBACK).trackers).toEqual([])
  })

  it('keeps only well-formed stun:/turn:/turns: ICE entries', () => {
    const { iceServers } = normalizeSettings(
      {
        iceServers: [
          42,
          null,
          {},
          { urls: 'http://bad.example' },
          { urls: 'stun:' },
          { urls: ['stun:one.example:19302', 'turn:two.example:3478'] },
          { urls: ['stun:ok.example', 42] },
          { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
          { urls: 'turn:creds.example', username: 5, credential: 'kept' },
          { urls: 'turns://secure.example:5349', injected: 'junk' },
          { urls: [] },
        ],
      },
      FALLBACK,
    )
    expect(iceServers).toEqual([
      { urls: ['stun:one.example:19302', 'turn:two.example:3478'] },
      { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
      // Non-string username dropped; the rest of the entry survives.
      { urls: 'turn:creds.example', credential: 'kept' },
      // Unknown keys inside an entry are dropped.
      { urls: 'turns://secure.example:5349' },
    ])
  })

  it('keeps TURN credentials on load while rememberTurnCredentials is on (issue #30)', () => {
    const { iceServers, rememberTurnCredentials } = normalizeSettings(
      {
        rememberTurnCredentials: true,
        iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
      },
      FALLBACK,
    )
    expect(rememberTurnCredentials).toBe(true)
    expect(iceServers).toEqual([
      { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
    ])
  })

  it('drops TURN credentials on load when rememberTurnCredentials is false (issue #30)', () => {
    const { iceServers } = normalizeSettings(
      {
        rememberTurnCredentials: false,
        iceServers: [
          { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
          { urls: 'stun:stun.example:19302' },
        ],
      },
      FALLBACK,
    )
    // urls/username survive; only the credential is gone.
    expect(iceServers).toEqual([
      { urls: 'turn:turn.example:3478', username: 'ana' },
      { urls: 'stun:stun.example:19302' },
    ])
  })

  it('keeps the valid parts of a mixed record and drops the rest', () => {
    expect(
      normalizeSettings(
        { maxActiveRooms: 99, theme: 'dark', notifications: 'yes', trackers: ['wss://ok.ejemplo'] },
        FALLBACK,
      ),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      maxActiveRooms: 6,
      theme: 'dark',
      trackers: ['wss://ok.ejemplo'],
    })
  })

  it('drops unknown keys instead of merging them into state', () => {
    const stored: unknown = JSON.parse(
      '{"theme":"dark","__proto__":{"hacked":true},"evil":"wss://x"}',
    )
    const result = normalizeSettings(stored, FALLBACK)
    expect(result).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark' })
    expect(Object.keys(result)).toEqual(Object.keys(DEFAULT_SETTINGS))
  })

  it('roundtrips a valid full record unchanged', () => {
    const valid: typeof DEFAULT_SETTINGS = {
      autoJoinLobby: false,
      trackers: ['wss://tracker.example:443'],
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
      maxActiveRooms: 2,
      theme: 'light',
      notifications: true,
      rememberRooms: false,
      rememberTurnCredentials: true,
      mutedFingerprints: [FP_CANONICAL],
      shareHistory: true,
      globalDm: true,
      language: 'es',
      textSize: 's',
      composerEnter: 'newline',
      showSuggestedRooms: false,
      statsHud: true,
      callQuality: 'low',
      preferredCameraId: 'cam-device',
      preferredMicId: 'mic-device',
      dmPolicy: 'contacts',
    }
    expect(normalizeSettings(valid, FALLBACK)).toEqual(valid)
  })
})

describe('normalizeSettings mute list (issue #95)', () => {
  it('accepts a valid list and stores it in canonical form', () => {
    // Spaced 8×4 display form and lowercase compact form both canonicalize.
    expect(
      normalizeSettings(
        { mutedFingerprints: [FP_DISPLAY, 'bbbb cccc dddd eeee ffff 0000 1111 2222'] },
        FALLBACK,
      ).mutedFingerprints,
    ).toEqual([FP_CANONICAL, 'BBBBCCCCDDDDEEEEFFFF000011112222'])
  })

  it('drops malformed entries and keeps the well-formed ones', () => {
    const { mutedFingerprints } = normalizeSettings(
      {
        mutedFingerprints: [
          FP_DISPLAY, // the only well-formed one
          'A31F 09BC 77D2 4E5A', // wrong length: 16 hex chars
          `${FP_CANONICAL}ABCD`, // wrong length: 36 hex chars
          'G31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678', // non-hex
          'A31F-09BC-77D2-4E5A-51C0-FFEE-1234-5678', // wrong separator
          '', // empty
          42, // non-string entries
          null,
          {},
        ],
      },
      FALLBACK,
    )
    expect(mutedFingerprints).toEqual([FP_CANONICAL])
  })

  it('falls back to [] for non-array payloads', () => {
    expect(
      normalizeSettings({ mutedFingerprints: FP_CANONICAL }, FALLBACK).mutedFingerprints,
    ).toEqual([])
    expect(normalizeSettings({ mutedFingerprints: 42 }, FALLBACK).mutedFingerprints).toEqual([])
    expect(normalizeSettings({}, FALLBACK).mutedFingerprints).toEqual([])
  })

  it('deduplicates entries that canonicalize to the same fingerprint', () => {
    expect(
      normalizeSettings(
        { mutedFingerprints: [FP_DISPLAY, FP_CANONICAL, FP_CANONICAL.toLowerCase()] },
        FALLBACK,
      ).mutedFingerprints,
    ).toEqual([FP_CANONICAL])
  })

  it('accepts exactly MAX_MUTED_FINGERPRINTS entries', () => {
    const full = mutedList(MAX_MUTED_FINGERPRINTS)
    expect(normalizeSettings({ mutedFingerprints: full }, FALLBACK).mutedFingerprints).toEqual(full)
  })

  it('rejects a list over the cap wholesale instead of truncating', () => {
    const over = mutedList(MAX_MUTED_FINGERPRINTS + 1)
    expect(normalizeSettings({ mutedFingerprints: over }, FALLBACK).mutedFingerprints).toEqual([])
  })
})

describe('normalizeSettings relay eviction and relays alias (issue #132)', () => {
  it('exports exactly the five documented legacy WebTorrent trackers', () => {
    expect([...LEGACY_WEBTORRENT_TRACKERS]).toEqual([
      'wss://open.ftorrent.com',
      'wss://tracker.webtorrent.dev',
      'wss://tracker.openwebtorrent.com',
      'wss://tracker.btorrent.xyz',
      'wss://tracker.files.fm:7073/announce',
    ])
  })

  it('keeps user-configured Nostr relays intact', () => {
    // The rule is unchanged for ordinary relays: well-formed wss:// URLs
    // survive, trimmed. A user-configured list is never rewritten apart
    // from the two issue #288 exceptions — duplicates collapse to their
    // first spelling and a list over MAX_RELAYS is capped — neither of
    // which touches this under-cap, duplicate-free list.
    expect(
      normalizeSettings(
        { trackers: ['  wss://relay.damus.io  ', 'wss://nos.lol'] },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://relay.damus.io', 'wss://nos.lol'])
    expect(isValidRelayUrl('wss://relay.damus.io')).toBe(true)
    expect(isValidRelayUrl('wss://open.ftorrent.com')).toBe(true)
  })

  it('evicts each legacy WebTorrent tracker while keeping valid relays', () => {
    // Mixed list: every legacy URL is surgically removed, the real relay
    // survives — the eviction never touches non-blocklisted entries.
    const { trackers } = normalizeSettings(
      {
        trackers: [
          'wss://open.ftorrent.com',
          'wss://relay.damus.io',
          'wss://tracker.webtorrent.dev',
          'wss://tracker.openwebtorrent.com',
          'wss://tracker.btorrent.xyz',
          'wss://tracker.files.fm:7073/announce',
        ],
      },
      FALLBACK,
    )
    expect(trackers).toEqual(['wss://relay.damus.io'])
  })

  it('evicts legacy trackers spelled with a different host case or trailing slash', () => {
    // The eviction compares the parsed host+path (hosts are
    // case-insensitive, a bare-host URL and its trailing-slash form are the
    // same server), so cosmetic respellings cannot smuggle a BitTorrent
    // tracker back into the relay list.
    expect(
      normalizeSettings(
        {
          trackers: [
            'wss://OPEN.FTORRENT.COM',
            'wss://tracker.webtorrent.dev/',
            'wss://relay.damus.io',
          ],
        },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://relay.damus.io'])
  })

  it('normalizes a list of only legacy trackers (and duplicates) to []', () => {
    // The [] result is the documented default, which lets
    // @trystero-p2p/nostr's defaultRelayUrls take over.
    expect(
      normalizeSettings(
        {
          trackers: [
            ...LEGACY_WEBTORRENT_TRACKERS,
            ...LEGACY_WEBTORRENT_TRACKERS,
            'wss://tracker.btorrent.xyz',
          ],
        },
        FALLBACK,
      ).trackers,
    ).toEqual([])
  })

  it('hydrates trackers from the relays input alias', () => {
    expect(normalizeSettings({ relays: ['wss://relay.damus.io'] }, FALLBACK).trackers).toEqual([
      'wss://relay.damus.io',
    ])
  })

  it('gives the persisted trackers field precedence over the relays alias', () => {
    expect(
      normalizeSettings(
        { trackers: ['wss://a.example'], relays: ['wss://b.example'] },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://a.example'])
  })

  it('evicts legacy trackers arriving via the relays alias too', () => {
    // Same list, same pass: the alias feeds the identical validation +
    // eviction pipeline, never a laxer one.
    expect(
      normalizeSettings(
        { relays: ['wss://tracker.openwebtorrent.com', 'wss://nos.lol'] },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://nos.lol'])
  })

  it('falls back to [] when the relays alias is not an array', () => {
    expect(normalizeSettings({ relays: 'junk' }, FALLBACK).trackers).toEqual([])
    expect(normalizeSettings({ relays: { 0: 'wss://relay.damus.io' } }, FALLBACK).trackers).toEqual(
      [],
    )
  })
})

describe('validateRelayEntry (issue #288)', () => {
  it.each([
    // [candidate, the trimmed user string that gets stored on success]
    ['wss://relay.example', 'wss://relay.example'],
    ['  wss://relay.example  ', 'wss://relay.example'],
    ['WSS://Relay.Example', 'WSS://Relay.Example'],
    ['wss://relay.example:443', 'wss://relay.example:443'],
    ['wss://relay.example/nostr', 'wss://relay.example/nostr'],
    ['wss://relay.example?x=1', 'wss://relay.example?x=1'],
    ['wss://[::1]:9000', 'wss://[::1]:9000'],
  ])('accepts %j and returns the user string, trimmed', (input, expected) => {
    expect(isValidRelayUrl(input)).toBe(true)
    expect(validateRelayEntry(input, [])).toEqual({ ok: true, url: expected })
  })

  it.each([
    // [candidate, the first blocking reason in the fixed check order]
    ['wss://', 'malformed'], // empty host
    ['ws://relay.example', 'malformed'], // ws:// stays rejected
    ['http://relay.example', 'malformed'], // wrong scheme
    ['wss://relay example', 'malformed'], // space breaks the host parse
    ['wss://user:pass@relay.example', 'not-allowed'], // credentials
    ['wss://relay.example/#frag', 'not-allowed'], // fragment
    ['wss://tracker.openwebtorrent.com', 'legacy-tracker'], // retired BitTorrent default
  ])('rejects %j with reason %j', (input, reason) => {
    // The base relay rule (isValidRelayUrl) rejects the malformed and
    // not-allowed shapes too; only the legacy-tracker case stays `true`
    // there — the blocklist is a separate eviction pass, not the rule.
    expect(isValidRelayUrl(input)).toBe(reason === 'legacy-tracker')
    expect(validateRelayEntry(input, [])).toEqual({ ok: false, reason })
  })

  it('rejects a duplicate spelled any of the four equivalent ways', () => {
    const current = ['wss://relay.example']
    for (const spelling of [
      'wss://relay.example',
      'wss://relay.example/',
      'wss://relay.example:443',
      'WSS://RELAY.example',
    ]) {
      expect(validateRelayEntry(spelling, current)).toEqual({ ok: false, reason: 'duplicate' })
    }
  })

  it('refuses the MAX_RELAYS+1th entry instead of evicting one', () => {
    const current = [
      'wss://one.example',
      'wss://two.example',
      'wss://three.example',
      'wss://four.example',
      'wss://five.example',
    ]
    expect(current).toHaveLength(MAX_RELAYS)
    expect(validateRelayEntry('wss://six.example', current)).toEqual({ ok: false, reason: 'full' })
    // The checks run in a fixed order: a duplicate on a full list reports
    // 'duplicate' (the duplicate check runs before the cap).
    expect(validateRelayEntry('WSS://ONE.example', current)).toEqual({
      ok: false,
      reason: 'duplicate',
    })
  })

  it('reports legacy-tracker before duplicate when both would apply', () => {
    // Fixed order: the blocklist is checked before the duplicate pass.
    expect(validateRelayEntry('wss://tracker.btorrent.xyz', ['wss://tracker.btorrent.xyz'])).toEqual(
      { ok: false, reason: 'legacy-tracker' },
    )
  })
})

describe('relayIdentityKey (issue #288)', () => {
  it('maps the four equivalent spellings of one relay to the same key', () => {
    const spellings = [
      'wss://relay.example',
      'wss://relay.example/',
      'wss://relay.example:443',
      'WSS://RELAY.example',
    ]
    const keys = spellings.map((spelling) => relayIdentityKey(spelling))
    expect(new Set(keys).size).toBe(1)
    // WHATWG serialization: lowercased scheme/host, default port stripped,
    // empty path normalized to '/'.
    expect(keys[0]).toBe('wss://relay.example/')
  })

  it('keeps distinct hosts, paths and queries apart', () => {
    const keys = [
      'wss://a.example',
      'wss://b.example',
      'wss://a.example/nostr',
      'wss://a.example?x=1',
    ].map((spelling) => relayIdentityKey(spelling))
    expect(new Set(keys).size).toBe(4)
  })
})

describe('normalizeTrackers relay hardening (issue #288)', () => {
  it('evicts fragment and credential entries on rehydration', () => {
    expect(
      normalizeSettings(
        { trackers: ['wss://a.example/#frag', 'wss://user:pass@b.example', 'wss://c.example'] },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://c.example'])
  })

  it('collapses duplicates to the first spelling of each relay', () => {
    expect(
      normalizeSettings(
        {
          trackers: [
            '  wss://a.example  ',
            'wss://a.example/',
            'WSS://A.example:443',
            'wss://b.example',
          ],
        },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://a.example', 'wss://b.example'])
  })

  it('returns exactly MAX_RELAYS entries unchanged and in order', () => {
    const full = [
      'wss://one.example',
      'wss://two.example',
      'wss://three.example',
      'wss://four.example',
      'wss://five.example',
    ]
    expect(full).toHaveLength(MAX_RELAYS)
    expect(normalizeSettings({ trackers: full }, FALLBACK).trackers).toEqual(full)
  })

  it('caps MAX_RELAYS + 2 entries to the first MAX_RELAYS in order', () => {
    const seven = [
      'wss://one.example',
      'wss://two.example',
      'wss://three.example',
      'wss://four.example',
      'wss://five.example',
      'wss://six.example',
      'wss://seven.example',
    ]
    expect(normalizeSettings({ trackers: seven }, FALLBACK).trackers).toEqual(
      seven.slice(0, MAX_RELAYS),
    )
  })

  it('runs the cap last so legacy trackers cannot consume a real relay slot', () => {
    // Five legacy trackers followed by one real relay: the cap is applied
    // to the survivors, so the real relay comes back — not [].
    expect(
      normalizeSettings(
        { trackers: [...LEGACY_WEBTORRENT_TRACKERS, 'wss://relay.damus.io'] },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://relay.damus.io'])
  })

  it('never empties a non-empty list via the cap', () => {
    // Malformed, legacy and duplicate entries flood the head of the list;
    // the surviving relays still come back. Only an input with no valid
    // relay at all normalizes to [] ("back to defaults" — see the issue
    // #132 suite for the legacy-only case).
    expect(
      normalizeSettings(
        {
          trackers: [
            'not a url',
            'wss://tracker.btorrent.xyz',
            'wss://a.example/#frag',
            'wss://user:pass@a.example',
            'wss://a.example',
            'WSS://A.example/',
            'wss://b.example',
          ],
        },
        FALLBACK,
      ).trackers,
    ).toEqual(['wss://a.example', 'wss://b.example'])
  })
})

describe('settings rehydration falls back to safe defaults (issue #29)', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('falls back to full defaults on corrupt JSON', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{not json')
    expect((await rehydrate()).settings).toEqual(DEFAULT_SETTINGS)
  })

  it('falls back to full defaults on valid JSON with the wrong shape', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, '42')
    expect((await rehydrate()).settings).toEqual(DEFAULT_SETTINGS)

    localStorage.setItem(SETTINGS_STORAGE_KEY, '"[]"')
    expect((await rehydrate()).settings).toEqual(DEFAULT_SETTINGS)

    localStorage.setItem(SETTINGS_STORAGE_KEY, '[]')
    expect((await rehydrate()).settings).toEqual(DEFAULT_SETTINGS)

    localStorage.setItem(SETTINGS_STORAGE_KEY, 'null')
    expect((await rehydrate()).settings).toEqual(DEFAULT_SETTINGS)
  })

  it('clamps hostile numbers and drops junk lists and keys on load', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        maxActiveRooms: 1e9,
        theme: 'purple',
        trackers: ['not a url', 'http://x', 42, 'wss://ok.ejemplo'],
        iceServers: [{ urls: 'javascript:alert(1)' }, { urls: 'stun:real.example' }],
        hackerField: true,
      }),
    )
    const { settings } = await rehydrate()
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      maxActiveRooms: 6,
      trackers: ['wss://ok.ejemplo'],
      iceServers: [{ urls: 'stun:real.example' }],
    })
    expect(settings).not.toHaveProperty('hackerField')
  })

  it('loads a valid record as-is', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        autoJoinLobby: false,
        trackers: ['wss://tracker.example:443'],
        iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
        maxActiveRooms: 5,
        theme: 'dark',
        notifications: true,
        rememberRooms: false,
      }),
    )
    const { settings } = await rehydrate()
    expect(settings.autoJoinLobby).toBe(false)
    expect(settings.trackers).toEqual(['wss://tracker.example:443'])
    expect(settings.iceServers).toEqual([
      { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
    ])
    expect(settings.maxActiveRooms).toBe(5)
    expect(settings.theme).toBe('dark')
    expect(settings.notifications).toBe(true)
    expect(settings.rememberRooms).toBe(false)
  })

  it('strips stale stored TURN credentials when remembering is off (issue #30)', async () => {
    // A record written before the toggle existed (or by hand) still honors
    // the toggle on load: credentials never reach the rehydrated state.
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        rememberTurnCredentials: false,
        iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
      }),
    )
    const { settings } = await rehydrate()
    expect(settings.rememberTurnCredentials).toBe(false)
    expect(settings.iceServers).toEqual([{ urls: 'turn:turn.example:3478', username: 'ana' }])
  })

  it('loads a persisted mute list and drops corrupt entries on the way in (issue #95)', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        mutedFingerprints: [FP_DISPLAY, 'A31F 09BC 77D2 4E5A', 'not-a-fingerprint', 42],
      }),
    )
    const { settings } = await rehydrate()
    expect(settings.mutedFingerprints).toEqual([FP_CANONICAL])
  })

  it('rejects an over-cap persisted mute list wholesale (issue #95)', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ mutedFingerprints: mutedList(MAX_MUTED_FINGERPRINTS + 1) }),
    )
    const { settings } = await rehydrate()
    expect(settings.mutedFingerprints).toEqual([])
  })

  it('loads a persisted consent flag and falls back to silence when it is junk (issue #102)', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ shareHistory: true }))
    expect((await rehydrate()).settings.shareHistory).toBe(true)

    // A record written before the toggle existed (or by hand) stays silent.
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect((await rehydrate()).settings.shareHistory).toBe(false)

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ shareHistory: 'on' }))
    expect((await rehydrate()).settings.shareHistory).toBe(false)
  })

  it('loads a persisted globalDm flag and falls back to off when it is junk (issue #105)', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ globalDm: true }))
    expect((await rehydrate()).settings.globalDm).toBe(true)

    // A record written before the toggle existed stays off — the swarm is
    // never joined silently after an upgrade.
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect((await rehydrate()).settings.globalDm).toBe(false)

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ globalDm: 'on' }))
    expect((await rehydrate()).settings.globalDm).toBe(false)
  })

  it('loads a persisted language and falls back to auto when it is junk (issue #119)', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: 'es' }))
    expect((await rehydrate()).settings.language).toBe('es')

    // A record written before the field existed (or by hand) follows the
    // browser after an upgrade — nothing is pinned silently.
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect((await rehydrate()).settings.language).toBe('auto')

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: 'fr' }))
    expect((await rehydrate()).settings.language).toBe('auto')
  })

  it('loads a persisted DM policy and falls back to everyone when it is junk (issue #405)', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ dmPolicy: 'contacts' }))
    expect((await rehydrate()).settings.dmPolicy).toBe('contacts')

    // A record written before the field existed (or by hand) stays on the
    // untouched behavior after an upgrade — nothing is gated silently.
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect((await rehydrate()).settings.dmPolicy).toBe('everyone')

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ dmPolicy: 'only-friends' }))
    expect((await rehydrate()).settings.dmPolicy).toBe('everyone')
  })

  it('loads a persisted device preference and nulls junk on the way in (issue #400)', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ preferredCameraId: 'cam-1', preferredMicId: 'mic-1' }),
    )
    const loaded = (await rehydrate()).settings
    expect(loaded.preferredCameraId).toBe('cam-1')
    expect(loaded.preferredMicId).toBe('mic-1')

    // A record written before the fields existed (or by hand) stays on the
    // browser default — nothing is pinned silently after an upgrade.
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    const old = (await rehydrate()).settings
    expect(old.preferredCameraId).toBeNull()
    expect(old.preferredMicId).toBeNull()

    // The empty string is junk, not "default": it normalizes to null so no
    // unmatchable deviceId can reach the capture constraints, while a real
    // sibling preference survives.
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ preferredCameraId: '', preferredMicId: 'mic-2' }),
    )
    const mixed = (await rehydrate()).settings
    expect(mixed.preferredCameraId).toBeNull()
    expect(mixed.preferredMicId).toBe('mic-2')
  })

  it('evicts persisted legacy WebTorrent trackers back to [] on load (issue #132)', async () => {
    // A long-running browser may still carry the retired
    // @trystero-p2p/torrent defaults under gritos:settings; after the
    // transport swap they must never receive Nostr signaling. The
    // rehydrated store ends up with [] — the documented default, which
    // activates @trystero-p2p/nostr's own defaultRelayUrls.
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ trackers: [...LEGACY_WEBTORRENT_TRACKERS] }),
    )
    expect((await rehydrate()).settings.trackers).toEqual([])
  })
})
