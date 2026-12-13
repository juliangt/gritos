import { useEffect, useState } from 'react'
import { onUpdateReady } from '../../lib/pwa/registerSw'
import { ACTION_AREA, HIT_AREA } from './hitArea'
import { buttonStyle } from './buttonStyles'
import { CloseIcon } from './icons'
import { useT } from '../../i18n/index'

/**
 * Update toast (issue #104, phase 4): mounted once at App level, it shows
 * «New version available — [Reload]» while a service worker waits
 * behind this page (a deployed new version), per the registerSw module's
 * waiting-worker detection. Reload calls location.reload(), which
 * dismisses the old client so the waiting worker activates and the
 * activate-time cache cleanup runs; dismissing is session-only component
 * state — nothing persists, so the toast naturally reappears on the next
 * visit if the update was never applied, and a NEWER waiting worker (a
 * further deploy while the page stays open) notifies afresh — the same
 * per-occurrence dismissal rule as the NetworkErrorBanner. role="status"
 * like every other inline-status surface of the app (§10.3's vocabulary):
 * polite, non-blocking, never modal — the chat keeps flowing while the
 * toast waits in its corner. Audit B10: on phones that corner IS the
 * composer's Send button, so in drawer-mode viewports the toast moves to
 * top-center, below the header (see the className comment).
 */
export function UpdateToast() {
  const t = useT()
  const [visible, setVisible] = useState(false)

  // Subscribe for the lifetime of the mount; onUpdateReady returns the
  // unsubscribe (and delivers a detection that happened before this effect).
  useEffect(() => onUpdateReady(() => setVisible(true)), [])

  if (!visible) return null

  return (
    <div
      role="status"
      aria-label={t('common.updateToastLabel')}
      // Audit C2 — the toast floats over the feed, so it carries the sm
      // elevation token instead of an ad-hoc Tailwind shadow default.
      // Audit C3 — a floating surface takes the surface radius (rounded-lg);
      // the reload/dismiss controls inside keep their own rounded-md.
      // Audit B10 — fixed bottom-4 right-4 is exactly where the composer's
      // Send button sits on a phone, so in drawer-mode viewports the toast
      // moves to top-center: `w-fit` keeps the box at its content width
      // (left-1/2 alone would shrink-to-fit against a half viewport),
      // `left-1/2` + `-translate-x-1/2` center it, and `bottom-auto`/
      // `right-auto` clear the desktop corner offsets. The placement keys
      // off the `compact-shell` custom variant (index.css), which mirrors
      // ChatLayout's MOBILE_QUERY (audit B8: ≤960 px wide OR ≤500 px tall)
      // — not `max-sm:` — because a landscape phone (844×390) is a phone
      // layout too and keeps its Send at bottom-right of the composer. The
      // top-safe utility at step 24 (index.css) puts it 96 px below the
      // display cutout — below the header, which grows by the SAME env-top
      // the offset adds, so the toast never covers header buttons in either
      // browser-tab or notched-standalone mode (checked up to the 59 px
      // iPhone 14 Pro inset; the wrapped two-row header only exists under
      // 640 px, where 96 px clears it — the ≥640 px single-row header is
      // shorter still). A multi-line error status (or the transient in-flow
      // strips above the header: network-error banner, knock-consent cards)
      // can still run under the toast while both are up — non-interactive,
      // dismissible text, which the audit accepts; interactive controls stay
      // clear. True desktop (≥961 px wide AND ≥501 px tall) keeps the
      // bottom-right corner.
      className="gritos-fade-in fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg border border-border bg-surface/95 px-3 py-2 text-xs shadow-elevated-sm backdrop-blur-md compact-shell:top-safe-24 compact-shell:bottom-auto compact-shell:left-1/2 compact-shell:right-auto compact-shell:w-fit compact-shell:-translate-x-1/2"
    >
      <p className="min-w-0 flex-1 text-muted">{t('common.updateAvailable')}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className={buttonStyle('secondary', 'shrink-0 px-2 py-1 font-medium') + ` ${ACTION_AREA}`}
      >
        {t('common.updateReload')}
      </button>
      {/* Audit A5 — the ✕ was a ~16 px target; HIT_AREA grows it to 40×40
          px around the same glyph. Audit C1 — the glyph itself is now the
          CloseIcon (aria-hidden; the button keeps its aria-label).
          Audit C4 — the ghost variant. */}
      <button
        type="button"
        onClick={() => setVisible(false)}
        aria-label={t('common.updateToastDismiss')}
        title={t('common.updateToastDismiss')}
        className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
