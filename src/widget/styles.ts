/**
 * Issue #438 — the widget's Shadow DOM stylesheet.
 *
 * ENCAPSULATION: the string is injected once as a `<style>` inside the
 * shadow root, so none of these selectors can reach the host page and no
 * host-page rule can reach the widget (shadow-boundary isolation both
 * ways). A `<style>` element (not `adoptedStyleSheets`) is the deliberate
 * choice: jsdom does not implement constructable stylesheets, and a shared
 * string costs the same bytes in the bundle.
 *
 * THEMING: every color/surface token is a semantic CSS custom property
 * declared on `:host` with AA-contrast light defaults. Embedders override
 * any of them from the outside — custom properties INHERIT through the
 * shadow boundary — e.g.
 *
 *     gritos-chat { --gritos-accent: #0e7490; --gritos-radius: 4px; }
 *
 * `theme="dark"` flips the defaults via `:host([theme="dark"])`;
 * `theme="auto"` (the default) flips them under
 * `prefers-color-scheme: dark`. Contrast pairs hold ≥ 4.5:1 in both
 * palettes (text/bg, muted/bg, accent/accent-contrast).
 */

/** The semantic custom properties the theme system exposes. */
export const WIDGET_CSS = `
:host {
  /* Light defaults (AA: text 15.5:1, muted 7:1, accent pairs 4.6:1+). */
  --gritos-bg: #ffffff;
  --gritos-surface: #f4f4f5;
  --gritos-surface-2: #e4e4e7;
  --gritos-text: #18181b;
  --gritos-muted: #52525b;
  --gritos-accent: #4338ca;
  --gritos-accent-contrast: #ffffff;
  --gritos-own-bubble: #e0e7ff;
  --gritos-border: #d4d4d8;
  --gritos-danger: #b91c1c;
  --gritos-danger-contrast: #ffffff;
  --gritos-radius: 12px;
  --gritos-font: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --gritos-height: 420px;
  --gritos-launcher-size: 56px;

  display: block;
  box-sizing: border-box;
  font-family: var(--gritos-font);
  font-size: 14px;
  line-height: 1.5;
  color: var(--gritos-text);
}

:host([mode='launcher']) {
  /* The host box stays out of the page flow; the FAB + drawer position
   * themselves against the viewport. Place the element at body level (a
   * transformed ancestor would become the containing block). */
  height: 0px;
}

:host([hidden]) { display: none; }

*,
*::before,
*::after { box-sizing: border-box; }

button {
  font: inherit;
  color: inherit;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
}

button:focus-visible,
input:focus-visible,
a:focus-visible {
  outline: 2px solid var(--gritos-accent);
  outline-offset: 1px;
}

/* -- panel (inline + drawer share the frame) ------------------------------- */

.panel {
  display: flex;
  flex-direction: column;
  height: var(--gritos-height);
  max-height: 100%;
  background: var(--gritos-bg);
  border: 1px solid var(--gritos-border);
  border-radius: var(--gritos-radius);
  overflow: hidden;
}

/* -- header ----------------------------------------------------------------- */

.header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--gritos-border);
  background: var(--gritos-surface);
  min-height: 44px;
}

.header-title {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.header-room {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.header-status {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--gritos-muted);
  min-height: 16px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--gritos-muted);
  flex: none;
}

.status-dot.searching { background: #a16207; }
.status-dot.connected { background: #15803d; }
.status-dot.error { background: var(--gritos-danger); }

.header-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 4px 8px;
  border-radius: 8px;
  color: var(--gritos-muted);
  flex: none;
}

.header-button:hover { background: var(--gritos-surface-2); color: var(--gritos-text); }

.header-button.panic {
  color: var(--gritos-danger);
  font-weight: 600;
}

/* -- feed ------------------------------------------------------------------- */

.feed {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overscroll-behavior: contain;
}

.row {
  display: flex;
  flex-direction: column;
  max-width: 85%;
}

.row.own { align-self: flex-end; align-items: flex-end; }

.row-meta {
  font-size: 11px;
  color: var(--gritos-muted);
  margin-bottom: 2px;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.row-author {
  font-weight: 600;
  color: var(--gritos-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bubble {
  background: var(--gritos-surface);
  border: 1px solid var(--gritos-border);
  border-radius: var(--gritos-radius);
  padding: 6px 10px;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.row.own .bubble { background: var(--gritos-own-bubble); border-color: transparent; }

.bubble pre {
  margin: 4px 0;
  padding: 6px 8px;
  background: var(--gritos-surface-2);
  border: 1px solid var(--gritos-border);
  border-radius: 8px;
  overflow-x: auto;
  font-size: 12px;
}

.bubble code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.92em;
  background: var(--gritos-surface-2);
  border-radius: 4px;
  padding: 0 3px;
}

.bubble pre code { background: none; padding: 0; }

.bubble a { color: var(--gritos-accent); }

.mention {
  font-weight: 600;
  color: var(--gritos-accent);
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 2px;
  opacity: 0;
  transition: opacity 120ms ease;
}

.row:hover .row-actions,
.row:focus-within .row-actions,
.row.actions-pinned .row-actions { opacity: 1; }

.action-button {
  min-width: 28px;
  min-height: 28px;
  border-radius: 8px;
  font-size: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--gritos-muted);
}

.action-button:hover { background: var(--gritos-surface-2); color: var(--gritos-text); }

.reaction-chip {
  min-height: 28px;
  min-width: 28px;
  padding: 0 6px;
  border-radius: 14px;
  border: 1px solid var(--gritos-border);
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--gritos-text);
}

.reaction-chip[aria-pressed='true'] {
  border-color: var(--gritos-accent);
  background: var(--gritos-own-bubble);
}

.row-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--gritos-muted);
  margin-top: 1px;
}

.expiry { color: #a16207; font-variant-numeric: tabular-nums; }

/* -- system lines (status, errors, transfers) -------------------------------- */

.line {
  align-self: center;
  text-align: center;
  font-size: 12px;
  color: var(--gritos-muted);
  max-width: 90%;
}

.line.error { color: var(--gritos-danger); font-weight: 500; }

.line.file {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  background: var(--gritos-surface);
  border: 1px solid var(--gritos-border);
  border-radius: var(--gritos-radius);
  padding: 8px 12px;
}

.line.file .file-buttons { display: flex; gap: 6px; }

.line.file a { color: var(--gritos-accent); font-weight: 600; }

.primary-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 6px 14px;
  border-radius: 10px;
  background: var(--gritos-accent);
  color: var(--gritos-accent-contrast);
  font-weight: 600;
}

.primary-button.destructive { background: var(--gritos-danger); color: var(--gritos-danger-contrast); }

.secondary-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 6px 14px;
  border-radius: 10px;
  border: 1px solid var(--gritos-border);
  color: var(--gritos-text);
  background: var(--gritos-bg);
}

/* -- join gate ---------------------------------------------------------------- */

.gate {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
  padding: 16px;
  overflow-y: auto;
}

.gate-label { font-weight: 600; }

.gate-hint { font-size: 12px; color: var(--gritos-muted); }

.gate input {
  font: inherit;
  color: var(--gritos-text);
  background: var(--gritos-bg);
  border: 1px solid var(--gritos-border);
  border-radius: 10px;
  padding: 8px 10px;
}

/* -- composer ----------------------------------------------------------------- */

.composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--gritos-border);
  background: var(--gritos-bg);
}

.composer-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.composer input {
  font: inherit;
  color: var(--gritos-text);
  background: var(--gritos-bg);
  border: 1px solid var(--gritos-border);
  border-radius: 10px;
  padding: 8px 10px;
  min-width: 0;
  width: 100%;
}

.composer input:disabled { opacity: 0.6; }

.composer-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 20px;
  font-size: 12px;
  color: var(--gritos-muted);
}

.composer-tools select {
  font: inherit;
  font-size: 12px;
  color: var(--gritos-text);
  background: var(--gritos-surface);
  border: 1px solid var(--gritos-border);
  border-radius: 8px;
  padding: 1px 4px;
}

.reply-context {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--gritos-muted);
  background: var(--gritos-surface);
  border: 1px solid var(--gritos-border);
  border-radius: 8px;
  padding: 2px 6px;
}

.reply-context .cancel { color: var(--gritos-muted); min-width: 20px; min-height: 20px; }

.send-button {
  flex: none;
  min-height: 40px;
  min-width: 44px;
}

/* -- launcher ------------------------------------------------------------------ */

.fab {
  position: fixed;
  right: 20px;
  bottom: 20px;
  min-height: var(--gritos-launcher-size);
  padding: 0 18px;
  border-radius: calc(var(--gritos-launcher-size) / 2);
  background: var(--gritos-accent);
  color: var(--gritos-accent-contrast);
  font-size: 14px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
  z-index: 2147483000;
}

.fab .fab-icon { font-size: 18px; }

.fab .fab-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 40vw;
}

.fab .badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 10px;
  background: var(--gritos-danger);
  color: var(--gritos-danger-contrast);
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.drawer {
  position: fixed;
  right: 16px;
  bottom: 88px;
  width: min(360px, calc(100vw - 32px));
  height: min(480px, calc(100vh - 120px));
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.3);
  z-index: 2147483000;
}

.drawer[hidden] { display: none; }

.drawer-label {
  position: fixed;
  right: 20px;
  bottom: calc(20px + var(--gritos-launcher-size) + 6px);
  z-index: 2147483000;
  background: var(--gritos-bg);
  color: var(--gritos-text);
  border: 1px solid var(--gritos-border);
  border-radius: 8px;
  padding: 2px 8px;
  font-size: 12px;
  max-width: 60vw;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 640px) {
  .drawer {
    right: 0;
    bottom: 0;
    left: 0;
    top: 0;
    width: 100vw;
    height: 100vh;
    border-radius: 0;
    border: none;
  }
}

/* -- dark theme (explicit + auto) ---------------------------------------------- */

:host([theme='dark']) {
  --gritos-bg: #18181b;
  --gritos-surface: #232327;
  --gritos-surface-2: #303036;
  --gritos-text: #f4f4f5;
  --gritos-muted: #a1a1aa;
  --gritos-accent: #a5b4fc;
  --gritos-accent-contrast: #1e1b4b;
  --gritos-own-bubble: #3730a3;
  --gritos-border: #3f3f46;
  --gritos-danger: #f87171;
  --gritos-danger-contrast: #450a0a;
}

@media (prefers-color-scheme: dark) {
  :host([theme='auto']) {
    --gritos-bg: #18181b;
    --gritos-surface: #232327;
    --gritos-surface-2: #303036;
    --gritos-text: #f4f4f5;
    --gritos-muted: #a1a1aa;
    --gritos-accent: #a5b4fc;
    --gritos-accent-contrast: #1e1b4b;
    --gritos-own-bubble: #3730a3;
    --gritos-border: #3f3f46;
    --gritos-danger: #f87171;
    --gritos-danger-contrast: #450a0a;
  }
}
`
