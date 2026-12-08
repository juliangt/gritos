# Gritos — Runbook: the "Can't reach the network…" notice

|                |                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Audience**   | App users (one page)                                                                                                              |
| **Symptom**    | Non-blocking banner "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings." with the "Open settings" button |
| **References** | docs/security.md "Public relay notice" · `docs/qa-checklist.md` M6-10 · issues #51/#132                                                      |

---

## What it means

The browser failed to reach **any** discovery relay (the public Nostr servers that introduce peers to each other by exchanging the initial SDP _handshake_ over NIP-01). Consequences:

- Rooms that are **already connected keep working**: messages travel over direct WebRTC channels, not through the relays.
- **New peers** cannot be discovered: a room left searching never finds anyone, and once a ~15 s expiry finds no relay socket open it shows the error banner below.

The notice is not a blind timer: the heuristic behind it re-arms every ~15 s while a room searches, and each expiry consults the live relay sockets (issue #125). It fires only when an expiry finds **no relay socket open** — a real outage, not a quiet room. An empty room over healthy relays is signaling, not breakage: it stays on "Looking for people…" (the relay detail rides the status dot's tooltip, "Looking for people on the Nostr relays…"; the re-armed check still catches a network that drops later, within ~15 s of the drop) and the status dot carries the subtle hint (tooltip "No one here yet — the room may be empty") instead of the error — audit H1: one calm status line, no second stacked header text. It degrades gracefully: it never blocks the app nor disconnects anyone.

## The 15 s expiry, branch by branch (issues #125, #291, #295)

Each expiry of a searching room consults the live relay sockets and concludes exactly one of four things — checked in this order:

1. **Direct mode holds and the relays are parked (issue #291):** the sockets are closed because *you* closed them. A state the user chose is not an outage: the room latches the calm peer-lost banner ("Direct mode: relays are off and nobody is connected. Re-enable relays to find people again.") instead of the error. Recovery is the banner's own "Re-enable relays" button.
2. **Sockets healthy, but peers' connections keep failing (issue #295):** the library reported failed WebRTC handshakes (SDP exchanged, the connection never completed — the CGNAT/corporate-firewall case), so peers ARE being found. The room latches the blocked verdict — the status dot reads "connection attempts failing" (the spinner shape stays; it is still trying) — and the calm banner names the cause and both ways out: "Add a TURN server" (opens Settings → Network) or the manual-DM shortcut ("Or connect without relays"). With a TURN server already configured the banner instead asks to verify its URLs and credentials. **Never the red banner**: `error` keeps meaning "relays unreachable", and this branch runs precisely because they are not.
3. **Sockets healthy, no failure evidence:** an empty room — signaling, not breakage. The room keeps hunting and the dot carries the "No one here yet — the room may be empty" hint (unchanged). This verdict and the blocked one above are mutually exclusive: a room is never diagnosed as both blocked and empty, because their causes differ.
4. **No socket open:** a genuinely dead relay pool — the error notice this runbook is about (unchanged).

The blocked verdict is a latch, not an error state: it clears when a peer actually joins, when the room is left or reconnected ("Reconnect all"), and the moment the ICE server rows change in Settings — so adding a working TURN server re-judges on the very next attempt. Nothing retries on its own in that diagnosis — the sentence is #295's R11, scoped to it: the app diagnoses, you act, and a blocked verdict never retries into the wall. Since issue #301 the opposite diagnosis — a genuinely dropped or switched network — does re-judge by itself, bounded: the drop latches a "Reconnecting…" state (the heuristic stays silent for the outage's duration), and on `online` every room re-judges once (a stale error flips back to searching; unconfirmed messages get at most 3 resend attempts, inside the freshness window, a 20-envelope burst per trigger) — one re-judgment per transition, never a timer loop.

## First checks

1. **General connectivity**: does another tab load? Do you have WiFi or mobile data?
2. **Firewall or corporate/school network**: relays speak `wss://` (encrypted WebSocket, port 443). Some networks filter WebSockets or any domain outside their proxy. Try another network (e.g. mobile data).
3. **VPN or ISP**: some providers, VPNs or parental filters block WebSocket traffic in general or known Nostr relay domains. Try disabling the VPN or switching nodes.

## Health check: is a relay alive?

Any relay can be probed by hand with [wscat](https://github.com/websockets/wscat) (`npm install -g wscat`, or run it once with `npx wscat`):

```
wscat -c wss://<relay>
```

Once connected, send the Nostr NIP-01 subscription frame:

```
["REQ", "test", {"kinds": [1], "limit": 1}]
```

A healthy relay answers with at least an `["EOSE", "test"]` frame — the requested events themselves are optional (a quiet relay may have nothing to send), but the EOSE closes the subscription and proves the relay speaks NIP-01. No answer, an error frame or an immediately closed socket means that relay is not usable for signaling right now: try another one from the default list (docs/security.md, "Public relay notice") or configure your own.

In-app, Settings → Network has a "Live status" section that mirrors this check continuously (issue #295): one row per configured relay showing connected/offline, plus one row per active room with its transport path (direct P2P / via TURN) and a handshake-failure count when identity handshakes fail. It is read-only diagnostics — it opens and probes no socket of its own, so the WS filter of your DevTools shows no new connections from merely opening the tab.

## Self-help: alternative relays

Since issue #288 this choice no longer waits for an error: the **home screen** (first visit included) carries a collapsed "Relay configuration" disclosure directly below the P2P callout, where you can keep the app's defaults or pick your own relays **before the first connection exists** — ticking entries of the bundled catalog or adding `wss://` URLs by hand (up to 5). The choice persists instantly, and the same list later shows up under Settings → Network; the steps below work either way.

1. Open **Settings → Network** (or press "Open settings" on the banner itself).
2. Under "Add relay", add one or more working `wss://` relay URLs (your own if you have them; only URLs starting with `wss://` are accepted).
3. Press **Reconnect all**: a relay-list edit is a settings change, and settings changes are not applied until the active rooms reconnect. (A network *switch* itself no longer waits for this — issue #301: the moment the connection returns, every room re-judges once and the library re-announces on its own. "Reconnect all" stays the manual deep recovery, and the only path while direct mode parks the relays.)
4. If you leave the list **empty**, Trystero's default relays are used again (the ones embedded in each release; they are listed in docs/security.md, section "Public relay notice").

## What you cannot fix yourself

- The default list **ships inside the release**: if the embedded relays cease to exist, no local configuration resurrects them. Open an issue in the repository — the Dependabot PR that bumps `@trystero-p2p/nostr` is the natural checkpoint to review and renew the list.
- There is no hidden "backup" relay: without reachable relays there is no discovery. The app endures it (the heuristic and the banner degrade gracefully) and the already-connected peers are not lost because of it.

## The zero-infrastructure path: DM via manual invite

Without reachable relays there is no discovery, but a 1:1 DM is still possible: the manual invite wizard — "+ Invite" in the direct-messages section, or the shortcut on the banner itself ("Or connect without relays") — establishes a direct channel by exchanging two invite blobs copy/paste with the other person, over whatever channel you already share (email, another messenger…). It is signaling with literally zero infrastructure: neither relays nor a server take part in the handshake, and the encryption and the fingerprint verification are the same as in any DM (spec §12.2).

## Reminder

The real P2P traffic (messages, DMs, presence) **never passes through the relays**: only the initial discovery and the SDP exchange do. With the room already connected you can keep chatting even if every relay falls at once.
