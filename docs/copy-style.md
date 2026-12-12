# Copy style guide

Audit I2 (umbrella #166): the rules every user-facing string in
`src/i18n/en.ts` / `src/i18n/es.ts` / `src/i18n/pt.ts` follows. When a string breaks one, fix the
string; an exception is only real if it is named here. No silent deviations.

## Rules

1. **Sentence case.** Buttons, links, menu items, field labels, headings,
   dialog titles, toasts and accessible names start with a capital letter;
   only proper nouns and acronyms keep internal capitals ("Your nickname",
   "Room password", es "Tu apodo").
2. **Verb-first actions.** A control that performs an action starts with the
   verb ("Download PNG", "Copy fingerprint"), not a noun phrase ("PNG
   download"). Consent pairs use the shared verbs (`common.accept` /
   `common.decline`): a dismiss that refuses an offer says "Decline", never a
   bare "No".
3. **No bracket chrome.** Decorative wrappers like `[+ Join]` are out. The
   plain `+ ` prefix is the one sanctioned affordance marker, marking the
   sidebar's "add an entry" family (`+ Join`, `+ Invite`, `+ Contact`), in
   sentence case after it.
4. **Fragments stay fragments.** Lowercase is reserved for pieces that read
   as part of a larger whole, not as controls: glyph-attached status and
   provenance markers (receipts "delivered", the `recovered` badge, latency
   bands "good latency"), status-dot accessible names ("looking for people"),
   the undecryptable-row placeholder ("🔒 encrypted message"), protocol
   system lines ("— nick joined —"). A sentence-continuation connector keeps
   lowercase only while it renders inside a sentence; once it is its own
   button it is capitalized ("Or connect without relays").
5. **Acronyms stay all-caps.** QR, DM, URL, PNG, P2P, E2E, ICE, STUN, TURN,
   TTL, IP. The chat header's compact `QR` button is an acronym obeying this
   rule, not an all-caps shout: its accessible name and every other QR string
   spell it out in sentence case ("Room QR code", "Show QR"), so the surface
   is consistent, not silent.
6. **Ellipsis `…`** marks in-progress states and truncated pickers
   ("Sending…", "Choose a file…"), never `..`.
7. **Questions end with `?`** and full sentences with `.`; confirmation
   dialogs end "Continue?" (es "¿Continuar?").
8. **Register (es).** Tuteo — informal "tú" everywhere, never "vosotros";
   imperative help lines address the user directly ("Únete a una sala…").
   The es glossary (relay, par, sala, DM, huella…) lives in the header
   comment of `src/i18n/es.ts`: one concept, one word, everywhere.
9. **Register (pt).** The pt realization of the same Romance-language
   discipline (issue #393): você everywhere — no tu, no vós — with BR
   lexicon where the dialects diverge (`arquivo`, `baixar`); buttons and
   menu items take the infinitive ("Copiar", "Enviar"). The pt glossary
   (relay, par, sala, DM, impressão digital, knock → «solicitação de
   contato», senha vs. frase secreta…) lives in the header comment of
   `src/i18n/pt.ts`: one concept, one word, everywhere.

## Contract

Copy changes never travel alone: components and tests read the same keys, so
an `en.ts` edit is a compile-visible test change (`tsc -b` enforces en↔es↔pt key
parity), and the frozen wordings quoted in `docs/spec.md`,
`docs/qa-checklist.md`, `docs/features.md` and `docs/runbook-trackers.md` are
asserted by the `*Docs` suites. Update the string, its pins and the docs
quotes in the same commit.
