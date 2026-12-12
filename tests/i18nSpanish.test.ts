import { describe, expect, it } from 'vitest'
import { en, type TranslationKey } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { pt } from '../src/i18n/pt'
import { NICKNAME_ADJECTIVES, NICKNAME_NOUNS } from '../src/lib/nickname'

/**
 * Issue #119 phase 4 — the Spanish review gate. The native-quality pass
 * over ./es is the deliverable; this suite pins what must never drift:
 *
 *  1. the load-bearing PRIVACY DISCLOSURES verbatim (P2P/IP exposure, the
 *     TURN storage notes, the panic final confirmation, the TOFU
 *     key-change warning, the file-encryption warnings, the onboarding
 *     room visibility disclosures #292, the sealed-room metadata
 *     disclosure #294) — a mistranslated disclosure is a
 *     privacy problem, so these are exact-text pins, not prose checks,
 *  2. the GLOSSARY invariants from the es.ts header (relay stays the
 *     loanword, room is always «sala», knock is «solicitud de contacto»,
 *     opt-in is «activación voluntaria»), with a dictionary-wide ban on
 *     the rejected mistranslations,
 *  3. the FROZEN fragments (the 'gritos — ' prefix, the 'zorro-bravo'
 *     example) and the per-key `{placeholder}` token set — a locale may
 *     reflow word order, never lose or retokenize a placeholder (the
 *     token sweep runs over EVERY shipped dictionary: en/es/pt, issue
 *     #393),
 *  4. register consistency: tuteo everywhere, no vosotros forms.
 *
 * The en↔es↔pt key parity is compile-enforced by `Translations` (and made
 * visible by tests/i18nCopy.test.ts); this file only judges the Spanish
 * side beyond the shared token sweep.
 */

const keys = Object.keys(en) as TranslationKey[]

/** Every `{name}` token of a template, in order (duplicates included). */
function tokens(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1])
}

/** The en keys whose English copy mentions `room`/`rooms` as a word. */
const roomKeys = keys.filter((key) => /\brooms?\b/i.test(en[key]))
/** The literal tokens that keep the English word in Spanish too. */
const frozenRoomKeys = new Set<TranslationKey>([
  'notifications.mentionTitle', // '#{room}' is a placeholder token, not prose
])

describe('placeholder tokens survive every locale reflow', () => {
  it('every shipped dictionary value carries exactly the {tokens} of its en template', () => {
    // One sweep over ALL shipped dictionaries (issue #393): any locale may
    // reflow word order, never lose or retokenize a placeholder. The
    // DICTIONARIES registry in src/i18n/index.ts holds exactly these.
    const shipped = [
      ['es', es],
      ['pt', pt],
    ] as const
    for (const [locale, dictionary] of shipped) {
      for (const key of keys) {
        expect(tokens(dictionary[key]), `token drift on ${key} (${locale})`).toEqual(
          tokens(en[key]),
        )
      }
    }
  })
})

describe('load-bearing privacy disclosures (verbatim es pins)', () => {
  it('pins the P2P/IP exposure disclosures (#35)', () => {
    expect(es['settings.p2pDisclosure']).toBe(
      'Las conexiones son P2P: quien comparta una sala contigo puede ver tu dirección IP.',
    )
    expect(es['settings.p2pIpExposureNote']).toBe(
      'Las conexiones son P2P por diseño: quien comparta una sala contigo puede ver tu dirección IP, y configurar TURN no la oculta a los pares (el navegador sigue anunciando tu dirección pública). Los operadores de relays ven metadatos de conexión con menos detalle: tu IP, identificadores opacos e instantes de conexión.',
    )
  })

  it('pins the TURN credential storage notes (#30) and the quoted toggle self-consistency', () => {
    expect(es['settings.turnCredentialStorageHint']).toBe(
      'Las credenciales TURN se guardan sin cifrar en este navegador.',
    )
    expect(es['settings.turnCredentialMemoryHint']).toBe(
      'Las credenciales TURN se mantienen solo en memoria y se pierden al cerrar la pestaña.',
    )
    // The at-rest note quotes the Network-tab toggle verbatim: the quote
    // must track the label key, or the pointer misleads.
    expect(es['settings.turnCredentialAtRestNote']).toContain(
      `«${es['settings.rememberTurnCredentialsLabel']}»`,
    )
    expect(es['settings.turnCredentialAtRestNote']).toBe(
      'Las credenciales TURN se guardan sin cifrar en este navegador. Se configuran en la pestaña Red; desactiva allí «Recordar las credenciales TURN en este navegador» para que solo permanezcan en la memoria de la sesión.',
    )
  })

  it('pins the panic-wipe copy and its final confirmation (RF-08)', () => {
    expect(es['panic.buttonLabel']).toBe('Borrarlo todo y salir')
    expect(es['panic.lastResortNote']).toBe(
      'Último recurso: borra el apodo, las claves, los ajustes y cualquier rastro local en este navegador.',
    )
    expect(es['panic.finalDialogBody']).toBe(
      'Esta acción es definitiva: se cerrarán todas las conexiones y la aplicación se recargará para empezar de cero.',
    )
  })

  it('pins the panic combo row of the /help shortcuts block (issue #394)', () => {
    // The combo is literal chrome in both locales; the es description quotes
    // the wipe button verbatim and carries the safety property: the shortcut
    // only opens the confirmation chain — el borrado en sí sigue
    // requiriendo ambas confirmaciones.
    expect(es['slash.shortcutPanicKey']).toBe('Ctrl/Cmd+Shift+P')
    expect(es['slash.shortcutPanicDesc']).toBe(
      'Abrir la doble confirmación de «Borrarlo todo y salir» — el borrado en sí sigue requiriendo ambas confirmaciones',
    )
    expect(es['slash.shortcutPanicDesc']).toContain(es['panic.buttonLabel'])
  })

  it('pins the TOFU fingerprint-change warning (#22)', () => {
    expect(es['dm.keyChangedWarning']).toBe('⚠ La huella cambió desde tu última verificación')
    expect(es['dm.keyChangedHint']).toBe(
      'El par puede haber reinstalado la aplicación o podría tratarse de una suplantación: verifica su identidad por otro canal antes de volver a confiar en él.',
    )
  })

  it('pins the verified-fingerprint copy and the actionable disconnected hint (audit G2, #267)', () => {
    expect(es['dm.verifiedNotice']).toBe('Marcaste esta huella como verificada')
    expect(es['dm.markVerified']).toBe('Marcar como verificada')
    expect(es['dm.verifiedAria']).toBe('Huella verificada')
    expect(es['dm.disconnectedHint']).toBe(
      'Ahora mismo no compartes ninguna sala con este par. Reabre esta conversación cuando los dos estéis otra vez en una sala compartida, o inicia un DM manual.',
    )
    expect(es['dm.manualDmAction']).toBe('Iniciar un DM manual')
  })

  it('pins the verify-control tooltip that carries the compare guidance (issue #348, task 1)', () => {
    // RF-04 single-line header: the always-visible compare notice retires
    // and its guidance moves INTO the verify control's tooltip
    // (`dm.markVerifiedHint`). The verified ✓ keeps `dm.verifiedNotice` as
    // its tooltip, unchanged.
    expect(en['dm.markVerifiedHint']).toBe(
      'Mark this fingerprint as verified after comparing it with your contact.',
    )
    expect(es['dm.markVerifiedHint']).toBe(
      'Marca esta huella como verificada tras compararla con la de tu contacto.',
    )
  })

  it('pins the file-encryption honesty lines (#103, §12.4; plain-language since audit I4)', () => {
    expect(es['files.encWarningPublic']).toBe(
      'Sala pública: este archivo no viajará protegido de extremo a extremo. Solo viaja con el cifrado estándar de la conexión (DTLS).',
    )
    expect(es['files.encStateClear']).toBe(
      'Sin cifrado de extremo a extremo: solo el cifrado estándar de la conexión (DTLS).',
    )
    expect(es['files.refusalDmKeyUnavailable']).toBe(
      'Sin clave DM disponible: el archivo nunca viaja sin cifrar.',
    )
  })

  it('pins the global-channel exposure disclosure (#105, §12.5; plain-language since audit I4)', () => {
    expect(es['contact.toggleHint']).toBe(
      'Este canal está desactivado por defecto. Al activarlo entras en un canal público compartido con todas las personas que tienen esta opción activada: podrán ver tu dirección IP, tu huella y tu apodo, y solicitarte contacto por huella para abrir un DM contigo. Al desactivarlo sales del canal al instante y se cierran las conversaciones directas que transporta. Las entradas «+ Contacto» de la barra lateral solo aparecen mientras el canal está activo.',
    )
  })

  it('pins the onboarding relay disclosures (#288)', () => {
    // The relay picker's privacy note (what a relay operator can and cannot
    // see) and the discovery cost of a custom list (agree on a common relay
    // with the people you want to meet) — both load-bearing, so verbatim
    // pins. Issue #313, task 8 — the custom hint tightened to one sentence.
    expect(es['onboarding.relaysPrivacyNote']).toBe(
      'Quien opera un relay ve tu dirección IP y cuándo te conectas, nunca el contenido de tus mensajes.',
    )
    expect(es['onboarding.relaysCustomHint']).toBe(
      'Solo se contacta con los relays que elijas: queda con la gente que quieres encontrar en un relay común.',
    )
  })

  it('pins the onboarding room visibility disclosures (#292, R7)', () => {
    // The room section's honest-privacy contract: a public room's name IS
    // its address (knowing OR guessing it suffices to join) — load-bearing,
    // so a verbatim pin. Issue #313, task 7 — the Private counterpart is
    // gone: the ONE Private statement is the shared encrypted-room hint,
    // single-sourced across the join popover and the picker, pinned here too.
    expect(es['onboarding.roomPublicHint']).toBe(
      'Cualquier persona que conozca o adivine este nombre puede entrar en la sala.',
    )
    expect(es['settings.encryptedRoomHint']).toBe(
      'Solo las personas con la contraseña encuentran esta sala; los mensajes viajan cifrados y su nombre nunca se guarda en este navegador.',
    )
  })

  it('pins the sealed-room metadata disclosure (#294)', () => {
    // The sealed room's load-bearing honest line — sealed ≠ hidden: whoever
    // has the link (or a name guess) sees nickname, join/leave, typing and
    // IP; only the messages, files and recovered history stay sealed.
    // Verbatim like the other honest-state disclosures.
    expect(es['sidebar.sealedMetadataNote']).toBe(
      'Una sala sellada no es oculta: quien tenga el enlace (o adivine el nombre) ve tu apodo, cuándo entras o sales, cuándo escribes y tu dirección IP — solo los mensajes, los archivos y el historial recuperado quedan sellados.',
    )
  })

  it('pins the direct-mode peer-lost banner and its action (#291, R5)', () => {
    // R5 — a disconnection the user chose never renders as a network error:
    // while direct mode parks the relays and the room runs peerless, this
    // calm honest line (with its re-enable action) replaces the red banner,
    // so both stay verbatim like the other honest-state disclosures.
    expect(es['chat.directPeerLostBanner']).toBe(
      'Modo directo: los relays están apagados y nadie está conectado. Reactiva los relays para encontrar gente.',
    )
    expect(es['chat.directPeerLostReenable']).toBe('Reactivar relays')
  })

  it('pins the ice-blocked no-turn banner (#295, R5)', () => {
    // The blocked verdict's load-bearing honest line: people ARE being found
    // while the connections keep failing over healthy relays, the network
    // (CGNAT/corporate firewall) is the suspected cause and adding a TURN
    // server is the named fix — verbatim like the other honest-state
    // disclosures.
    expect(es['chat.iceBlockedBannerNoTurn']).toBe(
      'Se encuentra gente, pero las conexiones siguen fallando — tu red puede estar bloqueando el P2P directo (CGNAT o un firewall corporativo). Añadir un servidor TURN suele arreglarlo.',
    )
  })

  it('pins the collapsed knock-pill copy (audit G7, #272)', () => {
    expect(es['contact.knockPillCountOne']).toBe('{count} solicitud de contacto')
    expect(es['contact.knockPillCountOther']).toBe('{count} solicitudes de contacto')
    expect(es['contact.knockPillMore']).toBe('+{count} más')
  })

  it('pins the password show/hide action labels (audit G8)', () => {
    // The eye toggle's accessible names state the ACTION, flipping with the
    // field's visibility — the imperative pair, en/es compile-enforced.
    expect(es['sidebar.showPasswordAria']).toBe('Mostrar contraseña')
    expect(es['sidebar.hidePasswordAria']).toBe('Ocultar contraseña')
  })

  it('pins the setup-QR privacy and scope disclosures (#279)', () => {
    // Load-bearing disclosures for the setup-QR generator: TURN credentials
    // and room passwords never travel in setup links/QRs, and the code only
    // works within this same deployment/app.
    expect(es['setupQr.credentialsExcludedNote']).toBe(
      'Las credenciales TURN nunca se incluyen en enlaces ni códigos QR de configuración.',
    )
    expect(es['setupQr.noPasswordNote']).toBe(
      'Las contraseñas nunca se incluyen en enlaces ni códigos QR.',
    )
    expect(es['setupQr.sameInstallNote']).toBe(
      'Apunta la cámara de otro dispositivo a este código para abrir este enlace de configuración. Solo funciona en esta misma aplicación.',
    )
    // Load-bearing consumer disclosures (issue #279, task 3): explicit
    // confirm-to-apply framing and upfront wholesale-replacement warnings.
    expect(es['setupQr.disclosureTitle']).toBe('¿Aplicar la configuración de este enlace?')
    expect(es['setupQr.disclosureHint']).toBe(
      'Revisa qué quiere configurar este enlace. Nada cambia si no lo confirmas.',
    )
    expect(es['setupQr.disclosureRelaysOne']).toBe('{count} relay (reemplaza tu lista actual)')
    expect(es['setupQr.disclosureRelaysOther']).toBe('{count} relays (reemplaza tu lista actual)')
    expect(es['setupQr.disclosureIceOne']).toBe('{count} servidor ICE (reemplaza tu lista actual)')
    expect(es['setupQr.disclosureIceOther']).toBe(
      '{count} servidores ICE (reemplaza tu lista actual)',
    )
    expect(es['setupQr.disclosureAutoJoin']).toBe('Unirse automáticamente a #lobby: {state}')
    expect(es['setupQr.applyButton']).toBe('Aplicar')
    expect(es['setupQr.dismissButton']).toBe('Ahora no')
    expect(es['setupQr.appliedNotice']).toBe('Configuración aplicada.')
  })
})

describe('relay picker copy (issue #288)', () => {
  it('pins the four relay-entry refusals verbatim', () => {
    // One es line per `validateRelayEntry` reason beyond `malformed`
    // (which keeps the `settings.trackerError` wss:// rule text); the cap
    // line carries the `{max}` param (MAX_RELAYS), never a typed number.
    expect(es['settings.relayErrorNotAllowed']).toBe(
      'Las URLs de los relays no pueden incluir un #fragmento ni una parte usuario:contraseña.',
    )
    expect(es['settings.relayErrorLegacyTracker']).toBe(
      'Esa dirección no es un relay Nostr: pertenece a la red BitTorrent antigua.',
    )
    expect(es['settings.relayErrorDuplicate']).toBe('Ese relay ya está en tu lista.')
    expect(es['settings.relayErrorFull']).toBe('Puedes añadir hasta {max} relays.')
  })

  it('pins the relay configuration disclosure toggle in both locales', () => {
    // Issue #313, task 11 — matches "Room configuration" / "Configuración de sala"
    // (`relay(s)` and `configuración` per the es glossary).
    expect(en['onboarding.relayConfigToggle']).toBe('Relay configuration')
    expect(es['onboarding.relayConfigToggle']).toBe('Configuración de relays')
  })
})

describe('onboarding room section copy (issue #292)', () => {
  it('pins the seven room keys verbatim in both dictionaries', () => {
    // Issue #313, task 6 — the collapsed disclosure's heading button (the
    // section's visible title); «sala» per the es glossary.
    expect(en['onboarding.roomConfigToggle']).toBe('Room configuration')
    expect(es['onboarding.roomConfigToggle']).toBe('Configuración de sala')
    expect(en['onboarding.roomLabel']).toBe('Room name')
    expect(es['onboarding.roomLabel']).toBe('Nombre de la sala')
    expect(en['onboarding.roomNameAria']).toBe('Room name for your first chat')
    expect(es['onboarding.roomNameAria']).toBe('Sala en la que entrarás al iniciar')
    expect(en['onboarding.roomSurpriseAria']).toBe('Generate another room name')
    expect(es['onboarding.roomSurpriseAria']).toBe('Generar otro nombre de sala')
    expect(en['onboarding.roomModePublic']).toBe('Public')
    expect(es['onboarding.roomModePublic']).toBe('Pública')
    expect(en['onboarding.roomModePrivate']).toBe('Private')
    expect(es['onboarding.roomModePrivate']).toBe('Privada')
    expect(en['onboarding.roomPublicHint']).toBe(
      'Anyone who knows or guesses this name can join the room.',
    )
    expect(es['onboarding.roomPublicHint']).toBe(
      'Cualquier persona que conozca o adivine este nombre puede entrar en la sala.',
    )
  })

  it('keeps the placeholder parity and its example a real generator output', () => {
    // The placeholder's example is DATA, identical in both locales (the
    // 'zorro-bravo' rule): fog + still + fox + bold must remain actual
    // draws of the shared wordlists (generated room names are protocol
    // data, never localized — the four-word draw is two noun-adjective
    // pairs). A wordlist edit that drops any of the four words breaks this
    // pin — the example travels with the lists.
    expect(en['onboarding.roomPlaceholder']).toBe('e.g. fog-still-fox-bold')
    expect(es['onboarding.roomPlaceholder']).toBe('p. ej. fog-still-fox-bold')
    expect(NICKNAME_NOUNS).toContain('fog')
    expect(NICKNAME_ADJECTIVES).toContain('still')
    expect(NICKNAME_NOUNS).toContain('fox')
    expect(NICKNAME_ADJECTIVES).toContain('bold')
  })
})

describe('onboarding configuration summary copy (issue #313, task 14)', () => {
  it('pins the ten summary keys verbatim in both dictionaries', () => {
    expect(en['onboarding.summaryHeading']).toBe('Summary')
    expect(es['onboarding.summaryHeading']).toBe('Resumen')
    expect(en['onboarding.summaryNickname']).toBe('Nickname')
    expect(es['onboarding.summaryNickname']).toBe('Apodo')
    expect(en['onboarding.summaryRoom']).toBe('Room')
    expect(es['onboarding.summaryRoom']).toBe('Sala')
    expect(en['onboarding.summaryMode']).toBe('Mode')
    expect(es['onboarding.summaryMode']).toBe('Modo')
    expect(en['onboarding.summaryRelays']).toBe('Relays')
    expect(es['onboarding.summaryRelays']).toBe('Relays')
    expect(en['onboarding.summaryIce']).toBe('ICE')
    expect(es['onboarding.summaryIce']).toBe('ICE')
    expect(en['onboarding.summaryRandom']).toBe('Random')
    expect(es['onboarding.summaryRandom']).toBe('Aleatorio')
    expect(en['onboarding.summaryNone']).toBe('None')
    expect(es['onboarding.summaryNone']).toBe('Ninguna')
    expect(en['onboarding.summaryCustomCountOne']).toBe('{count} custom')
    expect(es['onboarding.summaryCustomCountOne']).toBe('{count} personalizado')
    expect(en['onboarding.summaryCustomCountOther']).toBe('{count} custom')
    expect(es['onboarding.summaryCustomCountOther']).toBe('{count} personalizados')
  })
})

describe('direct-mode copy (issue #291)', () => {
  it('pins the seven direct-mode keys verbatim in both dictionaries', () => {
    // The Settings → Network switch (under the relay list), its honest hint
    // and the locked hint for the relay editor (R7), plus the header chip
    // and the peer-lost banner pair (R5) — Tasks 4–5 render these keys, so
    // the exact copy travels pinned through both dictionaries.
    expect(en['settings.directModeLabel']).toBe('Direct mode (P2P only)')
    expect(es['settings.directModeLabel']).toBe('Modo directo (solo P2P)')
    expect(en['settings.directModeHint']).toBe(
      'Disconnects all relays. Current conversations continue peer-to-peer; no new peer can find you until you turn it off.',
    )
    expect(es['settings.directModeHint']).toBe(
      'Desconecta todos los relays. Las conversaciones actuales siguen entre pares; nadie nuevo puede encontrarte hasta que lo apagues.',
    )
    expect(en['settings.directModeLockedHint']).toBe('Turn off direct mode to edit the relay list.')
    expect(es['settings.directModeLockedHint']).toBe('Apaga el modo directo para editar la lista de relays.')
    expect(en['chat.directChip']).toBe('Direct')
    expect(es['chat.directChip']).toBe('Directo')
    expect(en['chat.directChipAria']).toBe(
      'Direct mode: relays disconnected. You only talk with your current peers.',
    )
    expect(es['chat.directChipAria']).toBe(
      'Modo directo: relays desconectados. Solo hablas con tus pares actuales.',
    )
    expect(en['chat.directPeerLostBanner']).toBe(
      'Direct mode: relays are off and nobody is connected. Re-enable relays to find people again.',
    )
    expect(es['chat.directPeerLostBanner']).toBe(
      'Modo directo: los relays están apagados y nadie está conectado. Reactiva los relays para encontrar gente.',
    )
    expect(en['chat.directPeerLostReenable']).toBe('Re-enable relays')
    expect(es['chat.directPeerLostReenable']).toBe('Reactivar relays')
  })
})

describe('network diagnostics copy (issue #295)', () => {
  it('pins the eleven network-diagnostics keys verbatim in both dictionaries', () => {
    // The header transport fact (`chat.link*`, reused by the Network tab's
    // live-status room rows — no duplicates), the blocked dot fragment and
    // its tooltip, the banner pair discriminated by the library's
    // `turnConfigured` flag (R8), its add-TURN action, and the Settings →
    // Network live-status section vocabulary (the per-relay row states).
    // Tasks 4–5 render these keys, so the exact copy travels pinned through
    // both dictionaries. The banner's manual-connect action reuses
    // `wizard.bannerShortcut` — deliberately no new key here.
    expect(en['chat.linkDirect']).toBe('direct P2P')
    expect(es['chat.linkDirect']).toBe('P2P directo')
    expect(en['chat.linkRelay']).toBe('via TURN')
    expect(es['chat.linkRelay']).toBe('vía TURN')
    expect(en['chat.linkMixed']).toBe('direct + TURN')
    expect(es['chat.linkMixed']).toBe('directo + TURN')
    expect(en['chat.statusIceBlocked']).toBe('connection attempts failing')
    expect(es['chat.statusIceBlocked']).toBe('los intentos de conexión fallan')
    expect(en['chat.iceBlockedTooltip']).toBe(
      'People are found but the connections keep failing — your network may block direct P2P (CGNAT or firewall).',
    )
    expect(es['chat.iceBlockedTooltip']).toBe(
      'Se encuentra gente pero las conexiones siguen fallando — tu red puede estar bloqueando el P2P directo (CGNAT o firewall).',
    )
    expect(en['chat.iceBlockedBannerNoTurn']).toBe(
      'People are being found, but the connections keep failing — your network may block direct P2P (CGNAT or corporate firewall). Adding a TURN server usually fixes it.',
    )
    expect(es['chat.iceBlockedBannerNoTurn']).toBe(
      'Se encuentra gente, pero las conexiones siguen fallando — tu red puede estar bloqueando el P2P directo (CGNAT o un firewall corporativo). Añadir un servidor TURN suele arreglarlo.',
    )
    expect(en['chat.iceBlockedBannerWithTurn']).toBe(
      "People are being found, but the connections keep failing — check your TURN server's URLs and credentials in Settings → Network.",
    )
    expect(es['chat.iceBlockedBannerWithTurn']).toBe(
      'Se encuentra gente, pero las conexiones siguen fallando — revisa las URLs y credenciales de tu servidor TURN en Ajustes → Red.',
    )
    expect(en['chat.iceBlockedAddTurn']).toBe('Add a TURN server')
    expect(es['chat.iceBlockedAddTurn']).toBe('Añadir un servidor TURN')
    expect(en['settings.liveStatusTitle']).toBe('Live status')
    expect(es['settings.liveStatusTitle']).toBe('Estado en vivo')
    expect(en['settings.relayRowOpen']).toBe('connected')
    expect(es['settings.relayRowOpen']).toBe('conectado')
    expect(en['settings.relayRowClosed']).toBe('offline')
    expect(es['settings.relayRowClosed']).toBe('sin conexión')
  })

  it('pins the live-status handshake-failure count verbatim (#295, task 5)', () => {
    // Task 5's one new copy: the muted per-room diagnostic ("· 2 handshake
    // failures" — diagnostics, not alarm), rendered with tPlural's
    // `…One`/`…Other` {count} convention. The es side keeps "handshake" as
    // the technical loanword, matching the banner copy's register.
    expect(en['settings.handshakeFailuresCountOne']).toBe('{count} handshake failure')
    expect(es['settings.handshakeFailuresCountOne']).toBe('{count} fallo de handshake')
    expect(en['settings.handshakeFailuresCountOther']).toBe('{count} handshake failures')
    expect(es['settings.handshakeFailuresCountOther']).toBe('{count} fallos de handshake')
  })
})

describe('stats HUD settings toggle copy (issue #321, task 3; label by #342 task 2)', () => {
  it('pins the statsHud label + hint verbatim in both dictionaries', () => {
    // The Settings → General toggle (moved out of Network by issue #342
    // task 1; the label is the plain "Statistics"/«Estadísticas» since
    // task 2 — the widget itself keeps the "floating stats HUD" name
    // internally). The hint is honest in both locales: a local read-out —
    // counts, never content, zero network effect. Quoted verbatim in
    // docs/spec.md §10.3.
    expect(en['settings.statsHudLabel']).toBe('Statistics')
    expect(es['settings.statsHudLabel']).toBe('Estadísticas')
    expect(en['settings.statsHudHint']).toBe(
      "Shows a small on-screen panel with this session's live statistics: relays, peers, latency, messages, files and bytes. Local read-out only — it sends nothing and shows counts, never message content.",
    )
    expect(es['settings.statsHudHint']).toBe(
      'Muestra un pequeño panel en pantalla con las estadísticas en vivo de esta sesión: relays, pares, latencia, mensajes, archivos y bytes. Es solo una lectura local: no envía nada y muestra recuentos, nunca contenido de mensajes.',
    )
  })
})

describe('DM acceptance gate copy (issue #405, task 1)', () => {
  it('pins the dmPolicy label, the two option words and the honest disclosure verbatim', () => {
    // The Privacy-tab gate toggle (the global-DM toggle's shape): the label,
    // the two option words (the current one renders as the toggle's hint)
    // and the load-bearing trust disclosure — what a contact is, the silent
    // drop of a stranger's first room-shared DM, the always-flowing replies
    // inside conversations the user opened, the session-scoped contact set
    // (the gate re-arms on reload) and the untouched knock consent + manual
    // DMs. Verbatim like the other honest-state disclosures. The es voice
    // keeps «sala» (room glossary), «solicitud de contacto» (knock
    // glossary) and tuteo throughout; "DM" is the established es loanword.
    expect(en['settings.dmPolicyLabel']).toBe('Direct messages')
    expect(es['settings.dmPolicyLabel']).toBe('Mensajes directos')
    expect(en['settings.dmPolicyOptionEveryone']).toBe('Everyone')
    expect(es['settings.dmPolicyOptionEveryone']).toBe('Todos')
    expect(en['settings.dmPolicyOptionContacts']).toBe('Only verified & accepted contacts')
    expect(es['settings.dmPolicyOptionContacts']).toBe('Solo contactos verificados y aceptados')
    expect(en['settings.dmPolicyHint']).toBe(
      'With contacts-only, a first direct message from a peer who shares a room with you is dropped silently unless they are a contact: someone whose fingerprint you verified with the ✓ mark, someone whose knock you accepted this session, or anyone with whom you already have a conversation open — replies in conversations you started always arrive. Contacts are remembered for this session only: after a reload, first messages are blocked again until your conversations are re-established. Knocks on the global channel keep their consent card, and manual DMs are unaffected.',
    )
    expect(es['settings.dmPolicyHint']).toBe(
      'Con «solo contactos», el primer mensaje directo de un par que comparta una sala contigo se descarta en silencio, a menos que sea un contacto: alguien cuya huella verificaste con la marca ✓, alguien cuya solicitud de contacto aceptaste en esta sesión, o cualquier persona con la que ya tienes una conversación abierta — las respuestas en las conversaciones que tú iniciaste siempre llegan. Los contactos se recuerdan solo durante esta sesión: tras recargar, los primeros mensajes vuelven a bloquearse hasta que tus conversaciones se restablezcan. Las solicitudes del canal global conservan su tarjeta de consentimiento, y los DM manuales no se ven afectados.',
    )
  })
})

describe('sealed-room copy (issue #294)', () => {
  it('pins the six sealed-room keys verbatim in both dictionaries', () => {
    // The mode label (open decision 3, made minimal by issue #313, task 7:
    // "Sealed"/«Sellada»), the honest picker hint (the link OR the name
    // finds the room; the messages stay sealed under a password that never
    // travels), the load-bearing metadata disclosure (pinned again in the
    // privacy-disclosures describe above), the flagged-deep-link prompt
    // (asks for the password BEFORE any connection) and the calm
    // wrong-password hint (the join succeeds — the swarm is public by
    // design — so it never reads as a blocking error). The share caveat
    // states the nuance: the link carries no password, whoever opens it is
    // asked for it to read. Tasks 5–6 render these keys, so the exact copy
    // travels pinned through both dictionaries. No chip key: this feature
    // has none.
    expect(en['sidebar.sealedRoomLabel']).toBe('Sealed')
    expect(es['sidebar.sealedRoomLabel']).toBe('Sellada')
    expect(en['sidebar.sealedRoomHint']).toBe(
      'The link or the name finds the room; the messages stay sealed under a password that never travels.',
    )
    expect(es['sidebar.sealedRoomHint']).toBe(
      'El enlace o el nombre encuentra la sala; los mensajes quedan sellados bajo una contraseña que nunca viaja.',
    )
    expect(en['sidebar.sealedMetadataNote']).toBe(
      'A sealed room is not hidden: whoever has the link (or guesses the name) sees your nickname, when you join or leave, when you type and your IP address — only messages, files and recovered history stay sealed.',
    )
    expect(es['sidebar.sealedMetadataNote']).toBe(
      'Una sala sellada no es oculta: quien tenga el enlace (o adivine el nombre) ve tu apodo, cuándo entras o sales, cuándo escribes y tu dirección IP — solo los mensajes, los archivos y el historial recuperado quedan sellados.',
    )
    expect(en['sidebar.sealedShareCaveat']).toBe(
      'The link contains no password: whoever opens it will be asked for the room password to read the messages.',
    )
    expect(es['sidebar.sealedShareCaveat']).toBe(
      'El enlace no contiene ninguna contraseña: quien lo abra tendrá que escribir la contraseña de la sala para leer los mensajes.',
    )
    expect(en['chat.sealedDeepLinkPrompt']).toBe(
      'The messages of this room are sealed: enter the room password to join and read them.',
    )
    expect(es['chat.sealedDeepLinkPrompt']).toBe(
      'Los mensajes de esta sala están sellados: escribe la contraseña de la sala para entrar y poder leerlos.',
    )
    expect(en['chat.sealedWrongPassphraseHint']).toBe(
      'Your password is not opening the sealed messages: check it and enter it again.',
    )
    expect(es['chat.sealedWrongPassphraseHint']).toBe(
      'Tu contraseña no está abriendo los mensajes sellados: revísala y escríbela de nuevo.',
    )
  })

  it('keeps the reused password-room row untouched for the sealed passphrase row', () => {
    // The guard of the reuse decision: `sidebar.sealedPassphraseLabel` is
    // deliberately NOT added — the sealed passphrase row reuses the
    // password-room keys verbatim (the #292 precedent of no re-wording of
    // load-bearing strings), so one concept keeps one word
    // («contraseña») across both room kinds. The show/hide a11y pair and
    // the empty-password inline error are reused too (their wording fits:
    // a sealed room's content IS encrypted).
    expect(en['sidebar.roomPasswordPlaceholder']).toBe('Room password')
    expect(es['sidebar.roomPasswordPlaceholder']).toBe('Contraseña de la sala')
    expect(en['sidebar.showPasswordAria']).toBe('Show password')
    expect(es['sidebar.showPasswordAria']).toBe('Mostrar contraseña')
    expect(en['sidebar.hidePasswordAria']).toBe('Hide password')
    expect(es['sidebar.hidePasswordAria']).toBe('Ocultar contraseña')
    expect(en['settings.emptyRoomPassword']).toBe('Write a password for the encrypted room')
    expect(es['settings.emptyRoomPassword']).toBe('Escribe una contraseña para la sala cifrada')
  })
})

describe('room-mode legend copy (issue #396, task 3)', () => {
  it('pins the three legend strings verbatim in both dictionaries', () => {
    // The persistent header legend states each mode's honest meaning as a
    // sentence — security copy in the load-bearing category (the public
    // room's joinability, the private password's reach, the sealed
    // passphrase's seal), so exact-text pins like the disclosures above.
    // The es voice keeps «sala» everywhere and «contraseña» for BOTH
    // secret kinds (the sealed-room reuse rule guarded in the describe
    // above: one concept, one word), with estar for the sealed state.
    expect(en['chat.modeLegendPublic']).toBe(
      'This room is public: anyone who knows or guesses its name can join.',
    )
    expect(es['chat.modeLegendPublic']).toBe(
      'Esta sala es pública: cualquier persona que conozca o adivine su nombre puede entrar.',
    )
    expect(en['chat.modeLegendPrivate']).toBe(
      'This room is private: messages travel encrypted under the password — only people who entered it can read them.',
    )
    expect(es['chat.modeLegendPrivate']).toBe(
      'Esta sala es privada: los mensajes viajan cifrados bajo la contraseña — solo las personas que la introdujeron pueden leerlos.',
    )
    expect(en['chat.modeLegendSealed']).toBe(
      'This room is sealed: the room is findable by name, messages stay sealed under the passphrase.',
    )
    expect(es['chat.modeLegendSealed']).toBe(
      'Esta sala está sellada: se encuentra por nombre; los mensajes quedan sellados bajo la contraseña.',
    )
  })
})

describe('shared drawing board copy (issue #300)', () => {
  it('pins the load-bearing honesty copy in both English and Spanish', () => {
    expect(en['board.hint']).toBe('{n} strokes · memory-only — lost when the tab closes')
    expect(es['board.hint']).toBe(
      '{n} trazos · solo en memoria — se pierde al cerrar la pestaña',
    )
    expect(en['board.open']).toBe('Drawing board')
    expect(es['board.open']).toBe('Pizarra de dibujo')
    expect(en['board.openAria']).toBe('Open the shared drawing board')
    expect(es['board.openAria']).toBe('Abrir la pizarra de dibujo compartida')
    expect(en['board.undo']).toBe('Undo my last stroke')
    expect(es['board.undo']).toBe('Deshacer mi último trazo')
    expect(en['board.clear']).toBe('Clear my strokes')
    expect(es['board.clear']).toBe('Borrar mis trazos')
    expect(en['board.tool.pen']).toBe('Pen')
    expect(es['board.tool.pen']).toBe('Lápiz')
    expect(en['board.tool.eraser']).toBe('Eraser')
    expect(es['board.tool.eraser']).toBe('Goma de borrar')
  })

  it('pins the compact undo/clear visible labels (issue #318, task 4)', () => {
    // The phone-sized toolbar renders these on the buttons; the full
    // descriptive sentences (board.undo / board.clear) stay as the
    // accessible names.
    expect(en['board.undoShort']).toBe('Undo')
    expect(es['board.undoShort']).toBe('Deshacer')
    expect(en['board.clearShort']).toBe('Clear')
    expect(es['board.clearShort']).toBe('Borrar')
  })
})

describe('glossary invariants (es.ts header, enforced)', () => {
  it('never translates relay (audit I1): the loanword stays, «rastreador»/«repetidor»/«tracker» are banned', () => {
    // Audit I1 unified the user-facing discovery term to "relays" in BOTH
    // dictionaries (the old pin froze «tracker»; the en side no longer
    // carries it, so the invariant follows the new term).
    const relayKeys = keys.filter((key) => en[key].toLowerCase().includes('relay'))
    expect(relayKeys.length).toBeGreaterThanOrEqual(10)
    for (const key of relayKeys) {
      expect(es[key].toLowerCase(), `relay glossary miss on ${key}`).toContain('relay')
    }
    for (const key of keys) {
      expect(es[key].toLowerCase()).not.toContain('rastreador')
      expect(es[key].toLowerCase()).not.toContain('seguidor')
      expect(es[key].toLowerCase()).not.toContain('repetidor')
      // No "tracker" survives anywhere in either dictionary's copy: the
      // unification is total (dev-facing identifiers are not copy).
      expect(en[key].toLowerCase()).not.toContain('tracker')
      expect(es[key].toLowerCase()).not.toContain('tracker')
    }
  })

  it('renders room as «sala» everywhere (never «habitación»/«canal»)', () => {
    for (const key of roomKeys) {
      if (frozenRoomKeys.has(key)) continue
      expect(es[key].toLowerCase(), `room glossary miss on ${key}`).toContain('sala')
    }
    for (const key of keys) {
      expect(es[key].toLowerCase()).not.toContain('habitación')
    }
  })

  it('renders knock as «solicitud de contacto» and opt-in as «activación voluntaria»', () => {
    for (const key of keys) {
      if (en[key].toLowerCase().includes('knock')) {
        // Noun «solicitud» or verb «solicitar» — both glossary-sanctioned.
        expect(es[key], `knock glossary miss on ${key}`).toMatch(/[Ss]olicit/)
      }
    }
    // Audit I3 — the global marker's tooltip is the `dm.*Mark*` key now
    // (§10.10); the «activación voluntaria» rendering rides with it.
    // (Audit I4 — `contact.toggleHint` dropped the label for the plain
    // off-by-default opener; the honest default stays pinned instead.)
    expect(es['dm.globalMarkTitle']).toContain('activación voluntaria')
    expect(es['contact.toggleHint']).toMatch(/^Este canal está desactivado por defecto\./)
  })

  it('keeps the app Settings modal as «Ajustes» (with the settings-path arrows intact)', () => {
    expect(es['common.settings']).toBe('Ajustes')
    expect(es['contact.knockErrorSignalOff']).toBe(
      'El canal global está desactivado: actívalo en Ajustes → Privacidad.',
    )
    expect(es['settings.muteDmDialogBody']).toContain('Ajustes → Privacidad')
  })
})

describe('frozen fragments stay verbatim in Spanish', () => {
  it('keeps no trace of the formerly frozen DmList markers (audit I3, §10.10)', () => {
    // The '(no room)'/'(global)' literals were a spec freeze until audit I3
    // replaced them with the shared DmChannelMark glyphs + these translated
    // strings; the inverted pin guards against the English text sneaking
    // back into either dictionary.
    for (const key of keys) {
      expect(es[key], `frozen marker literal on ${key}`).not.toBe('(no room)')
      expect(es[key], `frozen marker literal on ${key}`).not.toBe('(global)')
    }
    // The marker strings are real translations, not the English copy.
    expect(es['dm.manualMarkTitle']).not.toBe(en['dm.manualMarkTitle'])
    expect(es['dm.globalMarkTitle']).not.toBe(en['dm.globalMarkTitle'])
  })

  it('keeps the gritos — notification prefix and the brand lowercase', () => {
    expect(es['notifications.dmTitle']).toMatch(/^gritos — /)
    expect(es['notifications.mentionTitle']).toMatch(/^gritos — /)
    expect(es['chat.shareTitle']).toMatch(/^Sala #\{name\} en gritos$/)
  })

  it('keeps the zorro-bravo nickname example and the /rooms #name pieces', () => {
    expect(es['onboarding.nicknamePlaceholder']).toContain('zorro-bravo')
    expect(es['slash.roomUnreadOne']).toBe('#{name} ({count} sin leer)')
    expect(es['chat.roomFeedLabel']).toBe('Mensajes en #{name}')
  })

  it('keeps the usage-line prefix translated but injects English grammar', () => {
    expect(es['slash.usageLine']).toBe('Uso: {usage}')
  })
})

describe('register: tuteo everywhere', () => {
  it('has no vosotros forms in any Spanish string', () => {
    const vosotros = /\b(vosotros|vosotras|vuestro|vuestros|vuestra|vuestras|os)\b/i
    for (const key of keys) {
      expect(es[key], `vosotros form on ${key}`).not.toMatch(vosotros)
    }
  })
})
