import type { Translations } from './en'

/**
 * Issue #119 — Spanish dictionary, compile-pinned to the English keys:
 * `Translations = Record<TranslationKey, string>` makes a missing or extra
 * key a `tsc -b` error, so the two dictionaries can never drift apart.
 * Phase 4 is the native-quality review of the phase-2/3 first pass: every
 * key below was re-read for meaning, gender/number agreement and natural
 * word order — `{placeholder}` tokens move to where Spanish puts them,
 * never mirroring the English position (the token set per key is enforced
 * by tests/i18nSpanish.test.ts).
 *
 * GLOSSARY — each concept renders ONE way, everywhere (never two synonyms
 * for the same idea; the load-bearing rows are enforced by
 * tests/i18nSpanish.test.ts):
 *
 *   relay          «relay(s)»       loanword, standard Nostr vocabulary — plural as in
 *                                   English («relays»), never «rastreador»/«repetidor»
 *   peer           «par»            masculine; plural «pares»
 *   room           «sala»           never «habitación»/«canal»
 *   DM             «DM»             masculine loanword in tight/technical copy («abrir un
 *                                   DM», «clave DM»); full surface names spell
 *                                   «mensaje(s) directo(s)»
 *   fingerprint    «huella»         feminine
 *   knock          «solicitud de contacto»   the verb: «solicitar el contacto»
 *   opt-in         «activación voluntaria»   never the weaker «opcional»
 *   feed           «historial»      or «mensajes» contextually; the noun "feed" never renders
 *   nickname       «apodo»
 *   sidebar        «barra lateral»
 *   unread         «sin leer»       the badge; as a counted noun: «mensajes sin leer»
 *   Settings       «Ajustes»        the app's modal (→ Ajustes → Privacidad); generic
 *                                   configuration (the browser's, the ICE one) is «configuración»
 *   remove         «quitar»         distinct from dismiss «descartar» and wipe/delete «borrar»
 *   share          «compartir»
 *   join           «unirse»
 *   reload         «recargar»
 *   swarm          «enjambre»       no visible string uses it since audit I4
 *                                   (the exposure copy says «canal público»);
 *                                   keep the pairing if the term ever returns
 *   expiry/TTL     «caducidad»      expired: «caducado»
 *   E2E            «de extremo a extremo»   spelled out in every visible string
 *                                   since audit I4 (the old terse «E2E» card
 *                                   states are gone); «DTLS» survives only as a
 *                                   technical parenthetical
 *   transfer       «transferencia»  feminine — the card status participles agree with it
 *                                   («Completada», «Rechazada», «Cancelada»)
 *
 * Register: tuteo (informal tú) everywhere, no vosotros forms. System lines
 * keep the perfect aspect consistently («se ha unido», «ha sido
 * silenciado»); imperative help lines address the user in tú
 * («Únete a una sala…»), never mixing in a third-person command voice.
 *
 * Privacy/legal nuance over literalness (the issue's explicit gate): the
 * P2P/IP disclosure, the TURN storage notes, the 'stored unencrypted'
 * honesty lines, the panic-wipe copy, the identity-regeneration
 * consequences, the knock/consent wording, the file-transfer warnings and
 * the TOFU fingerprint-change warning translate the MEANING and its weight
 * — a mistranslated disclosure is a privacy problem. The load-bearing ones
 * are pinned verbatim by tests/i18nSpanish.test.ts.
 *
 * Frozen fragments stay verbatim in both locales: the `{usage}` grammar
 * ('/nick <name>'), the 'gritos — ' notification prefix, the 'zorro-bravo'
 * nickname example and the '#name' pieces of /rooms output. (The DmList
 * channel markers were on this freeze list as the literals '(no room)' and
 * '(global)' until audit I3 replaced them with icons + translated tooltips
 * — §10.10; no other UI text is frozen anymore.)
 */
export const es: Translations = {
  // -------------------------------------------------------------------------
  // common — shared verbs/labels reused across surfaces.
  // -------------------------------------------------------------------------

  'common.cancel': 'Cancelar',
  'common.copy': 'Copiar',
  'common.copied': 'Copiado',
  'common.copiedWith': 'Copiado {what}',
  // Auditoría H2 — aviso honesto cuando el navegador bloquea el
  // portapapeles (antes las rutas de copia se comían el fallo en silencio).
  'common.copyFailed': 'No se pudo copiar: el navegador bloqueó el acceso al portapapeles.',
  'common.peerCountOne': '{count} par',
  'common.peerCountOther': '{count} pares',
  'common.unreadCountOne': '{count} sin leer',
  'common.unreadCountOther': '{count} sin leer',

  'common.continue': 'Continuar',
  'common.join': 'Unirse',
  // Auditoría D17 — etiqueta de «ocupado» del botón de unirse del popover:
  // visible con el spinner compartido mientras corre la unión (las salas
  // con contraseña pagan aquí la derivación PBKDF2, una espera que el
  // usuario nota).
  'common.joining': 'Uniéndose…',
  'common.send': 'Enviar',
  'common.settings': 'Ajustes',
  'common.dismissNotice': 'Descartar el aviso',
  // Auditoría I2 — mayúscula inicial (docs/copy-style.md, regla 1).
  'common.encryptedRoomAria': 'Sala cifrada',
  'common.encryptedRoomTitle': 'Sala protegida con contraseña',
  'common.yourNickname': 'Tu apodo',

  'common.mute': 'Silenciar',
  'common.unmute': 'Dejar de silenciar',
  'common.accept': 'Aceptar',
  'common.decline': 'Rechazar',

  /**
   * Audit D2 — the undo toast every mute path shows (message-row inline
   * button, the D1 touch-menu entry, the PeerList menu and its DM-channel
   * confirm). The confirmation names the peer the way its row does
   * (@nickname); the ✕ reuses `common.dismissNotice`.
   */
  'common.mutedToast': '@{nickname} silenciado',
  'common.undo': 'Deshacer',

  'common.ttlSelectLabel': 'Caducidad del mensaje',
  'common.noExpiryLabel': 'Sin caducidad',
  'common.ttl30Seconds': '30 segundos',
  'common.ttl5Minutes': '5 minutos',
  'common.ttl1Hour': '1 hora',

  // Audit D7 (P1) — chip de caducidad armada en el compositor: visible
  // junto al select mientras hay una caducidad elegida; {choice} reutiliza
  // la MISMA etiqueta de la opción elegida (claves common.ttl*), y la ✕
  // devuelve el select al valor por defecto («Sin caducidad»).
  'common.ttlChipLabel': 'Caducidad: {choice}',
  'common.ttlChipDismiss': 'Quitar la caducidad del mensaje',

  'common.reactionAdd': 'Reaccionar',
  'common.reactionBar': 'Reacciones rápidas',
  'common.reactionsRow': 'Reacciones',
  'common.reactQuickPick': 'Reaccionar con {emo}',
  'common.messageActions': 'Acciones del mensaje',

  // Auditoría D13 — nombre accesible/tooltip de la acción de copia de la
  // fila y su entrada en el menú táctil: copia la fuente markdown del
  // cuerpo del mensaje (sin el HTML renderizado); el par de avisos
  // common.copied/common.copyFailed confirma el resultado.
  'common.copyMessage': 'Copiar el mensaje',

  // Issue #388 (tarea 2) — las acciones de respuesta: la acción de la fila
  // (botón de la barra flotante Y entrada del menú táctil, el molde de
  // common.reactionAdd: una clave para ambas superficies), el nombre
  // accesible con contexto completo del chip de vista previa del compositor
  // (el chip solo muestra el fragmento de texto plano truncado) y la ✕ del
  // chip.
  'common.replyAction': 'Responder',
  'common.replyChipLabel': 'Respondiendo a {nick}: {excerpt}',
  'common.replyChipDismiss': 'Cancelar la respuesta',

  'common.updateAvailable': 'Nueva versión disponible',
  'common.updateReload': 'Recargar',
  'common.updateToastDismiss': 'Descartar el aviso',
  'common.updateToastLabel': 'Nueva versión de la aplicación',

  // -------------------------------------------------------------------------
  // settings — the settings modal: Network-tab validation (RF-07), the
  // TURN/P2P storage & exposure disclosures (#30/#35), the mute list (#95),
  // the history-gossip consent (#102) and the join-form texts (RF-02/RF-05).
  // -------------------------------------------------------------------------

  'settings.trackerError': 'Las URLs de los relays deben empezar por wss://',
  'settings.iceError': 'Los servidores ICE deben empezar por stun: o turn:',
  'settings.maxRoomsError': 'El límite de salas activas debe estar entre 1 y 6.',

  // Issue #288 — los nuevos rechazos de alta de relay: una línea honesta por
  // cada razón de `validateRelayEntry` salvo `malformed` (que conserva el
  // texto de la regla wss:// de `settings.trackerError`). Se muestran a
  // través de `relayEntryErrorText` (settings/messages.ts); `{max}` es
  // MAX_RELAYS (validateSettings) — un parámetro, nunca texto fijo.
  'settings.relayErrorNotAllowed':
    'Las URLs de los relays no pueden incluir un #fragmento ni una parte usuario:contraseña.',
  'settings.relayErrorLegacyTracker':
    'Esa dirección no es un relay Nostr: pertenece a la red BitTorrent antigua.',
  'settings.relayErrorDuplicate': 'Ese relay ya está en tu lista.',
  'settings.relayErrorFull': 'Puedes añadir hasta {max} relays.',

  'settings.emptyTrackersHint':
    'Lista vacía: se usan los relays Nostr predeterminados de Trystero.',
  'settings.emptyIceHint': 'Lista vacía: se usa la configuración ICE predeterminada de Trystero.',
  'settings.reconnectNote': 'Los cambios de red se aplican cuando las salas se reconectan.',

  'settings.turnCredentialStorageHint':
    'Las credenciales TURN se guardan sin cifrar en este navegador.',
  'settings.turnCredentialMemoryHint':
    'Las credenciales TURN se mantienen solo en memoria y se pierden al cerrar la pestaña.',
  'settings.turnCredentialAtRestNote':
    'Las credenciales TURN se guardan sin cifrar en este navegador. Se configuran en la pestaña Red; desactiva allí «Recordar las credenciales TURN en este navegador» para que solo permanezcan en la memoria de la sesión.',

  'settings.p2pDisclosure':
    'Las conexiones son P2P: quien comparta una sala contigo puede ver tu dirección IP.',
  'settings.p2pIpExposureNote':
    'Las conexiones son P2P por diseño: quien comparta una sala contigo puede ver tu dirección IP, y configurar TURN no la oculta a los pares (el navegador sigue anunciando tu dirección pública). Los operadores de relays ven metadatos de conexión con menos detalle: tu IP, identificadores opacos e instantes de conexión.',

  /**
   * Audit E5 — the Privacy-tab "Your identity" section: the user's own
   * fingerprint in the spaced 8×4 display form with a Copy button. It is
   * NOT gated behind the Global-DM opt-in (or any other setting) — the
   * identity belongs to the user, so it renders unconditionally and can be
   * shared for verification without first enabling the global-DM channel.
   */
  /** The section heading. */
  'settings.identityHeading': 'Tu identidad',
  /** The one-line helper under the heading: why the fingerprint matters. */
  'settings.identityShareHint': 'Compártela para que otras personas puedan verificar tus mensajes.',

  'settings.muteAuthorAction': 'Silenciar a @{nickname}',
  'settings.muteDmDialogTitle': 'Silenciar al par',
  'settings.muteDmDialogBody':
    'Tienes una conversación directa abierta con este par: al silenciarlo, dejarán de llegarte sus mensajes de sala y sus mensajes directos se ignorarán. Puedes deshacerlo en Ajustes → Privacidad. ¿Continuar?',

  'settings.mutedPeersHeading': 'Pares silenciados',
  'settings.mutedPeersHint':
    'Estos pares no pueden enviarte mensajes de sala ni mensajes directos. Una entrada solo se añade a partir de la huella derivada de las claves anunciadas por el par —nunca de una huella autodeclarada—, de modo que un par cuyas claves no se han recibido no puede ser silenciado. El apodo solo se muestra si los silenciaste en esta sesión.',
  'settings.emptyMutedPeers': 'No has silenciado a ningún par.',
  'settings.unmutePeerAction': 'Dejar de silenciar a {identifier}',

  'settings.shareHistoryLabel': 'Compartir mi historial reciente con quienes lleguen tarde',
  'settings.shareHistoryHint':
    'Solo si lo activas, quien se una tarde a una sala y lo pida explícitamente puede recibir hasta los últimos 50 mensajes de chat que esta pestaña mantiene en memoria. Nada se guarda ni se envía sin una petición; en las salas con contraseña, los cuerpos viajan re-sellados con la clave de la sala, de modo que solo alguien que la conozca pueda leerlos.',

  /**
   * Issue #405 (tarea 1) — la compuerta de aceptación de DM, el toggle de la
   * pestaña Privacidad con la forma del toggle del canal global. La pista
   * bajo la etiqueta nombra la opción ACTUAL de las dos (`dmPolicyOption*`);
   * la divulgación extensa es texto de confianza load-bearing (fijado
   * verbatim en las suites es/pt): qué es un contacto, el descarte
   * silencioso del primer DM de sala de un desconocido, las respuestas que
   * siempre fluyen en las conversaciones que tú abriste, el conjunto de
   * contactos limitado a la sesión (la compuerta se rearma al recargar) y
   * el consentimiento de solicitudes + los DM manuales intactos.
   */
  'settings.dmPolicyLabel': 'Mensajes directos',
  'settings.dmPolicyOptionEveryone': 'Todos',
  'settings.dmPolicyOptionContacts': 'Solo contactos verificados y aceptados',
  'settings.dmPolicyHint':
    'Con «solo contactos», el primer mensaje directo de un par que comparta una sala contigo se descarta en silencio, a menos que sea un contacto: alguien cuya huella verificaste con la marca ✓, alguien cuya solicitud de contacto aceptaste en esta sesión, o cualquier persona con la que ya tienes una conversación abierta — las respuestas en las conversaciones que tú iniciaste siempre llegan. Los contactos se recuerdan solo durante esta sesión: tras recargar, los primeros mensajes vuelven a bloquearse hasta que tus conversaciones se restablezcan. Las solicitudes del canal global conservan su tarjeta de consentimiento, y los DM manuales no se ven afectados.',

  'settings.historyAskLabel': 'Pedir mensajes recientes',
  'settings.historyAskText': '¿Pedir a la sala los últimos mensajes?',
  // Auditoría I2 — el rechazo usa el verbo compartido `common.decline`
  // («Rechazar»), no un «No» pelado (docs/copy-style.md, regla 2).
  'settings.historyAskConfirm': 'Pedir',
  'settings.historyAskDismiss': 'Rechazar',

  // Issue #347 (tarea 3) — las líneas transitorias del lado que pide, sobre
  // una petición aceptada, en el hueco de la tarjeta descartada: la línea
  // de petición en curso (puntos suspensivos, docs/copy-style.md regla 6) y
  // el resultado honesto cuando ningún par respondió dentro de la ventana
  // local de 10 s (la línea se limpia sola, la disciplina del toast
  // compartido). Presentación puramente local — sin cambios de protocolo,
  // el presupuesto de 1/min intacto.
  /** La línea en curso, mientras la petición espera filas recuperadas. */
  'settings.historyAskAsking': 'Pidiendo a la sala los últimos mensajes…',
  /** El resultado honesto del tiempo de espera: nadie compartió. */
  'settings.historyAskNobodyShared': 'Nadie compartió los últimos mensajes',

  // Issue #347 (tarea 2) — la tarjeta de consentimiento del lado receptor,
  // en el mismo hueco del historial que la tarjeta de petición de arriba:
  // un `hist-req` validado que llegó con el interruptor shareHistory
  // apagado (el valor por defecto). Tres acciones — responder solo a esta
  // petición, adoptar el consentimiento permanente (el interruptor de
  // Privacidad) y responder, o ignorar (no responde nada); la tarjeta nunca
  // responde por su cuenta ni comparte nada automáticamente.
  /** Nombre accesible de la región de la tarjeta. */
  'settings.historyShareAskLabel': 'Petición entrante de mensajes recientes',
  /** La línea de la petición; {nickname} se resuelve con la lista de pares
   * de la sala, con la forma corta del peerId como respaldo. */
  'settings.historyShareAskText': '{nickname} pide los últimos mensajes',
  /** Botón: responde exactamente a esta petición por la vía ordinaria de
   * compartición; el ajuste queda como está. */
  'settings.historyShareAskOnce': 'Compartir una vez',
  /** Botón: activa shareHistory (el interruptor permanente de Privacidad) Y
   * responde a esta petición. */
  'settings.historyShareAskAlways': 'Compartir siempre',
  /** Botón: descarta la tarjeta sin responder (sigue el silencio por
   * defecto). */
  'settings.historyShareAskIgnore': 'Ignorar',

  'settings.invalidRoomName':
    'Solo letras minúsculas, números, guiones y guiones bajos (1–32 caracteres)',
  // Issue #313, task 7 — the ONE Private statement, single-sourced: the join
  // popover and the onboarding RoomPicker render this same key.
  'settings.encryptedRoomHint':
    'Solo las personas con la contraseña encuentran esta sala; los mensajes viajan cifrados y su nombre nunca se guarda en este navegador.',
  'settings.emptyRoomPassword': 'Escribe una contraseña para la sala cifrada',

  // Phase 3 — the inline literals of the modal itself and its tabs
  // (issue #289 added Acerca de; issue #342 task 1 added the FIRST tab,
  // General). The modal label/heading render the shared `common.settings`
  // wording.

  'settings.closeAria': 'Cerrar los ajustes',
  'settings.changeNicknameLabel': 'Cambiar el apodo',
  'settings.saveNickname': 'Guardar el apodo',
  'settings.sectionsAria': 'Secciones de ajustes',
  'settings.tabGeneral': 'General',
  'settings.tabNetwork': 'Red',
  'settings.tabPrivacy': 'Privacidad',
  'settings.tabAppearance': 'Apariencia',
  'settings.tabAbout': 'Acerca de',
  /** Auditoría F2 — el encabezado de la sección «Perfil» de la pestaña
   * Apariencia, sobre el editor de apodo que se trasladó aquí desde la
   * tira superior de los ajustes. */
  'settings.profileHeading': 'Perfil',

  /**
   * Audit F1 — Privacy-tab section headings: the tab groups into titled
   * sections (the E5 heading vocabulary: `h3 text-sm font-semibold`)
   * instead of a wall of ungrouped toggles and muted notes. «Your identity»
   * (`settings.identityHeading`) and «Muted peers»
   * (`settings.mutedPeersHeading`) already had keys.
   */
  /** The desktop-notifications toggle with its permission-request flow. */
  'settings.notificationsHeading': 'Notificaciones',
  /** The global-DM opt-in, the history-gossip consent and the P2P IP note. */
  'settings.networkExposureHeading': 'Exposición de red',
  /** What the app keeps on this device: remembered rooms and the at-rest notes. */
  'settings.localDataHeading': 'Datos en este dispositivo',
  /** The LAST section, in the C8 danger box: regenerate / transport reset / panic. */
  'settings.dangerZoneHeading': 'Zona de riesgo',
  /** Audit F1 — the collapsed-disclosure control: the long disclosures stay
   * complete behind a native <details>/<summary> «Read more». */
  'settings.readMore': 'Leer más',
  /**
   * Issue #411 — el tema breve que nombra el summary de cada disclosure
   * plegado de la pestaña Privacidad («Leer más: <tema>»), para que filas
   * plegadas contiguas se distingan antes de abrirlas. Ocho temas, uno por
   * Disclosure.
   */
  'settings.disclosureMutedRules': 'Cómo funciona la lista de silenciados',
  'settings.disclosureHistoryShare': 'Qué cubre compartir el historial',
  'settings.disclosureGlobalDm': 'Qué expone el canal DM global',
  'settings.disclosureDmPolicy': 'Quién puede enviarte mensajes directos',
  'settings.disclosureP2pIp': 'Qué pueden ver los pares de la sala',
  'settings.disclosureTurnAtRest': 'Credenciales TURN en este dispositivo',
  'settings.disclosureIdentityAtRest': 'Tu clave de identidad en este dispositivo',
  'settings.disclosureTransportReset': 'Qué borra el reinicio de identidad de transporte',

  'settings.notificationsLabel': 'Notificaciones de escritorio',
  'settings.allowNotifications': 'Permitir notificaciones',
  'settings.permissionGranted': 'Permiso concedido.',
  'settings.permissionDefault': 'Permiso no solicitado.',
  /** Audit F6 — tuteo: el aviso sigue siendo honesto y ahora dice DÓNDE
   * mirar (el candado o el icono de configuración del sitio en la barra de
   * direcciones, la vía que todos los navegadores exponen para los permisos
   * por sitio). Sin enlace externo a propósito: las URLs `chrome://`/
   * `about:` no se pueden abrir desde una página y los enlaces profundos a
   * las páginas de soporte caducan y dependen del idioma. */
  'settings.permissionDenied':
    'Permiso denegado. Abre el candado o el icono de configuración del sitio en la barra de direcciones y permite allí las notificaciones.',
  'settings.permissionUnsupported': 'Tu navegador no admite notificaciones.',
  'settings.rememberRoomsLabel': 'Recordar las salas recientes',

  'settings.identityKeyAtRestNote':
    'Tu clave privada se guarda cifrada en este navegador: la clave que la descifra vive en IndexedDB y nada viaja por la red. Aun así, si algo compromete por completo este origen (una extensión maliciosa, malware en tu equipo) podría usar esa clave para suplantarte.',
  /**
   * Privacy tab — the degraded-storage notice (issue #155): shown only
   * while the persisted identity record holds the private key UNENCRYPTED
   * (a transient IndexedDB failure fell back to plaintext storage and the
   * record has not been re-wrapped yet). The recovery is automatic on the
   * next start with working browser storage; the notice clears once the
   * record is wrapped again.
   */
  'settings.identityPlaintextNotice':
    'Ahora mismo tu clave privada está guardada SIN CIFRAR en este navegador: el almacenamiento cifrado (IndexedDB) no estaba disponible la última vez que se guardó, así que un compromiso total de este origen podría leerla. La app la cifrará de nuevo automáticamente la próxima vez que se inicie con el almacenamiento del navegador funcionando.',
  'settings.regenerateHint':
    'Genera un nuevo par de claves ECDH: tu huella cambiará para todos tus pares.',
  'settings.regenerateIdentity': 'Regenerar la identidad',
  'settings.regenerateDialogBody':
    'Se generará un nuevo par de claves: tu huella cambiará y los canales DM con tus pares dejarán de coincidir. ¿Continuar?',
  'settings.regenerateConfirm': 'Regenerar',
  // Audit H5 — busy label while regeneration runs (D17 idiom).
  'settings.regeneratingBusy': 'Regenerando…',

  /**
   * Privacy tab — the transport-identity reset (issue #154): clears the
   * device signing key the P2P library may persist in IndexedDB and reloads,
   * so rooms and the signal swarm see a fresh transport identity. Distinct
   * from "Regenerate identity" (the ECDH key behind your fingerprint) and
   * from the panic button (everything).
   */
  'settings.transportIdentityNote':
    'La capa P2P conserva en este navegador una clave de firma de transporte que puede persistir entre visitas. Restablecerla borra esa clave y recarga la app: las salas y el canal de señalización te verán como un par nuevo. Tu apodo y tu huella no se ven afectados.',
  'settings.transportIdentityAction': 'Restablecer la identidad de transporte',
  'settings.transportIdentityDialogBody':
    'Se borrará la clave de firma de transporte guardada en este navegador y la app se recargará: las salas y el canal de señalización te verán como un par nuevo. ¿Continuar?',
  'settings.transportIdentityConfirm': 'Restablecer',
  // Audit H5 — busy label while the record clears, before the reload.
  'settings.transportResetBusy': 'Restableciendo…',

  'settings.autoJoinLobbyLabel': 'Unirse a #lobby automáticamente al iniciar',
  'settings.customTrackersHeading': 'Relays personalizados',
  'settings.addTracker': 'Añadir relay',
  'settings.trackerRowLabel': 'Relay {index}',
  'settings.removeTrackerRowLabel': 'Quitar el relay {index}',
  'settings.removeTrackerTitle': 'Quitar el relay',

  // Issue #291 (R7) — el interruptor de modo directo de Ajustes → Red,
  // debajo de la lista de relays (ambos responden a «qué relays estoy
  // usando»). La ayuda enuncia el coste honesto del modo; la pista de
  // bloqueo sustituye al editor de la lista y al control de reconexión
  // mientras el modo está activo (una edición con los relays aparcados no
  // llegaría a los sockets despertados de las salas ya abiertas).
  'settings.directModeLabel': 'Modo directo (solo P2P)',
  'settings.directModeHint':
    'Desconecta todos los relays. Las conversaciones actuales siguen entre pares; nadie nuevo puede encontrarte hasta que lo apagues.',
  'settings.directModeLockedHint': 'Apaga el modo directo para editar la lista de relays.',

  // Issue #295 — la sección «Estado en vivo» de Ajustes → Red (la tarea 5 la
  // renderiza): el título de la sección bajo la lista de relays y el
  // vocabulario de las filas por relay (un socket aparcado o ausente se
  // muestra como «sin conexión»: la resolución de la R8 de #288, sondeo de
  // solo lectura que nunca abre sockets). Las filas por sala REUTILIZAN las
  // claves `chat.link*`, y la acción de conexión manual del banner reutiliza
  // el atajo existente del banner: sin duplicados aquí.
  'settings.liveStatusTitle': 'Estado en vivo',
  'settings.relayRowOpen': 'conectado',
  'settings.relayRowClosed': 'sin conexión',
  // Issue #295 (task 5) — the muted per-room handshake-failure count (the
  // `…One`/`…Other` tPlural convention; diagnostics, not alarm). "handshake"
  // stays the technical loanword, matching the banner copy's register.
  'settings.handshakeFailuresCountOne': '{count} fallo de handshake',
  'settings.handshakeFailuresCountOther': '{count} fallos de handshake',

  // Issue #321 (task 3) — el interruptor del panel flotante de estadísticas,
  // en Ajustes → General desde la tarea 1 de #342 (empezó en lo alto de
  // Ajustes → Red, justo encima de la sección «Estado en vivo»). La etiqueta
  // es la simple «Estadísticas» desde la tarea 2 de #342. La ayuda describe
  // el widget con honestidad: una lectura local de las estadísticas de la
  // propia sesión — recuentos y tamaños, nunca contenido de mensajes — sin
  // ningún efecto de red; apagado significa apagado (sin temporizadores ni
  // sondeos, R4).
  'settings.statsHudLabel': 'Estadísticas',
  'settings.statsHudHint':
    'Muestra un pequeño panel en pantalla con las estadísticas en vivo de esta sesión: relays, pares, latencia, mensajes, archivos y bytes. Es solo una lectura local: no envía nada y muestra recuentos, nunca contenido de mensajes.',

  // Issue #320 (task 5) — el selector de calidad de llamada de Ajustes →
  // Red (la preferencia manual de nivel). La etiqueta nombra el control;
  // la ayuda declara el comportamiento honesto del modo «Auto» (se adapta
  // a tu conexión). Las etiquetas de los cuatro niveles REUTILIZAN las
  // claves `call.quality.*` existentes (sin duplicar); solo «Auto» tiene
  // palabra propia aquí.
  'settings.callQualityLabel': 'Calidad de llamada',
  'settings.callQualityAuto': 'Auto',
  'settings.callQualityHelp': 'Auto adapta la calidad a tu conexión.',

  // Número 400 (tarea 4) — la sección previa a la llamada «Dispositivos
  // multimedia» de Ajustes → Red, junto al selector de calidad. La pista
  // declara la semántica honesta: esta superficie solo PREFIERE (la elección
  // se aplica en la siguiente captura) y el popover «Dispositivos» en llamada
  // es la vía en vivo. Las etiquetas de los selectores y de todas las opciones
  // REUTILIZAN las claves `call.device.*` (sin duplicar).
  'settings.mediaDevicesTitle': 'Dispositivos multimedia',
  'settings.mediaDevicesHint':
    'Se aplicará en tu próxima llamada. También puedes cambiar de dispositivo durante una llamada desde los controles de la llamada.',

  'settings.iceServersHeading': 'Servidores ICE (STUN/TURN)',
  'settings.stunOption': 'STUN',
  'settings.turnOption': 'TURN',
  'settings.addIceServer': 'Añadir servidor ICE',
  'settings.iceTypeRowLabel': 'Tipo de servidor ICE {index}',
  'settings.iceUrlRowLabel': 'URL del servidor ICE {index}',
  'settings.removeIceRowLabel': 'Quitar el servidor ICE {index}',
  'settings.removeIceTitle': 'Quitar el servidor ICE',
  'settings.turnUsernameLabel': 'Nombre de usuario TURN {index}',
  'settings.turnPasswordLabel': 'Contraseña TURN {index}',
  'settings.turnUsernamePlaceholder': 'usuario',
  'settings.turnPasswordPlaceholder': 'contraseña',
  'settings.rememberTurnCredentialsLabel': 'Recordar las credenciales TURN en este navegador',

  'settings.maxActiveRoomsLabel': 'Límite de salas activas',
  'settings.reconnectAll': 'Reconectar todo',
  // Audit H5 — busy label while the leave→rejoin sweep runs (D17 idiom).
  'settings.reconnectingBusy': 'Reconectando…',
  // Audit F3 — the reconnect-all confirmation (while any room/DM is
  // connected) and the pending-changes notice for uncommitted draft edits.
  'settings.reconnectConfirm': 'Reconectar',
  'settings.reconnectConfirmBody':
    'Esto cerrará todas las conexiones activas y reconectará con la nueva configuración. ¿Continuar?',
  'settings.pendingChangesNotice': 'Cambios pendientes: reconecta para aplicarlos.',

  'settings.themeLabel': 'Tema',
  'settings.themeLight': 'Claro',
  'settings.themeDark': 'Oscuro',
  'settings.themeSystem': 'Sistema',
  'settings.collapseSidebarLabel': 'Contraer la barra lateral al iniciar',

  // Audit C10 — the text-size radio group (Settings → Appearance): labels
  // only; the persisted TextSizeChoice VALUES 's'/'m'/'l' are data, never
  // translated. The steps re-scale the UI text via the `data-textsize`
  // attribute on <html>; Medium is the default scale.
  'settings.textSizeLabel': 'Tamaño del texto',
  'settings.textSizeSmall': 'Pequeño',
  'settings.textSizeMedium': 'Mediano',
  'settings.textSizeLarge': 'Grande',

  // Auditoría D15 — el grupo de radios de la tecla Intro del compositor
  // (Ajustes → Apariencia): solo etiquetas; los valores persistidos
  // ComposerEnterChoice ('send'/'newline') son datos, nunca se traducen.
  // 'send' es el comportamiento intacto (Intro envía); 'newline' da un
  // salto de línea plano a los teclados táctiles sin Mayús, con
  // Ctrl/Cmd+Intro o el botón Enviar como vías de envío.
  'settings.composerEnterLabel': 'Tecla Intro',
  'settings.composerEnterSend': 'Enviar el mensaje',
  'settings.composerEnterNewline': 'Insertar un salto de línea',

  // Issue #119 — the UI-language picker: only the label and the 'Auto'
  // option translate; 'English'/'Español' are literal endonyms in both
  // locales (they always render in their own language).
  'settings.languageLabel': 'Idioma',
  'settings.languageAuto': 'Automático',

  // Auditoría J3 — la entrada de instalación dentro de la app (Ajustes →
  // Apariencia), visible solo mientras existe un `beforeinstallprompt`
  // capturado (hooks/useInstallPrompt): el botón lanza el diálogo nativo de
  // instalación; la pista nombra lo que aporta instalar — ventana e icono
  // propios — y nada más (sin promesas de sin conexión). La interfaz del
  // propio navegador sigue siendo el recurso cuando el evento no llega.
  'settings.installApp': 'Instalar la app',
  'settings.installAppHint':
    'Se abre en su propia ventana y con su propio icono, como una app nativa.',

  // -------------------------------------------------------------------------
  // about — the About tab of the settings modal (issue #289, task 3): the
  // philosophy, the honest limits, the library catalogue rendered from
  // components/about/aboutCatalog.ts and the license notice. The
  // `about.lib*Role` keys are named by the catalogue's plain `roleKey`
  // strings — they must match it exactly; tests/aboutCatalog.test.ts pins
  // the namespace and tests/aboutTab.test.tsx pins that every key resolves.
  // -------------------------------------------------------------------------

  /** Philosophy — six claim-sized rows (bold lead over its one-line claim);
   * the wording never claims more than the README does. */
  'about.philosophyHeading': 'Qué es gritos',
  'about.principleNoServerTitle': 'Sin servidor',
  'about.principleNoServer':
    'El paquete estático es toda la aplicación: nadie se sienta entre las personas que conversan.',
  'about.principleNoAccountsTitle': 'Sin cuentas',
  'about.principleNoAccounts':
    'La identidad es un par de claves generado en tu navegador y un apodo.',
  'about.principleEphemeralTitle': 'Efímero',
  'about.principleEphemeral': 'Los mensajes viven en memoria y desaparecen al cerrar las pestañas.',
  'about.principleEncryptedTitle': 'Cifrado',
  'about.principleEncrypted':
    'Transporte cifrado de navegador a navegador, más cifrado de extremo a extremo en las salas con contraseña y los mensajes directos.',
  'about.principleOpenWebTitle': 'Web abierta',
  'about.principleOpenWeb':
    'Construido sobre WebRTC, Web Crypto y service workers: instalable, sin tienda de aplicaciones.',
  'about.principleOpenSourceTitle': 'Código abierto',
  'about.principleOpenSource':
    'Bajo la licencia MIT, apoyado en bibliotecas que mantienen otras personas.',

  /** Honest limits — each trade-off stated plainly (one line of
   * docs/limitations.md and docs/security.md each), with its own document
   * link beside it. */
  'about.limitsHeading': 'Límites honestos',
  'about.limitRelays':
    'Los pares se presentan a través de relays públicos de Nostr de terceros: nunca llevan el contenido de los mensajes, pero quienes operan los relays ven tu dirección IP y cuándo te unes.',
  'about.limitMeshSize':
    'Una sala es cómoda hasta unos 15 pares: cada persona nueva multiplica la malla completa.',
  'about.limitNoOffline':
    'Sin entrega diferida: una pestaña cerrada es una conversación cerrada, y nada se guarda para más tarde.',
  'about.limitNotPostQuantum':
    'Los mensajes directos aún no son post-cuánticos: un futuro ordenador cuántico podría descifrar las sesiones grabadas hoy.',
  'about.limitLinkSecurity': 'Leer el modelo de seguridad',
  'about.limitLinkLimits': 'Leer las limitaciones conocidas',

  /** Libraries — two real tables over the catalogue scopes (shipped vs
   * build tooling): column headers, the not-shipped intro and the one-line
   * roles. The 27 `about.lib*Role` lines follow the catalogue's order. */
  'about.librariesHeading': 'Bibliotecas',
  'about.librariesRuntimeHeading': 'En la aplicación',
  'about.librariesBuildHeading': 'Compilación y desarrollo',
  'about.librariesBuildIntro':
    'Estas compilan y verifican el paquete: nunca se ejecutan en tu navegador.',
  'about.libColumnLibrary': 'Biblioteca',
  'about.libColumnVersion': 'Versión',
  'about.libColumnRole': 'Qué hace aquí',
  'about.libColumnCopyright': 'Licencia y copyright',
  'about.libColumnLicense': 'Licencia',

  /** The shipped libraries' roles (runtime scope, catalogue order). */
  'about.libReactRole': 'Dibuja la interfaz.',
  'about.libReactDomRole': 'Conecta React con el DOM del navegador.',
  'about.libSchedulerRole': 'Planifica el trabajo de renderizado de React.',
  'about.libZustandRole': 'Guarda el estado de la aplicación en stores separados.',
  'about.libTrysteroRole':
    'Presenta los pares a través de relays públicos de Nostr y sostiene las salas WebRTC.',
  'about.libTrysteroCoreRole': 'El motor par a par bajo la estrategia Nostr.',
  'about.libNobleSecp256k1Role': 'Firma los eventos de Nostr (firmas Schnorr sobre secp256k1).',
  'about.libQrcodeGeneratorRole': 'Genera las matrices QR de invitación.',
  'about.libJsqrRole': 'Decodifica el QR de verificación desde los fotogramas de la cámara.',

  /** The build and development tooling's roles (build scope, catalogue
   * order; the About tab does not render these — but every key still
   * resolves, so a catalogue rename cannot point at dead copy). */
  'about.libViteRole': 'Compila el paquete de producción.',
  'about.libVitePluginReactRole': 'Enseña al compilador el fast refresh de React.',
  'about.libTypescriptRole': 'Comprueba los tipos del código.',
  'about.libTailwindcssRole': 'Genera los estilos de utilidades.',
  'about.libTailwindcssViteRole': 'Integra Tailwind en la compilación.',
  'about.libEsbuildRole': 'Transpila y minifica el código durante la compilación.',
  'about.libVitestRole': 'Ejecuta la suite de pruebas.',
  'about.libTestingLibraryReactRole': 'Renderiza los componentes bajo prueba.',
  'about.libTestingLibraryJestDomRole': 'Aporta los matchers de DOM con los que se comprueba.',
  'about.libJsdomRole': 'Simula un navegador para las pruebas.',
  'about.libEslintRole': 'Analiza el código (lint).',
  'about.libTypescriptEslintRole': 'Aporta reglas de TypeScript al linter.',
  'about.libEslintPluginReactHooksRole': 'Exige las reglas de los hooks de React.',
  'about.libEslintPluginReactRefreshRole': 'Valida los límites del fast refresh.',
  'about.libGlobalsRole': 'Aporta las variables globales del entorno que comprueba el linter.',
  'about.libPrettierRole': 'Formatea el código.',
  'about.libTypesReactRole': 'Definiciones de tipos de React.',
  'about.libTypesReactDomRole': 'Definiciones de tipos de react-dom.',

  /** Identidad de la compilación (issue #384): los datos que vite.config.ts
   * hornea desde git (`__GRITOS_BUILD_INFO__`; la barra lateral los muestra
   * en el pie, en la esquina inferior izquierda). Solo las etiquetas se
   * traducen: los valores son hechos crudos, y un build sin datos de git
   * omite la sección entera — nunca muestra un sustituto. «commit» queda
   * como préstamo, el estándar del vocabulario de git (el patrón del
   * glosario de «relay»). */
  'about.buildHeading': 'Esta compilación',
  'about.buildVersionLabel': 'Versión desplegada',
  'about.buildCommitLabel': 'Commit',

  /** License notice — the shared permission text renders verbatim from the
   * catalogue (`MIT_PERMISSION_TEXT`); only the intro and gritos' own line
   * translate. Since issue #392 the intro states the one Apache-2.0
   * exception (jsqr) honestly instead of claiming an all-MIT bundle. */
  'about.licenseHeading': 'Licencia',
  'about.licenseIntro':
    'Todas las bibliotecas anteriores viajan en el paquete bajo la licencia MIT, con una excepción: el escáner de QR (jsqr) viaja bajo la licencia Apache-2.0. Ambas concesiones se imprimen abajo.',
  'about.licenseOwnLine':
    'El propio gritos se distribuye bajo la licencia MIT — Copyright (c) 2026 Julián Garcia Tuñón.',

  /** Project links — the three base URLs, each with a discernible name. */
  'about.linksHeading': 'Enlaces del proyecto',
  'about.linksRepository': 'Repositorio',
  'about.linksSecurity': 'Política de seguridad',
  'about.linksLicense': 'Licencia',

  // -------------------------------------------------------------------------
  // chat — the chat header/composer: the §10.3 connection-status templates,
  // the network banners (RNF-07, #43, #125) and the password-room not-found
  // status (§10.3/RF-05).
  // -------------------------------------------------------------------------

  // Auditoría H4 — la línea visible va primero en humano; el detalle
  // técnico («en los relays Nostr») vive en el tooltip del punto de estado
  // (`chat.statusSearchingDetail`), a un paso del ratón.
  'chat.searchingStatus': 'Buscando personas…',
  'chat.connectingStatusOne': 'Encontrada {count} persona — conectando…',
  'chat.connectingStatusOther': 'Encontradas {count} personas — conectando…',
  // El contador cuenta a las OTRAS personas de la sala: «contigo» lo mantiene
  // honesto («N personas aquí» se leería incluyendo al usuario local).
  'chat.connectedStatusOne': 'Conectado · {count} persona contigo',
  'chat.connectedStatusOther': 'Conectado · {count} personas contigo',

  // Auditoría I1 — «relays» es el ÚNICO término de descubrimiento visible:
  // coincide con la línea de estado («relays Nostr») y con las etiquetas de
  // la pestaña Red de Ajustes («Relays personalizados» / «Añadir relay»),
  // para que la instrucción siga siendo seguible.
  'chat.networkErrorBanner':
    'No se alcanza la red que ayuda a la gente a encontrar esta sala — revisa tu conexión o configura relays alternativos en Ajustes.',

  'chat.peerlessHint': 'Todavía no hay nadie — la sala puede estar vacía',

  // Auditoría H4 — tooltip del punto de estado en `searching` simple: el
  // detalle técnico que la línea visible dejó fuera sobrevive aquí, a
  // demanda. El estado sin pares lo sustituye por `chat.peerlessHint`.
  'chat.statusSearchingDetail': 'Buscando personas en los relays Nostr…',

  'chat.insecureContextBanner':
    'No se pudo conectar — WebRTC y el cifrado requieren HTTPS o localhost (contexto no seguro). Consulta el README para servir la aplicación por HTTPS.',

  // Issue #291 — los indicadores del modo directo (las tareas 4–5 los
  // renderizan): el chip de la cabecera mientras el modo aparca los relays
  // (`directChip` etiqueta visible, `directChipAria` su nombre accesible y
  // title) y el banner sereno y neutro de «par perdido» que sustituye al
  // banner rojo de red mientras el modo está activo y la sala activa se
  // queda sin pares (R5: una desconexión elegida por el usuario nunca es un
  // error de red), con su acción de reactivación.
  'chat.directChip': 'Directo',
  'chat.directChipAria': 'Modo directo: relays desconectados. Solo hablas con tus pares actuales.',
  'chat.directPeerLostBanner':
    'Modo directo: los relays están apagados y nadie está conectado. Reactiva los relays para encontrar gente.',
  'chat.directPeerLostReenable': 'Reactivar relays',

  // Issue #295 — la copia del diagnóstico de red (las tareas 4–5 la
  // renderizan): el dato de transporte por sala junto a la línea de estado
  // de la cabecera (`linkDirect`/`linkRelay`/`linkMixed`; también lo
  // reutilizan las filas de sala del estado en vivo de la pestaña Red), el
  // fragmento de bloqueo del punto (`statusIceBlocked`, con la forma de
  // spinner conservada) y su tooltip (`iceBlockedTooltip`), las dos
  // variantes serenas del banner discriminadas por la bandera
  // `turnConfigured` de la biblioteca (R8: traída, no inferida) y la acción
  // de añadir TURN del banner. La acción de conexión manual reutiliza el
  // atajo existente del banner: sin clave nueva aquí.
  'chat.linkDirect': 'P2P directo',
  'chat.linkRelay': 'vía TURN',
  'chat.linkMixed': 'directo + TURN',
  'chat.statusIceBlocked': 'los intentos de conexión fallan',
  'chat.iceBlockedTooltip':
    'Se encuentra gente pero las conexiones siguen fallando — tu red puede estar bloqueando el P2P directo (CGNAT o firewall).',
  'chat.iceBlockedBannerNoTurn':
    'Se encuentra gente, pero las conexiones siguen fallando — tu red puede estar bloqueando el P2P directo (CGNAT o un firewall corporativo). Añadir un servidor TURN suele arreglarlo.',
  'chat.iceBlockedBannerWithTurn':
    'Se encuentra gente, pero las conexiones siguen fallando — revisa las URLs y credenciales de tu servidor TURN en Ajustes → Red.',
  'chat.iceBlockedAddTurn': 'Añadir un servidor TURN',

  // Issue #301 — el fragmento de reconexión silenciosa (la tarea 2 lo
  // renderiza): mientras una sala `searching` mantiene la bandera de
  // recuperación de red (`netRecovering`, el navegador disparó `offline`),
  // el punto conserva su spinner — sigue intentándolo — y cambia su nombre
  // accesible por `statusNetRecovering` con la frase honesta del tooltip
  // (`netRecoveringTooltip`). El slot de banners no renderiza nada NUEVO
  // para una sala recuperándose (el banner rojo sigue significando «relays
  // inalcanzables»); la prioridad del slot es
  // error > iceBlocked > netRecovering > peerless.
  'chat.statusNetRecovering': 'Reconectando…',
  'chat.netRecoveringTooltip':
    'Tu conexión se cortó o cambió — gritos vuelve a comprobar esta sala automáticamente en cuanto regrese.',

  // Issue #386 (task 3) — the room-mode convergence hint: one calm sentence
  // naming the FACT only (someone joined this swarm from a different room
  // mode and was blocked locally), no protocol details — the iceBlocked
  // copy's register, tuteo. `modeMismatchDismiss` is the dismiss button's
  // accessible name (the `common.dismissNotice` mold, specialized).
  'chat.modeMismatchBanner':
    'Alguien entró desde un modo de sala incompatible. Fue bloqueado por tu seguridad.',
  'chat.modeMismatchDismiss': 'Descartar el aviso de modo de sala incompatible',

  // Issue #386 (task 6) — the persistent chat-header mode badge. The visible
  // word follows the join popover's segments verbatim (Pública/Privada reuse
  // onboarding.roomModePublic/roomModePrivate; Sellada is
  // sidebar.sealedRoomLabel), so no surface renames a mode. Each `*Title`
  // is the mode's honest one-line contract — the badge's title AND its
  // accessible name (role="img", the DirectModeChip/lock-marker pattern;
  // never aria-hidden: the mode is metadata the popover already announces).
  // Copy notes: no «enjambre» in visible strings (audit I4); the mode words
  // stay apart — privada = cifrada (the settings.encryptedRoomHint family),
  // sellada = sellada (the sidebar.sealedRoomHint family).
  'chat.modeBadgePublic': 'Pública',
  'chat.modeBadgePrivate': 'Privada',
  'chat.modeBadgeSealed': 'Sellada',
  'chat.modeBadgePublicTitle': 'Cualquier persona que conozca o adivine el nombre puede entrar en la sala.',
  'chat.modeBadgePrivateTitle':
    'Los mensajes viajan cifrados bajo una contraseña — solo las personas que la introdujeron pueden leerlos.',
  'chat.modeBadgeSealedTitle': 'La sala se encuentra por nombre; los mensajes quedan sellados bajo la contraseña.',

  // Issue #396 (task 3) — the persistent one-line mode legend under the
  // header (the #386 badge was reported as too small to be noticed): each
  // sentence names the mode AND states its honest meaning — the same
  // contracts the `chat.modeBadge*Title` tooltips carry, made a visible
  // line. A status line, not a banner: always visible while a room is
  // active, no dismissal, calm register. The es voice keeps «sala»
  // everywhere and «contraseña» for BOTH secret kinds (the sealed
  // passphrase row's reuse rule: one concept, one word), matching the
  // titles above; estar for the sealed state (the sealedDeepLinkPrompt
  // voice: «están sellados»).
  'chat.modeLegendPublic': 'Esta sala es pública: cualquier persona que conozca o adivine su nombre puede entrar.',
  'chat.modeLegendPrivate':
    'Esta sala es privada: los mensajes viajan cifrados bajo la contraseña — solo las personas que la introdujeron pueden leerlos.',
  'chat.modeLegendSealed':
    'Esta sala está sellada: se encuentra por nombre; los mensajes quedan sellados bajo la contraseña.',

  // Número 389 (tarea 2) — prefijo marcador de la línea de tema de sesión en
  // la cabecera de sala (línea de estado como la leyenda de modo de arriba,
  // mismo registro tranquilo). El TEXTO del tema es contenido de pares: se
  // muestra verbatim, sin localizar, y viaja íntegro en el title y el nombre
  // accesible para que el recorte no pierda nada. Solo salas (los temas son
  // un concepto de sala; DmHeader no lo pinta).
  'chat.topicLabel': 'Tema:',

  // Phase 3 — the header/composer inline chrome.

  'chat.toggleSidebarAria': 'Mostrar u ocultar la barra lateral',
  'chat.toggleSidebarTitle': 'Mostrar u ocultar la barra lateral (Ctrl/Cmd+B)',

  // Número 425 (tarea 5) — panel/cajón contextual de participantes.
  'chat.participantsToggleAria': 'Participantes ({count})',
  'chat.participantsPanelLabel': 'Participantes',
  'chat.participantsCloseAria': 'Cerrar participantes',

  // Auditoría E2 — el cambiador compacto de salas de la cabecera, visible
  // solo con la barra lateral colapsada en escritorio: el nombre accesible
  // y el tooltip del disparador (el total sin leer se añade al renderizar
  // mediante el par de plural compartido `common.unreadCount`), la etiqueta
  // accesible del menú y su estado vacío.
  'chat.switcherTriggerAria': 'Cambiar de sala o de mensaje directo',
  'chat.switcherMenuLabel': 'Salas y mensajes directos',
  'chat.switcherEmpty':
    'Todavía no hay salas ni mensajes directos abiertos: únete a uno desde la barra lateral (Ctrl/Cmd+B).',

  /**
   * Auditoría E3 — el cambiador rápido de Ctrl/Cmd+K: el nombre accesible
   * del diálogo, el nombre accesible y el placeholder del campo de filtro y
   * el estado vacío sin coincidencias ({query} lleva el texto recortado).
   * Sin nada abierto, el estado vacío reutiliza `chat.switcherEmpty`.
   */
  'chat.quickSwitcherLabel': 'Cambiador rápido',
  'chat.quickSwitcherInputAria': 'Filtrar salas y mensajes directos',
  'chat.quickSwitcherPlaceholder': 'Filtrar salas y mensajes…',
  'chat.quickSwitcherNoMatch': 'Ninguna sala o mensaje coincide con "{query}"',

  'chat.shareRoomAria': 'Compartir la sala',
  'chat.shareTitle': 'Sala #{name} en gritos',
  'chat.linkCopied': 'Enlace copiado',

  'chat.statusSearching': 'buscando personas',
  // Audit H1 — StatusDot accessible name while a peerless room stays
  // `searching` (the issue #125 hint latched): the "may be empty" nuance
  // rides the dot's title/accessible name instead of stacking a second
  // alarm line under the status text. (Audit H4 humanized the pinned
  // wordings; the composition stays intact.)
  'chat.statusSearchingPeerless': 'buscando personas — la sala puede estar vacía',
  'chat.statusConnected': 'conectado',
  // Audit H4 — generic dot label; the header's error dot carries the full
  // §10.3 sentence through `errorDetail` instead.
  'chat.statusError': 'problema de conexión',
  // Audit E1 — the visible header status line while a public room sits in
  // the `error` state: a SHORT label, because the §10.3 sentence
  // (`chat.networkErrorBanner`) would repeat the NetworkErrorBanner below
  // verbatim. The banner keeps owning the detail; the header dot's
  // tooltip/accessible name carries the full sentence instead.
  'chat.statusErrorShort': 'Problema de conexión',

  // Audit D12 — `chat.queuedHint` ('En cola hasta conectarse…') removed with
  // its render (see the en dictionary for the full rationale): the room's
  // connection state lives in the header status line, the feed's empty state
  // and the per-row queued markers; the DM hints stay untouched.
  // Issue #346 — `chat.markdownHint` and the «(Markdown)» placeholder
  // advertising (`chat.messagePlaceholderPlain`) were removed with their
  // render: the placeholder is the plain copy everywhere.
  'chat.composerLabel': 'Mensaje',
  'chat.messageAria': 'Escribe un mensaje',
  'chat.messagePlaceholder': 'Mensaje…',
  // Audit D15 — the composer's helper line in the 'newline' Enter mode:
  // names the send paths (Ctrl/Cmd+Intro, plus the always-visible Send
  // button) that replace plain Enter. Issue #346 — it is the only helper
  // text the bar renders: in 'send' mode the slot stays empty (the
  // always-on Markdown hint was removed).
  'chat.enterNewlineHint': 'Ctrl/Cmd+Intro envía · Mayús+Intro añade un salto de línea',

  // Issue #346 (tarea 2) — la ayuda flotante de Markdown del compositor: el
  // botón de la barra auxiliar (nombre accesible y tooltip con la misma
  // frase) y la etiqueta accesible del panel (no modal). Las ocho claves de
  // fila traducen SOLO la descripción del efecto: la columna de sintaxis se
  // queda como texto markdown literal (es justamente lo que se enseña) y la
  // pinta ChatInput desde su tabla de filas. Registro tranquilo; el panel
  // lista exactamente el subconjunto del parser (src/lib/markdown/parse.ts),
  // nada más.
  'chat.markdownHelpToggle': 'Ayuda de Markdown',
  'chat.markdownHelpPanelLabel': 'Formato Markdown',
  'chat.markdownHelpBold': 'Texto en negrita',
  'chat.markdownHelpItalic': 'Texto en cursiva',
  'chat.markdownHelpCode': 'Código en línea',
  'chat.markdownHelpFence': 'Bloque de código, literal',
  'chat.markdownHelpLink': 'Enlace (solo http/https)',
  'chat.markdownHelpAutolink': 'Una URL suelta se vuelve enlace',
  'chat.markdownHelpMention': 'Resalta a esa persona',
  'chat.markdownHelpBreak': 'Empieza una línea nueva',

  // Issue #349 (task 2) — the composer's collapsible TTL picker: the timer
  // icon button that reveals the native expiry select (accessible name and
  // tooltip are the same phrase). The wording reuses the revealed select's
  // own `common.ttlSelectLabel` vocabulary, so the trigger and the control
  // it opens can never disagree.
  'chat.ttlToggle': 'Caducidad del mensaje',

  // Auditoría D13 — nombre accesible del popup de menciones del compositor
  // (el segundo listbox en línea: el patrón del popup de comandos sobre el
  // roster de la conversación — los pares de la sala o el par del DM; nunca
  // el apodo propio).
  'chat.mentionPopupLabel': 'Sugerencias de menciones',

  // Audit D14 — accessible name and tooltip of a code block's copy button:
  // the clipboard receives the block's raw source (what the wire carried),
  // and the shared H2 toast confirms (`common.copied`) or honestly reports
  // a denied clipboard (`common.copyFailed`) — the copy-message pattern.
  'chat.copyCode': 'Copiar código',

  'chat.joinWithPasswordLabel': 'Unirse con contraseña',
  'chat.passwordJoinPrompt': 'Si la sala tiene contraseña, únete con ella:',

  // Issue #294 — the sealed-room deep-link copy (Task 5 renders these): the
  // prompt shown BEFORE any connection when a flagged (&s=1) share link
  // opens, and the dismissible inline hint for a wrong-password join (the
  // join succeeds — the swarm is public by design — so the hint stays calm
  // and never reads as a blocking error). The passphrase row reuses the
  // password-room keys verbatim (sidebar.roomPassword*,
  // sidebar.show/hidePasswordAria, settings.emptyRoomPassword) — one
  // concept, one word («contraseña»), no re-wording of load-bearing
  // strings.
  'chat.sealedDeepLinkPrompt':
    'Los mensajes de esta sala están sellados: escribe la contraseña de la sala para entrar y poder leerlos.',
  'chat.sealedWrongPassphraseHint':
    'Tu contraseña no está abriendo los mensajes sellados: revísala y escríbela de nuevo.',

  // Issue #386 (task 4, GAP B) — el aviso de rama pública para un enlace
  // '#room' solo con nombre: el enlace nunca lleva la contraseña (RF-05),
  // así que la entrada cae en la rama pública aunque el emisor pensara en
  // una sala privada — y una sala pública poblada del mismo nombre se ve
  // exactamente igual que la privada esperada. Una frase serena que enuncia
  // el hecho y la salida ({name} lleva el nombre vinculado normalizado por
  // RF-02, la interpolación de `chat.roomFeedLabel`):
  // `linkedPublicJoinOpenForm` monta la sección de recuperación de
  // contraseña de arriba sin importar el estado de la sala;
  // `linkedPublicJoinDismiss` es el nombre accesible del botón de descarte
  // (el molde de `common.dismissNotice`, especializado, como
  // `chat.modeMismatchDismiss`). Tuteo.
  'chat.linkedPublicJoinBanner':
    'Entraste en #{name} como sala pública. Si esperabas una sala privada (con contraseña), abre el formulario con contraseña de abajo.',
  'chat.linkedPublicJoinOpenForm': 'Formulario con contraseña',
  'chat.linkedPublicJoinDismiss': 'Descartar el aviso de sala pública',

  // Issue #396 (task 2) — el aviso de coexistencia del mismo nombre: una
  // entrada CON clave (contraseña o sellada) se resolvió mientras seguía
  // activa una sala pública del mismo nombre, así que la sesión tiene dos
  // salas cuyas filas de la barra lateral se leen igual. Una frase serena
  // que enuncia el hecho y la salida ({name} lleva el nombre compartido,
  // la interpolación de `chat.roomFeedLabel`; {mode} reutiliza la palabra
  // del distintivo de cabecera `chat.modeBadge*` para la sala con clave
  // activa): `sameNameTwinLeave` es la etiqueta visible del botón de
  // abandono (verbo primero; el clic es la acción explícita — la salida
  // nunca es automática), `sameNameTwinLeaveAria` su nombre accesible y
  // `sameNameTwinDismiss` el del botón de descarte (el molde de
  // `common.dismissNotice`, especializado, como
  // `chat.linkedPublicJoinDismiss`). «Abandonar» como
  // `sidebar.leaveRoom`. Tuteo.
  'chat.sameNameTwinBanner':
    'Estás en dos salas llamadas #{name}: esta es {mode}; la otra es la pública en la que entraste antes.',
  'chat.sameNameTwinLeave': 'Abandonar la sala pública #{name}',
  'chat.sameNameTwinLeaveAria': 'Abandonar la sala pública #{name}',
  'chat.sameNameTwinDismiss': 'Descartar el aviso de salas del mismo nombre',

  'chat.roomFeedLabel': 'Mensajes en #{name}',

  // Audit E9 — the empty-layout state is actionable: this muted hint sits
  // above a «Unirse a una sala» primary CTA (opening the inline join form)
  // and the suggested rooms as direct-join buttons. Touch-appropriate on
  // purpose: no keyboard-shortcut references — the old hint sent touch
  // users to Ctrl/Cmd+B, a combo a phone will never press.
  'chat.noActiveRoomHint':
    'Aún no hay ninguna sala activa. Elige una sala sugerida o únete a una por su nombre.',
  'chat.noActiveRoomJoinCta': 'Unirse a una sala',
  'chat.sidebarDrawerLabel': 'Barra lateral',

  'chat.sidebarDrawerClose': 'Cerrar la barra lateral',

  'chat.networkStatusAria': 'Estado de la red',
  'chat.openSettings': 'Abrir los ajustes',

  'chat.receiptDelivered': 'entregado',
  'chat.receiptPending': 'enviado, pendiente de acuse',

  // Issue #298 (RF-04) — el marcador apagado de un DM propio cuya ventana de
  // acuse venció sin recibirlo: el ✓ sigue (el mensaje SÍ salió) y
  // `receiptUnconfirmed` es el fragmento en minúsculas junto a él;
  // `receiptUnconfirmedAria` es el aria-label y title del span: enviado pero
  // nunca confirmado, ni error ni pérdida. Sin cerrojo: un acuse tardío
  // sigue cambiando la fila a ✓✓ (el acuse gana a la marca, como «En cola»).
  'chat.receiptUnconfirmed': 'sin confirmar',
  'chat.receiptUnconfirmedAria': 'Enviado — aún sin confirmar',

  // Issue #388 (tarea 4) — la línea de cita de una respuesta (MessageItem,
  // sobre el cuerpo): `quoteGoTo` es el nombre accesible y el tooltip del
  // botón que salta al mensaje original (solo mientras siga en la ventana
  // del feed), y `quoteUnavailable` es la línea honesta para una respuesta
  // que perdió el original Y su extracto — en minúsculas, como la familia
  // de los acuses.
  'chat.quoteGoTo': 'Ir al mensaje respondido',
  'chat.quoteUnavailable': 'el mensaje original ya no está disponible',

  // -------------------------------------------------------------------------
  // feed — system lines, separators and empty states (RF-03/RF-06, §10.4).
  // Local-only lines (mute, separators) never travel over the wire. System
  // lines keep the perfect aspect («se ha unido») across the surface.
  // -------------------------------------------------------------------------

  'feed.fifoSeparator': '— mensajes anteriores descartados —',
  'feed.expiredSeparatorOne': '— {count} mensaje caducado —',
  'feed.expiredSeparatorOther': '— {count} mensajes caducados —',
  'feed.recoveredSeparator': '— mensajes recuperados de los pares —',
  // Issue #153 — etiqueta visible de procedencia en cada fila recuperada
  // (bajo el separador Y con esta marca): el `from`/`nick` de una fila
  // reproducida lo declara el par que la comparte, así que la marca evita
  // que una atribución falsificada pase por fila ordinaria del par nombrado.
  'feed.recoveredRowBadge': 'recuperado',
  'feed.recoveredRowNote':
    'Repetido desde el historial compartido por un par: la atribución de autor no está verificada',

  // Audit D7 (P1) — pista del temporizador en las filas con `expiresAt`:
  // aria-label y title (tooltip) de la marca, con la hora local absoluta de
  // la caducidad (mismo formato HH:MM que la hora de la fila; sin cuenta
  // atrás). El icono es el TimerIcon aria-hidden.
  'feed.ttlRowHint': 'Desaparece a las {time}',

  // Audit D9 (P2) — pending marker of an own queued message (appended while
  // the room was still searching, envelope parked in the pendingChats
  // queue): `queuedLabel` is the muted visible text next to the hollow clock
  // glyph; `queuedAria` is the aria-label and title of the marker span,
  // distinct from the labels of the ✓ receipt. The manager's flush clears
  // it (markQueuedSent) and the ordinary receipt renders again.
  'feed.queuedLabel': 'En cola',
  'feed.queuedAria': 'En cola — aún no enviado',

  // Issue #405 (task 4) — the DM variant of the per-row sealed badge
  // (MessageItem): aria-label and title over the aria-hidden lock glyph.
  // DM rows speak the E2EE fact; the room variants reuse the room-header
  // mode badge tooltips verbatim (chat.modeBadgePrivateTitle / SealedTitle),
  // no wording fork; public-room rows carry no badge. Wording aligned with
  // the files.encStateSealed family, minus the trailing period (a badge
  // label, not a sentence).
  'feed.sealedRowDm': 'Cifrado de extremo a extremo',

  // Audit H1 — the empty room reads as a calm narrative, not a problem:
  // being first is normal, the share-the-name ask stays folded into the
  // one line.
  'feed.emptyRoom':
    'Eres la primera persona aquí — comparte el nombre de la sala para que más gente se una.',
  // Audit D11 — the room empty-state block's discovery sentence (ONE
  // factual line: serverless P2P, the link IS the room) and its two CTAs
  // (the header's share/QR seam).
  'feed.emptyRoomDiscovery':
    'Gritos no tiene servidor — cualquiera que abra el enlace de esta sala se une directamente.',
  'feed.emptyRoomShareCta': 'Compartir enlace',
  'feed.emptyRoomQrCta': 'Ver código QR',
  'feed.emptyDm': 'Aún no hay mensajes. Escribe el primero.',
  'feed.emptyDmList': 'Aún no hay mensajes directos. Abre el menú de un par para iniciar una.',
  'feed.emptyRecents': 'Aún no hay salas recientes.',

  'feed.joinLine': '— {nickname} se ha unido —',
  'feed.leaveLine': '— {nickname} ha salido —',

  'feed.muteLine': '@{nickname} ha sido silenciado',
  'feed.unmuteLine': '@{nickname} ya no está silenciado',

  'feed.typingOne': '{nickname} está escribiendo…',
  'feed.typingOther': '{count} personas están escribiendo…',

  'feed.newMessagesOne': '↓ {count} mensaje nuevo',
  'feed.newMessagesOther': '↓ {count} mensajes nuevos',

  /**
   * Audit D6 (P2) — day-separator labels between rows of different local
   * calendar days. Older days use the short date builder (lib/feed's
   * `daySeparatorLabel`), which — like the whole i18n runtime — avoids
   * `Intl` by design: a day-first 'day month' shape ('5 dic') with the year
   * appended only when it differs from the current one. The short month
   * names get their own keys, so en/es parity stays compile-enforced.
   * The September abbreviation follows the CLDR Spanish set («sept»).
   */
  'feed.dayToday': 'Hoy',
  'feed.dayYesterday': 'Ayer',
  /** Audit D6 — short month names for day-separator dates ('5 dic'). */
  'feed.monthJan': 'ene',
  'feed.monthFeb': 'feb',
  'feed.monthMar': 'mar',
  'feed.monthApr': 'abr',
  'feed.monthMay': 'may',
  'feed.monthJun': 'jun',
  'feed.monthJul': 'jul',
  'feed.monthAug': 'ago',
  'feed.monthSep': 'sept',
  'feed.monthOct': 'oct',
  'feed.monthNov': 'nov',
  'feed.monthDec': 'dic',

  /**
   * Audit D6 (P2) — the unread divider rendered before the first unread row
   * of a feed opened with unread > 0 (the position is captured in the store
   * BEFORE the badge clears — see `lastReadCount`). Accent variant of the
   * day separators; `role="separator"` plus this text keep it sensible to
   * assistive tech.
   */
  'feed.unreadDivider': 'Mensajes nuevos',

  'feed.encryptedPlaceholder': '🔒 mensaje cifrado',

  // -------------------------------------------------------------------------
  // dm — direct-message surfaces (RF-04, TOFU/#22, bloqueos de compat #93/#298).
  // -------------------------------------------------------------------------

  'dm.peerDisconnected': 'El par se ha desconectado',
  // Issue #93 (§12.1) — frozen wording, quoted verbatim in docs/spec.md.
  'dm.legacyPeer': 'Este par usa una versión anterior sin DMs cifrados por sesión',
  // Issue #298 task 4 (§12.1) — the OTHER blocked compat state: the peer's
  // app announces a DM format foreign to ours; the way out is theirs
  // (reload or update). Tuteo, per docs/copy-style.md rule 8.
  'dm.incompatiblePeer':
    'Este par usa una app desactualizada que no puede abrir nuestros DMs: pídele que recargue o actualice.',
  // Issue #405 (tarea 3) — el objetivo frío que anuncia la compuerta de
  // contactos: el mensaje se descartaría en silencio, así que el compositor
  // lo bloquea y nombra las entradas REALES (su aceptación de tu solicitud
  // de contacto, una verificación, o una conversación de sala en la que
  // responda). Tuteo, per docs/copy-style.md rule 8.
  'dm.gatedPeer':
    'Este par solo acepta mensajes directos de sus contactos aceptados: abre un canal antes (su aceptación de tu solicitud de contacto, una verificación o una conversación de sala en la que responda).',
  // Auditoría G2 (#267) — la huella verificada; desde #348 es el TOOLTIP
  // de la marca ✓ en la fila de la huella, no una línea renderizada (la
  // cadena no cambia). El aviso de clave cambiada siempre gana.
  'dm.verifiedNotice': 'Marcaste esta huella como verificada',
  // Auditoría G2 (#267) — el control «Marcar como verificada» (cabecera DM).
  // Desde #348 es la ✓ de icono en la fila de la huella: esta clave sigue
  // siendo el nombre accesible del control (la acción), mientras que la
  // guía de comparación vive en `dm.markVerifiedHint`, su tooltip.
  'dm.markVerified': 'Marcar como verificada',
  // Issue #348 (tarea 1, RF-04) — el tooltip del control de verificación:
  // la guía de comparación que era una línea de aviso siempre visible,
  // renderizada desde la tarea 2 en la ✓ de icono de la fila de la huella.
  // Tuteo, per docs/copy-style.md rule 8.
  'dm.markVerifiedHint': 'Marca esta huella como verificada tras compararla con la de tu contacto.',
  'dm.verifiedAria': 'Huella verificada',
  'dm.disconnectedHint':
    'Ahora mismo no compartes ninguna sala con este par. Reabre esta conversación cuando los dos estéis otra vez en una sala compartida, o inicia un DM manual.',
  'dm.manualDmAction': 'Iniciar un DM manual',
  'dm.keyChangedWarning': '⚠ La huella cambió desde tu última verificación',
  'dm.keyChangedHint':
    'El par puede haber reinstalado la aplicación o podría tratarse de una suplantación: verifica su identidad por otro canal antes de volver a confiar en él.',
  'dm.feedLabel': 'Mensajes directos con {peerNick}',

  // Phase 3 — the peer menu (PeerList) and the DmList disconnected chrome.
  // The ⚠ rotation line reuses `dm.keyChangedWarning`.

  'dm.directMessageAction': 'Mensaje directo',
  'dm.copyFingerprint': 'Copiar la huella',
  'dm.fingerprintCopied': 'Huella copiada.',
  'dm.peerDisconnectedHistory': 'El par se ha desconectado — el historial permanece',

  // Auditoría I3 (§10.10) — los marcadores de DmList: los literales fijados
  // '(no room)' (manual, §12.2) y '(global)' (global, §12.5) pasan a ser
  // los glifos compartidos de DmChannelMark (eslabón / globo) con estas
  // cadenas traducidas. La clave Aria nombra la marca para lectores de
  // pantalla; la clave Title es el tooltip con la frase completa. Se
  // muestran igual en DmList y en el menú del RoomSwitcher.
  'dm.manualMarkAria': 'DM manual — sin sala compartida',
  'dm.manualMarkTitle':
    'Sin sala compartida — conversación directa creada manualmente mediante invitación',
  'dm.globalMarkAria': 'Canal DM global — sin sala compartida',
  'dm.globalMarkTitle':
    'Sin sala compartida — conversación directa abierta por huella a través del canal global (activación voluntaria)',

  // -------------------------------------------------------------------------
  // dm.qrVerify — el modal de verificación por QR en dos paneles (issue
  // #392, tarea 2): la comprobación fuera de banda donde ambos lados muestran
  // y escanean el código de contacto del otro. La confianza se redacta al
  // nivel de las revelaciones de privacidad — la línea de proceso local se
  // fija verbatim en tests/qrVerifyModal.
  // -------------------------------------------------------------------------

  /** Nombre accesible del diálogo Y título visible — ambos nombran al par. */
  'dm.qrVerify.dialogLabel': 'Verificar a {nick} con un código QR',
  /** Nombre accesible de la ✕ (Esc y el fondo son los otros cierres). */
  'dm.qrVerify.closeAria': 'Cerrar el diálogo de verificación',

  // La entrada en la cabecera del DM (issue #392, tarea 3): el nombre
  // accesible enuncia la ACCIÓN (el molde de dm.markVerified); el tooltip
  // lleva la guía del ritual — mostrar y escanear ambos códigos en persona;
  // la coincidencia marca la huella (la misma promesa de la guía de
  // comparación, ahora con la cámara).
  /** Nombre accesible de la entrada de la fila de huella (la acción). */
  'dm.qrVerify.entryAria': 'Verificar con un código QR',
  /** Tooltip de la entrada — la guía del ritual. */
  'dm.qrVerify.entryHint':
    'Muestra tu código QR y escanea el de tu contacto en persona — cuando las huellas coinciden, el escaneo las marca como verificadas.',

  // Panel «este eres tú»: mi QR de contacto + la huella espaciada como
  // alternativa a la vista.
  'dm.qrVerify.showHeading': 'Este eres tú',
  /** La nota del QR: cualquier app de cámara sirve — no hace falta gritos. */
  'dm.qrVerify.showNote':
    'Cualquier app de cámara puede leer este código — la huella de abajo es la misma identidad, escrita para compararla a la vista.',

  // Panel «escanea el suyo»: cámara tras gesto explícito y estados honestos.
  'dm.qrVerify.scanHeading': 'Escanea a tu contacto',
  'dm.qrVerify.scanHint': 'Pide a tu contacto que abra este mismo diálogo y te muestre su código.',
  /** El botón de gesto explícito — la cámara nunca arranca al abrir. */
  'dm.qrVerify.startButton': 'Iniciar cámara',
  /** Estados en curso del escaneo (puntos suspensivos, regla 6). */
  'dm.qrVerify.startingNote': 'Iniciando la cámara…',
  'dm.qrVerify.scanningNow': 'Buscando un código de contacto de gritos…',
  /** Nombre accesible de la vista previa en vivo. */
  'dm.qrVerify.videoLabel': 'Vista previa de la cámara — apúntala al código QR de tu contacto',
  /** Un QR ajeno (no gritos): tranquila, no terminal — la cámara sigue. */
  'dm.qrVerify.foreignNotice': 'Este QR no es un código de contacto de gritos — apunta la cámara al código de tu contacto.',
  /** Confianza (fijada verbatim en las tres lenguas): proceso solo local. */
  'dm.qrVerify.localProcessingNote':
    'La cámara funciona en local — los fotogramas se decodifican en este dispositivo y nunca se envían.',

  // La coincidencia: el éxito sigue visible hasta cerrar (el cierre
  // automático es asunto del padre — el modal informa, el padre enciende ✓).
  'dm.qrVerify.matchTitle': 'Verificada — la huella coincide',
  'dm.qrVerify.matchNote':
    'La huella que escaneaste coincide con la fijada para esta conversación.',

  // La discrepancia: tono de guía del cambio de clave. Ambas huellas se
  // muestran en la forma espaciada; la promesa es que NADA se cambió.
  'dm.qrVerify.mismatchTitle': 'La huella escaneada no coincide',
  'dm.qrVerify.mismatchExplain':
    'Puede ser otra identidad o un intento de interceptación. No se cambió nada: la huella fijada para esta conversación sigue como estaba.',
  'dm.qrVerify.scannedLabel': 'Escaneada',
  'dm.qrVerify.pinnedLabel': 'Fijada',

  // Estados de error honestos — cada uno una línea visible en el panel, jamás
  // una alerta del navegador.
  'dm.qrVerify.errorDenied':
    'Se denegó el acceso a la cámara. Puedes permitirlo en la configuración del sitio de tu navegador y volver a intentarlo.',
  'dm.qrVerify.errorNoCamera':
    'No se encontró ninguna cámara en este dispositivo. Aun así puedes verificar comparando las huellas a la vista.',
  'dm.qrVerify.errorUnavailable':
    'El escaneo no está disponible en este dispositivo: el decodificador QR no funciona. Aun así puedes verificar comparando las huellas a la vista.',
  'dm.qrVerify.errorCameraFailed':
    'No se pudo iniciar la cámara. Cierra otras apps que puedan estar usándola y vuelve a intentarlo.',

  // -------------------------------------------------------------------------
  // sidebar — the sidebar sections (RF-02/RF-06, §10.1): room lists, the
  // peers section, the DM list and the join-by-name form. Phase 3 namespace.
  // -------------------------------------------------------------------------

  // Botón de acceso al cambiador rápido en la parte superior de la barra lateral.
  'sidebar.quickSearch': 'Búsqueda rápida…',

  // Auditoría I2 — sin corchetes; prefijo «+ » y mayúscula inicial, como los
  // hermanos «+ Invitación» / «+ Contacto» (docs/copy-style.md, regla 3).
  'sidebar.joinEntry': '+ Unirse',

  'sidebar.activeRoomsLabel': 'Salas activas',
  'sidebar.activeHeading': 'Activas',
  'sidebar.emptyActive': 'Aún no hay salas activas.',
  'sidebar.suggestedRoomsLabel': 'Salas sugeridas',
  'sidebar.suggestedHeading': 'Sugeridas',
  // Audit E10 — the Suggested section's disclosure (the heading button's
  // accessible name; the state rides `aria-expanded` and the choice
  // persists as `showSuggestedRooms`) and the growing-list filter (label +
  // placeholder; the ellipsis follows copy-style rule 6). `{query}` in the
  // empty line is the user's raw text.
  'sidebar.suggestedToggleAria': 'Mostrar u ocultar las salas sugeridas',
  'sidebar.roomSearchAria': 'Filtrar salas',
  'sidebar.roomSearchPlaceholder': 'Filtrar salas…',
  'sidebar.roomSearchEmpty': 'Ninguna sala coincide con "{query}"',
  'sidebar.recentRoomsLabel': 'Salas recientes',
  'sidebar.recentHeading': 'Recientes',
  'sidebar.leaveRoom': 'Abandonar {name}',
  'sidebar.leaveConfirmTitle': '¿Abandonar {name}?',
  'sidebar.leaveConfirmBody':
    'Esta sala tiene mensajes: al abandonarla se borra su historial de este dispositivo. Podrás volver a unirte más tarde, pero los mensajes se habrán perdido.',

  'sidebar.peersSectionLabel': 'Pares',
  'sidebar.peerCountOne': 'Par ({count})',
  'sidebar.peerCountOther': 'Pares ({count})',
  'sidebar.emptyPeers': 'Aún no hay pares. Comparte el nombre de la sala para que otros se unan.',
  // Audit A8 — per-peer latency band names (LatencyMark): the textual state
  // paired with the shape/color mark in the accessible name.
  'sidebar.latencyGood': 'buena latencia',
  'sidebar.latencyMid': 'latencia regular',
  'sidebar.latencyPoor': 'latencia mala',
  'sidebar.latencyNone': 'sin datos de latencia',
  'sidebar.fingerprintChangedAria': 'huella cambiada',
  'sidebar.peerActionsLabel': 'Acciones para {nickname}',
  'sidebar.peerDisconnectedAria': 'par desconectado',

  'sidebar.dmSectionLabel': 'Mensajes directos',

  // Auditoría E4 — el pie de identidad: nombre aria/título del disparador ⋯
  // y nombre accesible del menú de cuenta (una sola redacción). Las entradas
  // reutilizan `common.settings` y `dm.copyFingerprint`.
  'sidebar.accountActionsLabel': 'Cuenta y ajustes',

  'sidebar.joinByNameLabel': 'Unirse por nombre',
  'sidebar.roomNameAria': 'Nombre de la sala',
  'sidebar.roomNamePlaceholder': 'nombre-sala',
  'sidebar.joinPreview': 'Te unirás a',
  // Issue #294 (task 5) — the old checkbox label `sidebar.encryptedRoomText`
  // is gone: the checkbox became the SegmentedControl's Private segment
  // (labels reuse onboarding.roomModePublic/roomModePrivate; the Sealed
  // segment is sidebar.sealedRoomLabel below).
  'sidebar.roomPasswordAria': 'Contraseña de la sala',
  'sidebar.roomPasswordPlaceholder': 'Contraseña de la sala',
  // Auditoría G8 — el botón ojo de mostrar/ocultar la contraseña: el nombre
  // accesible (y el tooltip) enuncia la ACCIÓN del toque y cambia con la
  // visibilidad del campo.
  'sidebar.showPasswordAria': 'Mostrar contraseña',
  'sidebar.hidePasswordAria': 'Ocultar contraseña',

  // Issue #294 — the sealed room (the third join kind: the link finds the
  // room, the messages travel sealed under a password that never travels):
  // the mode label (open decision 3: «Sellada»), the honest picker
  // hint (the link or the name finds the sala; the content is sealed; the
  // metadata trade-off echoed) and THE load-bearing disclosure — sealed ≠
  // hidden: presence, nickname, join/leave, typing and IP stay visible to
  // anyone in the swarm, only message content, files and recovered history
  // are sealed (pinned verbatim in tests/i18nSpanish.test.ts, like the #292
  // room hints). The share/QR caveat nuance (Task 6): the link carries no
  // password, whoever opens it is asked for the room password to read. The
  // passphrase row reuses the password-room keys above without re-wording
  // (settings.encryptedRoomHint does NOT carry over: its first clause is
  // the password room's promise and is false in this mode).
  'sidebar.sealedRoomLabel': 'Sellada',
  'sidebar.sealedRoomHint':
    'El enlace o el nombre encuentra la sala; los mensajes quedan sellados bajo una contraseña que nunca viaja.',
  'sidebar.sealedMetadataNote':
    'Una sala sellada no es oculta: quien tenga el enlace (o adivine el nombre) ve tu apodo, cuándo entras o sales, cuándo escribes y tu dirección IP — solo los mensajes, los archivos y el historial recuperado quedan sellados.',
  'sidebar.sealedShareCaveat':
    'El enlace no contiene ninguna contraseña: quien lo abra tendrá que escribir la contraseña de la sala para leer los mensajes.',

  // Auditoría E7 (RF-02) — al alcanzar el límite de salas activas, el
  // popover ofrece el intercambio en un solo paso debajo del aviso: la
  // línea de ayuda nombra la sala pendiente ({name} es un token de
  // protocolo ya normalizado, de ahí la '#' pegada al placeholder), cada
  // fila de sala activa lleva el botón «Dejar y entrar» (verbo primero,
  // docs/copy-style.md, regla 2) y su nombre accesible nombra AMBAS salas.
  // Tuteo («Abandona», «Dejando y entrando…»).
  'sidebar.leaveJoinHint': 'Abandona una de tus salas activas para entrar en #{name}:',
  'sidebar.leaveJoin': 'Dejar y entrar',
  'sidebar.leaveJoinAria': 'Dejar la sala {room} y entrar en {name}',
  'sidebar.leaveJoinBusy': 'Dejando y entrando…',

  // -------------------------------------------------------------------------
  // slash — slash-command docs and local feedback/error lines (issue #99).
  // Feedback lines are local-only (never sent over the wire). The help lines
  // address the user in tú; the `{usage}` strings («/nick <name>») stay
  // English grammar in both locales: they are the parser's protocol-shaped
  // grammar tokens, not prose.
  // -------------------------------------------------------------------------

  'slash.helpLabel': 'Comandos de barra',
  'slash.helpTitle': 'Comandos',
  'slash.helpEscapeHint':
    'Para enviar un texto que empiece por "/", antepón una barra invertida: \\/hola envía "/hola".',

  /**
   * Auditoría E3 — el bloque de atajos de teclado del overlay de /help, que
   * documenta la capa de navegación (barra lateral, cambiador rápido,
   * circular salas). Las combinaciones de teclas son texto literal en ambas
   * locales (el precedente de `chat.toggleSidebarTitle`: el nombre de una
   * tecla no es prosa); solo las descripciones se traducen. El issue #394
   * añade la combinación de pánico como cuarta fila: su descripción lleva
   * la propiedad de seguridad — el atajo solo ABRE la cadena de doble
   * confirmación; el borrado en sí sigue requiriendo ambas confirmaciones.
   */
  'slash.helpShortcutsTitle': 'Atajos de teclado',
  'slash.shortcutSidebarKey': 'Ctrl/Cmd+B',
  'slash.shortcutSidebarDesc': 'Mostrar u ocultar la barra lateral',
  'slash.shortcutSwitcherKey': 'Ctrl/Cmd+K',
  'slash.shortcutSwitcherDesc':
    'Abrir el cambiador rápido y saltar a cualquier sala o mensaje directo abierto',
  'slash.shortcutCycleKey': 'Alt+↑/↓',
  'slash.shortcutCycleDesc': 'Circular entre tus salas abiertas',
  'slash.shortcutPanicKey': 'Ctrl/Cmd+Shift+P',
  'slash.shortcutPanicDesc':
    'Abrir la doble confirmación de «Borrarlo todo y salir» — el borrado en sí sigue requiriendo ambas confirmaciones',

  'slash.clearDialogTitle': 'Borrar el historial local',
  'slash.clearDialogBody':
    'Los mensajes de esta sala se borrarán solo de tu navegador. La conexión no se cierra y tus pares conservan su historial. ¿Continuar?',
  'slash.clearDialogConfirm': 'Borrar',

  'slash.popupLabel': 'Sugerencias de comandos',

  'slash.unknownCommand': 'Comando desconocido — /help',
  'slash.noActiveRoom': 'No hay ninguna sala activa.',

  'slash.nicknameChanged': 'Apodo cambiado a "{nickname}"',

  'slash.activeRooms': 'Salas activas: {rooms}',
  'slash.roomUnreadOne': '#{name} ({count} sin leer)',
  'slash.roomUnreadOther': '#{name} ({count} sin leer)',
  'slash.noActiveRooms': 'No hay salas activas.',

  'slash.dmPeerNotFound': 'Nadie entre tus pares se llama "{nickname}".',
  'slash.dmAmbiguous':
    'Varios pares se llaman "{nickname}": abre la conversación desde la lista de pares.',
  // Número 389 — error de /topic: el tema supera el tope del cable
  // (TOPIC_MAX_LENGTH) tras recortar espacios.
  'slash.topicTooLong': 'El tema es demasiado largo (200 caracteres como máximo).',

  'slash.usageLine': 'Uso: {usage}',
  'slash.errorWithUsage': '{error} {usage}',

  'slash.nickHelp':
    'Cambia tu apodo (2–24 caracteres: letras, números, espacios, guiones y guiones bajos).',
  'slash.roomHelp': 'Únete a una sala por su nombre (se normaliza a minúsculas con guiones).',
  'slash.dmHelp': 'Abre una conversación directa cifrada con un par.',
  'slash.meHelp': 'Envía una acción: se muestra en cursiva como "* apodo acción".',
  'slash.topicHelp':
    'Fija la línea de tema que muestra la cabecera de la sala (200 caracteres como máximo); ejecútalo sin texto para borrarla.',
  'slash.roomsHelp': 'Lista las salas activas y el número de mensajes sin leer de cada una.',
  'slash.clearHelp': 'Borra el historial local de esta sala (solo tu navegador).',
  'slash.leaveHelp': 'Abandona la sala activa.',
  'slash.helpHelp': 'Muestra esta lista de comandos.',

  // -------------------------------------------------------------------------
  // files — P2P file transfer UI (issue #103, §12.4).
  // -------------------------------------------------------------------------

  'files.attachLabel': 'Adjuntar un archivo',
  'files.attachButton': 'Adjuntar',
  'files.dialogLabel': 'Enviar un archivo',
  'files.pickLabel': 'Elige un archivo…',
  'files.recipientLabel': 'Destinatario',
  'files.recipientDm': 'Destinatario: {peerNick}',

  // Auditoría I4 — el aviso honesto va primero en llano («no viajará
  // protegido de extremo a extremo»); DTLS queda como paréntesis técnico.
  'files.encNoticeRoom':
    'Se cifrará con la clave de la sala: solo alguien con la contraseña podrá leerlo.',
  'files.encNoticeDm': 'Se cifrará de extremo a extremo con la clave DM de esta conversación.',
  'files.encWarningPublic':
    'Sala pública: este archivo no viajará protegido de extremo a extremo. Solo viaja con el cifrado estándar de la conexión (DTLS).',

  'files.encStateSealed': 'Cifrado de extremo a extremo.',
  'files.encStateClear':
    'Sin cifrado de extremo a extremo: solo el cifrado estándar de la conexión (DTLS).',

  'files.sendButton': 'Enviar archivo',

  'files.noPeers': 'Sin pares conectados: no hay destinatario para la oferta.',
  'files.unknownMime': 'tipo desconocido',

  'files.refusalUnknownRoom': 'La sala ya no está conectada: no se puede enviar el archivo.',
  'files.refusalNotConnected': 'Sin conexión: no se pudo enviar la oferta.',
  'files.refusalPeerNotInRoom': 'El destinatario no está conectado a la sala.',
  'files.refusalInvalidFile': 'El archivo no es válido.',
  'files.refusalFileTooBig': 'El archivo supera el límite de 20 MB.',
  'files.refusalNameRequired': 'El nombre del archivo no es válido.',
  'files.refusalConcurrencyCap':
    'El destinatario ya tiene 3 transferencias en curso: espera a que termine una.',
  'files.refusalDmKeyUnavailable': 'Sin clave DM disponible: el archivo nunca viaja sin cifrar.',
  'files.refusalKeyResolutionFailed': 'No se pudo resolver la clave de cifrado: no se envió nada.',

  'files.cardsRegionLabel': 'Transferencias de archivos',
  'files.cardLabel': 'Transferencia de {fileName}',
  'files.cardLabelWithPeer': 'Transferencia de {fileName} con {peerNick}',

  'files.offerText': '{peerNick} quiere enviarte un archivo:',
  'files.offerPending': 'Oferta enviada: esperando a que el par la acepte.',

  // Issue #299 (task 3) — la línea del hash del contenido: etiqueta de la
  // tarjeta de consentimiento y del diálogo previo al envío (el valor se
  // muestra truncado, `a1b2c3d4…fedcba98`, en monoespaciada junto a un
  // botón Copiar cuyo portapapeles y tooltip llevan los 64 caracteres
  // completos) y el aviso de verificación de la tarjeta completada (forma
  // ✓ + texto, con la línea accesible que dice exactamente qué coincidió).
  // Honestidad R4: el hash prueba integridad y permite comparar fuera de
  // banda; nunca afirma seguridad ni autenticidad.
  'files.hashLabel': 'Hash del contenido (SHA-256)',
  'files.copyHash': 'Copiar el hash',
  'files.hashVerified': 'Hash verificado',
  'files.hashVerifiedAria':
    'Hash verificado: el contenido recibido coincide con el hash anunciado en la oferta.',

  'files.progressSending': 'Enviando…',
  'files.progressReceiving': 'Recibiendo…',
  'files.progressLabel': 'Progreso de la transferencia',
  // Auditoría G6 — unidades legibles en la línea de progreso: porcentaje y
  // bytes transferidos/total (el recuento de chunks queda en los valores
  // aria de la barra, donde pertenece la unidad honesta de la §12.4).
  'files.progressDetail': '{percent} % · {transferred} de {total}',

  // The terminal states agree with «transferencia» (the card's subject).
  'files.done': 'Completada',
  'files.rejected': 'Rechazada',
  'files.aborted': 'Cancelada',

  'files.failureStall': 'Falló: la transferencia se estancó.',
  'files.failurePeerDrop': 'Falló: el par se ha desconectado.',
  'files.failureRoomGone': 'Falló: la sala se ha cerrado.',
  'files.failureSizeLimit': 'Falló: el archivo supera el tamaño permitido.',
  'files.failureBadFrame': 'Falló: se recibieron datos corruptos.',
  'files.failureCrypto': 'Falló: el contenido no se pudo descifrar.',
  'files.failureCompleteness': 'Falló: el archivo llegó incompleto.',
  'files.failureIdentityRegenerated': 'Falló: la identidad de la sesión se ha regenerado.',

  // Issue #299 — el contenido recibido no coincide con el hash anunciado en
  // la oferta (una transferencia corrupta o metadatos erróneos): el archivo
  // se rechaza entero y la salida honesta es que lo reenvíen.
  'files.failureChecksumMismatch':
    'Falló: el contenido recibido no coincide con el hash anunciado para el archivo — la transferencia puede haber llegado corrupta o los metadatos eran erróneos. Pide al remitente que lo reenvíe.',

  'files.downloadButton': 'Descargar',
  'files.dismissButton': 'Descartar',

  // Auditoría G6 — control de ampliación de la imagen completada y cierre ✕
  // del visor (el visor es el Modal base con el nombre del archivo de título).
  'files.enlargeImage': 'Ampliar imagen',
  'files.viewerCloseAria': 'Cerrar el visor de imagen',

  // -------------------------------------------------------------------------
  // qr — the QR invite (issue #100). The QR encodes exactly buildRoomLink's
  // output (the room name only, never the password — RF-05).
  // -------------------------------------------------------------------------

  'qr.buttonLabel': 'Código QR de la sala',
  'qr.dialogLabel': 'Código QR de la sala',
  'qr.canvasLabel': 'Código QR con el enlace de la sala {roomName}',
  'qr.downloadButton': 'Descargar PNG',
  // Auditoría I4 — lenguaje llano en las dos notas QR: el alcance honesto
  // («esta misma app») sustituye a «instalación», en paralelo con en.
  'qr.sameInstallNote':
    'Este código lleva tu enlace de contacto: solo funciona dentro de esta misma app.',
  'qr.title': 'Escanea para entrar en #{roomName}',
  'qr.closeAria': 'Cerrar el código QR',
  'qr.scanNote':
    'Apunta la cámara de otro móvil a este código para entrar en la sala. Solo funciona dentro de esta misma app.',
  // Issue #341 (task 1) — the configure-QR step of the room QR dialog: the
  // entry to the setup form and its way back, inside the same dialog.
  'qr.configureButton': 'Configurar QR',
  'qr.backToQr': 'Volver al QR',

  // -------------------------------------------------------------------------
  // setupQr — setup-link & QR generator, mounted as the room QR dialog's
  // «Configure QR» step (issue #279; moved out of Settings in issue #341).
  // Tuteo throughout; relay stays the loanword; room is always «sala».
  // -------------------------------------------------------------------------

  'setupQr.heading': 'QR de configuración',
  'setupQr.description':
    'Genera un enlace o código QR estático para precargar estos ajustes en otro dispositivo. Los ajustes solo se aplican tras confirmarlos.',
  'setupQr.includeRelays': 'Incluir los relays actuales ({count})',
  'setupQr.noCustomRelaysHint':
    'Se usan los relays predeterminados de la app — añade relays personalizados arriba para incluirlos.',
  'setupQr.includeIce': 'Incluir servidores ICE ({count})',
  'setupQr.noIceHint': 'No hay servidores ICE configurados arriba.',
  // Load-bearing privacy disclosure (issue #279) — pinned verbatim in
  // tests/i18nSpanish.test.ts.
  'setupQr.credentialsExcludedNote':
    'Las credenciales TURN nunca se incluyen en enlaces ni códigos QR de configuración.',
  'setupQr.includeAutoJoin': 'Incluir unirse automáticamente a #lobby ({state})',
  'setupQr.stateOn': 'activado',
  'setupQr.stateOff': 'desactivado',
  'setupQr.roomLabel': 'Nombre de sala opcional',
  'setupQr.roomPlaceholder': 'p. ej. lobby',
  'setupQr.roomPreview': 'Abrirá #{name}',
  // Load-bearing privacy disclosure (RF-05, issue #279) — pinned verbatim in
  // tests/i18nSpanish.test.ts.
  'setupQr.noPasswordNote': 'Las contraseñas nunca se incluyen en enlaces ni códigos QR.',
  'setupQr.emptyHint':
    'Selecciona al menos un ajuste o escribe un nombre de sala para generar un QR de configuración.',
  'setupQr.canvasAria': 'Código QR de configuración',
  'setupQr.sizeInfo': '{chars} caracteres · versión QR {version}',
  'setupQr.denseWarning':
    'Este código se está volviendo denso y puede costar más escanearlo impreso — prueba a incluir menos servidores.',
  'setupQr.tooLargeError':
    'Esta configuración es demasiado grande para un enlace de configuración (máximo {max} caracteres codificados). Desmarca algunos servidores para que quepa.',
  // Load-bearing scope disclosure (issue #279) — pinned verbatim in
  // tests/i18nSpanish.test.ts.
  'setupQr.sameInstallNote':
    'Apunta la cámara de otro dispositivo a este código para abrir este enlace de configuración. Solo funciona en esta misma aplicación.',
  'setupQr.downloadButton': 'Descargar PNG',
  'setupQr.shareButton': 'Compartir enlace',
  'setupQr.shareTitle': 'gritos — enlace de configuración',
  'setupQr.copied': 'Enlace copiado',
  'setupQr.copyFailed': 'No se pudo copiar el enlace',
  // Load-bearing consumer disclosures (issue #279, task 3) — pinned verbatim
  // in tests/i18nSpanish.test.ts.
  'setupQr.disclosureTitle': '¿Aplicar la configuración de este enlace?',
  'setupQr.disclosureHint':
    'Revisa qué quiere configurar este enlace. Nada cambia si no lo confirmas.',
  'setupQr.disclosureRelaysOne': '{count} relay (reemplaza tu lista actual)',
  'setupQr.disclosureRelaysOther': '{count} relays (reemplaza tu lista actual)',
  'setupQr.disclosureIceOne': '{count} servidor ICE (reemplaza tu lista actual)',
  'setupQr.disclosureIceOther': '{count} servidores ICE (reemplaza tu lista actual)',
  'setupQr.disclosureAutoJoin': 'Unirse automáticamente a #lobby: {state}',
  'setupQr.applyButton': 'Aplicar',
  'setupQr.dismissButton': 'Ahora no',
  'setupQr.appliedNotice': 'Configuración aplicada.',

  // -------------------------------------------------------------------------
  // wizard — the trackerless manual-DM wizard (issue #97, §12.2). (The
  // DmList marker lived here as the spec-frozen '(no room)' literal until
  // audit I3 moved it to the translated `dm.*Mark*` keys — §10.10.)
  // -------------------------------------------------------------------------

  // Auditoría I2 — mayúscula inicial, el patrón del hermano «+ Unirse».
  'wizard.inviteEntry': '+ Invitación',
  'wizard.inviteEntryTitle':
    'Inicia una conversación directa sin relays intercambiando invitaciones',
  // Auditoría I2 — es un botón propio, no fragmento de frase: mayúscula
  // inicial (docs/copy-style.md, regla 4).
  'wizard.bannerShortcut': 'O conéctate sin relays',

  'wizard.label': 'Conexión manual sin relays',
  'wizard.intro':
    'Crea una conversación directa sin relays: intercambias dos invitaciones por cualquier canal (correo, otra mensajería) y la conexión es directa entre los dos.',
  'wizard.roleInviteButton': 'Crear invitación',
  'wizard.roleAnswerButton': 'Responder invitación',

  'wizard.networkWarning': 'La invitación puede contener información sobre tu red',

  'wizard.inviteBlobLabel': 'Tu invitación: cópiala y envíala a tu contacto',
  'wizard.pasteInviteLabel': 'Pega aquí la invitación que te enviaron',
  'wizard.generateAnswerButton': 'Generar respuesta',
  'wizard.pasteAnswerLabel': 'Pega aquí la respuesta de tu contacto',
  'wizard.connectButton': 'Conectar',

  'wizard.progressGenerating': 'Generando invitación…',
  'wizard.progressEstablishing': 'Estableciendo canal P2P…',
  'wizard.progressConnected': 'Canal P2P establecido',
  'wizard.retryButton': 'Empezar de nuevo',

  // Audit G3 (issue #268) — wizard usability: visible title, step indicator,
  // numbered instructions and field hints. The pinned strings above stay
  // untouched; this block only ADDS keys.

  'wizard.stepOf': 'Paso {step} de {total}',

  'wizard.stepInviteTitle': 'Tu invitación',
  'wizard.stepPasteAnswerTitle': 'La respuesta de tu contacto',
  'wizard.stepPasteInviteTitle': 'La invitación que recibiste',
  'wizard.stepAnswerTitle': 'Tu respuesta',

  'wizard.createStep1':
    'Copia esta invitación y envíala a tu contacto por cualquier canal (correo, otra mensajería…).',
  'wizard.createStep2': 'Tu contacto genera su respuesta y te la envía.',
  'wizard.createStep3': 'Pega abajo la respuesta que hayas recibido.',
  'wizard.createStep4': 'Pulsa «Conectar»: cuando el canal esté listo, la conversación se abre.',

  'wizard.answerPasteStep1': 'Pega abajo la invitación que hayas recibido.',
  'wizard.answerPasteStep2': 'Pulsa «Generar respuesta»: obtendrás una respuesta que enviar.',
  'wizard.answerReadyStep1': 'Copia esta respuesta y envíala de vuelta a tu contacto.',
  'wizard.answerReadyStep2':
    'Deja esta ventana abierta: el canal se establece cuando tu contacto se conecta.',

  'wizard.pasteInvitePlaceholder': 'Pega aquí la invitación…',
  'wizard.pasteAnswerPlaceholder': 'Pega aquí la respuesta…',
  'wizard.expectedFingerprintPlaceholder': 'p. ej. 1A2B 3C4D 5E6F 7890 12AB 34CD 56EF 7890',

  'wizard.blobErrorEncoding': 'El texto pegado no es una invitación válida.',
  'wizard.blobErrorVersion': 'La invitación usa una versión de formato desconocida.',
  'wizard.blobErrorRole': 'El texto pegado no es del tipo esperado (invitación o respuesta).',
  'wizard.blobErrorKeys': 'La invitación contiene claves no válidas.',
  'wizard.blobErrorFingerprint':
    'La huella no coincide con la clave: la invitación está corrupta o ha sido manipulada.',
  'wizard.blobErrorSdp': 'La invitación contiene una descripción de conexión no válida.',
  // Issue #152 — la firma del blob (SDP ligado a la clave de identidad).
  'wizard.blobErrorSignature':
    'La firma de la invitación no coincide con su contenido: ha sido manipulada.',

  // Issue #152 — campo opcional de huella esperada en las pantallas de pegado.
  'wizard.expectedFingerprintLabel': 'Huella esperada de tu contacto (opcional)',

  'wizard.peerErrorBadBlob': 'El texto pegado no es una respuesta válida para esta invitación.',
  'wizard.peerErrorFingerprintMismatch': 'La huella de la respuesta no coincide con la esperada.',
  'wizard.peerErrorConnectTimeout': 'La conexión no se estableció a tiempo. Inténtalo de nuevo.',
  'wizard.peerErrorIllegalTransition':
    'El asistente ya no está en el estado esperado. Empieza de nuevo.',
  'wizard.peerErrorNotConnected': 'El canal no está conectado.',
  'wizard.peerErrorTooLong': 'El mensaje supera el límite de 4000 caracteres.',

  // -------------------------------------------------------------------------
  // contact — the global-DM contact flow (issue #105, §12.5). (The DmList
  // marker lived here as the spec-frozen '(global)' literal until audit I3
  // moved it to the translated `dm.*Mark*` keys — §10.10.) «knock» renders
  // as «solicitud de contacto» and «opt-in» as «activación voluntaria»
  // (see the glossary above).
  // -------------------------------------------------------------------------

  'contact.toggleLabel': 'Canal DM global',
  // Auditoría I4 — lenguaje llano: abre el estado por defecto («desactivado
  // por defecto») en lugar de la etiqueta «Activación voluntaria», y el
  // «enjambre bien conocido» pasa a «canal público compartido». Toda la
  // exposición honesta del §9.5 sigue ahí (IP, huella, apodo, solicitudes,
  // salida instantánea, compuerta de «+ Contacto»).
  'contact.toggleHint':
    'Este canal está desactivado por defecto. Al activarlo entras en un canal público compartido con todas las personas que tienen esta opción activada: podrán ver tu dirección IP, tu huella y tu apodo, y solicitarte contacto por huella para abrir un DM contigo. Al desactivarlo sales del canal al instante y se cierran las conversaciones directas que transporta. Las entradas «+ Contacto» de la barra lateral solo aparecen mientras el canal está activo.',

  'contact.entry': '+ Contacto',
  'contact.entryTitle':
    'Comparte tu huella («Mi contacto») o solicita el contacto de otro par mediante su huella («Contacto por huella»)',

  'contact.dialogLabel': 'Contacto por huella',
  'contact.intro':
    'El canal global conecta dos huellas sin sala compartida: ambas partes deben tenerlo activado en Ajustes → Privacidad. No transporta mensajes: solo solicitudes de contacto, y la conversación empieza cuando la otra parte acepta.',

  'contact.shareButton': 'Mi contacto',
  'contact.knockEntryButton': 'Contacto por huella',

  'contact.fpLabel': 'Tu huella de identidad: cópiala y envíala a tu contacto',
  'contact.qrCanvasLabel': 'Código QR con tu enlace de contacto',

  'contact.knockIntro':
    'Pega la huella de tu contacto: si está presente en el canal global, recibirá tu solicitud y decidirá si la acepta. Mientras esperas, puedes añadir una nota opcional.',
  'contact.knockPasteLabel': 'Pega aquí la huella de tu contacto',
  'contact.knockNoteLabel': 'Nota opcional para tu solicitud',
  'contact.noteCounter': '{length}/140',
  'contact.knockSendButton': 'Enviar solicitud',
  'contact.knockWaiting': 'Solicitud enviada: esperando una respuesta…',
  // Auditoría G4 — línea de espera con el apodo anunciado por el par; el
  // contador de segundos se añade a la línea solo visualmente.
  'contact.knockWaitingFor': 'Esperando a @{nick}…',
  // Auditoría G4 — contador de segundos (solo visual, aria-hidden).
  'contact.knockWaitingElapsed': '({seconds}s)',
  // Auditoría G4 — tras 60 s sin respuesta: nota suave que sugiere cancelar
  // (el botón Cancelar del diálogo sigue visible; sin timeout en el canal).
  'contact.knockWaitingLong':
    'Sin respuesta todavía: puede que el par se haya ido. Puedes cancelar e intentarlo más tarde.',
  'contact.knockRejected': 'Rechazada: el par no ha aceptado tu solicitud de contacto.',
  'contact.fpInvalid':
    'Eso no es una huella válida: debe constar de 8 grupos de 4 caracteres hexadecimales.',

  'contact.knockErrorSignalOff':
    'El canal global está desactivado: actívalo en Ajustes → Privacidad.',
  'contact.knockErrorPeerNotPresent': 'Esa huella no está presente en el canal global ahora mismo.',
  'contact.knockErrorInvalid': 'La solicitud no es válida: revisa la huella y la nota.',

  'contact.backButton': 'Atrás',

  'contact.knockConsent': '@{nick} quiere abrir un DM contigo',
  'contact.knockCardLabel': 'Solicitud de contacto de @{nick}',
  'contact.knockCardsRegionLabel': 'Solicitudes de contacto',
  'contact.knockNotePrefix': 'Nota: ',
  // Audit G7 (issue #272) — the collapsed strip's ONE pill: the pending
  // count as the …One/…Other plural pair; below, the line counting the
  // requests queued beyond the expanded list's cap of 5.
  'contact.knockPillCountOne': '{count} solicitud de contacto',
  'contact.knockPillCountOther': '{count} solicitudes de contacto',
  'contact.knockPillMore': '+{count} más',

  'contact.noIdentity': 'No hay identidad en esta sesión.',

  // -------------------------------------------------------------------------
  // panic — the panic-button flow (RF-08, Privacy tab). The double
  // confirmation order is the component's, not this dictionary's.
  // -------------------------------------------------------------------------

  'panic.buttonLabel': 'Borrarlo todo y salir',
  'panic.lastResortNote':
    'Último recurso: borra el apodo, las claves, los ajustes y cualquier rastro local en este navegador.',
  'panic.dialogBody':
    'Se borrarán el apodo, las claves, los ajustes y cualquier rastro local. ¿Continuar?',
  'panic.finalDialogBody':
    'Esta acción es definitiva: se cerrarán todas las conexiones y la aplicación se recargará para empezar de cero.',

  // -------------------------------------------------------------------------
  // onboarding — first-visit onboarding (RF-01, §10.2). The «zorro-bravo»
  // example in the placeholder is DATA (an English-wordlist pair, like
  // anything generateNickname may produce) — only the surrounding label
  // translates.
  // -------------------------------------------------------------------------

  // Auditoría I2 — nombre accesible real, no el antiguo «entrar» en
  // minúsculas (docs/copy-style.md, reglas 1–2).
  'onboarding.formAria': 'Entrar en la sala',
  'onboarding.nicknamePlaceholder': 'p. ej. zorro-bravo',
  // Auditoría G1 — el generador se lee como frase («Sorpréndeme»).
  'onboarding.surpriseButton': 'Sorpréndeme',
  'onboarding.enterButton': 'Entrar →',
  // Auditoría G1 — etiqueta de «ocupado» del envío mientras se genera la
  // identidad, deshabilitado hasta que la interfaz de chat toma el control.
  'onboarding.enteringButton': 'Entrando…',
  'onboarding.linkedRoomPrefix': 'Te unirás a la sala',
  'onboarding.linkedRoomSuffix': 'del enlace compartido.',
  'onboarding.insecureContextError': 'No se pudo crear la identidad local (contexto no seguro).',

  // Issue #425, task 7 — encabezado discreto sobre la sección secundaria de
  // personalización debajo del botón principal Entrar →.
  'onboarding.customizeHeading': 'Personalizar',

  // Issue #292 — the room section of the enter form (between the nickname
  // field and the action row): the destination room's name (arriving
  // written with the shared lobby default, redrawn as a four-word name by
  // the inline dice control) and its visibility — Pública (today's plain
  // named room) or Privada (the existing §9.3/§9.4 password room). The
  // Privada password row REUSES the join popover's keys
  // (sidebar.roomPassword*, sidebar.show/hidePasswordAria,
  // settings.emptyRoomPassword, settings.encryptedRoomHint) — no re-wording
  // of load-bearing privacy strings. The public hint is the honest-privacy
  // contract (R7): a public room's name IS its address — pinned verbatim in
  // tests/i18nSpanish.test.ts; issue #313, task 7 — the Private contract
  // rides the single-sourced `settings.encryptedRoomHint` instead. The example in
  // the placeholder is DATA (a real `fog`+`still`+`fox`+`bold` draw of
  // lib/nickname's wordlists), identical in both locales like 'zorro-bravo'.
  // Issue #313, task 6 — the collapsed disclosure's heading button: the
  // whole room configuration folds behind it by default (the relay
  // picker's APG pattern), so this toggle IS the section's visible title.
  // «Sala» per the es glossary.
  'onboarding.roomConfigToggle': 'Configuración de sala',
  'onboarding.roomLabel': 'Nombre de la sala',
  'onboarding.roomPlaceholder': 'p. ej. fog-still-fox-bold',
  'onboarding.roomNameAria': 'Sala en la que entrarás al iniciar',
  'onboarding.roomSurpriseAria': 'Generar otro nombre de sala',
  'onboarding.roomModePublic': 'Pública',
  'onboarding.roomModePrivate': 'Privada',
  // Issue #313, task 7 — the public hint is the minimal honest one-liner (the
  // name IS the address); the Private counterpart (`roomPrivateHint`) is
  // gone: the single-sourced `settings.encryptedRoomHint` under the password
  // row carries the whole Private contract now.
  'onboarding.roomPublicHint':
    'Cualquier persona que conozca o adivine este nombre puede entrar en la sala.',

  // Issue #288 — onboarding relay picker: the disclosure toggle (issue #313,
  // task 11 — renamed to "Configuración de relays" to match "Configuración de
  // sala"; the old relaysSummary* keys are removed), the group legend and
  // mode labels, the two honest hints, the privacy note, and the custom-list
  // chrome (both legends, the empty state, the add form, the per-row remove
  // control and the cap hint). `{max}` and `{url}` are params (`{max}` is
  // MAX_RELAYS from validateSettings) — never hard-coded text.
  'onboarding.relayConfigToggle': 'Configuración de relays',
  'onboarding.relaysLegend': 'Relays usados para buscar personas',
  'onboarding.relaysModeDefault': 'Predeterminados',
  'onboarding.relaysModeCustom': 'Personalizados',
  'onboarding.relaysDefaultHint':
    'Se usan los relays públicos incluidos en la app; solo sirven para que los pares se encuentren y nunca transportan tus mensajes.',
  'onboarding.relaysCustomHint':
    'Solo se contacta con los relays que elijas: queda con la gente que quieres encontrar en un relay común.',
  'onboarding.relaysPrivacyNote':
    'Quien opera un relay ve tu dirección IP y cuándo te conectas, nunca el contenido de tus mensajes.',
  'onboarding.relaysYoursLegend': 'Tus relays',
  'onboarding.relaysCatalogLegend': 'Relays públicos',
  'onboarding.relaysEmptyHint':
    'Todavía no hay ningún relay: se usan los predeterminados de la app.',
  'onboarding.relaysAddLabel': 'URL del relay',
  'onboarding.relaysAddPlaceholder': 'wss://relay.example',
  'onboarding.relaysAddButton': 'Añadir',
  'onboarding.relaysRemoveButton': 'Quitar {url}',
  'onboarding.relaysCapHint': 'Puedes elegir hasta {max} relays.',

  // Issue #313, task 14 — minimalist live configuration summary panel
  // (`OnboardingSummary`) positioned beside the onboarding form on desktop
  // (stacked below on narrow mobile viewports). Glossary: room → sala,
  // relay → relay(s), nickname → apodo, ICE stays all-caps.
  'onboarding.summaryHeading': 'Resumen',
  'onboarding.summaryNickname': 'Apodo',
  'onboarding.summaryRoom': 'Sala',
  'onboarding.summaryMode': 'Modo',
  'onboarding.summaryRelays': 'Relays',
  'onboarding.summaryIce': 'ICE',
  'onboarding.summaryRandom': 'Aleatorio',
  'onboarding.summaryNone': 'Ninguna',
  'onboarding.summaryCustomCountOne': '{count} personalizado',
  'onboarding.summaryCustomCountOther': '{count} personalizados',

  // -------------------------------------------------------------------------
  // notifications — desktop notifications (§10.5/RF-09). The 'gritos — '
  // title prefix stays literal in both locales (the app name is the brand).
  // -------------------------------------------------------------------------

  'notifications.dmTitle': 'gritos — DM de {nick}',
  'notifications.mentionTitle': 'gritos — mención en #{room}',
  'notifications.body': '{nick}: {text}',

  // -------------------------------------------------------------------------
  // errors — generic error lines, the engine-thrown UI rejections and the
  // top-level crash fallback (ErrorBoundary, issue #38). The boundary is a
  // class component, so it consumes these through plain `t` — no `useT`
  // subscription is possible there; the crash screen re-mounts on reload
  // anyway, picking up the current locale fresh.
  // -------------------------------------------------------------------------

  'errors.unknown': 'Error desconocido',

  /** RF-01 — inline validation message for an invalid nickname. */
  'errors.nicknameInvalid':
    'Usa de 2 a 24 caracteres: letras, números, espacios, guiones y guiones bajos.',

  'errors.crashTitle': 'Algo salió mal',
  'errors.crashBody': 'Se produjo un error inesperado. Recarga la página para empezar de cero.',
  'errors.crashReload': 'Recargar',

  'errors.roomLimitReached': 'Límite de salas activas alcanzado ({count})',
  'errors.roomNameInvalid': 'Nombre de sala no válido: "{name}"',
  'errors.invalidNickname': 'Apodo no válido: "{nickname}"',
  'errors.roomNotFound': 'No se encontró la sala #{name} con esa contraseña',

  /**
   * Issue #291 (R4) — the typed DirectModeError refusal of a join (or a
   * reconnect of every room) while direct mode keeps the relays parked;
   * thrown by roomManager before any state change.
   */
  'errors.directModeJoinBlocked':
    'El modo directo está activo: los relays están desconectados. Apágalo en Ajustes → Red para entrar en salas.',

  // Issue #300 (§12.7) — la pizarra compartida. Es tuteo; el hint habla de
  // la honestidad de memoria (la pizarra muere con la pestaña).
  // Issue #318 — las claves *Short son las etiquetas compactas visibles en
  // móvil; las frases completas quedan en aria-label/title.
  'board.toolLabel': 'Herramienta de dibujo',
  'board.tool.pen': 'Lápiz',
  'board.tool.eraser': 'Goma de borrar',
  'board.colorLabel': 'Color del trazo',
  'board.colorName': 'Color {n}',
  'board.sizeLabel': 'Tamaño del trazo',
  'board.undo': 'Deshacer mi último trazo',
  'board.clear': 'Borrar mis trazos',
  'board.undoShort': 'Deshacer',
  'board.clearShort': 'Borrar',
  /** Issue #345 (task 2) — el botón de descarga PNG de la fila de
   * herramientas: la etiqueta visible compacta («PNG» en ambas lenguas —
   * un nombre de formato de archivo, nunca se traduce) va junto al nombre
   * accesible descriptivo completo. */
  'board.download': 'Descargar la pizarra como imagen PNG',
  'board.downloadShort': 'PNG',
  'board.close': 'Cerrar la pizarra',
  'board.hint': '{n} trazos · solo en memoria — se pierde al cerrar la pestaña',
  'board.open': 'Pizarra de dibujo',
  'board.openAria': 'Abrir la pizarra de dibujo compartida',

  // -------------------------------------------------------------------------
  // stats — el panel flotante de estadísticas (issue #321, spec §12.9): el
  // remarcado del widget y las etiquetas de sus filas. Solo recuentos y
  // tamaños — este espacio nunca nombra un mensaje, un archivo o un par más
  // allá de las etiquetas que la app ya muestra (los apodos de los pares).
  // Vocabulario reutilizado, nunca duplicado: la ruta de transporte usa
  // `chat.linkDirect`/`chat.linkRelay` («unknown» no se muestra), los pares
  // usan el par `common.peerCount`, los fallos de handshake usan el par
  // `settings.handshakeFailuresCount` y las filas de relays reutilizan
  // `settings.relayRowOpen`/`relayRowClosed` + `settings.emptyTrackersHint`.
  // El tiempo de sesión se muestra con unidades literales `d/h/m/s` (el
  // precedente HH:MM del feed — formato numérico, no prosa). Issue #342
  // (tarea 4): contadores de llamada y sección de llamada en curso — los
  // VALORES de medio y calidad reutilizan el vocabulario `call.*` tal cual
  // (el nombre de CallBar, sin bifurcaciones); solo las etiquetas nuevas
  // viven aquí.
  // -------------------------------------------------------------------------

  /** La pastilla plegada: texto visible y base de su nombre accesible. */
  'stats.chipTitle': 'Estadísticas',
  /** Nombre accesible y tooltip del botón de la pastilla, plegado /
   * desplegado (aria-expanded lleva el estado; estas claves nombran la
   * ACCIÓN). Tuteo. */
  'stats.expandTitle': 'Mostrar las estadísticas de la sesión',
  'stats.collapseTitle': 'Ocultar las estadísticas de la sesión',
  /** Fragmento de latencia agregada de la pastilla (la media de los pares
   * con RTT medido; solo se muestra cuando se conoce alguno). */
  'stats.chipLatency': 'media {ms} ms',
  /** Nombre accesible del panel desplegado (etiqueta de la región). */
  'stats.panelLabel': 'Estadísticas de la sesión',
  /** El estado honesto de netWatch (snapshot.online === false): una nota
   * visible, en lugar de fingir que los números siguen en vivo. */
  'stats.offlineNote': 'Sin conexión — los recuentos se pausan hasta que vuelva la conexión.',
  /** Título de la sección de relays; las filas reutilizan el vocabulario
   * del estado en vivo. */
  'stats.relaysHeading': 'Relays',
  /** Filas del resumen de sesión ({count} es un parámetro vía tPlural). */
  'stats.roomsCountOne': '{count} sala unida',
  'stats.roomsCountOther': '{count} salas unidas',
  'stats.dmsCountOne': '{count} DM abierta',
  'stats.dmsCountOther': '{count} DMs abiertas',
  'stats.uptimeLabel': 'Tiempo de sesión',
  /** Contadores de mensajes (decisión abierta 2 — totales + división de
   * DMs; las filas de DM son un SUBCONJUNTO de los totales, el control es
   * su propio par). */
  'stats.messagesInLabel': 'Mensajes recibidos',
  'stats.messagesOutLabel': 'Mensajes enviados',
  'stats.dmInLabel': 'DMs recibidas',
  'stats.dmOutLabel': 'DMs enviadas',
  'stats.controlInLabel': 'Control recibido',
  'stats.controlOutLabel': 'Control enviado',
  /** Contadores de archivos: transferencias completadas con sus bytes de
   * APLICACIÓN (vía `formatByteCount`); abortadas/fallidas solo cuentan y
   * se muestran por encima de cero (diagnóstico, no alarma). */
  'stats.filesSentLabel': 'Archivos enviados',
  'stats.filesReceivedLabel': 'Archivos recibidos',
  'stats.filesAbortedLabel': 'Transferencias abortadas',
  'stats.filesFailedLabel': 'Transferencias fallidas',
  /** Contadores de llamadas (issue #342, tarea 4): las transiciones de
   * llamada de la sesión. A diferencia de los finales de archivo (solo
   * recuento por encima de cero), estos se muestran también en cero: los
   * ceros son hechos para contadores guiados por eventos. */
  'stats.callPlacedLabel': 'Llamadas realizadas',
  'stats.callAnsweredLabel': 'Llamadas contestadas',
  'stats.callDeclinedLabel': 'Llamadas rechazadas',
  'stats.callMissedLabel': 'Llamadas perdidas',
  'stats.callFailedLabel': 'Llamadas fallidas',
  /** La suma medida por el motor del tiempo en llamadas ACTIVAS, mostrada
   * en el formato del tiempo de sesión (unidades `d/h/m/s` — sin prosa). */
  'stats.callTalkLabel': 'Tiempo total en llamadas',
  /** La sección de llamada en curso (solo mientras hay una llamada activa).
   * El valor de medio reutiliza `call.action.voiceCall`/`call.action.videoCall`
   * tal cual (el nombre de CallBar — sin bifurcaciones) y el valor de
   * calidad reutiliza las etiquetas de nivel `call.quality.*`; las palabras
   * de dirección son propias de la sección. */
  'stats.callLiveHeading': 'Llamada en curso',
  'stats.callDirectionLabel': 'Dirección',
  'stats.callDirectionOut': 'Saliente',
  'stats.callDirectionIn': 'Entrante',
  'stats.callMediaLabel': 'Medio',
  'stats.callDurationLabel': 'Duración',
  'stats.callQualityLabel': 'Calidad',
  /** La sección de bytes de cable (totales a nivel ICE, con su sobrecoste
   * incluido a la honesta); la sección entera no se muestra cuando no hay
   * lectura determinable, y la nota de reinicio aparece cuando la última
   * lectura de cualquier par es post-reinicio — la reconexión se muestra,
   * nunca se disimula (R3). */
  'stats.wireInLabel': 'Bytes recibidos',
  'stats.wireOutLabel': 'Bytes enviados',
  'stats.wireResetNote': 'reiniciado al reconectar',
  /** Fragmentos del detalle por par: los totales de cable de un par
   * ({bytes} son valores de `formatByteCount`), dentro de su fila
   * desplegable. */
  'stats.wireInFragment': '{bytes} recibidos',
  'stats.wireOutFragment': '{bytes} enviados',
  /** Título de la sección por pares y tooltips del desplegable de cada par
   * (la etiqueta visible de la fila es el apodo; el detalle plegado es la
   * decisión abierta 5). */
  'stats.peersHeading': 'Pares',
  'stats.peerExpandTitle': 'Mostrar las estadísticas del par',
  'stats.peerCollapseTitle': 'Ocultar las estadísticas del par',

  // -------------------------------------------------------------------------
  // call — llamadas de voz y video entre pares (issue #320, spec §12.8): la
  // tarjeta de consentimiento entrante, la barra de llamada por
  // conversación, la vista ampliada y los puntos de entrada (botón de la
  // cabecera DM, menú del par). Copia de estados honesta: las líneas de
  // calidad se muestran solo con evidencia MEDIDA (el indicador aparcado de
  // la escalera y sus veredictos — un veredicto desconocido muestra solo el
  // nivel), la línea de timeout sale de la pista de timeout grabada por el
  // motor, y la línea de fin es solo de sesión (en memoria, muere con la
  // pestaña). Tuteo; glosario: par, llamada, videollamada, colgar.
  // -------------------------------------------------------------------------

  /** Acciones de los puntos de entrada (botón de la cabecera DM y menú del par). */
  'call.action.voiceCall': 'Llamada de voz',
  'call.action.videoCall': 'Videollamada',
  /** El par aceptar/rechazar de la tarjeta entrante. */
  'call.accept': 'Aceptar',
  'call.decline': 'Rechazar',
  /** Los controles de la llamada activa (texto visible Y nombres accesibles). */
  'call.hangup': 'Colgar',
  'call.muteMic': 'Silenciar el micrófono',
  'call.unmuteMic': 'Activar el micrófono',
  'call.cameraOn': 'Encender la cámara',
  'call.cameraOff': 'Apagar la cámara',
  'call.expand': 'Ampliar la llamada',
  'call.expandVideo': 'Ver video',
  'call.collapse': 'Reducir la llamada',
  /** El control de compartir pantalla (número 395): la etiqueta de inicio
   * se muestra mientras no hay nada compartido; en cuanto la compartición
   * está activa el control pasa a ser el Stop destacado y la línea honesta
   * se muestra a su lado — EN VIVO y saliente, nada se graba (el estado
   * siempre es visible, CA4). */
  'call.screenShare.start': 'Compartir pantalla',
  'call.screenShare.stop': 'Dejar de compartir',
  'call.screenShare.live': 'Estás compartiendo tu pantalla — tu par la ve en vivo; no se graba nada.',
  /** El marcador de la pantalla compartida por el par (una región activa
   * sr-only en la vista ampliada; {nick} es el nombre del par). */
  'call.screenShare.peerLive': '{nick} está compartiendo su pantalla',
  /** Líneas de estado de la barra de llamada ({nick} es el nombre del par). */
  'call.state.ringingOut': 'Llamando…',
  'call.state.connecting': 'Conectando…',
  /** El nombre accesible de la vista ampliada (la etiqueta del diálogo). */
  'call.state.active': 'Llamada con {nick}, activa',
  /** El texto de la tarjeta entrante ({nick} interpolado; icono y texto juntos). */
  'call.state.incomingVoice': '{nick} te está llamando — llamada de voz',
  'call.state.incomingVideo': '{nick} te está llamando — videollamada',
  /** La línea de fin, solo de sesión ({duration} es mm:ss; plana cuando la
   * llamada nunca conectó y no hay duración determinable). */
  'call.ended.duration': 'Llamada terminada · {duration}',
  'call.ended.plain': 'Llamada terminada',
  /** Motivos de fin de la línea de finalización (una línea honesta cada uno). */
  'call.reason.declined': 'Llamada rechazada',
  'call.reason.busy': 'Ocupado',
  'call.reason.unsupported': 'El dispositivo del par no pudo compartir audio ni video',
  'call.reason.failed': 'Llamada fallida',
  /** La línea de la pista de timeout de la invitación (grabada por el motor). */
  'call.reason.timeout': 'Sin respuesta — la llamada no fue aceptada',
  /** El indicador de calidad: la etiqueta del nivel y, solo con evidencia
   * medida, el motivo honesto. El glifo de 3 segmentos es la forma; este
   * texto es la etiqueta — nunca solo color. */
  'call.quality.high': 'Alta',
  'call.quality.medium': 'Media',
  'call.quality.low': 'Baja',
  'call.quality.audioOnly': 'Solo audio',
  /** El motivo honesto del suelo aparcado (ladder.parked). */
  'call.quality.weakConnection': 'La conexión del par es débil — se pasó a solo audio',
  /** El motivo de tensión sostenida (veredicto "bad"; redacción genérica —
   * el veredicto del motor es una sola señal, no se afirma nada más). */
  'call.quality.strain': 'Pérdida de paquetes o latencia altas',
  /** El aviso honesto de sin conexión (la pista «offline» del motor sobre
   * la llamada en vivo durante una caída de red): una advertencia visible,
   * nunca una cancelación automática — la llamada puede cortarse, y el fin
   * «failed» por salida del par es el terminador honesto si corta. */
  'call.quality.offline': 'Estás sin conexión — la llamada puede cortarse',
  /** La línea de ruta de medios por relay (solo DMs de sala, desde los
   * linkPaths medidos del store — en DMs de señal se omite, nunca se
   * adivina). */
  'call.onTurn': 'Estás pasando por TURN',
  /** La notificación de llamada entrante con la pestaña oculta (compuerta
   * RF-09; el idioma se resuelve al dispararla). */
  'call.notification.title': 'gritos — llamada entrante',
  'call.notification.bodyVoice': '{nick} te está llamando — llamada de voz',
  'call.notification.bodyVideo': '{nick} te está llamando — videollamada',
  /** Nombres accesibles: los controles de solo icono y la región activa de
   * la tarjeta. */
  'call.aria.incomingVoice': 'Llamada de voz entrante de {nick}',
  'call.aria.incomingVideo': 'Videollamada entrante de {nick}',
  'call.aria.voiceCall': 'Hacer una llamada de voz a {nick}',
  'call.aria.videoCall': 'Hacer una videollamada a {nick}',
  'call.aria.mic': 'Alternar el micrófono',
  'call.aria.camera': 'Alternar la cámara',
  /** Las pistas de acción del control de compartir pantalla (el patrón de
   * la fila: el title nombra la ACCIÓN — una por estado, iniciar y
   * detener). */
  'call.aria.screenShare': 'Compartir tu pantalla',
  'call.aria.screenShareStop': 'Dejar de compartir tu pantalla',
  /** El nombre accesible del chip de volver a la llamada (número 327;
   * {nick} es el nombre del par — el recurso «desconocido» se muestra
   * cuando ninguna vía resuelve uno, nunca un nombre inventado). */
  'call.aria.returnToCall': 'Volver a la llamada con {nick}',
  'call.aria.returnToCallUnknown': 'Volver a la llamada activa',
  /** Rechazos tipados que se muestran en los puntos de entrada (nunca en
   * silencio). */
  'call.error.peerUnavailable': 'El par no está disponible ahora mismo',
  'call.error.mediaUnavailable': 'Micrófono o cámara no disponibles — la llamada no se inició',
  'call.error.inCall': 'Ya estás en una llamada',
  'call.error.cooldown': 'El par rechazó una llamada reciente — espera un minuto',

  // -------------------------------------------------------------------------
  // device — el popover de dispositivos en llamada (número 400, tarea 3): el
  // affordance «Dispositivos» de la fila de controles y su superficie anclada
  // de dos selectores (Cámara / Micrófono, «Predeterminado» primero). El
  // cambio en vivo escribe la preferencia ANTES de llamar al cambio (el
  // motor lee la preferencia al cambiar) y revierte con honestidad si falla:
  // el toast de aviso declara el fallo y la llamada continúa en el
  // dispositivo anterior. Honestidad de la enumeración: un dispositivo aún
  // sin nombre del navegador se muestra numerado por su posición en la lista
  // («Cámara 2»); el dispositivo preferido que la enumeración ya no muestra
  // se renderiza con la marca «(no disponible)» en vez de desaparecer del
  // selector en silencio.
  // -------------------------------------------------------------------------

  /** La etiqueta visible del affordance de la fila — también su nombre
   * accesible (el patrón documentado de la fila: sin aria-label que lo
   * sobrescriba; el title lleva la pista de la ACCIÓN). */
  'call.device.button': 'Dispositivos',
  /** El title del affordance: nombra la ACCIÓN (el patrón de la fila). */
  'call.device.title': 'Elegir cámara y micrófono',
  /** El nombre accesible de la superficie del popover (role="dialog"). */
  'call.device.popoverAria': 'Dispositivos de la llamada',
  /** Las dos etiquetas de grupo: el <label> visible de cada selector y, por
   * asociación, su nombre accesible. */
  'call.device.camera': 'Cámara',
  'call.device.microphone': 'Micrófono',
  /** La primera opción de ambos selectores: borra la preferencia — la
   * siguiente captura no lleva deviceId y usa el predeterminado del
   * navegador. */
  'call.device.default': 'Predeterminado',
  /** Nombres honestos para un dispositivo que el navegador aún no ha
   * nombrado (las etiquetas pre-permiso pueden estar vacías): numerados por
   * su posición 1-based en la enumeración — el único dato disponible,
   * nunca un nombre inventado. */
  'call.device.cameraFallback': 'Cámara {position}',
  'call.device.micFallback': 'Micrófono {position}',
  /** La marca de preferencia obsoleta: el dispositivo preferido ya no está
   * en la enumeración (desconectado). La opción permanece en el selector —
   * renderizada como el sustantivo del tipo más esta marca — para que la
   * preferencia actual siga visible y revertible (obsolescencia honesta de
   * AC2). */
  'call.device.unavailable': '(no disponible)',
  /** El toast del cambio en vivo fallido (aviso): la preferencia revirtió,
   * la llamada continúa en el dispositivo anterior. */
  'call.device.switchFailed':
    'No se pudo cambiar el dispositivo — la llamada continúa en el anterior.',

  // -------------------------------------------------------------------------
  // voice — grabación de notas de voz en el compositor (número 391, tarea 2):
  // el nombre del botón del micrófono, la barra de grabación (cronómetro +
  // nota del límite + las dos salidas) y la vista previa del clip (reproducción,
  // las tres salidas, el aviso honesto del límite). Honestidad de solo memoria:
  // una toma descartada o regrabada se pierde; nada persiste hasta enviar.
  // -------------------------------------------------------------------------

  /** Nombre accesible Y tooltip del botón del micrófono (una sola redacción,
   * el patrón de solo icono). El verbo primero. */
  'voice.micAria': 'Grabar una nota de voz',
  /** Título visible de la barra de grabación y nombre accesible del grupo. */
  'voice.recordingTitle': 'Grabando nota de voz',
  /** Nota estática del límite: la grabación termina sola al alcanzarlo. */
  'voice.capNote': 'Se detiene automáticamente a los 5 minutos',
  /** Las dos salidas de la barra de grabación: descartar la toma o finalizarla. */
  'voice.cancel': 'Cancelar',
  'voice.stop': 'Detener',
  /** Plantilla del aviso sr-only educado: se repite cada ~15 s mientras se
   * graba ({duration} es mm:ss) — nunca por cada tic de 1 s (sin spam). */
  'voice.recordingAnnounce': 'Grabando, {duration}',
  /** Título visible de la vista previa y nombre accesible del grupo. */
  'voice.previewTitle': 'Nota de voz lista',
  /** El aviso honesto que sustituye al título cuando el límite detuvo la
   * grabación automáticamente. */
  'voice.autoStopped': 'Detenida — se alcanzó el límite de 5 minutos',
  /** La duración en la vista previa: el nombre accesible del elemento de
   * audio ({duration} es mm:ss; la misma cifra se muestra como texto visible). */
  'voice.durationAria': 'Nota de voz, {duration}',
  /** Las tres salidas de la vista previa: entregar el archivo al flujo de
   * envío, descartar para volver al reposo y volver a grabar, o descartar. */
  'voice.send': 'Enviar nota de voz',
  'voice.rerecord': 'Grabar de nuevo',
  'voice.discard': 'Descartar',
  /** Los avisos honestos de fallo: un inicio de micrófono rechazado (permiso
   * denegado o micrófono ausente — el rechazo crudo de getUserMedia nunca se
   * muestra) y un error del grabador a mitad de toma (no se guarda nada). */
  'voice.startFailed': 'No se pudo iniciar el micrófono — revisa el permiso e inténtalo de nuevo.',
  'voice.recordFailed': 'La grabación falló — no se guardó nada.',

  // -------------------------------------------------------------------------
  // export — la exportación del historial desde las cabeceras (número 390,
  // tarea 2): el botón fantasma de solo icono en el grupo de acciones de
  // ChatHeader/DmHeader y el menú anclado de dos acciones (Markdown / JSON)
  // que abre, más la nota honesta de solo lectura. Honestidad de solo
  // memoria: la exportación lee el historial visible y nada más — el
  // archivo solo existe cuando la persona elige un formato y lo descarga.
  // -------------------------------------------------------------------------

  /** Nombre accesible Y tooltip del botón (una sola redacción, el patrón de
   * solo icono); reutilizado como nombre accesible del menú. El verbo
   * primero; «conversación» cubre sala, DM y DM manual. */
  'export.buttonAria': 'Exportar la conversación',
  /** Las dos acciones del menú: los formatos de exportación, verbo primero. */
  'export.markdownAction': 'Descargar como Markdown',
  'export.jsonAction': 'Descargar como JSON',
  /** La sublínea honesta del menú (número 390, AC4): la exportación lee el
   * historial en memoria de la sesión — sin almacenamiento, sin red — y un
   * archivo solo se escribe cuando se elige un formato y se descarga. */
  'export.memoryNote': 'Solo lectura — no se guarda nada hasta que descargues un archivo.',
}
