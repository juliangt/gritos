import type { ReactNode } from 'react'

/**
 * Hand-rolled inline SVG icon set (audit C1): the emoji/text glyphs that
 * served as icons (☰ ⤴ ⚙ ✕ 🔒 🙂 🔇 ⚠ ✓✓ ↓) rendered inconsistently —
 * in the same header bar ⚙ came from an emoji font (full color, per-OS
 * artwork) while ☰ was a text glyph. Every icon here is one monochrome
 * inline SVG so the whole set inherits `currentColor` and renders
 * identically on every OS.
 *
 * House rules (all icons, no exceptions):
 * - One 20×20 viewBox grid, drawn for ~16-20 px rendering.
 * - Monochrome via `currentColor`: the root carries `stroke="currentColor"`
 *   and `fill="none"`, stroke-based artwork with a uniform 1.5 stroke
 *   width; fills only where a shape cannot read as a stroke (the two
 *   one-pixel smile eyes are `strokeLinecap` dots).
 * - Default 20×20 px; the `size` prop scales both sides (the stroke
 *   scales with the viewBox, so small sizes stay proportional).
 * - `aria-hidden="true"` + `focusable="false"`: icons are decorations —
 *   every control keeps its own aria-label/title, and a glyph that only
 *   ever was decoration leaves the accessibility tree instead of being
 *   read as text.
 * - `shrink-0` in the className so flex rows never squash the artwork.
 *
 * CONTENT emoji are deliberately NOT here: reaction values (the whitelist
 * emojis in the quick-pick bar and the aggregated chips), the frozen
 * spec-copy strings that carry a glyph inside the text (§10.x markers,
 * the '↓'/'⚠' prefixes pinned by the i18n suites, '🔒 encrypted message')
 * are message content or pinned text, not icons — they stay as-is.
 */

export interface IconProps {
  /** Rendered width/height in px (default 20 — the viewBox grid). */
  size?: number
  /** Extra classes appended after the shared `shrink-0`. */
  className?: string
}

function IconBase({ size = 20, className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0${className === undefined ? '' : ` ${className}`}`}
    >
      {children}
    </svg>
  )
}

/** Sidebar toggle (the old ☰ text glyph): three equal horizontal bars. */
export function MenuIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" />
    </IconBase>
  )
}

/** Share / external (the old ⤴ glyph): arrow leaving toward the top right. */
export function ShareIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M6 14 14 6" />
      <path d="M7.5 6H14v6.5" />
    </IconBase>
  )
}

/** Settings (the old ⚙ EMOJI): ring + teeth + hub, one uniform stroke. */
export function GearIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="10" cy="10" r="4.75" />
      <circle cx="10" cy="10" r="1.75" />
      <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.727 4.727l1.414 1.414M13.859 13.859l1.414 1.414M15.273 4.727l-1.414 1.414M6.141 13.859l-1.414 1.414" />
    </IconBase>
  )
}

/** Close / dismiss (the old ✕ glyph): two crossed diagonals. */
export function CloseIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="m5 5 10 10M15 5 5 15" />
    </IconBase>
  )
}

/** Encrypted room / password (the old 🔒 EMOJI): shackle over a body. */
export function LockIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="4.25" y="8.75" width="11.5" height="8" rx="1.5" />
      <path d="M6.75 8.5V6.25a3.25 3.25 0 0 1 6.5 0V8.5" />
    </IconBase>
  )
}

/** React action opener (the old 🙂 EMOJI): face with eyes and smile. */
export function SmileIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M6.75 12s1.1 1.75 3.25 1.75S13.25 12 13.25 12" />
      <path d="M7.25 8.25h.01M12.75 8.25h.01" strokeWidth={2} />
    </IconBase>
  )
}

/** Mute author action (the old 🔇 EMOJI): speaker with a strike-through. */
export function MutedSpeakerIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M3.5 7.75h2.75L10 4.25v11.5l-3.75-3.5H3.5z" />
      <path d="m13 7.5 4.5 5M17.5 7.5l-4.5 5" />
    </IconBase>
  )
}

/** Fingerprint-changed warning (the old ⚠ glyph): triangle + exclamation. */
export function WarningIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M10 3.25 17.25 16h-14.5z" />
      <path d="M10 8v3" />
      <path d="M10 13.5h.01" strokeWidth={2} />
    </IconBase>
  )
}

/** Own-message receipt, sent (the old ✓ glyph): one check. */
export function CheckIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M4.25 10.75 8 14.5 15.75 5.75" />
    </IconBase>
  )
}

/** Own-message receipt, delivered (the old ✓✓ glyph): a double check. */
export function DoubleCheckIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M2.5 11 6 14.5 13.25 5.5" />
      <path d="M11.75 13.5 13.5 15.25 17.75 7.75" />
    </IconBase>
  )
}

/**
 * Message-row actions menu trigger (audit D1): three horizontal dots, the
 * ⋯ "more actions" glyph. Rendered as zero-length strokes with round caps
 * (the same one-pixel-dot technique as the SmileIcon eyes), so the dots
 * read as dots and not as rings at 14 px.
 */
export function EllipsisIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M5.5 10h.01M10 10h.01M14.5 10h.01" strokeWidth={2} />
    </IconBase>
  )
}

/**
 * Room switcher trigger (audit E2): the '#' room motif — two slanted
 * strokes crossed by two horizontal bars. It stands for the hidden
 * sidebar's room list when the collapsed desktop header needs a compact
 * switcher (the ☰ toggle next to it owns the sidebar itself).
 */
export function HashIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M8 3.5 6.5 16.5" />
      <path d="M13.5 3.5 12 16.5" />
      <path d="M4 7.5h12.5" />
      <path d="M3.5 12.5H16" />
    </IconBase>
  )
}

/** Jump to the newest messages (the ↓ of the frozen RF-03 label): arrow down. */
export function ArrowDownIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M10 3.75v12" />
      <path d="M5.25 11 10 15.75 14.75 11" />
    </IconBase>
  )
}

/**
 * Dropdown chevron (audit D16): the affordance the OS-native select arrow
 * used to provide, drawn here so the styled select can strip the UA chrome
 * (`appearance-none`) without losing the "this opens a list" cue.
 * Decoration only — StyledSelect renders it `aria-hidden` (IconBase) and
 * `pointer-events-none`; the native <select> announces itself, so the
 * chevron must stay out of the accessibility tree.
 */
export function ChevronDownIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M5.5 8 10 12.5 14.5 8" />
    </IconBase>
  )
}

/**
 * Self-destructing message (audit D7): stopwatch glyph — a top stem, a body
 * circle and a hand pointing at twelve. Decoration only: the badge that
 * renders it carries its own aria-label/title with the localized expiry
 * hint.
 */
export function TimerIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M10 2.5v2.25" />
      <circle cx="10" cy="11.25" r="6.5" />
      <path d="M10 11.25V8.25" />
    </IconBase>
  )
}

/**
 * Manual DM channel marker (audit I3): a chain-link glyph for the
 * trackerless channels created by exchanging invitations (§12.2) — the
 * link says "connected by hand", replacing the frozen English text marker
 * «(no room)». Decoration only: the DmChannelMark badge that renders it
 * carries the translated accessible name and tooltip.
 */
export function LinkIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M8.33 10.83a4.17 4.17 0 0 0 6.28.45l2.5-2.5a4.17 4.17 0 0 0-5.89-5.89L9.79 4.6" />
      <path d="M11.67 9.17a4.17 4.17 0 0 0-6.28-.45l-2.5 2.5a4.17 4.17 0 0 0 5.89 5.89l1.43-1.43" />
    </IconBase>
  )
}

/**
 * Global DM channel marker (audit I3): a globe glyph for the channels
 * backed by the opt-in signal swarm (§12.5), replacing the frozen English
 * text marker «(global)». Decoration only: the DmChannelMark badge that renders it
 * carries the translated accessible name and tooltip.
 */
export function GlobeIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <ellipse cx="10" cy="10" rx="3.25" ry="7.25" />
      <path d="M2.75 10h14.5" />
    </IconBase>
  )
}

/**
 * Copy-message action (audit D13): the classic copy glyph — a front sheet
 * overlapping a back sheet's top-left corner. Decoration only: the row
 * affordance and the touch-menu entry that render it carry their own
 * localized aria-label/title (`common.copyMessage`).
 */
export function CopyIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="7.5" y="7.5" width="9.5" height="9.5" rx="1.5" />
      <path d="M12.5 4.75H4.75a1.5 1.5 0 0 0-1.5 1.5v8.25" />
    </IconBase>
  )
}

/**
 * Reply action (issue #388): the classic ↩ hook arrow — a left-pointing
 * arrowhead whose tail curves down, reading as "answer back to this".
 * Decoration only: the Reply button and the ⋯ menu entry that render it
 * carry the localized accessible name (`common.replyAction`).
 */
export function ReplyIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M8.25 5.75 4.5 9.5l3.75 3.75" />
      <path d="M4.5 9.5h6.25a4.5 4.5 0 0 1 4.5 4.5v1.25" />
    </IconBase>
  )
}

/**
 * Password show action (audit G8): an eye — almond outline plus pupil.
 * Decoration only: the toggle that renders it carries the localized action
 * label (`sidebar.showPasswordAria`).
 */
export function EyeIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M2.25 10C4.4 6.6 7 4.9 10 4.9s5.6 1.7 7.75 5.1C15.6 13.4 13 15.1 10 15.1S4.4 13.4 2.25 10Z" />
      <circle cx="10" cy="10" r="2.5" />
    </IconBase>
  )
}

/**
 * Password hide action (audit G8): the same eye with a corner-to-corner
 * slash — the field is currently in plain text and the tap will hide it.
 * Decoration only: the toggle that renders it carries the localized action
 * label (`sidebar.hidePasswordAria`).
 */
export function EyeOffIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M2.25 10C4.4 6.6 7 4.9 10 4.9s5.6 1.7 7.75 5.1C15.6 13.4 13 15.1 10 15.1S4.4 13.4 2.25 10Z" />
      <circle cx="10" cy="10" r="2.5" />
      <path d="m3.5 3.5 13 13" />
    </IconBase>
  )
}

/**
 * Regenerate-draft action (issue #313): the circular refresh/reload glyph
 * replacing the last emoji UI chrome — the dice-emoji generator controls of the
 * onboarding nickname and room fields. Decoration only: each button keeps
 * its own localized accessible name (`onboarding.surpriseButton` /
 * `onboarding.roomSurpriseAria`).
 */
export function RefreshIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M16.25 10a6.25 6.25 0 1 1-1.83-4.42" />
      <path d="M16.25 3.25v3h-3" />
    </IconBase>
  )
}

/**
 * Voice-call entry/action (issue #320): the handset glyph. Decoration only —
 * every call control carries its own localized accessible name (and, where
 * the surface is text-labeled, the icon rides next to the words).
 */
export function PhoneIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M17.9 13.9v2.4a1.6 1.6 0 0 1-1.75 1.6 15.9 15.9 0 0 1-6.93-2.46 15.65 15.65 0 0 1-4.8-4.8A15.9 15.9 0 0 1 1.96 3.7 1.6 1.6 0 0 1 3.56 1.95h2.4a1.6 1.6 0 0 1 1.6 1.38c.1.86.29 1.7.56 2.5a1.6 1.6 0 0 1-.36 1.69L6.6 8.7a12.8 12.8 0 0 0 4.8 4.8l1.18-1.16a1.6 1.6 0 0 1 1.69-.36c.8.27 1.64.46 2.5.56a1.6 1.6 0 0 1 1.38 1.62z" />
    </IconBase>
  )
}

/**
 * Video-call entry/action (issue #320): the camera glyph (body + lens).
 * Decoration only, like the handset.
 */
export function VideoIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="2.5" y="5.5" width="11.5" height="9" rx="1.5" />
      <path d="M14 9.2l3.5-2.2v6l-3.5-2.2" />
    </IconBase>
  )
}

/**
 * Composer attach action (issue #349): the paperclip glyph, replacing the
 * composer's text "Attach" button. Decoration only: the button keeps its
 * localized accessible name (`files.attachLabel`) and its localized tooltip
 * (`files.attachButton`).
 */
export function PaperclipIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M17.87 10.21l-7.66 7.66a5 5 0 0 1-7.08-7.08l7.66-7.66a3.33 3.33 0 0 1 4.72 4.72l-7.67 7.66a1.67 1.67 0 0 1-2.36-2.36l7.08-7.07" />
    </IconBase>
  )
}

/**
 * Drawing-board toggle (issue #349): the pencil glyph, replacing the
 * composer's text "Drawing board" button. Decoration only: the button keeps
 * its localized accessible name (`board.openAria`) and its localized tooltip
 * (`board.open`), and `aria-pressed` continues to carry the board-open state.
 */
export function PencilIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M14.17 2.5a2.36 2.36 0 1 1 3.33 3.33L6.25 17.08 1.67 18.33l1.25-4.58z" />
    </IconBase>
  )
}

/**
 * Composer voice-note action (issue #391, task 2): the mic glyph beside the
 * attach entry. Decoration only: the button keeps its localized accessible
 * name and tooltip (`voice.micAria`).
 */
export function MicIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="8" y="3" width="4" height="8" rx="2" />
      <path d="M5.5 9.5v1a4.5 4.5 0 0 0 9 0v-1" />
      <path d="M10 15v2" />
    </IconBase>
  )
}

/**
 * Sealed room-mode marker (issue #396, task 3): a shield — the room is
 * findable by name while its messages stay sealed, so the glyph must NOT be
 * the "hidden" eye-off (a sealed room is not hidden, sidebar.sealedMetadataNote).
 * Rides the enlarged chat-header mode badge next to the globe (public) and the
 * lock (private). Decoration only: the badge carries the mode's honest
 * contract as its accessible name and tooltip (the #386 role="img" pattern).
 */
export function ShieldIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M10 2.75 16.25 5v4.75c0 3.75-2.5 6.25-6.25 7.5-3.75-1.25-6.25-3.75-6.25-7.5V5z" />
    </IconBase>
  )
}

/**
 * Verify-by-QR entry (issue #392, task 3): the QR pictogram — the three
 * finder squares with their center dots plus a diagonal pair of data
 * modules in the fourth quadrant. Added here (instead of reusing
 * ChatHeader's legacy "QR" text-button idiom) so the DmHeader verify
 * cluster stays one icon-only row at a single visual weight, exactly like
 * its mark-verified sibling. Decoration only: the control that renders it
 * carries the localized accessible name (`dm.qrVerify.entryAria`) and the
 * ritual tooltip (`dm.qrVerify.entryHint`).
 */
export function QrCodeIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="3.25" y="3.25" width="5.5" height="5.5" rx="1" />
      <rect x="11.25" y="3.25" width="5.5" height="5.5" rx="1" />
      <rect x="3.25" y="11.25" width="5.5" height="5.5" rx="1" />
      <path d="M6 6h.01" strokeWidth={2} />
      <path d="M14 6h.01" strokeWidth={2} />
      <path d="M6 14h.01" strokeWidth={2} />
      <path d="M13.75 13.75h.01" strokeWidth={2} />
      <path d="M16.25 16.25h.01" strokeWidth={2} />
    </IconBase>
  )
}

/**
 * Transcript export entry (issue #390, task 2): the download glyph — an
 * arrow dropping into a tray, sharing its stem tip with the arrowhead the
 * way ArrowDownIcon does. Decoration only: the trigger that renders it
 * carries the localized accessible name and tooltip (`export.buttonAria`).
 */
export function DownloadIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M10 3.75v8.75" />
      <path d="M5.75 8.75 10 12.5 14.25 8.75" />
      <path d="M3.75 16.25h12.5" />
    </IconBase>
  )
}

/**
 * Markdown formatting help toggle (issue #425, task 3): clean `</>`
 * code/formatting glyph replacing the plain-text "Markdown" button in the
 * composer toolbar. Decoration only: the toggle keeps its localized
 * accessible name and tooltip (`chat.markdownHelpToggle`).
 */
export function MarkdownIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M6.5 6.5 3 10l3.5 3.5" />
      <path d="m11.25 5.25-2.5 9.5" />
      <path d="M13.5 6.5 17 10l-3.5 3.5" />
    </IconBase>
  )
}

/**
 * Quick-switcher search trigger (issue #425, task 4): magnifying glass glyph.
 * Decoration only: the button that renders it carries its own localized label
 * (`sidebar.quickSearch`).
 */
export function SearchIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="8.75" cy="8.75" r="5.25" />
      <path d="m12.5 12.5 4 4" />
    </IconBase>
  )
}

/**
 * Participants panel toggle (issue #425, task 5): two-person silhouette
 * glyph. Decoration only: the button that renders it carries the localized
 * accessible name (`chat.participantsToggleAria`) and numeric peer count.
 */
export function UsersIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="7.5" cy="6.75" r="2.75" />
      <path d="M2.5 16.25a5 5 0 0 1 10 0" />
      <path d="M13.25 4.35a2.5 2.5 0 0 1 0 4.8" />
      <path d="M14.5 11.75a4.5 4.5 0 0 1 3 4.5" />
    </IconBase>
  )
}

/**
 * Settings General tab icon (issue #425, task 8): three horizontal slider
 * tracks with circular thumb markers. Decoration only: the tab button carries
 * the localized tab label.
 */
export function SlidersIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M3.5 5.5h3.5M10.5 5.5h6" />
      <circle cx="8.75" cy="5.5" r="1.75" />
      <path d="M3.5 10h7.5M14.5 10h2" />
      <circle cx="12.75" cy="10" r="1.75" />
      <path d="M3.5 14.5h2M9 14.5h7.5" />
      <circle cx="7.25" cy="14.5" r="1.75" />
    </IconBase>
  )
}

/**
 * Settings Network tab icon (issue #425, task 8): three concentric Wi-Fi
 * arcs above a center dot. Decoration only: the tab button carries the
 * localized tab label.
 */
export function WifiIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M2.5 7.75a10.6 10.6 0 0 1 15 0" />
      <path d="M4.75 10a7.4 7.4 0 0 1 10.5 0" />
      <path d="M7.25 12.5a3.9 3.9 0 0 1 5.5 0" />
      <path d="M10 15.25h.01" strokeWidth={2} />
    </IconBase>
  )
}

/**
 * Settings Appearance tab icon (issue #425, task 8): an artist's palette
 * with paint dots. Decoration only: the tab button carries the localized tab
 * label.
 */
export function PaletteIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M10 2.75a7.25 7.25 0 0 0 0 14.5c.85 0 1.5-.65 1.5-1.5 0-.4-.15-.75-.4-1.02-.23-.26-.35-.58-.35-.93 0-.83.67-1.5 1.5-1.5h1.5a3.5 3.5 0 0 0 3.5-3.5c0-3.35-3.25-6.05-7.25-6.05Z" />
      <path d="M6.75 8.5h.01M9.25 6.25h.01M12.75 6.75h.01M14 9.5h.01" strokeWidth={2} />
    </IconBase>
  )
}

/**
 * Settings About tab icon (issue #425, task 8): circled "i" glyph.
 * Decoration only: the tab button carries the localized tab label.
 */
export function InfoIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 9.5v4.25" />
      <path d="M10 6.5h.01" strokeWidth={2} />
    </IconBase>
  )
}
