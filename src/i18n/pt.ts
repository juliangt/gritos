import type { Translations } from './en'

/**
 * Issue #393 — Portuguese dictionary, compile-pinned to the English keys:
 * `Translations = Record<TranslationKey, string>` makes a missing or extra
 * key a `tsc -b` error, so the three dictionaries can never drift apart.
 * Brazilian Portuguese is the base dialect, phrased to stay neutral for a
 * European reader: BR lexicon where the dialects genuinely diverge
 * (arquivo, usuário, celular, aba, baixar, compartilhar, digitando) and a
 * você register everywhere — no tu, no vós, no heavy regional slang, so a
 * pt-PT reader parses every string. `{placeholder}` tokens move to where
 * Portuguese puts them, never mirroring the English position (the token
 * set per key is enforced by the dictionary-wide sweep in
 * tests/i18nSpanish.test.ts).
 *
 * GLOSSARY — each concept renders ONE way, everywhere (never two synonyms
 * for the same idea):
 *
 *   relay          «relay(s)»       loanword, standard Nostr vocabulary — plural as in
 *                                   English («relays»), never «rastreador»/«repetidor»
 *   peer           «par»            masculine; plural «pares»
 *   room           «sala»           never «quarto»/«canal»
 *   DM             «DM»             masculine loanword in tight/technical copy («abrir
 *                                   um DM», «chave de DM»); full surface names spell
 *                                   «mensagem(ns) direta(s)»
 *   fingerprint    «impressão digital»   feminine — the security-UI term, never
 *                                   «digital» alone or «pegada»
 *   knock          «solicitação de contato»   the verb: «solicitar o contato»
 *   nickname       «apelido»
 *   sidebar        «barra lateral»
 *   unread         «não lida(s)»    the badge, agreeing with «mensagem»
 *   Settings       «Configurações»  the app's modal (→ Configurações → Privacidade);
 *                                   generic configuration (the browser's, the ICE one)
 *                                   is also «configuração/configurações»
 *   remove         «remover»        distinct from dismiss «descartar» and wipe/delete «apagar»
 *   share          «compartilhar»   the BR standard, parsed in PT too («partilhar» avoided)
 *   join / enter   «entrar»         one verb for both (the pt-UI standard: «Entrar»);
 *                                   leave is «sair»
 *   reload         «recarregar»
 *   expiry/TTL     «expiração»      expired: «expirado/expirada»
 *   E2E            «de ponta a ponta»   spelled out in every visible string (the
 *                                   audit-I4 discipline); «DTLS» survives only as a
 *                                   technical parenthetical
 *   transfer       «transferência»  feminine — the card status participles agree with it
 *                                   («Concluída», «Recusada», «Cancelada»)
 *   password       «senha»          the password room's secret
 *   passphrase     «frase secreta»  the sealed room's secret — deliberately NOT
 *                                   «senha», kept distinguishable exactly where en
 *                                   distinguishes them (chat.modeLegendSealed); the
 *                                   sealed input row reuses the password-room keys
 *                                   verbatim, so the field keeps rendering «senha»
 *                                   like en's own copy does
 *   feed           «histórico»      or «mensagens» contextually; the noun "feed" never renders
 *   clipboard      «área de transferência»
 *   file           «arquivo»        BR standard (PT «ficheiro» avoided)
 *   download       «baixar»         BR standard (PT «descarregar» avoided)
 *
 * Register: você everywhere (the informal-brasileiro standard that reads as
 * neutral-polite in Portugal too). Buttons and menu items take the
 * infinitive («Copiar», «Enviar»); imperative help lines address the user
 * in você («Compartilhe o nome da sala…»); system lines keep the perfect
 * aspect consistently («entrou», «foi silenciado»).
 *
 * Privacy/legal nuance over literalness (the issue's explicit gate): the
 * P2P/IP disclosure, the TURN storage notes, the 'stored unencrypted'
 * honesty lines, the panic-wipe copy, the identity-regeneration
 * consequences, the knock/consent wording, the file-transfer warnings and
 * the TOFU fingerprint-change warning translate the MEANING and its weight
 * — a mistranslated disclosure is a privacy problem. Task 2 pins the
 * load-bearing keys verbatim.
 *
 * Frozen fragments stay verbatim in both locales: the `{usage}` grammar
 * ('/nick <name>'), the 'gritos — ' notification prefix, the 'zorro-bravo'
 * and 'fog-still-fox-bold' examples and the '#name' pieces of /rooms
 * output.
 */
export const pt: Translations = {
  // -------------------------------------------------------------------------
  // common — shared verbs/labels reused across surfaces.
  // -------------------------------------------------------------------------

  'common.cancel': 'Cancelar',
  'common.copy': 'Copiar',
  'common.copied': 'Copiado',
  'common.copiedWith': 'Copiado {what}',
  // Auditoria H2 — aviso honesto quando o navegador bloqueia a área de
  // transferência (antes as rotas de cópia engoliam a falha em silêncio).
  'common.copyFailed': 'Falha ao copiar — o navegador bloqueou o acesso à área de transferência.',
  'common.peerCountOne': '{count} par',
  'common.peerCountOther': '{count} pares',
  'common.unreadCountOne': '{count} não lida',
  'common.unreadCountOther': '{count} não lidas',

  'common.continue': 'Continuar',
  'common.join': 'Entrar',
  // Auditoria D17 — rótulo de «ocupado» do botão de entrar do popover:
  // visível com o spinner compartilhado enquanto a entrada corre (as salas
  // com senha pagam aqui a derivação PBKDF2, uma espera que o usuário nota).
  'common.joining': 'Entrando…',
  'common.send': 'Enviar',
  'common.settings': 'Configurações',
  'common.dismissNotice': 'Descartar o aviso',
  // Auditoria I2 — inicial maiúscula (docs/copy-style.md, regra 1).
  'common.encryptedRoomAria': 'Sala criptografada',
  'common.encryptedRoomTitle': 'Sala protegida por senha',
  'common.yourNickname': 'Seu apelido',

  'common.mute': 'Silenciar',
  'common.unmute': 'Deixar de silenciar',
  'common.accept': 'Aceitar',
  'common.decline': 'Recusar',

  /**
   * Audit D2 — the undo toast every mute path shows (message-row inline
   * button, the D1 touch-menu entry, the PeerList menu and its DM-channel
   * confirm). The confirmation names the peer the way its row does
   * (@nickname); the ✕ reuses `common.dismissNotice`.
   */
  'common.mutedToast': '@{nickname} silenciado',
  'common.undo': 'Desfazer',

  'common.ttlSelectLabel': 'Expiração da mensagem',
  'common.noExpiryLabel': 'Sem expiração',
  'common.ttl30Seconds': '30 segundos',
  'common.ttl5Minutes': '5 minutos',
  'common.ttl1Hour': '1 hora',

  // Audit D7 (P1) — chip de expiração armada no composer: visível junto ao
  // select enquanto há uma expiração escolhida; {choice} reutiliza o MESMO
  // rótulo da opção escolhida (chaves common.ttl*), e a ✕ devolve o select
  // ao valor padrão («Sem expiração»).
  'common.ttlChipLabel': 'Expiração: {choice}',
  'common.ttlChipDismiss': 'Remover a expiração da mensagem',

  'common.reactionAdd': 'Reagir',
  'common.reactionBar': 'Reações rápidas',
  'common.reactionsRow': 'Reações',
  'common.reactQuickPick': 'Reagir com {emo}',
  'common.messageActions': 'Ações da mensagem',

  // Auditoria D13 — nome acessível/tooltip da ação de cópia da linha e sua
  // entrada no menu de toque: copia a fonte markdown do corpo da mensagem;
  // o par de avisos common.copied/common.copyFailed confirma o resultado.
  'common.copyMessage': 'Copiar a mensagem',

  // Issue #388 (tarefa 2) — as ações de resposta: a ação da linha (botão da
  // barra flutuante E entrada do menu de toque, o molde de
  // common.reactionAdd: uma chave para ambas as superfícies), o nome
  // acessível com contexto completo do chip de prévia do compositor (o chip
  // só mostra o fragmento de texto simples truncado) e a ✕ do chip.
  'common.replyAction': 'Responder',
  'common.replyChipLabel': 'Respondendo a {nick}: {excerpt}',
  'common.replyChipDismiss': 'Cancelar a resposta',

  'common.updateAvailable': 'Nova versão disponível',
  'common.updateReload': 'Recarregar',
  'common.updateToastDismiss': 'Descartar o aviso',
  'common.updateToastLabel': 'Nova versão do app',

  // -------------------------------------------------------------------------
  // settings — the settings modal: Network-tab validation (RF-07), the
  // TURN/P2P storage & exposure disclosures (#30/#35), the mute list (#95),
  // the history-gossip consent (#102) and the join-form texts (RF-02/RF-05).
  // -------------------------------------------------------------------------

  'settings.trackerError': 'As URLs dos relays devem começar com wss://',
  'settings.iceError': 'Os servidores ICE devem começar com stun: ou turn:',
  'settings.maxRoomsError': 'O limite de salas ativas deve estar entre 1 e 6.',

  // Issue #288 — as novas recusas de cadastro de relay: uma linha honesta
  // por cada razão de `validateRelayEntry` salvo `malformed` (que conserva
  // o texto da regra wss:// de `settings.trackerError`). Exibidas através
  // de `relayEntryErrorText` (settings/messages.ts); {max} é MAX_RELAYS
  // (validateSettings) — um parâmetro, nunca texto fixo.
  'settings.relayErrorNotAllowed':
    'As URLs dos relays não podem incluir um #fragmento nem uma parte usuário:senha.',
  'settings.relayErrorLegacyTracker':
    'Esse endereço não é um relay Nostr: pertence à antiga rede BitTorrent.',
  'settings.relayErrorDuplicate': 'Esse relay já está na sua lista.',
  'settings.relayErrorFull': 'Você pode adicionar até {max} relays.',

  'settings.emptyTrackersHint': 'Lista vazia: são usados os relays Nostr padrão do Trystero.',
  'settings.emptyIceHint': 'Lista vazia: é usada a configuração ICE padrão do Trystero.',
  'settings.reconnectNote': 'As alterações de rede são aplicadas quando as salas se reconectam.',

  'settings.turnCredentialStorageHint':
    'As credenciais TURN são armazenadas sem criptografia neste navegador.',
  'settings.turnCredentialMemoryHint':
    'As credenciais TURN ficam apenas na memória e se perdem quando a aba é fechada.',
  'settings.turnCredentialAtRestNote':
    'As credenciais TURN são armazenadas sem criptografia neste navegador. Elas são configuradas na aba Rede; desative lá a opção «Lembrar as credenciais TURN neste navegador» para que permaneçam apenas na memória da sessão.',

  'settings.p2pDisclosure':
    'As conexões são P2P: quem compartilhar uma sala com você pode ver seu endereço IP.',
  'settings.p2pIpExposureNote':
    'As conexões são P2P por design: quem compartilhar uma sala com você pode ver seu endereço IP, e configurar TURN não o oculta dos pares (o navegador continua anunciando seu endereço público). Quem opera relays vê metadados de conexão com menos detalhe: seu IP, identificadores opacos e instantes de conexão.',

  /**
   * Audit E5 — the Privacy-tab "Your identity" section: the user's own
   * fingerprint in the spaced 8×4 display form with a Copy button. It is
   * NOT gated behind the Global-DM opt-in (or any other setting) — the
   * identity belongs to the user, so it renders unconditionally and can be
   * shared for verification without first enabling the global-DM channel.
   */
  /** The section heading. */
  'settings.identityHeading': 'Sua identidade',
  /** The one-line helper under the heading: why the fingerprint matters. */
  'settings.identityShareHint': 'Compartilhe-a para que outras pessoas possam verificar suas mensagens.',

  'settings.muteAuthorAction': 'Silenciar @{nickname}',
  'settings.muteDmDialogTitle': 'Silenciar o par',
  'settings.muteDmDialogBody':
    'Você tem uma conversa direta aberta com este par: ao silenciá-lo, as mensagens de sala dele param de chegar até você e as mensagens diretas serão ignoradas. Você pode desfazer isso em Configurações → Privacidade. Continuar?',

  'settings.mutedPeersHeading': 'Pares silenciados',
  'settings.mutedPeersHint':
    'Esses pares não podem enviar mensagens de sala nem mensagens diretas a você. Uma entrada só é adicionada a partir da impressão digital verificada de um par — a derivada das chaves anunciadas por ele —, nunca de uma autodeclarada, de modo que um par cujas chaves não foram recebidas não pode ser silenciado. O apelido só é mostrado se você o silenciou nesta sessão.',
  'settings.emptyMutedPeers': 'Você não silenciou nenhum par.',
  'settings.unmutePeerAction': 'Deixar de silenciar {identifier}',

  'settings.shareHistoryLabel': 'Compartilhar meu histórico recente com quem chegar tarde',
  'settings.shareHistoryHint':
    'Somente se você ativar, quem entrar tarde em uma sala e pedir explicitamente pode receber até as últimas 50 mensagens de chat que esta aba mantém na memória. Nada é armazenado nem enviado sem uma solicitação; em salas com senha, os corpos viajam re-selados com a chave da sala, de modo que só alguém que a conheça possa lê-los.',

  /**
   * Issue #405 (tarefa 1) — o portão de aceitação de DMs, o toggle da aba
   * Privacidade com a forma do toggle do canal global. A dica sob o rótulo
   * nomeia a opção ATUAL das duas (`dmPolicyOption*`); a divulgação longa é
   * texto de confiança load-bearing (fixado verbatim nas suítes es/pt): o
   * que é um contato, o descarte silencioso da primeira DM de sala de um
   * desconhecido, as respostas que sempre chegam nas conversas que você
   * abriu, o conjunto de contatos limitado à sessão (o portão rearmeia ao
   * recarregar) e o consentimento de solicitações + os DMs manuais intactos.
   */
  'settings.dmPolicyLabel': 'Mensagens diretas',
  'settings.dmPolicyOptionEveryone': 'Todos',
  'settings.dmPolicyOptionContacts': 'Apenas contatos verificados e aceitos',
  'settings.dmPolicyHint':
    'Com apenas contatos, a primeira mensagem direta de um par que compartilhe uma sala com você é descartada em silêncio, a menos que seja um contato: alguém cuja impressão digital você verificou com a marca ✓, alguém cuja solicitação de contato você aceitou nesta sessão, ou qualquer pessoa com quem você já tenha uma conversa aberta — as respostas nas conversas que você iniciou sempre chegam. Os contatos são lembrados apenas nesta sessão: após recarregar, as primeiras mensagens voltam a ser bloqueadas até que suas conversas sejam restabelecidas. As solicitações do canal global mantêm seu cartão de consentimento, e os DMs manuais não são afetados.',

  'settings.historyAskLabel': 'Pedir mensagens recentes',
  'settings.historyAskText': 'Pedir as últimas mensagens à sala?',
  // Auditoria I2 — a recusa usa o verbo compartilhado `common.decline`
  // («Recusar»), não um «Não» pelado (docs/copy-style.md, regra 2).
  'settings.historyAskConfirm': 'Pedir',
  'settings.historyAskDismiss': 'Recusar',

  // Issue #347 (tarefa 3) — as linhas transitórias do lado que pede, sobre
  // um pedido aceito, no espaço do cartão descartado: a linha de pedido em
  // curso (reticências, docs/copy-style.md regra 6) e o resultado honesto
  // quando nenhum par respondeu dentro da janela local de 10 s. Puremente
  // local — sem mudança de protocolo, o orçamento de 1/min intacto.
  'settings.historyAskAsking': 'Pedindo as mensagens recentes à sala…',
  'settings.historyAskNobodyShared': 'Ninguém compartilhou mensagens recentes',

  // Issue #347 (tarefa 2) — o cartão de consentimento do lado receptor, no
  // mesmo espaço do histórico que o cartão de pedido de cima: um `hist-req`
  // validado que chegou com o interruptor shareHistory desligado (o padrão).
  // Três ações — responder só a este pedido, adotar o consentimento
  // permanente (o interruptor de Privacidade) e responder, ou ignorar (não
  // responde nada); o cartão nunca responde por conta própria nem compartilha
  // nada automaticamente.
  'settings.historyShareAskLabel': 'Pedido recebido de mensagens recentes',
  'settings.historyShareAskText': '{nickname} pede as mensagens recentes',
  'settings.historyShareAskOnce': 'Compartilhar uma vez',
  'settings.historyShareAskAlways': 'Compartilhar sempre',
  'settings.historyShareAskIgnore': 'Ignorar',

  'settings.invalidRoomName':
    'Apenas letras minúsculas, números, hífens e sublinhados (1–32 caracteres)',
  // Issue #313, task 7 — the ONE Private statement, single-sourced: the join
  // popover and the onboarding RoomPicker render this same key.
  'settings.encryptedRoomHint':
    'Apenas pessoas com a senha encontram esta sala; as mensagens viajam criptografadas e o nome dela nunca é salvo neste navegador.',
  'settings.emptyRoomPassword': 'Digite uma senha para a sala criptografada',

  // Phase 3 — the inline literals of the modal itself and its tabs. The
  // modal label/heading render the shared `common.settings` wording.

  'settings.closeAria': 'Fechar as configurações',
  'settings.changeNicknameLabel': 'Alterar o apelido',
  'settings.saveNickname': 'Salvar o apelido',
  'settings.sectionsAria': 'Seções das configurações',
  'settings.tabGeneral': 'Geral',
  'settings.tabNetwork': 'Rede',
  'settings.tabPrivacy': 'Privacidade',
  'settings.tabAppearance': 'Aparência',
  'settings.tabAbout': 'Sobre',
  // Auditoria F2 — o cabeçalho da seção «Perfil» da aba Aparência, sobre o
  // editor de apelido que se mudou para cá da tira superior das configurações.
  'settings.profileHeading': 'Perfil',

  /**
   * Audit F1 — Privacy-tab section headings: the tab groups into titled
   * sections instead of a wall of ungrouped toggles and muted notes.
   */
  'settings.notificationsHeading': 'Notificações',
  'settings.networkExposureHeading': 'Exposição de rede',
  'settings.localDataHeading': 'Dados neste dispositivo',
  'settings.dangerZoneHeading': 'Zona de risco',
  // Auditoria F1 — o controle de divulgação recolhido: as divulgações longas
  // ficam completas atrás de um <details>/<summary> nativo «Ler mais».
  'settings.readMore': 'Ler mais',
  /**
   * Issue #411 — o tópico curto nomeado no summary de cada disclosure
   * recolhido da aba Privacidade («Ler mais: <tópico>»), para que linhas
   * recolhidas adjacentes se distingam antes de abri-las. Oito tópicos, um
   * por Disclosure.
   */
  'settings.disclosureMutedRules': 'Como funciona a lista de silenciados',
  'settings.disclosureHistoryShare': 'O que compartilhar o histórico abrange',
  'settings.disclosureGlobalDm': 'O que o canal de DM global expõe',
  'settings.disclosureDmPolicy': 'Quem pode enviar mensagens diretas',
  'settings.disclosureP2pIp': 'O que os pares da sala podem ver',
  'settings.disclosureTurnAtRest': 'Credenciais TURN neste dispositivo',
  'settings.disclosureIdentityAtRest': 'Sua chave de identidade neste dispositivo',
  'settings.disclosureTransportReset': 'O que a redefinição de identidade de transporte apaga',

  'settings.notificationsLabel': 'Notificações da área de trabalho',
  'settings.allowNotifications': 'Permitir notificações',
  'settings.permissionGranted': 'Permissão concedida.',
  'settings.permissionDefault': 'Permissão não solicitada.',
  // Auditoria F6 — você: o aviso continua honesto e agora diz ONDE olhar
  // (o cadeado ou o ícone de configurações do site na barra de endereço, a
  // via que todos os navegadores expõem para permissões por site). Sem
  // link externo de propósito: URLs `chrome://`/`about:` não podem ser
  // abertas de uma página e os links profundos das páginas de suporte
  // apodrecem e dependem do idioma.
  'settings.permissionDenied':
    'Permissão negada. Abra o cadeado ou o ícone de configurações do site na barra de endereço e permita as notificações lá.',
  'settings.permissionUnsupported': 'Seu navegador não suporta notificações.',
  'settings.rememberRoomsLabel': 'Lembrar as salas recentes',

  'settings.identityKeyAtRestNote':
    'Sua chave privada é armazenada criptografada neste navegador: a chave que a descriptografa vive no IndexedDB e nada viaja pela rede. Mesmo assim, se algo comprometer totalmente esta origem (uma extensão maliciosa, um malware no seu computador), poderá usar essa chave para se passar por você.',
  /**
   * Privacy tab — the degraded-storage notice (issue #155): shown only
   * while the persisted identity record holds the private key UNENCRYPTED.
   */
  'settings.identityPlaintextNotice':
    'Neste momento sua chave privada está armazenada SEM CRIPTOGRAFIA neste navegador: o armazenamento criptografado (IndexedDB) não estava disponível na última vez em que ela foi salva, de modo que um comprometimento total desta origem poderia lê-la. O app a criptografará novamente automaticamente na próxima vez que iniciar com o armazenamento do navegador funcionando.',
  'settings.regenerateHint':
    'Gere um novo par de chaves ECDH: sua impressão digital mudará para todos os seus pares.',
  'settings.regenerateIdentity': 'Regenerar a identidade',
  'settings.regenerateDialogBody':
    'Um novo par de chaves será gerado: sua impressão digital mudará e os canais de DM com seus pares deixarão de corresponder. Continuar?',
  'settings.regenerateConfirm': 'Regenerar',
  // Audit H5 — busy label while regeneration runs (D17 idiom).
  'settings.regeneratingBusy': 'Regenerando…',

  /**
   * Privacy tab — the transport-identity reset (issue #154): distinct from
   * "Regenerate identity" (the ECDH key behind your fingerprint) and from
   * the panic button (everything).
   */
  'settings.transportIdentityNote':
    'A camada P2P mantém neste navegador uma chave de assinatura de transporte que pode persistir entre visitas. Redefini-la apaga essa chave e recarrega o app: as salas e o canal de sinalização verão você como um par novo. Seu apelido e sua impressão digital não são afetados.',
  'settings.transportIdentityAction': 'Redefinir a identidade de transporte',
  'settings.transportIdentityDialogBody':
    'A chave de assinatura de transporte armazenada neste navegador será apagada e o app será recarregado: as salas e o canal de sinalização verão você como um par novo. Continuar?',
  'settings.transportIdentityConfirm': 'Redefinir',
  // Audit H5 — busy label while the record clears, before the reload.
  'settings.transportResetBusy': 'Redefinindo…',

  'settings.autoJoinLobbyLabel': 'Entrar automaticamente em #lobby ao iniciar',
  'settings.customTrackersHeading': 'Relays personalizados',
  'settings.addTracker': 'Adicionar relay',
  'settings.trackerRowLabel': 'Relay {index}',
  'settings.removeTrackerRowLabel': 'Remover o relay {index}',
  'settings.removeTrackerTitle': 'Remover o relay',

  // Issue #291 (R7) — o interruptor de modo direto de Configurações → Rede,
  // abaixo da lista de relays (ambos respondem a «quais relays estou
  // usando»). A ajuda enuncia o custo honesto do modo; a dica de bloqueio
  // substitui o editor da lista e o controle de reconexão enquanto o modo
  // está ativo.
  'settings.directModeLabel': 'Modo direto (apenas P2P)',
  'settings.directModeHint':
    'Desconecta todos os relays. As conversas atuais continuam entre pares; ninguém novo pode encontrar você até que o desative.',
  'settings.directModeLockedHint': 'Desative o modo direto para editar a lista de relays.',

  // Issue #295 — a seção de status ao vivo de Configurações → Rede (a
  // tarefa 5 a renderiza): o título da seção sob a lista de relays e o
  // vocabulário das linhas por relay (um socket estacionado ou ausente
  // aparece como «offline»). As linhas por sala REUTILIZAM as chaves
  // `chat.link*`, e a ação de conexão manual do banner reutiliza o atalho
  // existente do banner: sem duplicatas aqui.
  'settings.liveStatusTitle': 'Status em tempo real',
  'settings.relayRowOpen': 'conectado',
  'settings.relayRowClosed': 'offline',
  // Issue #295 (task 5) — the muted per-room handshake-failure count (the
  // `…One`/`…Other` tPlural convention; diagnostics, not alarm). "handshake"
  // stays the technical loanword, matching the banner copy's register.
  'settings.handshakeFailuresCountOne': '{count} falha de handshake',
  'settings.handshakeFailuresCountOther': '{count} falhas de handshake',

  // Issue #321 (task 3) — o interruptor do painel flutuante de estatísticas,
  // em Configurações → Geral desde a tarefa 1 de #342. A ajuda descreve o
  // widget com honestidade: uma leitura local das estatísticas da própria
  // sessão — contagens e tamanhos, nunca conteúdo de mensagens — sem
  // nenhum efeito de rede; desligado significa desligado (R4).
  'settings.statsHudLabel': 'Estatísticas',
  'settings.statsHudHint':
    'Mostra um pequeno painel na tela com as estatísticas em tempo real desta sessão: relays, pares, latência, mensagens, arquivos e bytes. É apenas uma leitura local — não envia nada e mostra contagens, nunca o conteúdo das mensagens.',

  // Issue #320 (task 5) — o seletor de qualidade de chamada de Configurações
  // → Rede (a preferência manual de nível). Os rótulos dos quatro níveis
  // REUTILIZAM as chaves `call.quality.*` existentes (sem duplicar); só o
  // «Auto» tem palavra própria aqui.
  'settings.callQualityLabel': 'Qualidade da chamada',
  'settings.callQualityAuto': 'Auto',
  'settings.callQualityHelp': 'O Auto adapta a qualidade à sua conexão.',

  // Número 400 (tarefa 4) — a seção pré-chamada «Dispositivos de mídia» de
  // Configurações → Rede, junto ao seletor de qualidade. A dica declara a
  // semântica honesta: esta superfície só PREFERE (a escolha vale para a
  // próxima captura) e o popover «Dispositivos» em chamada é o caminho ao
  // vivo. Os rótulos dos seletores e de todas as opções REUTILIZAM as chaves
  // `call.device.*` (sem duplicar).
  'settings.mediaDevicesTitle': 'Dispositivos de mídia',
  'settings.mediaDevicesHint':
    'Vale para a sua próxima chamada. Você também pode trocar de dispositivo durante uma chamada pelos controles da chamada.',

  'settings.iceServersHeading': 'Servidores ICE (STUN/TURN)',
  'settings.stunOption': 'STUN',
  'settings.turnOption': 'TURN',
  'settings.addIceServer': 'Adicionar servidor ICE',
  'settings.iceTypeRowLabel': 'Tipo de servidor ICE {index}',
  'settings.iceUrlRowLabel': 'URL do servidor ICE {index}',
  'settings.removeIceRowLabel': 'Remover o servidor ICE {index}',
  'settings.removeIceTitle': 'Remover o servidor ICE',
  'settings.turnUsernameLabel': 'Usuário TURN {index}',
  'settings.turnPasswordLabel': 'Senha TURN {index}',
  'settings.turnUsernamePlaceholder': 'usuário',
  'settings.turnPasswordPlaceholder': 'senha',
  'settings.rememberTurnCredentialsLabel': 'Lembrar as credenciais TURN neste navegador',

  'settings.maxActiveRoomsLabel': 'Limite de salas ativas',
  'settings.reconnectAll': 'Reconectar tudo',
  // Audit H5 — busy label while the leave→rejoin sweep runs (D17 idiom).
  'settings.reconnectingBusy': 'Reconectando…',
  // Audit F3 — the reconnect-all confirmation and the pending-changes
  // notice for uncommitted draft edits while live.
  'settings.reconnectConfirm': 'Reconectar',
  'settings.reconnectConfirmBody':
    'Isto encerrará todas as conexões ativas e reconectará com as novas configurações. Continuar?',
  'settings.pendingChangesNotice': 'Alterações pendentes — reconecte para aplicá-las.',

  'settings.themeLabel': 'Tema',
  'settings.themeLight': 'Claro',
  'settings.themeDark': 'Escuro',
  'settings.themeSystem': 'Sistema',
  'settings.collapseSidebarLabel': 'Recolher a barra lateral ao iniciar',

  // Audit C10 — the text-size radio group: labels only; the persisted
  // TextSizeChoice VALUES 's'/'m'/'l' are data, never translated.
  'settings.textSizeLabel': 'Tamanho do texto',
  'settings.textSizeSmall': 'Pequeno',
  'settings.textSizeMedium': 'Médio',
  'settings.textSizeLarge': 'Grande',

  // Auditoria D15 — o grupo de radios da tecla Enter do composer
  // (Configurações → Aparência): só rótulos; os valores persistidos
  // ComposerEnterChoice ('send'/'newline') são dados, nunca se traduzem.
  'settings.composerEnterLabel': 'Tecla Enter',
  'settings.composerEnterSend': 'Enviar a mensagem',
  'settings.composerEnterNewline': 'Inserir uma quebra de linha',

  // Issue #119/#393 — o seletor de idioma da interface: só o rótulo e a
  // opção «Automático» se traduzem; 'English'/'Español'/'Português' são
  // endônimos literais em todos os idiomas (sempre aparecem na própria
  // língua).
  'settings.languageLabel': 'Idioma',
  'settings.languageAuto': 'Automático',

  // Auditoria J3 — a entrada de instalação dentro do app (Configurações →
  // Aparência), visível só enquanto existe um `beforeinstallprompt`
  // capturado: o botão lança o diálogo nativo de instalação; a dica nomeia
  // o que instalar traz — janela e ícone próprios — e nada mais (sem
  // promessas de funcionar offline). A interface do próprio navegador
  // continua sendo o recurso quando o evento não dispara.
  'settings.installApp': 'Instalar o app',
  'settings.installAppHint':
    'Ele abre em uma janela própria e com um ícone próprio, como um app nativo.',

  // -------------------------------------------------------------------------
  // about — the About tab of the settings modal (issue #289, task 3): the
  // philosophy, the honest limits, the library catalogue rendered from
  // components/about/aboutCatalog.ts and the license notice. The
  // `about.lib*Role` keys are named by the catalogue's plain `roleKey`
  // strings — they must match it exactly.
  // -------------------------------------------------------------------------

  /** Philosophy — six claim-sized rows; the wording never claims more than
   * the README does. */
  'about.philosophyHeading': 'O que é o gritos',
  'about.principleNoServerTitle': 'Sem servidor',
  'about.principleNoServer':
    'O pacote estático é todo o app — ninguém se interpõe entre as pessoas que conversam.',
  'about.principleNoAccountsTitle': 'Sem contas',
  'about.principleNoAccounts':
    'A identidade é um par de chaves gerado no seu navegador e um apelido.',
  'about.principleEphemeralTitle': 'Efêmero',
  'about.principleEphemeral':
    'As mensagens vivem na memória e desaparecem quando as abas se fecham.',
  'about.principleEncryptedTitle': 'Criptografado',
  'about.principleEncrypted':
    'Transporte criptografado de navegador a navegador, além de criptografia de ponta a ponta para salas com senha e mensagens diretas.',
  'about.principleOpenWebTitle': 'Web aberta',
  'about.principleOpenWeb':
    'Construído sobre WebRTC, Web Crypto e service workers: instalável, sem loja de aplicativos.',
  'about.principleOpenSourceTitle': 'Código aberto',
  'about.principleOpenSource':
    'Sob a licença MIT, apoiado em bibliotecas mantidas por outras pessoas.',

  /** Honest limits — each trade-off stated plainly, with its own document
   * link beside it. */
  'about.limitsHeading': 'Limites honestos',
  'about.limitRelays':
    'Os pares se conhecem através de relays Nostr públicos de terceiros: eles nunca transportam o conteúdo das mensagens, mas quem opera os relays vê seu endereço IP e quando você entra.',
  'about.limitMeshSize':
    'Uma sala fica confortável até cerca de 15 pares — cada pessoa nova multiplica a malha completa.',
  'about.limitNoOffline':
    'Sem entrega offline: uma aba fechada é uma conversa encerrada, e nada é guardado para depois.',
  'about.limitNotPostQuantum':
    'As mensagens diretas ainda não são pós-quânticas: um futuro computador quântico poderia descriptografar as sessões gravadas hoje.',
  'about.limitLinkSecurity': 'Ler o modelo de segurança',
  'about.limitLinkLimits': 'Ler as limitações conhecidas',

  /** Libraries — two real tables over the catalogue scopes (shipped vs
   * build tooling): column headers, the not-shipped intro and the one-line
   * roles. */
  'about.librariesHeading': 'Bibliotecas',
  'about.librariesRuntimeHeading': 'No app',
  'about.librariesBuildHeading': 'Compilação e desenvolvimento',
  'about.librariesBuildIntro':
    'Estas compilam e verificam o pacote — nunca rodam no seu navegador.',
  'about.libColumnLibrary': 'Biblioteca',
  'about.libColumnVersion': 'Versão',
  'about.libColumnRole': 'O que faz aqui',
  'about.libColumnCopyright': 'Licença e copyright',
  'about.libColumnLicense': 'Licença',

  /** The shipped libraries' roles (runtime scope, catalogue order). */
  'about.libReactRole': 'Renderiza a interface.',
  'about.libReactDomRole': 'Conecta o React ao DOM do navegador.',
  'about.libSchedulerRole': 'Agenda o trabalho de renderização que o React lhe entrega.',
  'about.libZustandRole': 'Guarda o estado do app em pequenas stores separadas.',
  'about.libTrysteroRole':
    'Apresenta os pares através de relays Nostr públicos e sustenta as salas WebRTC.',
  'about.libTrysteroCoreRole': 'O motor par a par sob a estratégia Nostr.',
  'about.libNobleSecp256k1Role': 'Assina os eventos Nostr (assinaturas Schnorr sobre secp256k1).',
  'about.libQrcodeGeneratorRole': 'Produz as matrizes QR de convite.',
  'about.libJsqrRole': 'Decodifica o QR de verificação a partir dos quadros da câmera.',

  /** The build and development tooling's roles (build scope, catalogue
   * order; the About tab does not render these — but every key still
   * resolves, so a catalogue rename cannot point at dead copy). */
  'about.libViteRole': 'Compila o pacote de produção.',
  'about.libVitePluginReactRole': 'Ensina ao bundler o fast refresh do React.',
  'about.libTypescriptRole': 'Verifica os tipos do código.',
  'about.libTailwindcssRole': 'Gera os estilos utilitários.',
  'about.libTailwindcssViteRole': 'Integra o Tailwind à compilação.',
  'about.libEsbuildRole': 'Transpila e minifica o código durante a compilação.',
  'about.libVitestRole': 'Executa a suíte de testes.',
  'about.libTestingLibraryReactRole': 'Renderiza os componentes sob teste.',
  'about.libTestingLibraryJestDomRole': 'Fornece os matchers de DOM com os quais os testes verificam.',
  'about.libJsdomRole': 'Simula um navegador para os testes.',
  'about.libEslintRole': 'Analisa o código (lint).',
  'about.libTypescriptEslintRole': 'Traz regras de TypeScript ao linter.',
  'about.libEslintPluginReactHooksRole': 'Faz cumprir as regras dos hooks do React.',
  'about.libEslintPluginReactRefreshRole': 'Valida os limites do fast refresh.',
  'about.libGlobalsRole': 'Fornece as variáveis globais do ambiente contra as quais o linter verifica.',
  'about.libPrettierRole': 'Formata o código.',
  'about.libTypesReactRole': 'Definições de tipos do React.',
  'about.libTypesReactDomRole': 'Definições de tipos do react-dom.',

  /** Build identity (issue #384) — the facts vite.config.ts bakes from git.
   * Only the labels translate: the values are raw facts. «commit» stays the
   * loanword, the git-vocabulary standard (the «relay» glossary pattern). */
  'about.buildHeading': 'Esta compilação',
  'about.buildVersionLabel': 'Versão implantada',
  'about.buildCommitLabel': 'Commit',

  /** License notice — the shared permission text renders verbatim from the
   * catalogue (`MIT_PERMISSION_TEXT`); only the intro and gritos' own line
   * translate. Since issue #392 the intro states the one Apache-2.0
   * exception (jsqr) honestly instead of claiming an all-MIT bundle. */
  'about.licenseHeading': 'Licença',
  'about.licenseIntro':
    'Toda biblioteca acima viaja no pacote sob a licença MIT, com uma exceção: o leitor de QR (jsqr) viaja sob a licença Apache-2.0. Ambas as concessões são impressas abaixo.',
  'about.licenseOwnLine':
    'O próprio gritos é distribuído sob a licença MIT — Copyright (c) 2026 Julián Garcia Tuñón.',

  /** Project links — the three base URLs, each with a discernible name. */
  'about.linksHeading': 'Links do projeto',
  'about.linksRepository': 'Repositório de código',
  'about.linksSecurity': 'Política de segurança',
  'about.linksLicense': 'Licença',

  // -------------------------------------------------------------------------
  // chat — the chat header/composer: the §10.3 connection-status templates,
  // the network banners (RNF-07, issue #43, issue #125) and the password-room
  // not-found status (§10.3/RF-05).
  // -------------------------------------------------------------------------

  // Auditoria H4 — a linha visível vai primeiro no humano; o detalhe
  // técnico («nos relays Nostr») vive no tooltip do ponto de status
  // (`chat.statusSearchingDetail`), a um passo do mouse.
  'chat.searchingStatus': 'Procurando pessoas…',
  'chat.connectingStatusOne': '{count} pessoa encontrada — conectando…',
  'chat.connectingStatusOther': '{count} pessoas encontradas — conectando…',
  // O contador conta as OUTRAS pessoas da sala: «com você» o mantém
  // honesto («N pessoas aqui» se leria incluindo o usuário local).
  'chat.connectedStatusOne': 'Conectado · {count} pessoa com você',
  'chat.connectedStatusOther': 'Conectado · {count} pessoas com você',

  // Auditoria I1 — «relays» é o ÚNICO termo de descoberta visível: coincide
  // com a linha de status («relays Nostr») e com os rótulos da aba Rede de
  // Configurações («Relays personalizados» / «Adicionar relay»), para que a
  // instrução continue seguível.
  'chat.networkErrorBanner':
    'Não é possível alcançar a rede que ajuda as pessoas a encontrar esta sala — verifique sua conexão ou configure relays alternativos nas Configurações.',

  'chat.peerlessHint': 'Ainda não há ninguém aqui — a sala pode estar vazia',

  // Auditoria H4 — tooltip do ponto de status em `searching` simples: o
  // detalhe técnico que a linha visível deixou de fora sobrevive aqui, a
  // pedido. O estado sem pares o substitui por `chat.peerlessHint`.
  'chat.statusSearchingDetail': 'Procurando pessoas nos relays Nostr…',

  'chat.insecureContextBanner':
    'Não foi possível conectar — WebRTC e criptografia exigem HTTPS ou localhost (contexto não seguro). Consulte o README para servir o app por HTTPS.',

  // Issue #291 — os indicadores do modo direto (as tarefas 4–5 os
  // renderizam): o chip do cabeçalho enquanto o modo estaciona os relays
  // e o banner sereno e neutro de «par perdido» que substitui o banner
  // vermelho de rede enquanto o modo está ativo e a sala ativa fica sem
  // pares (R5: uma desconexão escolhida pelo usuário nunca é um erro de
  // rede), com sua ação de reativação.
  'chat.directChip': 'Direto',
  'chat.directChipAria': 'Modo direto: relays desconectados. Você conversa apenas com seus pares atuais.',
  'chat.directPeerLostBanner':
    'Modo direto: os relays estão desligados e ninguém está conectado. Reative os relays para encontrar pessoas novamente.',
  'chat.directPeerLostReenable': 'Reativar relays',

  // Issue #295 — a copy do diagnóstico de rede (as tarefas 4–5 a
  // renderizam): o fato de transporte por sala junto à linha de status do
  // cabeçalho, o fragmento de bloqueio do ponto (`statusIceBlocked`, com a
  // forma de spinner conservada) e seu tooltip (`iceBlockedTooltip`), as
  // duas variantes serenas do banner discriminadas pela flag `turnConfigured`
  // da biblioteca (R8: trazida, não inferida) e a ação de adicionar TURN do
  // banner. A ação de conexão manual reutiliza o atalho existente do banner.
  'chat.linkDirect': 'P2P direto',
  'chat.linkRelay': 'via TURN',
  'chat.linkMixed': 'direto + TURN',
  'chat.statusIceBlocked': 'as tentativas de conexão falham',
  'chat.iceBlockedTooltip':
    'Pessoas são encontradas, mas as conexões continuam falhando — sua rede pode estar bloqueando o P2P direto (CGNAT ou firewall).',
  'chat.iceBlockedBannerNoTurn':
    'Pessoas estão sendo encontradas, mas as conexões continuam falhando — sua rede pode estar bloqueando o P2P direto (CGNAT ou um firewall corporativo). Adicionar um servidor TURN geralmente resolve.',
  'chat.iceBlockedBannerWithTurn':
    'Pessoas estão sendo encontradas, mas as conexões continuam falhando — verifique as URLs e as credenciais do seu servidor TURN em Configurações → Rede.',
  'chat.iceBlockedAddTurn': 'Adicionar um servidor TURN',

  // Issue #301 — o fragmento de reconexão silenciosa: enquanto uma sala
  // `searching` mantém a flag de recuperação de rede (`netRecovering`, o
  // navegador disparou `offline`), o ponto conserva seu spinner — ainda
  // está tentando — e troca seu nome acessível por `statusNetRecovering`
  // com a frase honesta do tooltip (`netRecoveringTooltip`).
  'chat.statusNetRecovering': 'Reconectando…',
  'chat.netRecoveringTooltip':
    'Sua conexão caiu ou mudou — o gritos volta a verificar esta sala automaticamente assim que ela retornar.',

  // Issue #386 (task 3) — the room-mode convergence hint: one calm sentence
  // naming the FACT only, no protocol details — the iceBlocked copy's
  // register. `modeMismatchDismiss` is the dismiss button's accessible name.
  'chat.modeMismatchBanner':
    'Alguém entrou de um modo de sala incompatível. Esta pessoa foi bloqueada por sua segurança.',
  'chat.modeMismatchDismiss': 'Descartar o aviso de modo de sala incompatível',

  // Issue #386 (task 6) — the persistent chat-header mode badge. The visible
  // word follows the join popover's segments verbatim (Pública/Privada reuse
  // onboarding.roomModePublic/roomModePrivate; Selada is
  // sidebar.sealedRoomLabel), so no surface renames a mode. Copy notes: no
  // «swarm» in visible strings (audit I4); the mode words stay apart —
  // privada = criptografada (the settings.encryptedRoomHint family),
  // selada = selada (the sidebar.sealedRoomHint family).
  'chat.modeBadgePublic': 'Pública',
  'chat.modeBadgePrivate': 'Privada',
  'chat.modeBadgeSealed': 'Selada',
  'chat.modeBadgePublicTitle': 'Qualquer pessoa que saiba ou adivinhe o nome pode entrar na sala.',
  'chat.modeBadgePrivateTitle':
    'As mensagens viajam criptografadas sob uma senha — apenas as pessoas que a digitaram podem lê-las.',
  'chat.modeBadgeSealedTitle':
    'A sala é encontrada pelo nome; as mensagens permanecem seladas sob a senha.',

  // Issue #396 (task 3) — the persistent one-line mode legend under the
  // header: each sentence names the mode AND states its honest meaning. The
  // pt voice keeps «sala» everywhere, «senha» for the private secret and the
  // glossary's «frase secreta» for the sealed one (en spells the sealed
  // secret «passphrase» exactly here); estar for the sealed state.
  'chat.modeLegendPublic':
    'Esta sala é pública: qualquer pessoa que saiba ou adivinhe o nome pode entrar.',
  'chat.modeLegendPrivate':
    'Esta sala é privada: as mensagens viajam criptografadas sob a senha — apenas as pessoas que a digitaram podem lê-las.',
  'chat.modeLegendSealed':
    'Esta sala está selada: é encontrada pelo nome; as mensagens permanecem seladas sob a frase secreta.',

  // Número 389 (tarefa 2) — prefixo marcador da linha de tópico de sessão no
  // cabeçalho de sala (linha de status como a legenda de modo acima, mesmo
  // registro calmo). O TEXTO do tópico é conteúdo de pares: aparece verbatim,
  // sem tradução, e viaja íntegro no title e no nome acessível para que o
  // truncamento não perca nada. Só salas (tópicos são conceito de sala;
  // DmHeader não o renderiza).
  'chat.topicLabel': 'Tópico:',

  // Phase 3 — the header/composer inline chrome.

  'chat.toggleSidebarAria': 'Mostrar ou ocultar a barra lateral',
  'chat.toggleSidebarTitle': 'Mostrar ou ocultar a barra lateral (Ctrl/Cmd+B)',

  // Número 425 (tarefa 5) — painel/gaveta contextual de participantes.
  'chat.participantsToggleAria': 'Participantes ({count})',
  'chat.participantsPanelLabel': 'Participantes',
  'chat.participantsCloseAria': 'Fechar participantes',

  // Auditoria E2 — o trocador compacto de salas do cabeçalho, visível só
  // com a barra lateral recolhida no desktop: o nome acessível e o tooltip
  // do gatilho (o total não lido é acrescentado ao renderizar através do
  // par de plural compartilhado `common.unreadCount`), o rótulo acessível
  // do menu e seu estado vazio.
  'chat.switcherTriggerAria': 'Trocar de sala ou de mensagem direta',
  'chat.switcherMenuLabel': 'Salas e mensagens diretas',
  'chat.switcherEmpty':
    'Ainda não há salas nem mensagens diretas abertas — entre em uma pela barra lateral (Ctrl/Cmd+B).',

  /**
   * Auditoria E3 — o trocador rápido de Ctrl/Cmd+K: o nome acessível do
   * diálogo, o nome acessível e o placeholder do campo de filtro e o estado
   * vazio sem correspondências ({query} traz o texto recortado). Sem nada
   * aberto, o estado vazio reutiliza `chat.switcherEmpty`.
   */
  'chat.quickSwitcherLabel': 'Troca rápida',
  'chat.quickSwitcherInputAria': 'Filtrar salas e mensagens diretas',
  'chat.quickSwitcherPlaceholder': 'Filtrar salas e mensagens…',
  'chat.quickSwitcherNoMatch': 'Nenhuma sala ou mensagem corresponde a "{query}"',

  'chat.shareRoomAria': 'Compartilhar a sala',
  'chat.shareTitle': 'Sala #{name} no gritos',
  'chat.linkCopied': 'Link copiado',

  'chat.statusSearching': 'procurando pessoas',
  // Audit H1 — StatusDot accessible name while a peerless room stays
  // `searching` (the issue #125 hint latched): the "may be empty" nuance
  // rides the dot's title/accessible name.
  'chat.statusSearchingPeerless': 'procurando pessoas — a sala pode estar vazia',
  'chat.statusConnected': 'conectado',
  // Audit H4 — generic dot label; the header's error dot carries the full
  // §10.3 sentence through `errorDetail` instead.
  'chat.statusError': 'problema de conexão',
  // Audit E1 — the visible header status line while a public room sits in
  // the `error` state: a SHORT label.
  'chat.statusErrorShort': 'Problema de conexão',

  // Audit D12/D13 — see the en dictionary: the queued hint and the Markdown
  // placeholder advertising were removed with their renders; the composer
  // keeps its accessible names, the placeholder and the newline helper.
  'chat.composerLabel': 'Mensagem',
  'chat.messageAria': 'Escrever uma mensagem',
  'chat.messagePlaceholder': 'Mensagem…',
  // Auditoria D15 — a linha auxiliar do composer no modo Enter 'newline':
  // nomeia as vias de envio (Ctrl/Cmd+Enter, mais o botão Enviar sempre
  // visível) que substituem o Enter simples.
  'chat.enterNewlineHint': 'Ctrl/Cmd+Enter envia · Shift+Enter adiciona uma quebra de linha',

  // Issue #346 (tarefa 2) — a ajuda flutuante de Markdown do composer: o
  // botão da barra auxiliar (nome acessível e tooltip com a mesma frase) e
  // o rótulo acessível do painel (não modal). As oito chaves de linha
  // traduzem SÓ a descrição do efeito: a coluna de sintaxe fica como texto
  // markdown literal (é justamente o que se ensina).
  'chat.markdownHelpToggle': 'Ajuda do Markdown',
  'chat.markdownHelpPanelLabel': 'Formatação Markdown',
  'chat.markdownHelpBold': 'Texto em negrito',
  'chat.markdownHelpItalic': 'Texto em itálico',
  'chat.markdownHelpCode': 'Código em linha',
  'chat.markdownHelpFence': 'Bloco de código, mantido literal',
  'chat.markdownHelpLink': 'Link (apenas http/https)',
  'chat.markdownHelpAutolink': 'Uma URL solta se torna um link',
  'chat.markdownHelpMention': 'Destaca essa pessoa',
  'chat.markdownHelpBreak': 'Começa uma nova linha',

  // Issue #349 (task 2) — the composer's collapsible TTL picker: the
  // wording reuses the revealed select's own `common.ttlSelectLabel`
  // vocabulary, so the trigger and the control it opens can never disagree.
  'chat.ttlToggle': 'Expiração da mensagem',

  // Auditoria D13 — nome acessível do popup de menções do composer (o
  // segundo listbox em linha: o padrão do popup de comandos sobre o roster
  // da conversa — os pares da sala ou o par do DM; nunca o apelido próprio).
  'chat.mentionPopupLabel': 'Sugestões de menções',

  // Audit D14 — accessible name and tooltip of a code block's copy button.
  'chat.copyCode': 'Copiar o código',

  'chat.joinWithPasswordLabel': 'Entrar com senha',
  'chat.passwordJoinPrompt': 'Se a sala tiver senha, entre com ela:',

  // Issue #294 — the sealed-room deep-link copy (Task 5 renders these): the
  // prompt shown BEFORE any connection when a flagged (&s=1) share link
  // opens, and the dismissible inline hint for a wrong-password join (the
  // join succeeds — the swarm is public by design — so the hint stays calm
  // and never reads as a blocking error). The passphrase row reuses the
  // password-room keys verbatim, so the secret spoken here keeps the row's
  // own word («senha»), like en's own copy.
  'chat.sealedDeepLinkPrompt':
    'As mensagens desta sala estão seladas: digite a senha da sala para entrar e lê-las.',
  'chat.sealedWrongPassphraseHint':
    'Sua senha não está abrindo as mensagens seladas: verifique-a e digite-a novamente.',

  // Issue #386 (task 4, GAP B) — o aviso de ramo público para um link
  // '#room' só com nome: o link nunca carrega a senha (RF-05), de modo que
  // a entrada cai no ramo público mesmo quando o remetente pensava em uma
  // sala privada. Uma frase serena que enuncia o fato e a saída ({name}
  // traz o nome vinculado normalizado por RF-02, a interpolação de
  // `chat.roomFeedLabel`).
  'chat.linkedPublicJoinBanner':
    'Você entrou em #{name} como sala pública. Se você esperava uma sala privada (com senha), abra o formulário de entrada com senha abaixo.',
  'chat.linkedPublicJoinOpenForm': 'Formulário de entrada com senha',
  'chat.linkedPublicJoinDismiss': 'Descartar o aviso de sala pública',

  // Issue #396 (task 2) — o aviso de coexistência do mesmo nome: uma entrada
  // COM chave (senha ou selada) se resolveu enquanto seguia ativa uma sala
  // pública do mesmo nome, de modo que a sessão tem duas salas cujas linhas
  // da barra lateral se leem igual ({mode} reutiliza a palavra do distintivo
  // de cabeçalho `chat.modeBadge*` para a sala com chave ativa). «Sair»
  // como `sidebar.leaveRoom`.
  'chat.sameNameTwinBanner':
    'Você está em duas salas chamadas #{name}: esta é {mode}; a outra é a pública em que você entrou antes.',
  'chat.sameNameTwinLeave': 'Sair da sala pública #{name}',
  'chat.sameNameTwinLeaveAria': 'Sair da sala pública #{name}',
  'chat.sameNameTwinDismiss': 'Descartar o aviso de salas com o mesmo nome',

  'chat.roomFeedLabel': 'Mensagens em #{name}',

  // Audit E9 — the empty-layout state is actionable: this muted hint sits
  // above a «Entrar em uma sala» primary CTA and the suggested rooms as
  // direct-join buttons. Touch-appropriate on purpose: no keyboard-shortcut
  // references.
  'chat.noActiveRoomHint':
    'Ainda não há sala ativa. Escolha uma sala sugerida ou entre em uma pelo nome.',
  'chat.noActiveRoomJoinCta': 'Entrar em uma sala',
  'chat.sidebarDrawerLabel': 'Barra lateral',

  'chat.sidebarDrawerClose': 'Fechar a barra lateral',

  'chat.networkStatusAria': 'Status da rede',
  'chat.openSettings': 'Abrir as configurações',

  'chat.receiptDelivered': 'entregue',
  'chat.receiptPending': 'enviada, confirmação pendente',

  // Issue #298 (RF-04) — o marcador apagado de um DM próprio cuja janela de
  // confirmação venceu sem recebê-lo: o ✓ segue (a mensagem SAIU) e
  // `receiptUnconfirmed` é o fragmento em minúsculas junto a ele;
  // `receiptUnconfirmedAria` é o aria-label e title do span: enviada mas
  // nunca confirmada, nem erro nem perda.
  'chat.receiptUnconfirmed': 'não confirmada',
  'chat.receiptUnconfirmedAria': 'Enviada — ainda não confirmada',

  // Issue #388 (tarefa 4) — a linha de citação de uma resposta (MessageItem,
  // acima do corpo): `quoteGoTo` é o nome acessível e o tooltip do botão
  // que salta para a mensagem original (só enquanto ela seguir na janela do
  // feed), e `quoteUnavailable` é a linha honesta para uma resposta que
  // perdeu o original E o seu excerto — em minúsculas, como a família das
  // confirmações.
  'chat.quoteGoTo': 'Ir para a mensagem respondida',
  'chat.quoteUnavailable': 'a mensagem original já não está disponível',

  // -------------------------------------------------------------------------
  // feed — system lines, separators and empty states (RF-03/RF-06, §10.4).
  // Local-only lines (mute, separators) never travel over the wire. System
  // lines keep the perfect aspect consistently across the surface.
  // -------------------------------------------------------------------------

  'feed.fifoSeparator': '— mensagens anteriores descartadas —',
  'feed.expiredSeparatorOne': '— {count} mensagem expirada —',
  'feed.expiredSeparatorOther': '— {count} mensagens expiradas —',
  'feed.recoveredSeparator': '— mensagens recuperadas dos pares —',
  // Issue #153 — rótulo visível de procedência em cada linha recuperada:
  // o `from`/`nick` de uma linha reproduzida é o que o par que a compartilha
  // declara, de modo que a marca impede que uma atribuição falsificada
  // passe por linha ordinária do par nomeado.
  'feed.recoveredRowBadge': 'recuperado',
  'feed.recoveredRowNote':
    'Reproduzida do histórico compartilhado por um par: a atribuição de autoria não está verificada',

  // Audit D7 (P1) — dica do temporizador nas linhas com `expiresAt`:
  // aria-label e title (tooltip) da marca, com a hora local absoluta da
  // expiração (o mesmo formato HH:MM da hora da linha; sem contagem
  // regressiva). O ícone é o TimerIcon aria-hidden.
  'feed.ttlRowHint': 'Desaparece às {time}',

  // Audit D9 (P2) — pending marker of an own queued message: `queuedLabel`
  // is the muted visible text next to the hollow clock glyph; `queuedAria`
  // is the aria-label and title of the marker span, distinct from the
  // labels of the ✓ receipt.
  'feed.queuedLabel': 'Na fila',
  'feed.queuedAria': 'Na fila — ainda não enviada',

  // Issue #405 (task 4) — the DM variant of the per-row sealed badge
  // (MessageItem): aria-label and title over the aria-hidden lock glyph.
  // DM rows speak the E2EE fact; the room variants reuse the room-header
  // mode badge tooltips verbatim (chat.modeBadgePrivateTitle / SealedTitle),
  // no wording fork; public-room rows carry no badge. Wording aligned with
  // the files.encStateSealed family, minus the trailing period (a badge
  // label, not a sentence).
  'feed.sealedRowDm': 'Criptografado de ponta a ponta',

  // Audit H1 — the empty room reads as a calm narrative, not a problem.
  'feed.emptyRoom':
    'Você é a primeira pessoa aqui — compartilhe o nome da sala para que outras pessoas entrem.',
  // Audit D11 — the room empty-state block's discovery sentence and its
  // two CTAs (the header's share/QR seam).
  'feed.emptyRoomDiscovery':
    'O gritos não tem servidor — qualquer pessoa que abrir o link desta sala entra diretamente.',
  'feed.emptyRoomShareCta': 'Compartilhar link',
  'feed.emptyRoomQrCta': 'Ver código QR',
  'feed.emptyDm': 'Ainda não há mensagens. Escreva a primeira.',
  'feed.emptyDmList': 'Ainda não há mensagens diretas. Abra o menu de um par para iniciar uma.',
  'feed.emptyRecents': 'Ainda não há salas recentes.',

  'feed.joinLine': '— {nickname} entrou —',
  'feed.leaveLine': '— {nickname} saiu —',

  'feed.muteLine': '@{nickname} foi silenciado',
  'feed.unmuteLine': '@{nickname} não está mais silenciado',

  'feed.typingOne': '{nickname} está digitando…',
  'feed.typingOther': '{count} pessoas estão digitando…',

  'feed.newMessagesOne': '↓ {count} mensagem nova',
  'feed.newMessagesOther': '↓ {count} mensagens novas',

  /**
   * Audit D6 (P2) — day-separator labels between rows of different local
   * calendar days. The short month names follow the CLDR Portuguese set
   * (three letters; setembro shortens to «set»).
   */
  'feed.dayToday': 'Hoje',
  'feed.dayYesterday': 'Ontem',
  /** Audit D6 — short month names for day-separator dates ('5 dez'). */
  'feed.monthJan': 'jan',
  'feed.monthFeb': 'fev',
  'feed.monthMar': 'mar',
  'feed.monthApr': 'abr',
  'feed.monthMay': 'mai',
  'feed.monthJun': 'jun',
  'feed.monthJul': 'jul',
  'feed.monthAug': 'ago',
  'feed.monthSep': 'set',
  'feed.monthOct': 'out',
  'feed.monthNov': 'nov',
  'feed.monthDec': 'dez',

  /**
   * Audit D6 (P2) — the unread divider rendered before the first unread row
   * of a feed opened with unread > 0.
   */
  'feed.unreadDivider': 'Novas mensagens',

  'feed.encryptedPlaceholder': '🔒 mensagem criptografada',

  // -------------------------------------------------------------------------
  // dm — direct-message surfaces (RF-04, TOFU/#22, compat gates #93/#298).
  // -------------------------------------------------------------------------

  'dm.peerDisconnected': 'O par se desconectou',
  // Issue #93 (§12.1) — frozen wording, quoted verbatim in docs/spec.md.
  'dm.legacyPeer': 'Este par usa uma versão anterior sem DMs criptografados por sessão',
  // Issue #298 task 4 (§12.1) — the OTHER blocked compat state: the peer's
  // app announces a DM format foreign to ours; the way out is theirs
  // (reload or update). Você, per docs/copy-style.md rule 8.
  'dm.incompatiblePeer':
    'Este par usa um app desatualizado que não consegue abrir nossos DMs — peça para ele recarregar ou atualizar.',
  // Issue #405 (tarefa 3) — o alvo frio que anuncia o portão de contatos: a
  // mensagem seria descartada em silêncio, então o compositor bloqueia e
  // nomeia as entradas REAIS (a aceitação da sua solicitação de contato,
  // uma verificação, ou uma conversa de sala em que a pessoa responda).
  // Você, per docs/copy-style.md rule 8.
  'dm.gatedPeer':
    'Este par só aceita mensagens diretas de seus contatos aceitos — abra um canal antes (a aceitação da sua solicitação de contato, uma verificação ou uma conversa de sala em que a pessoa responda).',
  // Auditoria G2 (#267) — a impressão digital verificada; desde #348 é o
  // TOOLTIP da marca ✓ na linha da impressão digital, não uma linha
  // renderizada. O aviso de chave trocada sempre ganha.
  'dm.verifiedNotice': 'Você marcou esta impressão digital como verificada',
  // Auditoria G2 (#267) — o controle «Marcar como verificada» (cabeçalho
  // DM). Desde #348 é o ✓ de ícone na linha da impressão digital: esta
  // chave segue sendo o nome acessível do controle (a ação), enquanto a
  // guia de comparação vive em `dm.markVerifiedHint`, seu tooltip.
  'dm.markVerified': 'Marcar como verificada',
  // Issue #348 (tarefa 1, RF-04) — o tooltip do controle de verificação: a
  // guia de comparação que era uma linha de aviso sempre visível.
  'dm.markVerifiedHint':
    'Marque esta impressão digital como verificada após compará-la com a do seu contato.',
  'dm.verifiedAria': 'Impressão digital verificada',
  'dm.disconnectedHint':
    'No momento você não compartilha nenhuma sala com este par. Reabra esta conversa quando os dois estiverem novamente em uma sala compartilhada, ou inicie um DM manual.',
  'dm.manualDmAction': 'Iniciar um DM manual',
  'dm.keyChangedWarning': '⚠ A impressão digital mudou desde sua última verificação',
  'dm.keyChangedHint':
    'O par pode ter reinstalado o app ou pode ser uma suplantação: verifique a identidade por outro canal antes de voltar a confiar nele.',
  'dm.feedLabel': 'Mensagens diretas com {peerNick}',

  // Phase 3 — the peer menu (PeerList) and the DmList disconnected chrome.

  'dm.directMessageAction': 'Mensagem direta',
  'dm.copyFingerprint': 'Copiar a impressão digital',
  'dm.fingerprintCopied': 'Impressão digital copiada.',
  'dm.peerDisconnectedHistory': 'O par se desconectou — o histórico permanece',

  // Auditoria I3 (§10.10) — os marcadores de DmList: os literais congelados
  // '(no room)' (manual, §12.2) e '(global)' (global, §12.5) viraram os
  // glifos compartilhados de DmChannelMark com estas strings traduzidas. A
  // chave Aria nomeia a marca para leitores de tela; a chave Title é o
  // tooltip com a frase completa.
  'dm.manualMarkAria': 'DM manual — sem sala compartilhada',
  'dm.manualMarkTitle':
    'Sem sala compartilhada — conversa direta criada manualmente por meio de um convite',
  'dm.globalMarkAria': 'Canal de DM global — sem sala compartilhada',
  'dm.globalMarkTitle':
    'Sem sala compartilhada — conversa direta aberta por impressão digital através do canal global (ativação voluntária)',

  // -------------------------------------------------------------------------
  // dm.qrVerify — o modal de verificação por QR em dois painéis (issue #392,
  // tarefa 2): a checagem fora de banda em que ambos os lados mostram e
  // escaneiam o código de contato do outro. A confiança é redigida no nível
  // das divulgações de privacidade — a linha de processamento local é fixada
  // verbatim em tests/qrVerifyModal.
  // -------------------------------------------------------------------------

  /** Nome acessível do diálogo E título visível — ambos nomeiam o par. */
  'dm.qrVerify.dialogLabel': 'Verificar {nick} com um código QR',
  /** Nome acessível do ✕ (Esc e o fundo são os outros fechamentos). */
  'dm.qrVerify.closeAria': 'Fechar o diálogo de verificação',

  // A entrada no cabeçalho do DM (issue #392, tarefa 3): o nome acessível
  // enuncia a AÇÃO (o molde de dm.markVerified); o tooltip traz a orientação
  // do ritual — mostrar e escanear ambos os códigos pessoalmente; a
  // correspondência marca a impressão digital (a mesma promessa da orientação
  // de comparação, agora com a câmera).
  /** Nome acessível da entrada da linha de impressão digital (a ação). */
  'dm.qrVerify.entryAria': 'Verificar com um código QR',
  /** Tooltip da entrada — a orientação do ritual. */
  'dm.qrVerify.entryHint':
    'Mostre seu código QR e escaneie o do seu contato pessoalmente — quando as impressões digitais correspondem, o escaneamento as marca como verificadas.',

  // Painel «este é você»: meu QR de contato + a impressão digital espaçada
  // como alternativa a olho nu.
  'dm.qrVerify.showHeading': 'Este é você',
  /** A nota do QR: qualquer app de câmera serve — não precisa do gritos. */
  'dm.qrVerify.showNote':
    'Qualquer app de câmera pode ler este código — a impressão digital abaixo é a mesma identidade, escrita para comparar a olho.',

  // Painel «escaneie o dele»: câmera após gesto explícito e estados honestos.
  'dm.qrVerify.scanHeading': 'Escaneie seu contato',
  'dm.qrVerify.scanHint': 'Peça ao seu contato para abrir este mesmo diálogo e mostrar o código dele.',
  /** O botão de gesto explícito — a câmera nunca inicia ao abrir. */
  'dm.qrVerify.startButton': 'Iniciar câmera',
  /** Estados em andamento do escaneamento (reticências, regra 6). */
  'dm.qrVerify.startingNote': 'Iniciando a câmera…',
  'dm.qrVerify.scanningNow': 'Procurando um código de contato do gritos…',
  /** Nome acessível da pré-visualização ao vivo. */
  'dm.qrVerify.videoLabel': 'Pré-visualização da câmera — aponte para o código QR do seu contato',
  /** Um QR estranho (não gritos): calma, não terminal — a câmera continua. */
  'dm.qrVerify.foreignNotice': 'Este QR não é um código de contato do gritos — aponte a câmera para o código do seu contato.',
  /** Confiança (fixada verbatim nos três idiomas): processamento só local. */
  'dm.qrVerify.localProcessingNote':
    'A câmera funciona localmente — os quadros são decodificados neste dispositivo e nunca são enviados.',

  // A correspondência: o sucesso segue visível até fechar (o fechamento
  // automático é assunto do pai — o modal informa, o pai acende o ✓).
  'dm.qrVerify.matchTitle': 'Verificada — a impressão digital corresponde',
  'dm.qrVerify.matchNote':
    'A impressão digital que você escaneou corresponde à fixada para esta conversa.',

  // A divergência: tom de orientação da mudança de chave. Ambas as impressões
  // digitais aparecem na forma espaçada; a promessa é que NADA foi alterado.
  'dm.qrVerify.mismatchTitle': 'A impressão digital escaneada não corresponde',
  'dm.qrVerify.mismatchExplain':
    'Pode ser outra identidade ou uma tentativa de interceptação. Nada foi alterado: a impressão digital fixada para esta conversa continua como estava.',
  'dm.qrVerify.scannedLabel': 'Escaneada',
  'dm.qrVerify.pinnedLabel': 'Fixada',

  // Estados de erro honestos — cada um uma linha visível no painel, nunca um
  // alerta do navegador.
  'dm.qrVerify.errorDenied':
    'O acesso à câmera foi negado. Você pode permiti-lo nas configurações do site do seu navegador e tentar novamente.',
  'dm.qrVerify.errorNoCamera':
    'Nenhuma câmera foi encontrada neste dispositivo. Você ainda pode verificar comparando as impressões digitais a olho.',
  'dm.qrVerify.errorUnavailable':
    'O escaneamento não está disponível neste dispositivo: o decodificador QR não está funcionando. Você ainda pode verificar comparando as impressões digitais a olho.',
  'dm.qrVerify.errorCameraFailed':
    'Não foi possível iniciar a câmera. Feche outros apps que possam estar usando a câmera e tente novamente.',

  // -------------------------------------------------------------------------
  // sidebar — the sidebar sections (RF-02/RF-06, §10.1): room lists, the
  // peers section, the DM list and the join-by-name form.
  // -------------------------------------------------------------------------

  // Botão de acesso à troca rápida no topo da barra lateral.
  'sidebar.quickSearch': 'Busca rápida…',

  // Auditoria I2 — sem colchetes; prefixo «+ » e inicial maiúscula, como os
  // irmãos «+ Convite» / «+ Contato» (docs/copy-style.md, regra 3).
  'sidebar.joinEntry': '+ Entrar',

  'sidebar.activeRoomsLabel': 'Salas ativas',
  'sidebar.activeHeading': 'Ativas',
  'sidebar.emptyActive': 'Ainda não há salas ativas.',
  'sidebar.suggestedRoomsLabel': 'Salas sugeridas',
  'sidebar.suggestedHeading': 'Sugeridas',
  // Audit E10 — the Suggested section's disclosure and the growing-list
  // filter (label + placeholder; the ellipsis follows copy-style rule 6).
  'sidebar.suggestedToggleAria': 'Mostrar ou ocultar as salas sugeridas',
  'sidebar.roomSearchAria': 'Filtrar salas',
  'sidebar.roomSearchPlaceholder': 'Filtrar salas…',
  'sidebar.roomSearchEmpty': 'Nenhuma sala corresponde a "{query}"',
  'sidebar.recentRoomsLabel': 'Salas recentes',
  'sidebar.recentHeading': 'Recentes',
  'sidebar.leaveRoom': 'Sair de {name}',
  // Audit B7 — ConfirmDialog shown by the RoomList when the ✕ targets a
  // room that still holds messages (leaving destroys its in-memory history
  // with no undo).
  'sidebar.leaveConfirmTitle': 'Sair de {name}?',
  'sidebar.leaveConfirmBody':
    'Esta sala tem mensagens: ao sair, o histórico dela é apagado deste dispositivo. Você poderá entrar novamente mais tarde, mas as mensagens terão sido perdidas.',

  'sidebar.peersSectionLabel': 'Pares',
  'sidebar.peerCountOne': 'Par ({count})',
  'sidebar.peerCountOther': 'Pares ({count})',
  'sidebar.emptyPeers': 'Ainda não há pares. Compartilhe o nome da sala para que outras pessoas entrem.',
  // Audit A8 — per-peer latency band names (LatencyMark): the textual state
  // paired with the shape/color mark in the accessible name.
  'sidebar.latencyGood': 'boa latência',
  'sidebar.latencyMid': 'latência regular',
  'sidebar.latencyPoor': 'latência ruim',
  'sidebar.latencyNone': 'sem dados de latência',
  'sidebar.fingerprintChangedAria': 'impressão digital alterada',
  'sidebar.peerActionsLabel': 'Ações para {nickname}',
  'sidebar.peerDisconnectedAria': 'par desconectado',

  'sidebar.dmSectionLabel': 'Mensagens diretas',

  // Auditoria E4 — o pé de identidade: nome aria/título do gatilho ⋯ e
  // nome acessível do menu de conta (uma só redação). As entradas
  // reutilizam `common.settings` e `dm.copyFingerprint`.
  'sidebar.accountActionsLabel': 'Conta e configurações',

  'sidebar.joinByNameLabel': 'Entrar por nome',
  'sidebar.roomNameAria': 'Nome da sala',
  'sidebar.roomNamePlaceholder': 'nome-da-sala',
  'sidebar.joinPreview': 'Você entrará em',
  // Issue #294 (task 5) — the checkbox became the SegmentedControl's
  // Private segment; the Sealed segment is `sidebar.sealedRoomLabel`.
  'sidebar.roomPasswordAria': 'Senha da sala',
  'sidebar.roomPasswordPlaceholder': 'Senha da sala',
  // Auditoria G8 — o botão olho de mostrar/ocultar a senha: o nome
  // acessível (e o tooltip) enuncia a AÇÃO do toque e muda com a
  // visibilidade do campo.
  'sidebar.showPasswordAria': 'Mostrar senha',
  'sidebar.hidePasswordAria': 'Ocultar senha',

  // Issue #294 — the sealed room (the third join kind: the link finds the
  // room, the messages travel sealed under a password that never travels):
  // the mode label (open decision 3: «Selada»), the honest picker hint and
  // THE load-bearing disclosure — sealed ≠ hidden: presence, nickname,
  // join/leave, typing and IP stay visible to anyone in the swarm; only
  // message content, files and recovered history are sealed. The
  // passphrase row reuses the password-room keys above without re-wording
  // (settings.encryptedRoomHint does NOT carry over: its first clause is
  // the password room's promise and is false in this mode).
  'sidebar.sealedRoomLabel': 'Selada',
  'sidebar.sealedRoomHint':
    'O link ou o nome encontra a sala; as mensagens permanecem seladas sob uma senha que nunca viaja.',
  'sidebar.sealedMetadataNote':
    'Uma sala selada não é oculta: quem tem o link (ou adivinha o nome) vê seu apelido, quando você entra ou sai, quando você digita e seu endereço IP — apenas as mensagens, os arquivos e o histórico recuperado permanecem selados.',
  'sidebar.sealedShareCaveat':
    'O link não contém senha: quem o abrir terá que digitar a senha da sala para ler as mensagens.',

  // Auditoria E7 (RF-02) — ao alcançar o limite de salas ativas, o popover
  // oferece a troca em um só passo abaixo do aviso: a linha de ajuda nomeia
  // a sala pendente ({name} é um token de protocolo já normalizado, daí o
  // '#' colado ao placeholder), cada linha de sala ativa traz o botão «Sair
  // e entrar» (verbo primeiro, docs/copy-style.md, regra 2) e seu nome
  // acessível nomeia AMBAS as salas.
  'sidebar.leaveJoinHint': 'Saia de uma das suas salas ativas para entrar em #{name}:',
  'sidebar.leaveJoin': 'Sair e entrar',
  'sidebar.leaveJoinAria': 'Sair da sala {room} e entrar em {name}',
  'sidebar.leaveJoinBusy': 'Saindo e entrando…',

  // -------------------------------------------------------------------------
  // slash — slash-command docs and local feedback/error lines (issue #99).
  // Feedback lines are local-only (never sent over the wire). The help lines
  // address the user in você; the `{usage}` strings ('/nick <name>') stay
  // English grammar in every locale: they are the parser's protocol-shaped
  // grammar tokens, not prose.
  // -------------------------------------------------------------------------

  'slash.helpLabel': 'Comandos de barra',
  'slash.helpTitle': 'Comandos',
  'slash.helpEscapeHint':
    'Para enviar um texto que comece por "/", preceda-o com uma barra invertida: \\/oi envia "/oi".',

  /**
   * Auditoria E3 — o bloco de atalhos de teclado do overlay de /help. As
   * combinações de teclas são texto literal em todos os idiomas (o nome de
   * uma tecla não é prosa); só as descrições se traduzem. A descrição da
   * combinação de pânico cita o rótulo do botão de apagar e carrega a
   * propriedade de segurança: o atalho só ABRE a cadeia de dupla
   * confirmação — o apagamento em si continua exigindo as duas confirmações.
   */
  'slash.helpShortcutsTitle': 'Atalhos de teclado',
  'slash.shortcutSidebarKey': 'Ctrl/Cmd+B',
  'slash.shortcutSidebarDesc': 'Mostrar ou ocultar a barra lateral',
  'slash.shortcutSwitcherKey': 'Ctrl/Cmd+K',
  'slash.shortcutSwitcherDesc':
    'Abrir a troca rápida e pular para qualquer sala ou mensagem direta aberta',
  'slash.shortcutCycleKey': 'Alt+↑/↓',
  'slash.shortcutCycleDesc': 'Circular pelas suas salas abertas',
  'slash.shortcutPanicKey': 'Ctrl/Cmd+Shift+P',
  'slash.shortcutPanicDesc':
    'Abrir a dupla confirmação de «Apagar tudo e sair» — o apagamento em si continua exigindo as duas confirmações',

  'slash.clearDialogTitle': 'Limpar o histórico local',
  'slash.clearDialogBody':
    'As mensagens desta sala serão apagadas apenas do seu navegador. A conexão não é fechada e seus pares mantêm o histórico. Continuar?',
  'slash.clearDialogConfirm': 'Limpar',

  'slash.popupLabel': 'Sugestões de comandos',

  'slash.unknownCommand': 'Comando desconhecido — /help',
  'slash.noActiveRoom': 'Não há sala ativa.',

  'slash.nicknameChanged': 'Apelido alterado para "{nickname}"',

  'slash.activeRooms': 'Salas ativas: {rooms}',
  'slash.roomUnreadOne': '#{name} ({count} não lida)',
  'slash.roomUnreadOther': '#{name} ({count} não lidas)',
  'slash.noActiveRooms': 'Não há salas ativas.',

  'slash.dmPeerNotFound': 'Ninguém entre seus pares se chama "{nickname}".',
  'slash.dmAmbiguous':
    'Vários pares se chamam "{nickname}": abra a conversa pela lista de pares.',
  // Número 389 — erro de /topic: o tópico excede o limite do protocolo
  // (TOPIC_MAX_LENGTH) após remover os espaços das pontas.
  'slash.topicTooLong': 'O tópico é longo demais (200 caracteres no máximo).',

  'slash.usageLine': 'Uso: {usage}',
  'slash.errorWithUsage': '{error} {usage}',

  // The v1 command set's one-line help texts (issue #99). Rendered by the
  // /help overlay and the composer's slash popup straight from
  // SLASH_COMMANDS (getter-backed, live locale).
  'slash.nickHelp':
    'Muda seu apelido (2–24 caracteres: letras, números, espaços, hífens e sublinhados).',
  'slash.roomHelp': 'Entra em uma sala pelo nome (normalizado para minúsculas com hífens).',
  'slash.dmHelp': 'Abre uma conversa direta criptografada com um par.',
  'slash.meHelp': 'Envia uma ação: exibida em itálico como "* apelido ação".',
  'slash.topicHelp':
    'Define a linha de tópico exibida no cabeçalho da sala (200 caracteres no máximo); execute sem texto para limpá-la.',
  'slash.roomsHelp': 'Lista as salas ativas e o número de mensagens não lidas de cada uma.',
  'slash.clearHelp': 'Limpa o histórico local desta sala (apenas o seu navegador).',
  'slash.leaveHelp': 'Sai da sala ativa.',
  'slash.helpHelp': 'Mostra esta lista de comandos.',

  // -------------------------------------------------------------------------
  // files — P2P file transfer UI (issue #103, §12.4).
  // -------------------------------------------------------------------------

  'files.attachLabel': 'Anexar um arquivo',
  'files.attachButton': 'Anexar',
  'files.dialogLabel': 'Enviar um arquivo',
  'files.pickLabel': 'Escolha um arquivo…',
  'files.recipientLabel': 'Destinatário',
  'files.recipientDm': 'Destinatário: {peerNick}',

  // Auditoria I4 — o aviso honesto vai primeiro em linguagem plana («não
  // viajará protegido de ponta a ponta»); DTLS fica como parêntese técnico.
  'files.encNoticeRoom':
    'Ele será criptografado com a chave da sala: apenas alguém com a senha poderá lê-lo.',
  'files.encNoticeDm': 'Ele será criptografado de ponta a ponta com a chave de DM desta conversa.',
  'files.encWarningPublic':
    'Sala pública: este arquivo não viajará protegido de ponta a ponta. Ele viaja apenas com a criptografia padrão da conexão (DTLS).',

  'files.encStateSealed': 'Criptografado de ponta a ponta.',
  'files.encStateClear':
    'Sem criptografia de ponta a ponta — apenas a criptografia padrão da conexão (DTLS).',

  'files.sendButton': 'Enviar arquivo',

  'files.noPeers': 'Sem pares conectados: não há destinatário para a oferta.',
  'files.unknownMime': 'tipo desconhecido',

  'files.refusalUnknownRoom': 'A sala não está mais conectada: não é possível enviar o arquivo.',
  'files.refusalNotConnected': 'Sem conexão: não foi possível enviar a oferta.',
  'files.refusalPeerNotInRoom': 'O destinatário não está conectado à sala.',
  'files.refusalInvalidFile': 'O arquivo não é válido.',
  'files.refusalFileTooBig': 'O arquivo excede o limite de 20 MB.',
  'files.refusalNameRequired': 'O nome do arquivo não é válido.',
  'files.refusalConcurrencyCap':
    'O destinatário já tem 3 transferências em andamento: espere uma terminar.',
  'files.refusalDmKeyUnavailable': 'Sem chave de DM disponível: o arquivo nunca viaja sem criptografia.',
  'files.refusalKeyResolutionFailed': 'Não foi possível resolver a chave de criptografia: nada foi enviado.',

  'files.cardsRegionLabel': 'Transferências de arquivos',
  'files.cardLabel': 'Transferência de {fileName}',
  'files.cardLabelWithPeer': 'Transferência de {fileName} com {peerNick}',

  'files.offerText': '{peerNick} quer enviar um arquivo para você:',
  'files.offerPending': 'Oferta enviada: aguardando o par aceitá-la.',

  // Issue #299 (task 3) — a linha do hash do conteúdo: rótulo do cartão de
  // consentimento e do diálogo pré-envio (o valor aparece truncado, em
  // monoespaçada, junto a um botão Copiar cujo clipboard e tooltip levam os
  // 64 caracteres completos) e o aviso de verificação do cartão concluído.
  // Honestidade R4: o hash prova integridade e permite comparar fora de
  // banda; nunca afirma segurança nem autenticidade.
  'files.hashLabel': 'Hash do conteúdo (SHA-256)',
  'files.copyHash': 'Copiar o hash',
  'files.hashVerified': 'Hash verificado',
  'files.hashVerifiedAria':
    'Hash verificado: o conteúdo recebido corresponde ao hash anunciado na oferta.',

  'files.progressSending': 'Enviando…',
  'files.progressReceiving': 'Recebendo…',
  'files.progressLabel': 'Progresso da transferência',
  // Auditoria G6 — unidades legíveis na linha de progresso: porcentagem e
  // bytes transferidos/total (a contagem de chunks fica nos valores aria da
  // barra, onde pertence a unidade honesta da §12.4).
  'files.progressDetail': '{percent}% · {transferred} de {total}',

  // The terminal states agree with «transferência» (the card's subject).
  'files.done': 'Concluída',
  'files.rejected': 'Recusada',
  'files.aborted': 'Cancelada',

  'files.failureStall': 'Falhou: a transferência travou.',
  'files.failurePeerDrop': 'Falhou: o par se desconectou.',
  'files.failureRoomGone': 'Falhou: a sala foi fechada.',
  'files.failureSizeLimit': 'Falhou: o arquivo excede o tamanho permitido.',
  'files.failureBadFrame': 'Falhou: dados corrompidos foram recebidos.',
  'files.failureCrypto': 'Falhou: o conteúdo não pôde ser descriptografado.',
  'files.failureCompleteness': 'Falhou: o arquivo chegou incompleto.',
  'files.failureIdentityRegenerated': 'Falhou: a identidade da sessão foi regenerada.',

  // Issue #299 — o conteúdo recebido não corresponde ao hash anunciado na
  // oferta (uma transferência corrompida ou metadados errados): o arquivo
  // é recusado inteiro e a saída honesta é que o reenviem.
  'files.failureChecksumMismatch':
    'Falhou: o conteúdo recebido não corresponde ao hash anunciado para o arquivo — a transferência pode ter chegado corrompida ou os metadados estavam errados. Peça ao remetente que o reenvie.',

  'files.downloadButton': 'Baixar',
  'files.dismissButton': 'Descartar',

  // Auditoria G6 — controle de ampliação da imagem concluída e fechamento ✕
  // do visualizador (o visualizador é o Modal base com o nome do arquivo de
  // título).
  'files.enlargeImage': 'Ampliar a imagem',
  'files.viewerCloseAria': 'Fechar o visualizador de imagem',

  // -------------------------------------------------------------------------
  // qr — the QR invite (issue #100). The QR encodes exactly buildRoomLink's
  // output (the room name only, never the password — RF-05).
  // -------------------------------------------------------------------------

  'qr.buttonLabel': 'Código QR da sala',
  'qr.dialogLabel': 'Código QR da sala',
  'qr.canvasLabel': 'Código QR com o link da sala {roomName}',
  'qr.downloadButton': 'Baixar PNG',
  // Auditoria I4 — linguagem plana nas duas notas QR: o alcance honesto
  // («este mesmo app») no lugar de «instalação», em paralelo com en.
  'qr.sameInstallNote':
    'Este código traz seu link de contato: ele funciona apenas dentro deste mesmo app.',
  'qr.title': 'Escaneie para entrar em #{roomName}',
  'qr.closeAria': 'Fechar o código QR',
  'qr.scanNote':
    'Aponte a câmera de outro celular para este código para entrar na sala. Ele funciona apenas dentro deste mesmo app.',
  // Issue #341 (task 1) — the configure-QR step of the room QR dialog: the
  // entry to the setup form and its way back, inside the same dialog.
  'qr.configureButton': 'Configurar o QR',
  'qr.backToQr': 'Voltar ao QR',

  // -------------------------------------------------------------------------
  // setupQr — setup-link & QR generator, mounted as the room QR dialog's
  // «Configure QR» step (issue #279; moved out of Settings in issue #341).
  // Você throughout; relay stays the loanword; room is always «sala».
  // -------------------------------------------------------------------------

  'setupQr.heading': 'QR de configuração',
  'setupQr.description':
    'Gere um link ou código QR estático para pré-carregar estas configurações em outro dispositivo. As configurações só são aplicadas após a confirmação.',
  'setupQr.includeRelays': 'Incluir os relays atuais ({count})',
  'setupQr.noCustomRelaysHint':
    'Usando os relays padrão do app — adicione relays personalizados acima para incluí-los.',
  'setupQr.includeIce': 'Incluir servidores ICE ({count})',
  'setupQr.noIceHint': 'Não há servidores ICE configurados acima.',
  // Load-bearing privacy disclosure (issue #279): TURN credentials never
  // enter setup links or QR codes.
  'setupQr.credentialsExcludedNote':
    'As credenciais TURN nunca são incluídas em links nem códigos QR de configuração.',
  'setupQr.includeAutoJoin': 'Incluir entrada automática em #lobby ({state})',
  'setupQr.stateOn': 'ativado',
  'setupQr.stateOff': 'desativado',
  'setupQr.roomLabel': 'Nome de sala opcional',
  'setupQr.roomPlaceholder': 'p. ex. lobby',
  'setupQr.roomPreview': 'Abrirá #{name}',
  // Load-bearing privacy disclosure (RF-05, issue #279): room passwords have
  // no parameter by construction and never travel in links or QR codes.
  'setupQr.noPasswordNote': 'As senhas nunca são incluídas em links nem códigos QR.',
  'setupQr.emptyHint':
    'Selecione pelo menos uma configuração ou digite um nome de sala para gerar um QR de configuração.',
  'setupQr.canvasAria': 'Código QR de configuração',
  'setupQr.sizeInfo': '{chars} caracteres · versão do QR {version}',
  'setupQr.denseWarning':
    'Este código está ficando denso e pode ficar mais difícil de escanear impresso — considere incluir menos servidores.',
  'setupQr.tooLargeError':
    'Esta configuração é grande demais para um link de configuração (máximo de {max} caracteres codificados). Desmarque alguns servidores para caber.',
  // Load-bearing scope disclosure (issue #279): a setup QR only works
  // within this same deployment/app.
  'setupQr.sameInstallNote':
    'Aponte a câmera de outro dispositivo para este código para abrir este link de configuração. Ele funciona apenas neste mesmo app.',
  'setupQr.downloadButton': 'Baixar PNG',
  'setupQr.shareButton': 'Compartilhar link',
  'setupQr.shareTitle': 'gritos — link de configuração',
  'setupQr.copied': 'Link copiado',
  'setupQr.copyFailed': 'Não foi possível copiar o link',
  // Load-bearing consumer disclosures (issue #279, task 3): setup links
  // NEVER apply silently; the disclosure names every included setting
  // upfront and states wholesale replacement before the user confirms.
  'setupQr.disclosureTitle': 'Aplicar a configuração deste link?',
  'setupQr.disclosureHint':
    'Revise o que este link quer configurar. Nada muda sem a sua confirmação.',
  'setupQr.disclosureRelaysOne': '{count} relay (substitui a sua lista atual)',
  'setupQr.disclosureRelaysOther': '{count} relays (substituem a sua lista atual)',
  'setupQr.disclosureIceOne': '{count} servidor ICE (substitui a sua lista atual)',
  'setupQr.disclosureIceOther': '{count} servidores ICE (substituem a sua lista atual)',
  'setupQr.disclosureAutoJoin': 'Entrada automática em #lobby: {state}',
  'setupQr.applyButton': 'Aplicar',
  'setupQr.dismissButton': 'Agora não',
  'setupQr.appliedNotice': 'Configuração aplicada.',

  // -------------------------------------------------------------------------
  // wizard — the trackerless manual-DM wizard (issue #97, §12.2): sidebar
  // entry points and the two-role invite/answer exchange.
  // -------------------------------------------------------------------------

  // Auditoria I2 — inicial maiúscula, o padrão do irmão «+ Entrar».
  'wizard.inviteEntry': '+ Convite',
  'wizard.inviteEntryTitle': 'Inicie uma conversa direta sem relays trocando convites',
  // Auditoria I2 — é um botão próprio, não fragmento de frase: inicial
  // maiúscula (docs/copy-style.md, regra 4).
  'wizard.bannerShortcut': 'Ou conecte sem relays',

  'wizard.label': 'Conexão manual sem relays',
  'wizard.intro':
    'Crie uma conversa direta sem relays: você troca dois convites por qualquer canal (e-mail, outro mensageiro) e a conexão é direta entre vocês.',
  'wizard.roleInviteButton': 'Criar convite',
  'wizard.roleAnswerButton': 'Responder ao convite',

  'wizard.networkWarning': 'O convite pode conter informações sobre a sua rede',

  'wizard.inviteBlobLabel': 'Seu convite: copie-o e envie-o ao seu contato',
  'wizard.pasteInviteLabel': 'Cole aqui o convite que você recebeu',
  'wizard.generateAnswerButton': 'Gerar resposta',
  'wizard.pasteAnswerLabel': 'Cole aqui a resposta do seu contato',
  'wizard.connectButton': 'Conectar',

  'wizard.progressGenerating': 'Gerando convite…',
  'wizard.progressEstablishing': 'Estabelecendo canal P2P…',
  'wizard.progressConnected': 'Canal P2P estabelecido',
  'wizard.retryButton': 'Começar de novo',

  // Audit G3 (issue #268) — wizard usability: visible title, step indicator,
  // numbered instructions and field hints.

  'wizard.stepOf': 'Passo {step} de {total}',

  'wizard.stepInviteTitle': 'Seu convite',
  'wizard.stepPasteAnswerTitle': 'A resposta do seu contato',
  'wizard.stepPasteInviteTitle': 'O convite que você recebeu',
  'wizard.stepAnswerTitle': 'Sua resposta',

  'wizard.createStep1':
    'Copie este convite e envie-o ao seu contato por qualquer canal (e-mail, outro mensageiro…).',
  'wizard.createStep2': 'Seu contato gera a resposta dele e envia de volta para você.',
  'wizard.createStep3': 'Cole abaixo a resposta que você recebeu.',
  'wizard.createStep4': 'Pressione «Conectar»: quando o canal estiver pronto, a conversa se abre.',

  'wizard.answerPasteStep1': 'Cole abaixo o convite que você recebeu.',
  'wizard.answerPasteStep2': 'Pressione «Gerar resposta»: você receberá uma resposta para enviar de volta.',
  'wizard.answerReadyStep1': 'Copie esta resposta e envie-a de volta ao seu contato.',
  'wizard.answerReadyStep2':
    'Mantenha esta janela aberta: o canal se estabelece quando seu contato se conecta.',

  'wizard.pasteInvitePlaceholder': 'Cole o convite aqui…',
  'wizard.pasteAnswerPlaceholder': 'Cole a resposta aqui…',
  'wizard.expectedFingerprintPlaceholder': 'p. ex. 1A2B 3C4D 5E6F 7890 12AB 34CD 56EF 7890',

  /**
   * Inline errors for a rejected paste, keyed by the engine's
   * ManualBlobError reason (§12.2 validation order). The wizard stays open:
   * the paste can be corrected and retried.
   */
  'wizard.blobErrorEncoding': 'O texto colado não é um convite válido.',
  'wizard.blobErrorVersion': 'O convite usa uma versão de formato desconhecida.',
  'wizard.blobErrorRole': 'O texto colado não é do tipo esperado (convite ou resposta).',
  'wizard.blobErrorKeys': 'O convite contém chaves inválidas.',
  'wizard.blobErrorFingerprint':
    'A impressão digital não corresponde à chave: o convite está corrompido ou foi adulterado.',
  'wizard.blobErrorSdp': 'O convite contém uma descrição de conexão inválida.',
  // Issue #152 — the blob's signature (SDP bound to the identity key).
  'wizard.blobErrorSignature':
    'A assinatura do convite não corresponde ao conteúdo dele: houve adulteração.',

  // Issue #152 — optional expected-fingerprint input on the paste screens.
  'wizard.expectedFingerprintLabel': 'Impressão digital esperada do seu contato (opcional)',

  /** Inline errors for engine rejections beyond the blob parse. */
  'wizard.peerErrorBadBlob': 'O texto colado não é uma resposta válida para este convite.',
  'wizard.peerErrorFingerprintMismatch': 'A impressão digital da resposta não corresponde à esperada.',
  'wizard.peerErrorConnectTimeout': 'A conexão não foi estabelecida a tempo. Tente novamente.',
  'wizard.peerErrorIllegalTransition': 'O assistente não está mais no estado esperado. Comece de novo.',
  'wizard.peerErrorNotConnected': 'O canal não está conectado.',
  'wizard.peerErrorTooLong': 'A mensagem excede o limite de 4000 caracteres.',

  // -------------------------------------------------------------------------
  // contact — the global-DM contact flow (issue #105, §12.5). «knock»
  // renders as «solicitação de contato» and the verb as «solicitar o
  // contato» (see the glossary above).
  // -------------------------------------------------------------------------

  'contact.toggleLabel': 'Canal de DM global',
  // Auditoria I4 — linguagem plana: abre com o estado por padrão
  // («desativado por padrão») e fala de um «canal público compartilhado».
  // Toda a exposição honesta da §9.5 segue aí (IP, impressão digital,
  // apelido, solicitações, saída instantânea, porta de «+ Contato»).
  'contact.toggleHint':
    'Este canal fica desativado por padrão. Ao ativá-lo, você entra em um canal público compartilhado com todas as pessoas que também o têm ativado: elas podem ver seu endereço IP, sua impressão digital e seu apelido, e solicitar seu contato por impressão digital para abrir um DM com você. Ao desativá-lo, você sai do canal instantaneamente e as conversas diretas que ele transporta são encerradas. As entradas «+ Contato» da barra lateral só aparecem enquanto o canal estiver ativo.',

  /** Sidebar DM section entry, sibling of «+ Convite». */
  'contact.entry': '+ Contato',
  'contact.entryTitle':
    'Compartilhe sua impressão digital («Meu contato») ou solicite o contato de outro par pela impressão digital («Contato por impressão digital»)',

  'contact.dialogLabel': 'Contato por impressão digital',
  'contact.intro':
    'O canal global conecta duas impressões digitais sem sala compartilhada: ambos os lados precisam tê-lo ativado em Configurações → Privacidade. Ele não transporta mensagens: apenas solicitações de contato, e a conversa começa quando o outro lado aceita.',

  'contact.shareButton': 'Meu contato',
  'contact.knockEntryButton': 'Contato por impressão digital',

  // Share screen («Meu contato»).
  'contact.fpLabel': 'Sua impressão digital de identidade: copie-a e envie-a ao seu contato',
  'contact.qrCanvasLabel': 'Código QR com seu link de contato',

  // Knock screen («Contato por impressão digital»).
  'contact.knockIntro':
    'Cole a impressão digital do seu contato: se ele estiver presente no canal global, receberá sua solicitação e decidirá se aceita. Enquanto espera, você pode adicionar uma nota opcional.',
  'contact.knockPasteLabel': 'Cole aqui a impressão digital do seu contato',
  'contact.knockNoteLabel': 'Nota opcional para a sua solicitação',
  'contact.noteCounter': '{length}/140',
  'contact.knockSendButton': 'Enviar solicitação',
  'contact.knockWaiting': 'Solicitação enviada: aguardando uma resposta…',
  // Auditoria G4 — linha de espera com o apelido anunciado pelo par; o
  // contador de segundos se acrescenta à linha só visualmente.
  'contact.knockWaitingFor': 'Aguardando @{nick}…',
  // Auditoria G4 — contador de segundos (só visual, aria-hidden).
  'contact.knockWaitingElapsed': '({seconds}s)',
  // Auditoria G4 — após 60 s sem resposta: nota suave que sugere cancelar
  // (o botão Cancelar do diálogo segue visível; sem timeout no canal).
  'contact.knockWaitingLong':
    'Sem resposta ainda: o par pode ter se afastado. Você pode cancelar e tentar novamente mais tarde.',
  'contact.knockRejected': 'Recusada: o par não aceitou sua solicitação de contato.',
  'contact.fpInvalid':
    'Isso não é uma impressão digital válida: deve ter 8 grupos de 4 caracteres hexadecimais.',

  'contact.knockErrorSignalOff': 'O canal global está desativado: ative-o em Configurações → Privacidade.',
  'contact.knockErrorPeerNotPresent':
    'Essa impressão digital não está presente no canal global neste momento.',
  'contact.knockErrorInvalid': 'A solicitação não é válida: verifique a impressão digital e a nota.',

  'contact.backButton': 'Voltar',

  // Inbound consent card (the «door» rendered wherever the user is).
  'contact.knockConsent': '@{nick} quer abrir um DM com você',
  'contact.knockCardLabel': 'Solicitação de contato de @{nick}',
  'contact.knockCardsRegionLabel': 'Solicitações de contato',
  'contact.knockNotePrefix': 'Nota: ',
  // Audit G7 (issue #272) — the collapsed strip's ONE pill: the pending
  // count as the …One/…Other plural pair.
  'contact.knockPillCountOne': '{count} solicitação de contato',
  'contact.knockPillCountOther': '{count} solicitações de contato',
  'contact.knockPillMore': '+{count} mais',

  // Phase 3 — the share screen's empty-session guard (no identity yet).
  'contact.noIdentity': 'Não há identidade nesta sessão.',

  // -------------------------------------------------------------------------
  // panic — the panic-button flow (RF-08, Privacy tab): the red entry button
  // (its label doubles as both dialog titles and the final confirm label),
  // the last-resort note above it and the two confirmation bodies.
  // -------------------------------------------------------------------------

  'panic.buttonLabel': 'Apagar tudo e sair',
  'panic.lastResortNote':
    'Último recurso: apaga o apelido, as chaves, as configurações e todo rastro local neste navegador.',
  'panic.dialogBody':
    'O apelido, as chaves, as configurações e todo rastro local serão apagados. Continuar?',
  'panic.finalDialogBody':
    'Esta ação é definitiva: todas as conexões serão fechadas e o app será recarregado para começar do zero.',

  // -------------------------------------------------------------------------
  // onboarding — first-visit onboarding (RF-01, spec §10.2): the nickname
  // form and its hints. The placeholder's 'zorro-bravo' example is DATA (an
  // English-wordlist pair, like anything `generateNickname` may produce) —
  // only the surrounding label translates.
  // -------------------------------------------------------------------------

  // Auditoria I2 — um rótulo acessível real, não o antigo «entrar» em
  // minúsculas (docs/copy-style.md, regras 1–2).
  'onboarding.formAria': 'Entrar na sala',
  'onboarding.nicknamePlaceholder': 'p. ex. zorro-bravo',
  // Auditoria G1 — o gerador se lê como frase («Surpreenda-me»).
  'onboarding.surpriseButton': 'Surpreenda-me',
  'onboarding.enterButton': 'Entrar →',
  // Auditoria G1 — rótulo de «ocupado» do envio enquanto a identidade é
  // gerada, desabilitado até a interface de chat assumir.
  'onboarding.enteringButton': 'Entrando…',
  'onboarding.linkedRoomPrefix': 'Você entrará na sala',
  'onboarding.linkedRoomSuffix': 'pelo link compartilhado.',
  'onboarding.insecureContextError': 'Não foi possível criar a identidade local (contexto não seguro).',

  // Issue #425, task 7 — título discreto acima da seção secundária de
  // personalização abaixo do botão principal Entrar →.
  'onboarding.customizeHeading': 'Personalizar',

  // Issue #292 — the room section of the enter form: the destination room's
  // name and its visibility — Pública (today's plain named room) or Privada
  // (the existing §9.3/§9.4 password room). The Privada password row REUSES
  // the join popover's keys — no re-wording of load-bearing privacy strings.
  // Issue #313, task 6 — the collapsed disclosure's heading button: this
  // toggle IS the section's visible title.
  'onboarding.roomConfigToggle': 'Configuração da sala',
  'onboarding.roomLabel': 'Nome da sala',
  'onboarding.roomPlaceholder': 'p. ex. fog-still-fox-bold',
  'onboarding.roomNameAria': 'Sala em que você entrará ao iniciar',
  'onboarding.roomSurpriseAria': 'Gerar outro nome de sala',
  'onboarding.roomModePublic': 'Pública',
  'onboarding.roomModePrivate': 'Privada',
  // Issue #313, task 7 — the public hint is the minimal honest one-liner
  // (the name IS the address); the Private counterpart is gone: the
  // single-sourced `settings.encryptedRoomHint` under the password row
  // carries the whole Private contract now.
  'onboarding.roomPublicHint':
    'Qualquer pessoa que saiba ou adivinhe este nome pode entrar na sala.',

  /**
   * Issue #288 — the relay picker on the onboarding screen: the disclosure
   * toggle, the group legend and the mode labels, the two honest hints, the
   * privacy note and the custom-list chrome. {max} and {url} are params
   * ({max} is MAX_RELAYS from validateSettings) — never typed into the copy.
   * Issue #313: the mode pick reads Padrão/Personalizado and the catalog
   * legend and add button shorten to «Relays públicos» / «Adicionar».
   */
  'onboarding.relayConfigToggle': 'Configuração de relays',
  'onboarding.relaysLegend': 'Relays usados para encontrar pessoas',
  'onboarding.relaysModeDefault': 'Padrão',
  'onboarding.relaysModeCustom': 'Personalizado',
  'onboarding.relaysDefaultHint':
    'Os relays públicos incluídos no app são usados; eles apenas ajudam os pares a se encontrarem e nunca transportam suas mensagens.',
  'onboarding.relaysCustomHint':
    'Apenas os relays que você escolher são contatados: combine um com as pessoas que você quer encontrar.',
  'onboarding.relaysPrivacyNote':
    'Quem opera um relay vê seu endereço IP e quando você se conecta, nunca o conteúdo das suas mensagens.',
  'onboarding.relaysYoursLegend': 'Seus relays',
  'onboarding.relaysCatalogLegend': 'Relays públicos',
  'onboarding.relaysEmptyHint': 'Nenhum relay adicionado ainda: os padrões do app são usados.',
  'onboarding.relaysAddLabel': 'URL do relay',
  'onboarding.relaysAddPlaceholder': 'wss://relay.example',
  'onboarding.relaysAddButton': 'Adicionar',
  'onboarding.relaysRemoveButton': 'Remover {url}',
  'onboarding.relaysCapHint': 'Você pode escolher até {max} relays.',

  /**
   * Issue #313, task 14 — minimalist live configuration summary panel
   * (`OnboardingSummary`). Shows the active nickname, room, mode, relays
   * and (when configured) custom ICE servers — never passwords or
   * passphrases (R8).
   */
  'onboarding.summaryHeading': 'Resumo',
  'onboarding.summaryNickname': 'Apelido',
  'onboarding.summaryRoom': 'Sala',
  'onboarding.summaryMode': 'Modo',
  'onboarding.summaryRelays': 'Relays',
  'onboarding.summaryIce': 'ICE',
  'onboarding.summaryRandom': 'Aleatório',
  'onboarding.summaryNone': 'Nenhuma',
  'onboarding.summaryCustomCountOne': '{count} personalizado',
  'onboarding.summaryCustomCountOther': '{count} personalizados',

  // -------------------------------------------------------------------------
  // notifications — desktop notifications (spec §10.5/RF-09): the exact
  // §10.5 title/body formats. The 'gritos — ' title prefix stays literal in
  // every locale (the app name is the brand).
  // -------------------------------------------------------------------------

  'notifications.dmTitle': 'gritos — DM de {nick}',
  'notifications.mentionTitle': 'gritos — menção em #{room}',
  'notifications.body': '{nick}: {text}',

  // -------------------------------------------------------------------------
  // errors — generic error lines, the engine-thrown UI rejections and the
  // top-level crash fallback (ErrorBoundary, issue #38).
  // -------------------------------------------------------------------------

  'errors.unknown': 'Erro desconhecido',

  /** RF-01 — inline validation message for an invalid nickname. */
  'errors.nicknameInvalid':
    'Use de 2 a 24 caracteres: letras, números, espaços, hífens e sublinhados.',

  'errors.crashTitle': 'Algo deu errado',
  'errors.crashBody': 'Ocorreu um erro inesperado. Recarregue a página para começar de novo.',
  'errors.crashReload': 'Recarregar',

  /**
   * Phase 3 — the engine-thrown rejections that surface verbatim in the UI.
   * Note the distinction: `errors.nicknameInvalid` is the RULE text,
   * `errors.invalidNickname` the quoted-value rejection.
   */
  'errors.roomLimitReached': 'Limite de salas ativas alcançado ({count})',
  'errors.roomNameInvalid': 'Nome de sala inválido: "{name}"',
  'errors.invalidNickname': 'Apelido inválido: "{nickname}"',

  /**
   * Issue #291 (R4) — the fail-fast refusal when a join is attempted while
   * direct mode parks the relays.
   */
  'errors.directModeJoinBlocked':
    'O modo direto está ativado: os relays estão desconectados. Desative-o em Configurações → Rede para entrar em salas.',

  /**
   * §10.3/RF-05 — a password room that exhausted the error heuristic
   * without finding any peer shows the single not-found message.
   */
  'errors.roomNotFound': 'Sala #{name} não encontrada com essa senha',

  // Issue #300 (§12.7) — the shared drawing board. The hint and labels
  // speak the memory-only honesty (the board dies with the tab).
  // Issue #318 — the *Short keys are the compact phone visible labels; the
  // full sentences stay on aria-label/title.
  'board.toolLabel': 'Ferramenta de desenho',
  'board.tool.pen': 'Caneta',
  'board.tool.eraser': 'Borracha',
  'board.colorLabel': 'Cor do traço',
  'board.colorName': 'Cor {n}',
  'board.sizeLabel': 'Tamanho do traço',
  'board.undo': 'Desfazer meu último traço',
  'board.clear': 'Apagar meus traços',
  'board.undoShort': 'Desfazer',
  'board.clearShort': 'Apagar',
  /** Issue #345 (task 2) — the tools-row PNG download button: the compact
   * visible label ('PNG' in every locale — a file-format name, never
   * translated) rides next to the full descriptive accessible name. */
  'board.download': 'Baixar o quadro como imagem PNG',
  'board.downloadShort': 'PNG',
  'board.close': 'Fechar o quadro',
  'board.hint': '{n} traços · apenas na memória — perdido ao fechar a aba',
  'board.open': 'Quadro de desenho',
  'board.openAria': 'Abrir o quadro de desenho compartilhado',

  // -------------------------------------------------------------------------
  // stats — the floating stats HUD (issue #321, spec §12.9): the opt-in
  // widget's chrome and its per-row labels. Counts and sizes only. Reused
  // vocabulary, never duplicated: the transport path reuses
  // `chat.linkDirect`/`chat.linkRelay`, peers ride the `common.peerCount`
  // pair, handshake failures ride the `settings.handshakeFailuresCount`
  // pair and the relay rows reuse `settings.relayRowOpen`/`relayRowClosed`.
  // -------------------------------------------------------------------------

  /** The collapsed chip: visible text and the base of its accessible name. */
  'stats.chipTitle': 'Estatísticas',
  /** The chip toggle's accessible name and tooltip, collapsed / expanded. */
  'stats.expandTitle': 'Mostrar as estatísticas da sessão',
  'stats.collapseTitle': 'Ocultar as estatísticas da sessão',
  /** The chip's aggregate-latency fragment (the mean over the peers with a
   * measured RTT). */
  'stats.chipLatency': 'média de {ms} ms',
  /** The expanded panel's accessible name (region label). */
  'stats.panelLabel': 'Estatísticas da sessão',
  /** The honest netWatch state (snapshot.online === false): a visible note. */
  'stats.offlineNote': 'Sem conexão — os contadores pausam até a conexão voltar.',
  /** The relay section heading; the rows reuse the live-status vocabulary. */
  'stats.relaysHeading': 'Relays',
  /** Session summary rows ({count} are params through tPlural). */
  'stats.roomsCountOne': '{count} sala ingressada',
  'stats.roomsCountOther': '{count} salas ingressadas',
  'stats.dmsCountOne': '{count} DM aberto',
  'stats.dmsCountOther': '{count} DMs abertos',
  'stats.uptimeLabel': 'Tempo de sessão',
  /** Message counters (totals + DM split; the DM rows are a SUBSET of the
   * message totals, control traffic its own pair). */
  'stats.messagesInLabel': 'Mensagens recebidas',
  'stats.messagesOutLabel': 'Mensagens enviadas',
  'stats.dmInLabel': 'DMs recebidos',
  'stats.dmOutLabel': 'DMs enviados',
  'stats.controlInLabel': 'Controle recebido',
  'stats.controlOutLabel': 'Controle enviado',
  /** File counters: completed transfers with their APPLICATION bytes;
   * aborted/failed are count-only endings. */
  'stats.filesSentLabel': 'Arquivos enviados',
  'stats.filesReceivedLabel': 'Arquivos recebidos',
  'stats.filesAbortedLabel': 'Transferências abortadas',
  'stats.filesFailedLabel': 'Transferências com falha',
  /** Call counters (issue #342 task 4): the session's call transitions. */
  'stats.callPlacedLabel': 'Chamadas feitas',
  'stats.callAnsweredLabel': 'Chamadas atendidas',
  'stats.callDeclinedLabel': 'Chamadas recusadas',
  'stats.callMissedLabel': 'Chamadas perdidas',
  'stats.callFailedLabel': 'Chamadas com falha',
  /** The engine's measured talk-time sum over ACTIVE calls. */
  'stats.callTalkLabel': 'Tempo total em chamadas',
  /** The live-call section (rendered only while a call is live). The media
   * value reuses `call.action.voiceCall`/`call.action.videoCall` verbatim
   * and the quality value reuses the `call.quality.*` tier labels; the
   * direction words are the section's own. */
  'stats.callLiveHeading': 'Chamada em andamento',
  'stats.callDirectionLabel': 'Direção',
  'stats.callDirectionOut': 'Saída',
  'stats.callDirectionIn': 'Entrada',
  'stats.callMediaLabel': 'Mídia',
  'stats.callDurationLabel': 'Duração',
  'stats.callQualityLabel': 'Qualidade',
  /** The wire-byte section (ICE-level totals, overhead honestly included). */
  'stats.wireInLabel': 'Bytes recebidos',
  'stats.wireOutLabel': 'Bytes enviados',
  'stats.wireResetNote': 'reiniciado ao reconectar',
  /** Per-peer detail fragments: the wire totals of one peer, inside its
   * expandable row. */
  'stats.wireInFragment': '{bytes} recebidos',
  'stats.wireOutFragment': '{bytes} enviados',
  /** The per-peer section heading and the expandable peer row's toggle
   * titles (the row's visible label is the nickname). */
  'stats.peersHeading': 'Pares',
  'stats.peerExpandTitle': 'Mostrar as estatísticas do par',
  'stats.peerCollapseTitle': 'Ocultar as estatísticas do par',

  // -------------------------------------------------------------------------
  // call — peer voice & video calls (issue #320, spec §12.8): the inbound
  // consent card, the per-conversation call bar, the expanded overlay and
  // the entry points (DM header button, peer menu). Honest-state copy: the
  // quality lines render from MEASURED evidence only. Glossary: par,
  // chamada, chamada de vídeo, desligar.
  // -------------------------------------------------------------------------

  /** Entry-point actions (the DmHeader button and the peer menu items). */
  'call.action.voiceCall': 'Chamada de voz',
  'call.action.videoCall': 'Chamada de vídeo',
  /** The inbound card's consent pair. */
  'call.accept': 'Aceitar',
  'call.decline': 'Recusar',
  /** The live call's controls (visible text AND accessible names). */
  'call.hangup': 'Desligar',
  'call.muteMic': 'Silenciar o microfone',
  'call.unmuteMic': 'Ativar o microfone',
  'call.cameraOn': 'Ligar a câmera',
  'call.cameraOff': 'Desligar a câmera',
  'call.expand': 'Expandir a chamada',
  'call.expandVideo': 'Mostrar o vídeo',
  'call.collapse': 'Reduzir a chamada',
  /** The screen-share control (issue #395): the start label renders while
   * nothing is shared; while the share is live the control becomes the
   * prominent Stop and the honest one-liner renders beside it — LIVE and
   * OUTBOUND, nothing recorded (the state is visible at all times, AC4). */
  'call.screenShare.start': 'Compartilhar a tela',
  'call.screenShare.stop': 'Parar de compartilhar',
  'call.screenShare.live':
    'Você está compartilhando sua tela — visível ao seu par em tempo real; nada é gravado.',
  /** The viewer-side share marker (an sr-only live region in the expanded
   * view; {nick} is the peer's display name). */
  'call.screenShare.peerLive': '{nick} está compartilhando a tela',
  /** Live state lines of the call bar ({nick} is the peer's display name). */
  'call.state.ringingOut': 'Chamando…',
  'call.state.connecting': 'Conectando…',
  /** The expanded overlay's accessible name (the dialog label). */
  'call.state.active': 'Chamada com {nick}, ativa',
  /** The inbound card's wording ({nick} interpolated; icon + text together). */
  'call.state.incomingVoice': '{nick} está chamando você — chamada de voz',
  'call.state.incomingVideo': '{nick} está chamando você — chamada de vídeo',
  /** The session-only ended line ({duration} is mm:ss; plain when the call
   * never connected, so no duration is determinable). */
  'call.ended.duration': 'Chamada encerrada · {duration}',
  'call.ended.plain': 'Chamada encerrada',
  /** End reasons of the ended-line slot (one honest line each). */
  'call.reason.declined': 'Chamada recusada',
  'call.reason.busy': 'Ocupado',
  'call.reason.unsupported': 'O dispositivo do par não conseguiu compartilhar áudio ou vídeo',
  'call.reason.failed': 'A chamada falhou',
  /** The ring-timeout hint's line (the engine's recorded 'timeout' hint). */
  'call.reason.timeout': 'Sem resposta — a chamada não foi aceita',
  /** The quality indicator: the tier label plus, only on measured evidence,
   * the honest reason. The 3-segment glyph is the shape; this text is the
   * label — never color alone. */
  'call.quality.high': 'Alta',
  'call.quality.medium': 'Média',
  'call.quality.low': 'Baixa',
  'call.quality.audioOnly': 'Somente áudio',
  /** The parked floor's honest reason (ladder.parked). */
  'call.quality.weakConnection': 'A conexão do par está fraca — mudou para somente áudio',
  /** The sustained-strain reason (verdict 'bad'; generic two-word wording —
   * the engine's verdict is a single flag, so no richer claim is made). */
  'call.quality.strain': 'Alta perda de pacotes ou latência',
  /** The honest offline hint (the engine's `'offline'` hint on the live
   * call during a network outage): a visible warning, never an
   * auto-cancel — the call may drop. */
  'call.quality.offline': 'Você está sem conexão — a chamada pode cair',
  /** The relayed media path line (room DMs only, from the store's measured
   * linkPaths — omitted rather than guessed on signal DMs). */
  'call.onTurn': 'Você está passando pelo TURN',
  /** The hidden-tab incoming-call notification (RF-09 gate; locale-live). */
  'call.notification.title': 'gritos — chamada entrante',
  'call.notification.bodyVoice': '{nick} está chamando você — chamada de voz',
  'call.notification.bodyVideo': '{nick} está chamando você — chamada de vídeo',
  /** Accessible names: the icon-only controls and the card's live region. */
  'call.aria.incomingVoice': 'Chamada de voz entrante de {nick}',
  'call.aria.incomingVideo': 'Chamada de vídeo entrante de {nick}',
  'call.aria.voiceCall': 'Fazer uma chamada de voz para {nick}',
  'call.aria.videoCall': 'Fazer uma chamada de vídeo para {nick}',
  'call.aria.mic': 'Alternar o microfone',
  'call.aria.camera': 'Alternar a câmera',
  /** The screen-share control's action hints (the row pattern: the title
   * names the ACTION — one per state, start and stop). */
  'call.aria.screenShare': 'Compartilhar sua tela',
  'call.aria.screenShareStop': 'Parar de compartilhar sua tela',
  /** The return-to-call chip's accessible name (issue #327; {nick} is the
   * peer's display name — the Unknown fallback renders when no seam
   * resolves one, never an invented name). */
  'call.aria.returnToCall': 'Voltar para a chamada com {nick}',
  'call.aria.returnToCallUnknown': 'Voltar para a chamada ativa',
  /** Typed refusals surfaced at the entry points (never silently swallowed). */
  'call.error.peerUnavailable': 'O par não está disponível neste momento',
  'call.error.mediaUnavailable': 'Microfone ou câmera indisponíveis — a chamada não foi iniciada',
  'call.error.inCall': 'Você já está em uma chamada',
  'call.error.cooldown': 'O par recusou uma chamada recente — tente novamente em um minuto',

  // -------------------------------------------------------------------------
  // device — o popover de dispositivos em chamada (número 400, tarefa 3): o
  // affordance «Dispositivos» da fileira de controles e sua superfície
  // ancorada de dois seletores (Câmera / Microfone, «Padrão» primeiro). A
  // troca ao vivo escreve a preferência ANTES de chamar a troca (o motor lê
  // a preferência no momento da troca) e reverte com honestidade se falhar:
  // o toast de aviso declara a falha e a chamada continua no dispositivo
  // anterior. Honestidade da enumeração: um dispositivo ainda sem nome do
  // navegador aparece numerado pela sua posição na lista («Câmera 2»); o
  // dispositivo preferido que a enumeração já não mostra aparece com a
  // marca «(indisponível)» em vez de sumir do seletor em silêncio.
  // -------------------------------------------------------------------------

  /** O rótulo visível do affordance da fileira — também seu nome
   * acessível (o padrão documentado da fileira: sem aria-label que o
   * sobrescreva; o title carrega a dica da AÇÃO). */
  'call.device.button': 'Dispositivos',
  /** O title do affordance: nomeia a AÇÃO (o padrão da fileira). */
  'call.device.title': 'Escolher câmera e microfone',
  /** O nome acessível da superfície do popover (role="dialog"). */
  'call.device.popoverAria': 'Dispositivos da chamada',
  /** Os dois rótulos de grupo: o <label> visível de cada seletor e, por
   * associação, seu nome acessível. */
  'call.device.camera': 'Câmera',
  'call.device.microphone': 'Microfone',
  /** A primeira opção de ambos os seletores: limpa a preferência — a
   * próxima captura não leva deviceId e usa o padrão do navegador. */
  'call.device.default': 'Padrão',
  /** Nomes honestos para um dispositivo que o navegador ainda não nomeou
   * (os rótulos pré-permissão podem estar vazios): numerados pela sua
   * posição 1-based na enumeração — o único dado disponível, nunca um nome
   * inventado. */
  'call.device.cameraFallback': 'Câmera {position}',
  'call.device.micFallback': 'Microfone {position}',
  /** A marca de preferência obsoleta: o dispositivo preferido não está mais
   * na enumeração (desconectado). A opção permanece no seletor — renderizada
   * como o substantivo do tipo mais esta marca — para que a preferência
   * atual continue visível e reversível (honestidade de obsolescência do
   * AC2). */
  'call.device.unavailable': '(indisponível)',
  /** O toast da troca ao vivo que falhou (aviso): a preferência reverteu, a
   * chamada continua no dispositivo anterior. */
  'call.device.switchFailed':
    'Não foi possível trocar o dispositivo — a chamada continua no anterior.',

  // -------------------------------------------------------------------------
  // voice — gravação de notas de voz no compositor (número 391, tarefa 2): o
  // nome do botão do microfone, a barra de gravação (cronômetro + nota do
  // limite + as duas saídas) e a prévia do clipe (reprodução, as três saídas,
  // o aviso honesto do limite). Honestidade de somente memória: uma tomada
  // descartada ou regravada se perde; nada persiste até enviar.
  // -------------------------------------------------------------------------

  /** Nome acessível E tooltip do botão do microfone (uma só redação, o
   * padrão de somente ícone). O verbo primeiro. */
  'voice.micAria': 'Gravar uma nota de voz',
  /** Título visível da barra de gravação e nome acessível do grupo. */
  'voice.recordingTitle': 'Gravando nota de voz',
  /** Nota estática do limite: a gravação termina sozinha ao alcançá-lo. */
  'voice.capNote': 'Para automaticamente aos 5 minutos',
  /** As duas saídas da barra de gravação: descartar a tomada ou finalizá-la. */
  'voice.cancel': 'Cancelar',
  'voice.stop': 'Parar',
  /** Modelo do anúncio sr-only educado: repetido a cada ~15 s durante a
   * gravação ({duration} é mm:ss) — nunca a cada tique de 1 s (sem spam). */
  'voice.recordingAnnounce': 'Gravando, {duration}',
  /** Título visível da prévia e nome acessível do grupo. */
  'voice.previewTitle': 'Nota de voz pronta',
  /** O aviso honesto que substitui o título quando o limite parou a
   * gravação automaticamente. */
  'voice.autoStopped': 'Parada — limite de 5 minutos atingido',
  /** A duração na prévia: o nome acessível do elemento de áudio ({duration}
   * é mm:ss; o mesmo número aparece como texto visível). */
  'voice.durationAria': 'Nota de voz, {duration}',
  /** As três saídas da prévia: entregar o arquivo ao fluxo de envio,
   * descartar para voltar ao repouso e gravar de novo, ou descartar. */
  'voice.send': 'Enviar nota de voz',
  'voice.rerecord': 'Gravar de novo',
  'voice.discard': 'Descartar',
  /** Os avisos honestos de falha: um início de microfone recusado (permissão
   * negada ou microfone ausente — a recusa crua de getUserMedia nunca é
   * mostrada) e um erro do gravador no meio da tomada (nada é mantido). */
  'voice.startFailed': 'Não foi possível iniciar o microfone — verifique a permissão e tente de novo.',
  'voice.recordFailed': 'A gravação falhou — nada foi mantido.',

  // -------------------------------------------------------------------------
  // export — a exportação do histórico a partir dos cabeçalhos (número 390,
  // tarefa 2): o botão fantasma de somente ícone no grupo de ações de
  // ChatHeader/DmHeader e o menu ancorado de duas ações (Markdown / JSON)
  // que ele abre, além da nota honesta de somente leitura. Honestidade de
  // somente memória: a exportação lê o histórico visível e nada mais — o
  // arquivo só existe quando a pessoa escolhe um formato e o baixa.
  // -------------------------------------------------------------------------

  /** Nome acessível E tooltip do botão (uma só redação, o padrão de somente
   * ícone); reutilizado como nome acessível do menu. O verbo primeiro;
   * «conversa» cobre sala, DM e DM manual. */
  'export.buttonAria': 'Exportar a conversa',
  /** As duas ações do menu: os formatos de exportação, verbo primeiro. */
  'export.markdownAction': 'Baixar como Markdown',
  'export.jsonAction': 'Baixar como JSON',
  /** A sublinha honesta do menu (número 390, AC4): a exportação lê o
   * histórico em memória da sessão — sem armazenamento, sem rede — e um
   * arquivo só é escrito quando se escolhe um formato e se baixa. */
  'export.memoryNote': 'Somente leitura — nada é salvo até você baixar um arquivo.',
}
