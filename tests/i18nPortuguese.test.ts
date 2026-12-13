import { describe, expect, it } from 'vitest'
import { en, type TranslationKey } from '../src/i18n/en'
import { pt } from '../src/i18n/pt'
import { NICKNAME_ADJECTIVES, NICKNAME_NOUNS } from '../src/lib/nickname'

/**
 * Issue #393 task 2 — the Portuguese review gate, the `i18nSpanish.test.ts`
 * mold carried over to pt. The native-quality pass over ./pt is the
 * deliverable; this suite pins what must never drift:
 *
 *  1. the load-bearing PRIVACY DISCLOSURES verbatim (P2P/IP exposure, the
 *     TURN storage notes and their at-rest quote, the identity-regeneration
 *     / transport-reset / at-rest disclosures, the panic final
 *     confirmation and its #394 shortcut row, the TOFU key-change warning,
 *     the file-encryption warnings, the onboarding room visibility
 *     disclosures #292, the relay disclosures #288, the global-channel
 *     exposure #105, the sealed-room metadata disclosure #294, the
 *     direct-mode peer-lost and ice-blocked banners, the knock pills, the
 *     password eyes, the setup-QR disclosures #279) — a mistranslated
 *     disclosure is a privacy problem, so these are exact-text pins, not
 *     prose checks,
 *  2. the GLOSSARY invariants from the pt.ts header (relay stays the
 *     loanword, room is always «sala», knock is «solicitação de contato»,
 *     opt-in is «ativação voluntária», Settings is «Configurações», and
 *     the senha/frase secreta resolution: «frase secreta» renders exactly
 *     where en spells "passphrase" — one key — while every en "password"
 *     keeps «senha»), with a dictionary-wide ban on the rejected
 *     mistranslations,
 *  3. the FROZEN fragments (the 'gritos — ' prefix, the 'zorro-bravo' and
 *     'fog-still-fox-bold' examples, the '#name' pieces of /rooms output,
 *     the 'Uso: ' chrome) — data and protocol chrome never localize,
 *  4. register consistency: você everywhere, no tu/vós forms.
 *
 * The per-key `{placeholder}` token sweep is deliberately NOT duplicated:
 * since task 1 it runs over EVERY shipped dictionary (en/es/pt) in
 * tests/i18nSpanish.test.ts, so any locale may reflow word order and never
 * lose or retokenize a placeholder — this file only judges the Portuguese
 * side beyond that shared sweep. The en↔es↔pt key parity is
 * compile-enforced by `Translations` (made visible below by the runtime
 * key-presence check and by tests/i18nCopy.test.ts).
 */

const keys = Object.keys(en) as TranslationKey[]

/** The en keys whose English copy mentions `room`/`rooms` as a word. */
const roomKeys = keys.filter((key) => /\brooms?\b/i.test(en[key]))
/** The literal tokens that keep the English word in Portuguese too. */
const frozenRoomKeys = new Set<TranslationKey>([
  'notifications.mentionTitle', // '#{room}' is a placeholder token, not prose
])

describe('dictionary shape (pt side of the compile-enforced parity)', () => {
  it('carries every en key at runtime (tsc -b makes this unreachable; keep it visible)', () => {
    for (const key of keys) {
      expect(Object.hasOwn(pt, key), `missing pt key ${key}`).toBe(true)
    }
    expect(Object.keys(pt).length).toBe(keys.length)
  })
})

describe('load-bearing privacy disclosures (verbatim pt pins)', () => {
  it('pins the P2P/IP exposure disclosures (#35)', () => {
    expect(pt['settings.p2pDisclosure']).toBe(
      'As conexões são P2P: quem compartilhar uma sala com você pode ver seu endereço IP.',
    )
    expect(pt['settings.p2pIpExposureNote']).toBe(
      'As conexões são P2P por design: quem compartilhar uma sala com você pode ver seu endereço IP, e configurar TURN não o oculta dos pares (o navegador continua anunciando seu endereço público). Quem opera relays vê metadados de conexão com menos detalhe: seu IP, identificadores opacos e instantes de conexão.',
    )
  })

  it('pins the TURN credential storage notes (#30) and the quoted toggle self-consistency', () => {
    expect(pt['settings.turnCredentialStorageHint']).toBe(
      'As credenciais TURN são armazenadas sem criptografia neste navegador.',
    )
    expect(pt['settings.turnCredentialMemoryHint']).toBe(
      'As credenciais TURN ficam apenas na memória e se perdem quando a aba é fechada.',
    )
    // The at-rest note quotes the Network-tab toggle verbatim: the quote
    // must track the label key, or the pointer misleads.
    expect(pt['settings.turnCredentialAtRestNote']).toContain(
      `«${pt['settings.rememberTurnCredentialsLabel']}»`,
    )
    expect(pt['settings.turnCredentialAtRestNote']).toBe(
      'As credenciais TURN são armazenadas sem criptografia neste navegador. Elas são configuradas na aba Rede; desative lá a opção «Lembrar as credenciais TURN neste navegador» para que permaneçam apenas na memória da sessão.',
    )
  })

  it('pins the at-rest and degraded-storage honesty lines for the identity key', () => {
    // The private key's own at-rest pair: stored encrypted (with the full
    // origin-compromise caveat) and the degraded-storage notice's honest
    // "UNENCRYPTED right now" state with its automatic re-encryption way
    // out — both carry the same facts as the en copy, so they travel
    // verbatim like the TURN notes above.
    expect(pt['settings.identityKeyAtRestNote']).toBe(
      'Sua chave privada é armazenada criptografada neste navegador: a chave que a descriptografa vive no IndexedDB e nada viaja pela rede. Mesmo assim, se algo comprometer totalmente esta origem (uma extensão maliciosa, um malware no seu computador), poderá usar essa chave para se passar por você.',
    )
    expect(pt['settings.identityPlaintextNotice']).toBe(
      'Neste momento sua chave privada está armazenada SEM CRIPTOGRAFIA neste navegador: o armazenamento criptografado (IndexedDB) não estava disponível na última vez em que ela foi salva, de modo que um comprometimento total desta origem poderia lê-la. O app a criptografará novamente automaticamente na próxima vez que iniciar com o armazenamento do navegador funcionando.',
    )
  })

  it('pins the identity-regeneration consequences (#154 family)', () => {
    // What regenerating the ECDH key means for the user: the fingerprint
    // changes for ALL peers and the DM channels stop matching — the TOFU
    // trust web must be re-established, so the weight survives verbatim.
    expect(pt['settings.regenerateHint']).toBe(
      'Gere um novo par de chaves ECDH: sua impressão digital mudará para todos os seus pares.',
    )
    expect(pt['settings.regenerateDialogBody']).toBe(
      'Um novo par de chaves será gerado: sua impressão digital mudará e os canais de DM com seus pares deixarão de corresponder. Continuar?',
    )
  })

  it('pins the transport-identity reset disclosures (#154)', () => {
    // Distinct from regeneration: the transport signing key's persistence,
    // what resetting it does (delete + reload; rooms and signaling see a
    // NEW peer) and what it does NOT touch (nickname and fingerprint).
    expect(pt['settings.transportIdentityNote']).toBe(
      'A camada P2P mantém neste navegador uma chave de assinatura de transporte que pode persistir entre visitas. Redefini-la apaga essa chave e recarrega o app: as salas e o canal de sinalização verão você como um par novo. Seu apelido e sua impressão digital não são afetados.',
    )
    expect(pt['settings.transportIdentityDialogBody']).toBe(
      'A chave de assinatura de transporte armazenada neste navegador será apagada e o app será recarregado: as salas e o canal de sinalização verão você como um par novo. Continuar?',
    )
  })

  it('pins the panic-wipe copy and its final confirmation (RF-08)', () => {
    expect(pt['panic.buttonLabel']).toBe('Apagar tudo e sair')
    expect(pt['panic.lastResortNote']).toBe(
      'Último recurso: apaga o apelido, as chaves, as configurações e todo rastro local neste navegador.',
    )
    expect(pt['panic.finalDialogBody']).toBe(
      'Esta ação é definitiva: todas as conexões serão fechadas e o app será recarregado para começar do zero.',
    )
  })

  it('pins the panic combo row of the /help shortcuts block (issue #394)', () => {
    // The combo is literal chrome in both locales; the pt description
    // quotes the wipe button verbatim and carries the safety property: the
    // shortcut only opens the confirmation chain — o apagamento em si
    // continua exigindo as duas confirmações.
    expect(pt['slash.shortcutPanicKey']).toBe('Ctrl/Cmd+Shift+P')
    expect(pt['slash.shortcutPanicDesc']).toBe(
      'Abrir a dupla confirmação de «Apagar tudo e sair» — o apagamento em si continua exigindo as duas confirmações',
    )
    expect(pt['slash.shortcutPanicDesc']).toContain(pt['panic.buttonLabel'])
  })

  it('pins the TOFU fingerprint-change warning (#22)', () => {
    expect(pt['dm.keyChangedWarning']).toBe(
      '⚠ A impressão digital mudou desde sua última verificação',
    )
    expect(pt['dm.keyChangedHint']).toBe(
      'O par pode ter reinstalado o app ou pode ser uma suplantação: verifique a identidade por outro canal antes de voltar a confiar nele.',
    )
  })

  it('pins the verified-fingerprint copy and the actionable disconnected hint (audit G2, #267)', () => {
    expect(pt['dm.verifiedNotice']).toBe('Você marcou esta impressão digital como verificada')
    expect(pt['dm.markVerified']).toBe('Marcar como verificada')
    expect(pt['dm.verifiedAria']).toBe('Impressão digital verificada')
    expect(pt['dm.disconnectedHint']).toBe(
      'No momento você não compartilha nenhuma sala com este par. Reabra esta conversa quando os dois estiverem novamente em uma sala compartilhada, ou inicie um DM manual.',
    )
    expect(pt['dm.manualDmAction']).toBe('Iniciar um DM manual')
  })

  it('pins the verify-control tooltip that carries the compare guidance (issue #348, task 1)', () => {
    // RF-04 single-line header: the always-visible compare notice retires
    // and its guidance moves INTO the verify control's tooltip
    // (`dm.markVerifiedHint`). The verified ✓ keeps `dm.verifiedNotice` as
    // its tooltip, unchanged.
    expect(en['dm.markVerifiedHint']).toBe(
      'Mark this fingerprint as verified after comparing it with your contact.',
    )
    expect(pt['dm.markVerifiedHint']).toBe(
      'Marque esta impressão digital como verificada após compará-la com a do seu contato.',
    )
  })

  it('pins the file-encryption honesty lines (#103, §12.4; plain-language since audit I4)', () => {
    expect(pt['files.encWarningPublic']).toBe(
      'Sala pública: este arquivo não viajará protegido de ponta a ponta. Ele viaja apenas com a criptografia padrão da conexão (DTLS).',
    )
    expect(pt['files.encStateClear']).toBe(
      'Sem criptografia de ponta a ponta — apenas a criptografia padrão da conexão (DTLS).',
    )
    expect(pt['files.refusalDmKeyUnavailable']).toBe(
      'Sem chave de DM disponível: o arquivo nunca viaja sem criptografia.',
    )
  })

  it('pins the global-channel exposure disclosure (#105, §12.5; plain-language since audit I4)', () => {
    expect(pt['contact.toggleHint']).toBe(
      'Este canal fica desativado por padrão. Ao ativá-lo, você entra em um canal público compartilhado com todas as pessoas que também o têm ativado: elas podem ver seu endereço IP, sua impressão digital e seu apelido, e solicitar seu contato por impressão digital para abrir um DM com você. Ao desativá-lo, você sai do canal instantaneamente e as conversas diretas que ele transporta são encerradas. As entradas «+ Contato» da barra lateral só aparecem enquanto o canal estiver ativo.',
    )
  })

  it('pins the onboarding relay disclosures (#288)', () => {
    // The relay picker's privacy note (what a relay operator can and cannot
    // see) and the discovery cost of a custom list (agree on a common relay
    // with the people you want to meet) — both load-bearing, so verbatim
    // pins. Issue #313, task 8 — the custom hint tightened to one sentence.
    expect(pt['onboarding.relaysPrivacyNote']).toBe(
      'Quem opera um relay vê seu endereço IP e quando você se conecta, nunca o conteúdo das suas mensagens.',
    )
    expect(pt['onboarding.relaysCustomHint']).toBe(
      'Apenas os relays que você escolher são contatados: combine um com as pessoas que você quer encontrar.',
    )
  })

  it('pins the onboarding room visibility disclosures (#292, R7)', () => {
    // The room section's honest-privacy contract: a public room's name IS
    // its address (knowing OR guessing it suffices to join) — load-bearing,
    // so a verbatim pin. Issue #313, task 7 — the ONE Private statement is
    // the shared encrypted-room hint, single-sourced across the join
    // popover and the picker, pinned here too.
    expect(pt['onboarding.roomPublicHint']).toBe(
      'Qualquer pessoa que saiba ou adivinhe este nome pode entrar na sala.',
    )
    expect(pt['settings.encryptedRoomHint']).toBe(
      'Apenas pessoas com a senha encontram esta sala; as mensagens viajam criptografadas e o nome dela nunca é salvo neste navegador.',
    )
  })

  it('pins the sealed-room metadata disclosure (#294)', () => {
    // The sealed room's load-bearing honest line — sealed ≠ hidden: whoever
    // has the link (or a name guess) sees nickname, join/leave, typing and
    // IP; only the messages, files and recovered history stay sealed.
    // Verbatim like the other honest-state disclosures.
    expect(pt['sidebar.sealedMetadataNote']).toBe(
      'Uma sala selada não é oculta: quem tem o link (ou adivinha o nome) vê seu apelido, quando você entra ou sai, quando você digita e seu endereço IP — apenas as mensagens, os arquivos e o histórico recuperado permanecem selados.',
    )
  })

  it('pins the direct-mode peer-lost banner and its action (#291, R5)', () => {
    // R5 — a disconnection the user chose never renders as a network error:
    // while direct mode parks the relays and the room runs peerless, this
    // calm honest line (with its re-enable action) replaces the red banner,
    // so both stay verbatim like the other honest-state disclosures.
    expect(pt['chat.directPeerLostBanner']).toBe(
      'Modo direto: os relays estão desligados e ninguém está conectado. Reative os relays para encontrar pessoas novamente.',
    )
    expect(pt['chat.directPeerLostReenable']).toBe('Reativar relays')
  })

  it('pins the ice-blocked no-turn banner (#295, R5)', () => {
    // The blocked verdict's load-bearing honest line: people ARE being found
    // while the connections keep failing over healthy relays, the network
    // (CGNAT/corporate firewall) is the suspected cause and adding a TURN
    // server is the named fix — verbatim like the other honest-state
    // disclosures.
    expect(pt['chat.iceBlockedBannerNoTurn']).toBe(
      'Pessoas estão sendo encontradas, mas as conexões continuam falhando — sua rede pode estar bloqueando o P2P direto (CGNAT ou um firewall corporativo). Adicionar um servidor TURN geralmente resolve.',
    )
  })

  it('pins the collapsed knock-pill copy (audit G7, #272)', () => {
    expect(pt['contact.knockPillCountOne']).toBe('{count} solicitação de contato')
    expect(pt['contact.knockPillCountOther']).toBe('{count} solicitações de contato')
    expect(pt['contact.knockPillMore']).toBe('+{count} mais')
  })

  it('pins the password show/hide action labels (audit G8)', () => {
    // The eye toggle's accessible names state the ACTION, flipping with the
    // field's visibility — the imperative pair, en/pt compile-enforced.
    expect(pt['sidebar.showPasswordAria']).toBe('Mostrar senha')
    expect(pt['sidebar.hidePasswordAria']).toBe('Ocultar senha')
  })

  it('pins the setup-QR privacy and scope disclosures (#279)', () => {
    // Load-bearing disclosures for the setup-QR generator: TURN credentials
    // and room passwords never travel in setup links/QRs, and the code only
    // works within this same deployment/app.
    expect(pt['setupQr.credentialsExcludedNote']).toBe(
      'As credenciais TURN nunca são incluídas em links nem códigos QR de configuração.',
    )
    expect(pt['setupQr.noPasswordNote']).toBe(
      'As senhas nunca são incluídas em links nem códigos QR.',
    )
    expect(pt['setupQr.sameInstallNote']).toBe(
      'Aponte a câmera de outro dispositivo para este código para abrir este link de configuração. Ele funciona apenas neste mesmo app.',
    )
    // Load-bearing consumer disclosures (issue #279, task 3): explicit
    // confirm-to-apply framing and upfront wholesale-replacement warnings.
    expect(pt['setupQr.disclosureTitle']).toBe('Aplicar a configuração deste link?')
    expect(pt['setupQr.disclosureHint']).toBe(
      'Revise o que este link quer configurar. Nada muda sem a sua confirmação.',
    )
    expect(pt['setupQr.disclosureRelaysOne']).toBe('{count} relay (substitui a sua lista atual)')
    expect(pt['setupQr.disclosureRelaysOther']).toBe(
      '{count} relays (substituem a sua lista atual)',
    )
    expect(pt['setupQr.disclosureIceOne']).toBe(
      '{count} servidor ICE (substitui a sua lista atual)',
    )
    expect(pt['setupQr.disclosureIceOther']).toBe(
      '{count} servidores ICE (substituem a sua lista atual)',
    )
    expect(pt['setupQr.disclosureAutoJoin']).toBe('Entrada automática em #lobby: {state}')
    expect(pt['setupQr.applyButton']).toBe('Aplicar')
    expect(pt['setupQr.dismissButton']).toBe('Agora não')
    expect(pt['setupQr.appliedNotice']).toBe('Configuração aplicada.')
  })
})

describe('relay picker copy (issue #288)', () => {
  it('pins the four relay-entry refusals verbatim', () => {
    // One pt line per `validateRelayEntry` reason beyond `malformed`
    // (which keeps the `settings.trackerError` wss:// rule text); the cap
    // line carries the `{max}` param (MAX_RELAYS), never a typed number.
    expect(pt['settings.relayErrorNotAllowed']).toBe(
      'As URLs dos relays não podem incluir um #fragmento nem uma parte usuário:senha.',
    )
    expect(pt['settings.relayErrorLegacyTracker']).toBe(
      'Esse endereço não é um relay Nostr: pertence à antiga rede BitTorrent.',
    )
    expect(pt['settings.relayErrorDuplicate']).toBe('Esse relay já está na sua lista.')
    expect(pt['settings.relayErrorFull']).toBe('Você pode adicionar até {max} relays.')
  })

  it('pins the relay configuration disclosure toggle in both locales', () => {
    // Issue #313, task 11 — matches "Room configuration" / "Configuração da
    // sala" (`relay(s)` per the pt glossary).
    expect(en['onboarding.relayConfigToggle']).toBe('Relay configuration')
    expect(pt['onboarding.relayConfigToggle']).toBe('Configuração de relays')
  })
})

describe('onboarding room section copy (issue #292)', () => {
  it('pins the seven room keys verbatim in both dictionaries', () => {
    // Issue #313, task 6 — the collapsed disclosure's heading button (the
    // section's visible title); «sala» per the pt glossary.
    expect(en['onboarding.roomConfigToggle']).toBe('Room configuration')
    expect(pt['onboarding.roomConfigToggle']).toBe('Configuração da sala')
    expect(en['onboarding.roomLabel']).toBe('Room name')
    expect(pt['onboarding.roomLabel']).toBe('Nome da sala')
    expect(en['onboarding.roomNameAria']).toBe('Room name for your first chat')
    expect(pt['onboarding.roomNameAria']).toBe('Sala em que você entrará ao iniciar')
    expect(en['onboarding.roomSurpriseAria']).toBe('Generate another room name')
    expect(pt['onboarding.roomSurpriseAria']).toBe('Gerar outro nome de sala')
    expect(en['onboarding.roomModePublic']).toBe('Public')
    expect(pt['onboarding.roomModePublic']).toBe('Pública')
    expect(en['onboarding.roomModePrivate']).toBe('Private')
    expect(pt['onboarding.roomModePrivate']).toBe('Privada')
    expect(en['onboarding.roomPublicHint']).toBe(
      'Anyone who knows or guesses this name can join the room.',
    )
    expect(pt['onboarding.roomPublicHint']).toBe(
      'Qualquer pessoa que saiba ou adivinhe este nome pode entrar na sala.',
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
    expect(pt['onboarding.roomPlaceholder']).toBe('p. ex. fog-still-fox-bold')
    expect(NICKNAME_NOUNS).toContain('fog')
    expect(NICKNAME_ADJECTIVES).toContain('still')
    expect(NICKNAME_NOUNS).toContain('fox')
    expect(NICKNAME_ADJECTIVES).toContain('bold')
  })
})

describe('onboarding configuration summary copy (issue #313, task 14)', () => {
  it('pins the ten summary keys verbatim in both dictionaries', () => {
    expect(en['onboarding.summaryHeading']).toBe('Summary')
    expect(pt['onboarding.summaryHeading']).toBe('Resumo')
    expect(en['onboarding.summaryNickname']).toBe('Nickname')
    expect(pt['onboarding.summaryNickname']).toBe('Apelido')
    expect(en['onboarding.summaryRoom']).toBe('Room')
    expect(pt['onboarding.summaryRoom']).toBe('Sala')
    expect(en['onboarding.summaryMode']).toBe('Mode')
    expect(pt['onboarding.summaryMode']).toBe('Modo')
    expect(en['onboarding.summaryRelays']).toBe('Relays')
    expect(pt['onboarding.summaryRelays']).toBe('Relays')
    expect(en['onboarding.summaryIce']).toBe('ICE')
    expect(pt['onboarding.summaryIce']).toBe('ICE')
    expect(en['onboarding.summaryRandom']).toBe('Random')
    expect(pt['onboarding.summaryRandom']).toBe('Aleatório')
    expect(en['onboarding.summaryNone']).toBe('None')
    expect(pt['onboarding.summaryNone']).toBe('Nenhuma')
    expect(en['onboarding.summaryCustomCountOne']).toBe('{count} custom')
    expect(pt['onboarding.summaryCustomCountOne']).toBe('{count} personalizado')
    expect(en['onboarding.summaryCustomCountOther']).toBe('{count} custom')
    expect(pt['onboarding.summaryCustomCountOther']).toBe('{count} personalizados')
  })
})

describe('direct-mode copy (issue #291)', () => {
  it('pins the seven direct-mode keys verbatim in both dictionaries', () => {
    // The Settings → Network switch (under the relay list), its honest hint
    // and the locked hint for the relay editor (R7), plus the header chip
    // and the peer-lost banner pair (R5) — Tasks 4–5 render these keys, so
    // the exact copy travels pinned through both dictionaries.
    expect(en['settings.directModeLabel']).toBe('Direct mode (P2P only)')
    expect(pt['settings.directModeLabel']).toBe('Modo direto (apenas P2P)')
    expect(en['settings.directModeHint']).toBe(
      'Disconnects all relays. Current conversations continue peer-to-peer; no new peer can find you until you turn it off.',
    )
    expect(pt['settings.directModeHint']).toBe(
      'Desconecta todos os relays. As conversas atuais continuam entre pares; ninguém novo pode encontrar você até que o desative.',
    )
    expect(en['settings.directModeLockedHint']).toBe('Turn off direct mode to edit the relay list.')
    expect(pt['settings.directModeLockedHint']).toBe(
      'Desative o modo direto para editar a lista de relays.',
    )
    expect(en['chat.directChip']).toBe('Direct')
    expect(pt['chat.directChip']).toBe('Direto')
    expect(en['chat.directChipAria']).toBe(
      'Direct mode: relays disconnected. You only talk with your current peers.',
    )
    expect(pt['chat.directChipAria']).toBe(
      'Modo direto: relays desconectados. Você conversa apenas com seus pares atuais.',
    )
    expect(en['chat.directPeerLostBanner']).toBe(
      'Direct mode: relays are off and nobody is connected. Re-enable relays to find people again.',
    )
    expect(pt['chat.directPeerLostBanner']).toBe(
      'Modo direto: os relays estão desligados e ninguém está conectado. Reative os relays para encontrar pessoas novamente.',
    )
    expect(en['chat.directPeerLostReenable']).toBe('Re-enable relays')
    expect(pt['chat.directPeerLostReenable']).toBe('Reativar relays')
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
    expect(pt['chat.linkDirect']).toBe('P2P direto')
    expect(en['chat.linkRelay']).toBe('via TURN')
    expect(pt['chat.linkRelay']).toBe('via TURN')
    expect(en['chat.linkMixed']).toBe('direct + TURN')
    expect(pt['chat.linkMixed']).toBe('direto + TURN')
    expect(en['chat.statusIceBlocked']).toBe('connection attempts failing')
    expect(pt['chat.statusIceBlocked']).toBe('as tentativas de conexão falham')
    expect(en['chat.iceBlockedTooltip']).toBe(
      'People are found but the connections keep failing — your network may block direct P2P (CGNAT or firewall).',
    )
    expect(pt['chat.iceBlockedTooltip']).toBe(
      'Pessoas são encontradas, mas as conexões continuam falhando — sua rede pode estar bloqueando o P2P direto (CGNAT ou firewall).',
    )
    expect(en['chat.iceBlockedBannerNoTurn']).toBe(
      'People are being found, but the connections keep failing — your network may block direct P2P (CGNAT or corporate firewall). Adding a TURN server usually fixes it.',
    )
    expect(pt['chat.iceBlockedBannerNoTurn']).toBe(
      'Pessoas estão sendo encontradas, mas as conexões continuam falhando — sua rede pode estar bloqueando o P2P direto (CGNAT ou um firewall corporativo). Adicionar um servidor TURN geralmente resolve.',
    )
    expect(en['chat.iceBlockedBannerWithTurn']).toBe(
      "People are being found, but the connections keep failing — check your TURN server's URLs and credentials in Settings → Network.",
    )
    expect(pt['chat.iceBlockedBannerWithTurn']).toBe(
      'Pessoas estão sendo encontradas, mas as conexões continuam falhando — verifique as URLs e as credenciais do seu servidor TURN em Configurações → Rede.',
    )
    expect(en['chat.iceBlockedAddTurn']).toBe('Add a TURN server')
    expect(pt['chat.iceBlockedAddTurn']).toBe('Adicionar um servidor TURN')
    expect(en['settings.liveStatusTitle']).toBe('Live status')
    expect(pt['settings.liveStatusTitle']).toBe('Status em tempo real')
    expect(en['settings.relayRowOpen']).toBe('connected')
    expect(pt['settings.relayRowOpen']).toBe('conectado')
    expect(en['settings.relayRowClosed']).toBe('offline')
    expect(pt['settings.relayRowClosed']).toBe('offline')
  })

  it('pins the live-status handshake-failure count verbatim (#295, task 5)', () => {
    // Task 5's one new copy: the muted per-room diagnostic ("· 2 handshake
    // failures" — diagnostics, not alarm), rendered with tPlural's
    // `…One`/`…Other` {count} convention. The pt side keeps "handshake" as
    // the technical loanword, matching the banner copy's register.
    expect(en['settings.handshakeFailuresCountOne']).toBe('{count} handshake failure')
    expect(pt['settings.handshakeFailuresCountOne']).toBe('{count} falha de handshake')
    expect(en['settings.handshakeFailuresCountOther']).toBe('{count} handshake failures')
    expect(pt['settings.handshakeFailuresCountOther']).toBe('{count} falhas de handshake')
  })
})

describe('stats HUD settings toggle copy (issue #321, task 3; label by #342 task 2)', () => {
  it('pins the statsHud label + hint verbatim in both dictionaries', () => {
    // The Settings → General toggle (moved out of Network by issue #342
    // task 1; the label is the plain "Statistics"/«Estatísticas» since
    // task 2 — the widget itself keeps the "floating stats HUD" name
    // internally). The hint is honest in both locales: a local read-out —
    // counts, never content, zero network effect. Quoted verbatim in
    // docs/spec.md §10.3.
    expect(en['settings.statsHudLabel']).toBe('Statistics')
    expect(pt['settings.statsHudLabel']).toBe('Estatísticas')
    expect(en['settings.statsHudHint']).toBe(
      "Shows a small on-screen panel with this session's live statistics: relays, peers, latency, messages, files and bytes. Local read-out only — it sends nothing and shows counts, never message content.",
    )
    expect(pt['settings.statsHudHint']).toBe(
      'Mostra um pequeno painel na tela com as estatísticas em tempo real desta sessão: relays, pares, latência, mensagens, arquivos e bytes. É apenas uma leitura local — não envia nada e mostra contagens, nunca o conteúdo das mensagens.',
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
    // DMs. Verbatim like the other honest-state disclosures. The pt voice
    // keeps «sala» (room glossary), «solicitação de contato» (knock
    // glossary) and você throughout; "DM" is the established pt loanword.
    expect(en['settings.dmPolicyLabel']).toBe('Direct messages')
    expect(pt['settings.dmPolicyLabel']).toBe('Mensagens diretas')
    expect(en['settings.dmPolicyOptionEveryone']).toBe('Everyone')
    expect(pt['settings.dmPolicyOptionEveryone']).toBe('Todos')
    expect(en['settings.dmPolicyOptionContacts']).toBe('Only verified & accepted contacts')
    expect(pt['settings.dmPolicyOptionContacts']).toBe('Apenas contatos verificados e aceitos')
    expect(en['settings.dmPolicyHint']).toBe(
      'With contacts-only, a first direct message from a peer who shares a room with you is dropped silently unless they are a contact: someone whose fingerprint you verified with the ✓ mark, someone whose knock you accepted this session, or anyone with whom you already have a conversation open — replies in conversations you started always arrive. Contacts are remembered for this session only: after a reload, first messages are blocked again until your conversations are re-established. Knocks on the global channel keep their consent card, and manual DMs are unaffected.',
    )
    expect(pt['settings.dmPolicyHint']).toBe(
      'Com apenas contatos, a primeira mensagem direta de um par que compartilhe uma sala com você é descartada em silêncio, a menos que seja um contato: alguém cuja impressão digital você verificou com a marca ✓, alguém cuja solicitação de contato você aceitou nesta sessão, ou qualquer pessoa com quem você já tenha uma conversa aberta — as respostas nas conversas que você iniciou sempre chegam. Os contatos são lembrados apenas nesta sessão: após recarregar, as primeiras mensagens voltam a ser bloqueadas até que suas conversas sejam restabelecidas. As solicitações do canal global mantêm seu cartão de consentimento, e os DMs manuais não são afetados.',
    )
  })
})

describe('sealed-room copy (issue #294)', () => {
  it('pins the six sealed-room keys verbatim in both dictionaries', () => {
    // The mode label (open decision 3, made minimal by issue #313, task 7:
    // "Sealed"/«Selada»), the honest picker hint (the link OR the name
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
    expect(pt['sidebar.sealedRoomLabel']).toBe('Selada')
    expect(en['sidebar.sealedRoomHint']).toBe(
      'The link or the name finds the room; the messages stay sealed under a password that never travels.',
    )
    expect(pt['sidebar.sealedRoomHint']).toBe(
      'O link ou o nome encontra a sala; as mensagens permanecem seladas sob uma senha que nunca viaja.',
    )
    expect(en['sidebar.sealedMetadataNote']).toBe(
      'A sealed room is not hidden: whoever has the link (or guesses the name) sees your nickname, when you join or leave, when you type and your IP address — only messages, files and recovered history stay sealed.',
    )
    expect(pt['sidebar.sealedMetadataNote']).toBe(
      'Uma sala selada não é oculta: quem tem o link (ou adivinha o nome) vê seu apelido, quando você entra ou sai, quando você digita e seu endereço IP — apenas as mensagens, os arquivos e o histórico recuperado permanecem selados.',
    )
    expect(en['sidebar.sealedShareCaveat']).toBe(
      'The link contains no password: whoever opens it will be asked for the room password to read the messages.',
    )
    expect(pt['sidebar.sealedShareCaveat']).toBe(
      'O link não contém senha: quem o abrir terá que digitar a senha da sala para ler as mensagens.',
    )
    expect(en['chat.sealedDeepLinkPrompt']).toBe(
      'The messages of this room are sealed: enter the room password to join and read them.',
    )
    expect(pt['chat.sealedDeepLinkPrompt']).toBe(
      'As mensagens desta sala estão seladas: digite a senha da sala para entrar e lê-las.',
    )
    expect(en['chat.sealedWrongPassphraseHint']).toBe(
      'Your password is not opening the sealed messages: check it and enter it again.',
    )
    expect(pt['chat.sealedWrongPassphraseHint']).toBe(
      'Sua senha não está abrindo as mensagens seladas: verifique-a e digite-a novamente.',
    )
  })

  it('keeps the reused password-room row untouched for the sealed passphrase row', () => {
    // The guard of the reuse decision: `sidebar.sealedPassphraseLabel` is
    // deliberately NOT added — the sealed passphrase row reuses the
    // password-room keys verbatim (the #292 precedent of no re-wording of
    // load-bearing strings), so one concept keeps one word («senha»)
    // across both room kinds. The show/hide a11y pair and the
    // empty-password inline error are reused too (their wording fits: a
    // sealed room's content IS encrypted). en itself spells these rows
    // "password" (only the mode legend says "passphrase"), so «senha» is
    // exactly right here — see the senha/frase secreta pin below.
    expect(en['sidebar.roomPasswordPlaceholder']).toBe('Room password')
    expect(pt['sidebar.roomPasswordPlaceholder']).toBe('Senha da sala')
    expect(en['sidebar.showPasswordAria']).toBe('Show password')
    expect(pt['sidebar.showPasswordAria']).toBe('Mostrar senha')
    expect(en['sidebar.hidePasswordAria']).toBe('Hide password')
    expect(pt['sidebar.hidePasswordAria']).toBe('Ocultar senha')
    expect(en['settings.emptyRoomPassword']).toBe('Write a password for the encrypted room')
    expect(pt['settings.emptyRoomPassword']).toBe('Digite uma senha para a sala criptografada')
  })
})

describe('room-mode legend copy (issue #396, task 3)', () => {
  it('pins the three legend strings verbatim in both dictionaries', () => {
    // The persistent header legend states each mode's honest meaning as a
    // sentence — security copy in the load-bearing category (the public
    // room's joinability, the private password's reach, the sealed
    // passphrase's seal), so exact-text pins like the disclosures above.
    // The pt voice keeps «sala» everywhere and «senha» for the private
    // secret, with estar for the sealed state.
    expect(en['chat.modeLegendPublic']).toBe(
      'This room is public: anyone who knows or guesses its name can join.',
    )
    expect(pt['chat.modeLegendPublic']).toBe(
      'Esta sala é pública: qualquer pessoa que saiba ou adivinhe o nome pode entrar.',
    )
    expect(en['chat.modeLegendPrivate']).toBe(
      'This room is private: messages travel encrypted under the password — only people who entered it can read them.',
    )
    expect(pt['chat.modeLegendPrivate']).toBe(
      'Esta sala é privada: as mensagens viajam criptografadas sob a senha — apenas as pessoas que a digitaram podem lê-las.',
    )
    expect(en['chat.modeLegendSealed']).toBe(
      'This room is sealed: the room is findable by name, messages stay sealed under the passphrase.',
    )
    expect(pt['chat.modeLegendSealed']).toBe(
      'Esta sala está selada: é encontrada pelo nome; as mensagens permanecem seladas sob a frase secreta.',
    )
  })
})

describe('shared drawing board copy (issue #300)', () => {
  it('pins the load-bearing honesty copy in both English and Portuguese', () => {
    expect(en['board.hint']).toBe('{n} strokes · memory-only — lost when the tab closes')
    expect(pt['board.hint']).toBe('{n} traços · apenas na memória — perdido ao fechar a aba')
    expect(en['board.open']).toBe('Drawing board')
    expect(pt['board.open']).toBe('Quadro de desenho')
    expect(en['board.openAria']).toBe('Open the shared drawing board')
    expect(pt['board.openAria']).toBe('Abrir o quadro de desenho compartilhado')
    expect(en['board.undo']).toBe('Undo my last stroke')
    expect(pt['board.undo']).toBe('Desfazer meu último traço')
    expect(en['board.clear']).toBe('Clear my strokes')
    expect(pt['board.clear']).toBe('Apagar meus traços')
    expect(en['board.tool.pen']).toBe('Pen')
    expect(pt['board.tool.pen']).toBe('Caneta')
    expect(en['board.tool.eraser']).toBe('Eraser')
    expect(pt['board.tool.eraser']).toBe('Borracha')
  })

  it('pins the compact undo/clear visible labels (issue #318, task 4)', () => {
    // The phone-sized toolbar renders these on the buttons; the full
    // descriptive sentences (board.undo / board.clear) stay as the
    // accessible names.
    expect(en['board.undoShort']).toBe('Undo')
    expect(pt['board.undoShort']).toBe('Desfazer')
    expect(en['board.clearShort']).toBe('Clear')
    expect(pt['board.clearShort']).toBe('Apagar')
  })
})

describe('glossary invariants (pt.ts header, enforced)', () => {
  it('never translates relay (audit I1): the loanword stays, «rastreador»/«repetidor»/«tracker» are banned', () => {
    // Audit I1 unified the user-facing discovery term to "relays" in ALL
    // dictionaries (the en side no longer carries the old name, so the
    // invariant follows the glossary's loanword rule).
    const relayKeys = keys.filter((key) => en[key].toLowerCase().includes('relay'))
    expect(relayKeys.length).toBeGreaterThanOrEqual(10)
    for (const key of relayKeys) {
      expect(pt[key].toLowerCase(), `relay glossary miss on ${key}`).toContain('relay')
    }
    for (const key of keys) {
      expect(pt[key].toLowerCase()).not.toContain('rastreador')
      expect(pt[key].toLowerCase()).not.toContain('seguidor')
      expect(pt[key].toLowerCase()).not.toContain('repetidor')
      // No "tracker" survives anywhere in any dictionary's copy: the
      // unification is total (dev-facing identifiers are not copy).
      expect(en[key].toLowerCase()).not.toContain('tracker')
      expect(pt[key].toLowerCase()).not.toContain('tracker')
    }
  })

  it('renders room as «sala» everywhere (never «quarto»)', () => {
    for (const key of roomKeys) {
      if (frozenRoomKeys.has(key)) continue
      expect(pt[key].toLowerCase(), `room glossary miss on ${key}`).toContain('sala')
    }
    for (const key of keys) {
      expect(pt[key].toLowerCase()).not.toContain('quarto')
    }
  })

  it('renders knock as «solicitação de contato» and opt-in as «ativação voluntária»', () => {
    for (const key of keys) {
      if (en[key].toLowerCase().includes('knock')) {
        // Noun «solicitação» or verb «solicitar» — both glossary-sanctioned.
        expect(pt[key], `knock glossary miss on ${key}`).toMatch(/[Ss]olicit/)
      }
    }
    // Audit I3 — the global marker's tooltip is the `dm.*Mark*` key now
    // (§10.10); the «ativação voluntária» rendering rides with it.
    expect(pt['dm.globalMarkTitle']).toContain('ativação voluntária')
    expect(pt['contact.toggleHint']).toMatch(/^Este canal fica desativado por padrão\./)
  })

  it('keeps the app Settings modal as «Configurações» (with the settings-path arrows intact)', () => {
    expect(pt['common.settings']).toBe('Configurações')
    expect(pt['contact.knockErrorSignalOff']).toBe(
      'O canal global está desativado: ative-o em Configurações → Privacidade.',
    )
    expect(pt['settings.muteDmDialogBody']).toContain('Configurações → Privacidade')
  })

  it('renders password as «senha» and passphrase as «frase secreta» exactly where en does', () => {
    // The flagged task-1 decision, now an invariant: en spells the sealed
    // secret "passphrase" in exactly ONE visible string
    // (`chat.modeLegendSealed`) and "password" everywhere else — including
    // the sealed-room rows themselves. pt mirrors that one-to-one: «frase
    // secreta» appears in exactly one key, every other secret stays
    // «senha», and the pt-PT false friends («palavra-passe», «frase-passe»)
    // are banned.
    const fraseKeys = keys.filter((key) => pt[key].toLowerCase().includes('frase secreta'))
    expect(fraseKeys).toEqual(['chat.modeLegendSealed'])
    for (const key of keys) {
      expect(pt[key].toLowerCase()).not.toContain('palavra-passe')
      expect(pt[key].toLowerCase()).not.toContain('frase-passe')
    }
  })
})

describe('frozen fragments stay verbatim in Portuguese', () => {
  it('keeps no trace of the formerly frozen DmList markers (audit I3, §10.10)', () => {
    // The '(no room)'/'(global)' literals were a spec freeze until audit I3
    // replaced them with the shared DmChannelMark glyphs + these translated
    // strings; the inverted pin guards against the English text sneaking
    // back into the Portuguese dictionary.
    for (const key of keys) {
      expect(pt[key], `frozen marker literal on ${key}`).not.toBe('(no room)')
      expect(pt[key], `frozen marker literal on ${key}`).not.toBe('(global)')
    }
    // The marker strings are real translations, not the English copy.
    expect(pt['dm.manualMarkTitle']).not.toBe(en['dm.manualMarkTitle'])
    expect(pt['dm.globalMarkTitle']).not.toBe(en['dm.globalMarkTitle'])
  })

  it('keeps the gritos — notification prefix and the brand lowercase', () => {
    expect(pt['notifications.dmTitle']).toMatch(/^gritos — /)
    expect(pt['notifications.mentionTitle']).toMatch(/^gritos — /)
    expect(pt['chat.shareTitle']).toMatch(/^Sala #\{name\} no gritos$/)
  })

  it('keeps the zorro-bravo nickname example and the /rooms #name pieces', () => {
    expect(pt['onboarding.nicknamePlaceholder']).toContain('zorro-bravo')
    expect(pt['slash.roomUnreadOne']).toBe('#{name} ({count} não lida)')
    expect(pt['chat.roomFeedLabel']).toBe('Mensagens em #{name}')
  })

  it('keeps the usage-line prefix translated but injects English grammar', () => {
    expect(pt['slash.usageLine']).toBe('Uso: {usage}')
  })
})

describe('register: você everywhere', () => {
  it('has no tu/vós forms in any Portuguese string', () => {
    // Unicode-aware boundaries: \b alone would split "Tuñón" (the
    // copyright line) at the ñ and misfire; \p{L} keeps it a letter.
    const tuForm =
      /(?<![\p{L}])(tu|ti|teu|tua|teus|tuas|contigo|vós|vos|vosso|vossos|vossa|vossas|convosco)(?![\p{L}])/iu
    for (const key of keys) {
      expect(pt[key], `tu/vós form on ${key}`).not.toMatch(tuForm)
    }
  })
})
