/**
 * Issue #438 — the widget's own UI string table (en/es/pt).
 *
 * Deliberately NOT the SPA's i18n runtime (`src/i18n`): that module imports
 * the Zustand settings store (its locale resolution reads the persisted
 * `language` setting), and the widget's import contract forbids every
 * `src/stores`, `src/components` and `src/bootstrap` module — the embed
 * bundle must stay React-free and store-free. The widget ships this small
 * self-contained table instead: the copy surface of an embed is a few
 * dozen strings, not the app's full dictionary.
 *
 * `resolveWidgetLocale` mirrors the SPA resolver's documented prefix logic
 * (`src/i18n/index.ts` `resolveLocale`) verbatim — 'auto' follows
 * `navigator.language` (pt* → Portuguese, es* → Spanish, everything else
 * English); an explicit 'en'/'es'/'pt' pins the locale outright.
 */

/** The locales the widget ships (the issue's `lang` attribute union). */
export type WidgetLocale = 'en' | 'es' | 'pt'

/** The `lang` attribute's accepted values (`'auto'` follows the browser). */
export type WidgetLangChoice = WidgetLocale | 'auto'

/** The widget's UI strings, indexed by a stable key. */
export interface WidgetStrings {
  /** Default launcher button label (the `launcher-label` attribute override). */
  launcherLabel: string
  /** ARIA label of the launcher button (opens the chat drawer). */
  openChat: string
  /** ARIA label of the drawer's close button. */
  closeChat: string
  /** ARIA label of the whole chat region (inline mode). */
  chatRegion: string
  /** ARIA label of the message feed. */
  messageFeed: string
  /** ARIA label + placeholder of the composer input. */
  messagePlaceholder: string
  /** The send button (visible text). */
  send: string
  /** ARIA label of the send button. */
  sendLabel: string
  /** The join button of the private/sealed passphrase gate. */
  join: string
  /** The public room's join hint (plaintext honesty line). */
  publicHint: string
  /** Label of the private room's password input. */
  passwordLabel: string
  /** Hint under the private room's password input. */
  passwordHint: string
  /** Label of the sealed room's passphrase input. */
  passphraseLabel: string
  /** Hint under the sealed room's passphrase input. */
  passphraseHint: string
  /** Status: the swarm search is running. */
  statusSearching: string
  /** Status: connected; `{count}` = peers currently in the room. */
  statusConnected: string
  /** Status: the connection errored (relays unreachable). */
  statusError: string
  /** Typing indicator; `{name}` = the typing peer's nickname. */
  typing: string
  /** ARIA + visible label of the panic (quick-exit) button. */
  panic: string
  /** The inline post-panic state line. */
  panicDone: string
  /** The no-room configuration error line. */
  noRoom: string
  /** A configuration error line; `{code}` = the structured error code. */
  configError: string
  /** The room name was rejected by the engine; `{code}` = the error code. */
  joinFailed: string
  /** Unread suffix inside the launcher button's ARIA label. */
  unreadAria: string
  /** ARIA label of a per-message reply button. */
  reply: string
  /** ARIA label of the reply-context cancel button. */
  cancelReply: string
  /** Reply context line above the composer; `{name}` = the author. */
  replyTo: string
  /** ARIA label of the reaction button for one emoji; `{emoji}` = the glyph. */
  react: string
  /** TTL countdown badge; `{seconds}` = seconds left. */
  expiresSoon: string
  /** ARIA label of the TTL picker. */
  ttlLabel: string
  /** The TTL picker's off choice. */
  ttlOff: string
  /** Incoming file offer line; `{name}` and `{size}` = file facts. */
  fileOffer: string
  /** The file offer's accept button. */
  fileAccept: string
  /** The file offer's decline button. */
  fileDecline: string
  /** A finished inbound transfer's download link; `{name}` = the file name. */
  fileDownload: string
  /** A failed/aborted transfer line. */
  fileFailed: string
  /** The delivered receipt title (✓✓ mark). */
  deliveredTitle: string
  /** The sent (unconfirmed) receipt title (✓ mark). */
  sentTitle: string
  /** Fingerprint tooltip prefix on a message author. */
  fingerprintTitle: string
}

/** English — the reference table. */
const en: WidgetStrings = {
  launcherLabel: 'Chat with us',
  openChat: 'Open chat',
  closeChat: 'Close chat',
  chatRegion: 'Chat',
  messageFeed: 'Messages',
  messagePlaceholder: 'Write a message…',
  send: 'Send',
  sendLabel: 'Send message',
  join: 'Join chat',
  publicHint: 'Public room: messages travel browser-to-browser without a server.',
  passwordLabel: 'Room password',
  passwordHint: 'The room is private: the password derives the room and encrypts every message.',
  passphraseLabel: 'Passphrase',
  passphraseHint: 'Sealed room: anyone can find the room, only the passphrase unseals the messages.',
  statusSearching: 'Looking for peers…',
  statusConnected: '{count} in the room',
  statusError: 'Connection error — check your network.',
  typing: '{name} is typing…',
  panic: 'Quick exit',
  panicDone: 'Session ended. Everything in memory was wiped.',
  noRoom: 'No chat room configured. Set the room attribute.',
  configError: 'Configuration error: {code}',
  joinFailed: 'Could not join the room: {code}',
  unreadAria: '{count} unread',
  reply: 'Reply',
  cancelReply: 'Cancel reply',
  replyTo: 'Replying to {name}',
  react: 'React {emoji}',
  expiresSoon: '{seconds}s',
  ttlLabel: 'Message expiry',
  ttlOff: 'Off',
  fileOffer: 'Wants to send a file: {name} ({size})',
  fileAccept: 'Accept',
  fileDecline: 'Decline',
  fileDownload: 'Download {name}',
  fileFailed: 'File transfer failed',
  deliveredTitle: 'Delivered',
  sentTitle: 'Sent',
  fingerprintTitle: 'Fingerprint: {fp}',
}

/** Spanish — mirrors the SPA's es dictionary tone. */
const es: WidgetStrings = {
  launcherLabel: 'Habla con nosotros',
  openChat: 'Abrir el chat',
  closeChat: 'Cerrar el chat',
  chatRegion: 'Chat',
  messageFeed: 'Mensajes',
  messagePlaceholder: 'Escribe un mensaje…',
  send: 'Enviar',
  sendLabel: 'Enviar mensaje',
  join: 'Unirse al chat',
  publicHint: 'Sala pública: los mensajes viajan de navegador a navegador, sin servidor.',
  passwordLabel: 'Contraseña de la sala',
  passwordHint: 'La sala es privada: la contraseña deriva la sala y cifra cada mensaje.',
  passphraseLabel: 'Frase contraseña',
  passphraseHint: 'Sala sellada: cualquiera puede encontrar la sala; solo la frase sella los mensajes.',
  statusSearching: 'Buscando personas…',
  statusConnected: '{count} en la sala',
  statusError: 'Error de conexión — revisa tu red.',
  typing: '{name} está escribiendo…',
  panic: 'Salida rápida',
  panicDone: 'Sesión terminada. Todo lo que estaba en memoria fue borrado.',
  noRoom: 'No hay sala configurada. Define el atributo room.',
  configError: 'Error de configuración: {code}',
  joinFailed: 'No se pudo entrar en la sala: {code}',
  unreadAria: '{count} sin leer',
  reply: 'Responder',
  cancelReply: 'Cancelar respuesta',
  replyTo: 'Respondiendo a {name}',
  react: 'Reaccionar {emoji}',
  expiresSoon: '{seconds}s',
  ttlLabel: 'Caducidad del mensaje',
  ttlOff: 'No',
  fileOffer: 'Quiere enviarte un archivo: {name} ({size})',
  fileAccept: 'Aceptar',
  fileDecline: 'Rechazar',
  fileDownload: 'Descargar {name}',
  fileFailed: 'La transferencia del archivo falló',
  deliveredTitle: 'Entregado',
  sentTitle: 'Enviado',
  fingerprintTitle: 'Huella: {fp}',
}

/** Portuguese — mirrors the SPA's pt dictionary tone. */
const pt: WidgetStrings = {
  launcherLabel: 'Converse conosco',
  openChat: 'Abrir o chat',
  closeChat: 'Fechar o chat',
  chatRegion: 'Chat',
  messageFeed: 'Mensagens',
  messagePlaceholder: 'Escreva uma mensagem…',
  send: 'Enviar',
  sendLabel: 'Enviar mensagem',
  join: 'Entrar no chat',
  publicHint: 'Sala pública: as mensagens vão de navegador a navegador, sem servidor.',
  passwordLabel: 'Senha da sala',
  passwordHint: 'A sala é privada: a senha deriva a sala e cifra cada mensagem.',
  passphraseLabel: 'Frase-senha',
  passphraseHint: 'Sala selada: qualquer um encontra a sala; só a frase dessela as mensagens.',
  statusSearching: 'Procurando pessoas…',
  statusConnected: '{count} na sala',
  statusError: 'Erro de conexão — verifique sua rede.',
  typing: '{name} está digitando…',
  panic: 'Saída rápida',
  panicDone: 'Sessão encerrada. Tudo o que estava em memória foi apagado.',
  noRoom: 'Nenhuma sala configurada. Defina o atributo room.',
  configError: 'Erro de configuração: {code}',
  joinFailed: 'Não foi possível entrar na sala: {code}',
  unreadAria: '{count} não lidas',
  reply: 'Responder',
  cancelReply: 'Cancelar resposta',
  replyTo: 'Respondendo a {name}',
  react: 'Reagir {emoji}',
  expiresSoon: '{seconds}s',
  ttlLabel: 'Expiração da mensagem',
  ttlOff: 'Não',
  fileOffer: 'Quer enviar um arquivo: {name} ({size})',
  fileAccept: 'Aceitar',
  fileDecline: 'Recusar',
  fileDownload: 'Baixar {name}',
  fileFailed: 'A transferência do arquivo falhou',
  deliveredTitle: 'Entregue',
  sentTitle: 'Enviado',
  fingerprintTitle: 'Impressão digital: {fp}',
}

/** All dictionaries, sync-loaded — indexed by resolved locale. */
const TABLES: Record<WidgetLocale, WidgetStrings> = { en, es, pt }

/**
 * Pure locale resolution — the documented mirror of the SPA's
 * `resolveLocale` prefix logic (`src/i18n/index.ts`), kept here because
 * that runtime pulls the settings store the widget must never import.
 * An explicit `'en'`/`'es'`/`'pt'` wins; `'auto'` follows the browser
 * language prefix honestly (`pt-BR`, `pt` → pt; `es-ES`, `es` → es;
 * anything else — `en-US`, `fr`, undefined, empty — falls back to en).
 */
export function resolveWidgetLocale(
  choice: WidgetLangChoice,
  navigatorLanguage: string | undefined,
): WidgetLocale {
  if (choice === 'en' || choice === 'es' || choice === 'pt') return choice
  const language = (navigatorLanguage ?? '').toLowerCase()
  return language.startsWith('pt') ? 'pt' : language.startsWith('es') ? 'es' : 'en'
}

/**
 * Resolves the widget's string table for one element instance. Called on
 * `lang` changes; every UI string read goes through the returned record.
 */
export function widgetStrings(choice: WidgetLangChoice, navigatorLanguage: string | undefined): WidgetStrings {
  return TABLES[resolveWidgetLocale(choice, navigatorLanguage)]
}

/**
 * Fills a table string's `{placeholder}` slots with the given values.
 * Placeholder names are the stable keys used in the table comments.
 */
export function fill(
  template: string,
  params: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  )
}
