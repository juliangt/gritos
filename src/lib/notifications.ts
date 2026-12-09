import { t } from '../i18n/index'
import { useAppStore } from '../stores/useAppStore'
import { useSettingsStore } from '../stores/useSettingsStore'

/**
 * Desktop notifications — spec §10.5/RF-09. The full gate is:
 * browser permission granted AND settings.notifications on AND the tab
 * hidden (document.hidden). Only two triggers exist: (a) a room message
 * mentioning `@<own-nickname>` and (b) an incoming DM. Titles/bodies use
 * the exact §10.5 formats; clicking focuses the window and navigates to
 * the origin view. Every Notification access is guarded so environments
 * without the API (tests, old browsers) can never crash.
 *
 * Issue #119 phase 2 — i18n: the title/body builders resolve through `t()`
 * on EVERY call (locale-live — the notify* entry points call them at fire
 * time, never at module scope), so a notification renders in the locale
 * active when it fires.
 *
 * Audit H3 — stacked, recognizable notifications: every notification
 * carries the PWA icon and a per-conversation `tag` (the room id or the DM
 * conversation key) with `renotify: true`, so same-conversation alerts
 * stack/replace per chat and re-alerting works on Chromium (without
 * `renotify` a same-tag notification replaces the old one silently). No
 * sound is requested: the OS plays its own alert, and a custom sound is an
 * extra surface that needs an explicit opt-in design (a setting) — see the
 * useUnreadCues hook for the visible-window attention cues (title +
 * favicon badge).
 */

/** §10.5 — exact DM title format: 'gritos — DM from <nick>'. Locale-live. */
export function dmNotificationTitle(nick: string): string {
  return t('notifications.dmTitle', { nick })
}

/** §10.5 — exact mention title format: 'gritos — mention in #<room>'. Locale-live. */
export function mentionNotificationTitle(roomName: string): string {
  return t('notifications.mentionTitle', { room: roomName })
}

/** §10.5 — exact body format: '<nick>: <text>'. Locale-neutral (names are data). */
export function notificationBody(nick: string, text: string): string {
  return t('notifications.body', { nick, text })
}

export interface NotificationGating {
  /** document.hidden — notifications only fire for hidden tabs. */
  hidden: boolean
  /** Notification.permission, or undefined when the API does not exist. */
  permission: string | undefined
  /** settings.notifications — the user's master toggle (RF-09). */
  enabled: boolean
}

/** Pure gate (RF-09): settings on AND hidden tab AND permission granted. */
export function shouldNotify(gating: NotificationGating): boolean {
  return gating.enabled && gating.hidden && gating.permission === 'granted'
}

/**
 * Transport-level gate kept from M3 (hidden + granted) — used internally
 * and by legacy callers; the settings toggle is checked separately.
 */
export function shouldNotifyDm(gating: Omit<NotificationGating, 'enabled'>): boolean {
  return gating.hidden && gating.permission === 'granted'
}

export interface IncomingDm {
  peerId: string
  nick: string
  text: string
}

export interface RoomMention {
  roomId: string
  /** Normalized room name, without '#'. */
  roomName: string
  nick: string
  text: string
}

interface FocusableNotification {
  onclick: (() => void) | null
  /** The programmatic dismissal the incoming-call notification uses. */
  close(): void
}

/**
 * Audit H3 — the Notification constructor options beyond `body`. `renotify`
 * is a recent addition to the DOM lib it may be missing from older
 * TypeScript targets, so it is declared explicitly here.
 */
interface TaggedNotificationOptions extends NotificationOptions {
  /** Chromium/Android: re-alert when a same-tag notification fires again. */
  renotify?: boolean
}

/**
 * The notification icon: the PWA install icon (public/icons/icon-192.png,
 * the manifest's `any` 192px entry). Relative URL like every asset in the
 * build (issue #40), so subpath deployments (GitHub Pages project sites)
 * resolve it.
 */
const NOTIFICATION_ICON = './icons/icon-192.png'

/** True when the API exists and the user allowed notifications. */
export function isNotificationPermissionGranted(): boolean {
  try {
    return typeof Notification !== 'undefined' && Notification.permission === 'granted'
  } catch {
    return false
  }
}

/**
 * Requests browser notification permission (RF-07, the Privacy tab). Never
 * throws; resolves to undefined when the API does not exist.
 */
export function requestNotificationPermission(): Promise<string | undefined> {
  try {
    if (typeof Notification === 'undefined') return Promise.resolve(undefined)
    return Notification.requestPermission().catch(() => undefined)
  } catch {
    return Promise.resolve(undefined)
  }
}

/** The three RF-07 permission states, for the settings UI wording. */
export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

export function notificationPermissionState(): NotificationPermissionState {
  try {
    if (typeof Notification === 'undefined') return 'unsupported'
    const permission = Notification.permission
    if (permission === 'granted' || permission === 'denied') return permission
    return 'default'
  } catch {
    return 'unsupported'
  }
}

/** RF-09 gate evaluated against the live environment + settings store. */
function gateOpen(): boolean {
  if (typeof document === 'undefined' || !document.hidden) return false
  if (typeof Notification === 'undefined') return false
  return shouldNotify({
    hidden: true,
    permission: Notification.permission,
    enabled: useSettingsStore.getState().settings.notifications,
  })
}

/**
 * Shows a notification and wires its click handler; true when shown.
 * `tag` is the conversation key (room id / DM peer id): same-conversation
 * notifications stack (replace each other) per chat instead of piling up,
 * and `renotify: true` makes a re-alert audible/visible again on Chromium.
 */
function show(title: string, body: string, tag: string, onClick: () => void): boolean {
  try {
    if (!gateOpen()) return false
    const options: TaggedNotificationOptions = {
      body,
      icon: NOTIFICATION_ICON,
      tag,
      renotify: true,
    }
    const notification = new Notification(title, options) as FocusableNotification
    notification.onclick = () => {
      window.focus()
      onClick()
    }
    return true
  } catch {
    // No Notification API, denied permission lookups, or construction
    // failures: notifications are best-effort and must never crash the app.
    return false
  }
}

/**
 * Incoming DM notification (§10.5): title 'gritos — DM de <nick>', body
 * '<nick>: <text>'; click focuses the tab and opens the DM view. Tagged
 * with the DM conversation key so alerts stack per peer.
 */
export function notifyIncomingDm(dm: IncomingDm): boolean {
  return show(dmNotificationTitle(dm.nick), notificationBody(dm.nick, dm.text), dm.peerId, () => {
    useAppStore.getState().setActiveView({ kind: 'dm', peerId: dm.peerId })
  })
}

/**
 * Room mention notification (§10.5): title 'gritos — mention in #<room>',
 * body '<nick>: <text>'; click focuses the tab and opens the room view.
 * Tagged with the room id so alerts stack per room.
 */
export function notifyMention(mention: RoomMention): boolean {
  return show(
    mentionNotificationTitle(mention.roomName),
    notificationBody(mention.nick, mention.text),
    mention.roomId,
    () => {
      useAppStore.getState().setActiveView({ kind: 'room', id: mention.roomId })
    },
  )
}

export interface IncomingCall {
  /** The transport peerId of the caller (the tag basis, like the DM one). */
  peerId: string
  /** The caller's display name, resolved by the UI from existing seams. */
  nick: string
  /** What the invite asks: voice or video wording on the notification. */
  media: 'audio' | 'av'
}

/** Locale-live title of the incoming-call notification (the RF-09 gate). */
function callNotificationTitle(): string {
  return t('call.notification.title')
}

/** Locale-live body: '{nick} is calling you — voice/video'. */
function callNotificationBody(nick: string, media: 'audio' | 'av'): string {
  return t(media === 'av' ? 'call.notification.bodyVideo' : 'call.notification.bodyVoice', { nick })
}

/**
 * Incoming-call notification (issue #320 task 4, the RF-09 mold): the SAME
 * gate as every notification — permission granted AND settings.notifications
 * on AND document.hidden (a visible tab already shows the inbound card, so
 * alerting twice would be noise). Click focuses the window; the UI decides
 * where to land (the answer lives in the card, visible once the tab is
 * focused — no navigation guess from here). Tagged per caller so a re-ring
 * replaces instead of piling up.
 *
 * Unlike the message notifications, this one is DISMISSED programmatically:
 * it returns a close handle the inbound card calls when the ring resolves
 * (accept, decline, expiry) — the OS alert must not outlive the ring it
 * announces. When the gate is closed (or the API is absent) the handle is a
 * no-op and the notification self-expires, per the OS default.
 */
export function notifyIncomingCall(call: IncomingCall): () => void {
  try {
    if (!gateOpen()) return () => {}
    const options: TaggedNotificationOptions = {
      body: callNotificationBody(call.nick, call.media),
      icon: NOTIFICATION_ICON,
      tag: `call:${call.peerId}`,
      renotify: true,
    }
    const notification = new Notification(callNotificationTitle(), options) as FocusableNotification
    notification.onclick = () => {
      window.focus()
    }
    return () => {
      try {
        notification.close()
      } catch {
        // A platform that refuses close() leaves the self-expiry default.
      }
    }
  } catch {
    // No Notification API, denied permission lookups, or construction
    // failures: notifications are best-effort and must never crash the app.
    return () => {}
  }
}
