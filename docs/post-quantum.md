# Post-quantum status

Where gritos' cryptography stands against a future quantum adversary: what is already quantum-safe, the one open gap and the pending fix. This page and [spec §9.6](spec.md) are the statement of record; the accepted-risk notes also live in [security.md](security.md) and [limitations.md](limitations.md) (entry 10).

## Already quantum-safe

Most of the stack keeps its margin even against Grover's algorithm (which at worst halves key strength):

- **Symmetric encryption and hashing** — AES-256-GCM for every sealed payload, SHA-256 for room ids and fingerprints, HKDF for key derivation: all retain **≥ 128 bits** of security against quantum search.
- **Password-protected and sealed rooms** use **no public-key cryptography at all** — the room key is derived from the password with PBKDF2-SHA-256 (600k iterations), so there is nothing for Shor's algorithm to break. The weak link there is the human-chosen password, not quantum computing.
- **The at-rest vault** — the private identity key is AES-GCM-wrapped, the same symmetric class.

## The open gap: the DM key agreement

The one asymmetric surface is the **direct-message key agreement** (spec §9.2): since issue #138 it is the v3 identity-bound, session-ephemeral construction — ECDH P-256 over three terms (ephemeral×ephemeral plus two identity×ephemeral), HKDF'd under a dual-salt binding, sealed with AES-256-GCM. Against **classical** adversaries it has real forward secrecy: the ephemeral private keys die with the session, so recorded DM traffic becomes undecryptable once it ends — even against a later compromise of both long-lived identity keys.

The gap is that **every term is ECDH, and the ephemeral _public_ keys are announced unencrypted** inside the data channel. A future cryptographically relevant quantum computer runs Shor's algorithm on a recording alone — no private-key compromise, no device access — recomputes every term, and decrypts **every** recorded DM session. This is the _harvest now, decrypt later_ class (issue #136; posture inventory: spec §9.6). The identity key changes nothing here: its agreement terms are always against ephemeral keys, so a recording still suffices.

Why this is accepted for now: no cryptographically relevant quantum computer exists today, and the exposure only matters for traffic still sensitive when one appears — which the ephemeral-by-design model narrows (sessions are recorded only while a tab lives; nothing is persisted).

## The pending fix: the hybrid key agreement (issue #137)

The plan is to derive DM keys from **ML-KEM (FIPS 203)** **plus** the existing identity-bound ECDH agreement — hybrid, so the result is never weaker than today's v3 and holds as long as **either** component holds. The change is contained: no fingerprint change, no TOFU migration, nothing new persisted.

The issue is **blocked** on the browser platform, not on the design:

| Blocker                          | State                                                                                                                                          | Unblocked when                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Native WebCrypto KEM in browsers | `SubtleCrypto.encapsulateKey`/`decapsulateKey`: Chrome 155+ only; Firefox ships it in preview only, Safari not at all (no iOS browser either)  | Firefox and Safari ship it in stable — or a JS fallback is chosen           |
| The WebCrypto KEM API is a draft | A WICG Draft Community Group Report, off the W3C Standards Track; the FIPS 203 wire bytes are final, only the calling code could need adapting | The API reaches the W3C Web Crypto track — or the draft is feature-detected |
| ~~Test runtime without a KEM~~   | ✅ Resolved (issue #143): Node 26 ships the hybrid KEMs; ML-KEM-768 encapsulate/decapsulate round-trips in the test runtime                    | —                                                                           |

**Calls are in the same posture.** Voice/video media flows under DTLS-SRTP browser-to-browser; the browser's own key exchange decides its quantum margin, and gritos makes no post-quantum media claim beyond the §9.6-class posture (see [security.md](security.md)'s call paragraph).

Until the hybrid lands, nothing more is promised: this page and spec §9.6 are the statement of record, and every doc that says recorded DM traffic "stops being decryptable" speaks of classical adversaries only.
