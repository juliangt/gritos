# Recipe 4 — "Talk to someone now" support line (Mental Health / Support)

A floating **launcher** widget for crisis/support lines: the button sits in the page's corner, the chat opens as a drawer on demand, and the widget is engineered around the panic quick-exit. The persona: a support organization embedding a live line on an existing page — with the strict privacy posture the persona demands.

## Run it

Works today from this repo (the widget loads from the local build):

```bash
npm run build:sdk               # once — produces packages/widget/dist/widget.iife.js
python3 -m http.server 8080     # from the repo root
# open http://localhost:8080/examples/sdk/support-line/
```

A classic `<script>` tag also works from `file://`. After npm publish, swap the script URL for a version-pinned CDN copy with SRI (`docs/sdk-security.md §4`).

## What makes this persona different, and what the widget already does

| Behavior | Where it comes from |
| --- | --- |
| **Nothing touches the network before the visitor asks.** The launcher creates the client lazily on the FIRST drawer open — no connection, no discovery, no signaling until the button is pressed | `mode="launcher"` (`docs/sdk.md §5.1`) |
| **Quick-exit panic wipe.** One button: closes every connection, wipes all in-memory state (client + widget view), closes the drawer, emits `gritos:closed` with reason `'panic'`. The next join starts pristine | `features="panic"` + the element's `panic()` |
| **Zero persistence.** No `localStorage`/`sessionStorage`/IndexedDB writes across the whole lifecycle — nothing to "delete later", because nothing was ever written | `persistence` default `'none'`, pinned by `tests/widgetPersistence.test.ts`, boundary: `docs/zero-trace.md` |
| **Encrypted payloads.** `room-mode="sealed"` seals every message under a PBKDF2-derived passphrase key (AES-256-GCM between peers) | `docs/sdk-security.md §8` |
| **Unread badge, Esc-to-close, focus trap, en/es/pt strings** | built into the element; `lang`/`theme` + `--gritos-*` properties to match the host page |

## Attributes used

`app-id` — the shared [`config.js`](../config.js) preload overrides the markup value before the element upgrades (your namespace) · `room="evening-line"` · `mode="launcher"` · `launcher-label="Talk to someone now"` · `room-mode="sealed"` · `features="typing,panic"` · `lang="en"`.

## Host wiring (`app.js`)

- `gritos:closed` reason `'panic'` → `element.destroy()` — **close-to-vanish**: a visitor who just wiped their session is not left looking at the chat frame.
- `gritos:closed` reason `'user'` → the session is retained (memory-only) for follow-up; the recipe documents the stricter `element.leave()` alternative for a strict close-to-vanish policy.
- `gritos:error` → structured codes only; the host renders its own copy.

## Honest reviewer notes (echoed in the page copy)

- Direct P2P exposes IP addresses to the room (`docs/sdk-security.md §6`).
- Ephemerality is not secrecy: nothing stops a participant from recording what is on screen (`docs/sdk-security.md §10`).
- The room is `sealed`: payloads are confidential between peers, but the swarm is findable by link — presence is visible to anyone who reaches it (the §8 presence column).
- Not legal advice; the duties (HIPAA among them, where applicable) sit with the operator — the technical inventory is `docs/sdk-security.md §10`.
