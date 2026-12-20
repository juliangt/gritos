import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NICKNAME_MAX_LENGTH } from '../src/lib/nickname'
import { CHUNK_SEAL_OVERHEAD_BYTES } from '../src/lib/crypto/chunkCipher'
import {
  APP_DATA_FRAME_VERSION,
  APP_DATA_TOPIC_MAX_LENGTH,
  BoundedSeenIds,
  DM_PROTOCOL_VERSION,
  MAX_APP_DATA_PAYLOAD_BYTES,
  MAX_CAP_VALUE,
  MAX_CLOCK_SKEW_MS,
  MAX_ENCRYPTED_BODY_CHARS,
  MAX_ENVELOPE_AGE_MS,
  MAX_HISTORY_BATCH,
  MAX_HISTORY_BATCH_BYTES,
  MAX_HISTORY_REQUEST,
  MAX_MESSAGE_TTL_S,
  MAX_PAYLOAD_BYTES,
  MAX_PLAINTEXT_LENGTH,
  MAX_REACT_BATCH,
  MAX_RECEIPT_BATCH,
  MIN_CAP_VALUE,
  MIN_MESSAGE_TTL_S,
  PROTOCOL_VERSION,
  REACT_EMOJIS,
  RESERVED_PROTOCOL_ACTIONS,
  REPLY_EXCERPT_MAX_LENGTH,
  REPLY_TO_MAX_LENGTH,
  SEEN_IDS_CAP,
  TOPIC_MAX_LENGTH,
  buildAppDataFrame,
  buildPresenceCaps,
  chunkHistBatches,
  createEnvelope,
  derivePeerCompat,
  filterDmForSelf,
  isOversized,
  isReservedAppDataTopic,
  isWithinFreshnessWindow,
  isWithinFutureSkew,
  markSeen,
  parseAppDataFrame,
  parseEnvelope,
  parseHistBatch,
  parseHistReq,
  parsePresenceCaps,
  parseReact,
  parseTopic,
  reactSeenKey,
  shouldProcess,
  validateAppDataTopic,
  validateReceipt,
  type Envelope,
  type PeerCaps,
  type PeerChannelCompat,
} from '../src/lib/p2p/protocol'

function validChat(overrides: Partial<Envelope> = {}): Envelope {
  return {
    v: 1,
    id: '11111111-1111-4111-8111-111111111111',
    ts: 1_760_000_000_000,
    from: 'peer-a',
    nick: 'zorro-bravo',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'hola mundo',
    ...overrides,
  }
}

describe('parseEnvelope (spec §7.2/§7.3)', () => {
  it('accepts and normalizes a valid chat envelope, dropping unknown fields', () => {
    const parsed = parseEnvelope({
      ...validChat(),
      unexpected: 'ignored per §7.3',
    })
    expect(parsed).toEqual(validChat())
    expect(Object.keys(parsed as object)).not.toContain('unexpected')
  })

  it('ignores silently versions outside {1, 4} and malformed v values', () => {
    expect(parseEnvelope(validChat({ v: 0 }))).toBeNull()
    expect(parseEnvelope(validChat({ v: '1' as unknown as number }))).toBeNull()
    expect(parseEnvelope(validChat({ v: null as unknown as number }))).toBeNull()
    expect(parseEnvelope(validChat({ v: 2 }))).toBeNull()
    expect(parseEnvelope(validChat({ v: 3 }))).toBeNull()
    expect(PROTOCOL_VERSION).toBe(1)
    // Guard pin (issue #138 → #152): the dm envelope version moved to 3
    // with the identity-bound derivation, and to 4 when issue #152 bound
    // the whole header into the GCM seal; #137 (hybrid PQ) renumbers to 5
    // when it lands.
    expect(DM_PROTOCOL_VERSION).toBe(4)
  })

  it('rejects bad ids', () => {
    expect(parseEnvelope(validChat({ id: '' }))).toBeNull()
    expect(parseEnvelope({ ...validChat(), id: undefined })).toBeNull()
    expect(parseEnvelope(validChat({ id: 42 as unknown as string }))).toBeNull()
  })

  it('rejects bad timestamps', () => {
    expect(parseEnvelope(validChat({ ts: 'x' as unknown as number }))).toBeNull()
    expect(parseEnvelope(validChat({ ts: Number.NaN }))).toBeNull()
    expect(parseEnvelope(validChat({ ts: Number.POSITIVE_INFINITY }))).toBeNull()
    expect(parseEnvelope({ ...validChat(), ts: undefined })).toBeNull()
  })

  it('rejects bad from/nick', () => {
    expect(parseEnvelope(validChat({ from: '' }))).toBeNull()
    expect(parseEnvelope({ ...validChat(), from: undefined })).toBeNull()
    expect(parseEnvelope(validChat({ nick: 7 as unknown as string }))).toBeNull()
    // Empty nick is a valid (if weird) string.
    expect(parseEnvelope(validChat({ nick: '' }))?.nick).toBe('')
  })

  it('sanitizes an oversized remote nick instead of trusting it (issue #28)', () => {
    const oversized = validChat({ nick: 'x'.repeat(4000) })
    const parsed = parseEnvelope(oversized)
    expect(parsed).not.toBeNull()
    expect(parsed?.body).toBe('hola mundo') // body accepted untouched
    expect(parsed?.nick).toHaveLength(24)
    expect(NICKNAME_MAX_LENGTH).toBe(24)
  })

  it('strips control and invisible characters from a remote nick (issue #28)', () => {
    const parsed = parseEnvelope(validChat({ nick: 'lu\x00na\u200b-\u202eca\x1futa' }))
    expect(parsed?.nick).toBe('luna-cauta')
  })

  it('keeps the empty-nick convention when nothing legible remains (issue #28)', () => {
    // The caller falls back to the peerId-prefix display for ''.
    expect(parseEnvelope(validChat({ nick: '\u0000\u200b\u202e' }))?.nick).toBe('')
  })

  it('rejects unknown kinds and enforces to iff kind dm', () => {
    expect(parseEnvelope(validChat({ kind: 'system' as unknown as 'chat' }))).toBeNull()

    // Since issue #138 a dm must carry v3.
    const dm = {
      ...validChat(),
      v: DM_PROTOCOL_VERSION,
      kind: 'dm' as const,
      to: 'peer-b',
      body: 'secret',
    }
    expect(parseEnvelope(dm)).toEqual(dm)

    expect(parseEnvelope({ ...dm, to: undefined })).toBeNull()
    expect(parseEnvelope({ ...dm, to: '' })).toBeNull()
  })

  it('drops the to field from chat envelopes (broadcast semantics)', () => {
    const parsed = parseEnvelope(validChat({ to: 'peer-b' }))
    expect(parsed).toEqual(validChat())
    expect(parsed?.to).toBeUndefined()
  })

  it('enforces the 4000-char plaintext cap on unencrypted bodies', () => {
    expect(parseEnvelope(validChat({ body: 'a'.repeat(4000) }))?.body).toHaveLength(4000)
    expect(parseEnvelope(validChat({ body: 'a'.repeat(MAX_PLAINTEXT_LENGTH + 1) }))).toBeNull()
  })

  it('enforces the encrypted-body cap before any decode (issue #21)', () => {
    // 128x-style headroom over the honest worst case: a 4000-char plaintext
    // of 1-byte chars seals to 4028 B (IV + ct + tag) → 5372 base64 chars.
    expect(MAX_ENCRYPTED_BODY_CHARS).toBe(16_384)
    expect(Math.ceil((MAX_PLAINTEXT_LENGTH + 16 + 12) / 3) * 4).toBeLessThan(
      MAX_ENCRYPTED_BODY_CHARS,
    )

    // Up to the cap the ciphertext body is exempt from the plaintext cap.
    const atCap = validChat({ enc: true, iv: 'AAAA', body: 'a'.repeat(MAX_ENCRYPTED_BODY_CHARS) })
    expect(parseEnvelope(atCap)).not.toBeNull()
    expect(parseEnvelope({ ...atCap, body: 'a'.repeat(MAX_ENCRYPTED_BODY_CHARS + 1) })).toBeNull()

    // A transport-sized body (e.g. 100 KB) is discarded with zero decode
    // work — the rejection happens before atob could ever run.
    const atobSpy = vi.spyOn(globalThis, 'atob')
    try {
      const bomb = validChat({ enc: true, iv: 'AAAA', body: 'a'.repeat(100_000) })
      expect(parseEnvelope(bomb)).toBeNull()
      expect(atobSpy).not.toHaveBeenCalled()
    } finally {
      atobSpy.mockRestore()
    }
  })

  it('validates enc and iv shapes', () => {
    expect(parseEnvelope(validChat({ enc: 'no' as unknown as boolean }))).toBeNull()
    expect(parseEnvelope(validChat({ iv: 5 as unknown as string }))).toBeNull()
    // Missing enc/iv default to false/null.
    const bare = validChat()
    delete (bare as Partial<Envelope>).enc
    delete (bare as Partial<Envelope>).iv
    expect(parseEnvelope(bare)).toEqual(validChat())
  })

  it('rejects non-object payloads', () => {
    expect(parseEnvelope(null)).toBeNull()
    expect(parseEnvelope('chat')).toBeNull()
    expect(parseEnvelope(42)).toBeNull()
    expect(parseEnvelope([validChat()])).toBeNull()
    expect(parseEnvelope(undefined)).toBeNull()
  })
})

describe('per-action envelope versions (issue #138 → #152, spec §9.2 — final rule)', () => {
  it('accepts a v1 chat and rejects a v4 chat (v4 is dm-only)', () => {
    expect(parseEnvelope(validChat())?.v).toBe(1)
    expect(parseEnvelope(validChat({ v: DM_PROTOCOL_VERSION }))).toBeNull()
  })

  it('rejects a v1/v2/v3 dm (v4-only since issue #152) and accepts a v4 dm', () => {
    const dmV1 = { ...validChat(), kind: 'dm' as const, to: 'peer-b', body: 'legacy' }
    const dmV2 = { ...dmV1, v: 2, id: '22222222-2222-4222-8222-222222222222' }
    const dmV3 = { ...dmV1, v: 3, id: '22222222-2222-4222-8222-222222222222' }
    const dmV4 = { ...dmV1, v: DM_PROTOCOL_VERSION, id: '22222222-2222-4222-8222-222222222222' }
    // Final rule (issues #138/#152, spec §9.2): DMs are sealed with the
    // identity-bound derivation AND the authenticated header, so a v1 dm
    // (no honest sender anymore), a v2 dm (issue #93's superseded
    // derivation) and a v3 dm (issue #138's headerless seal) are all
    // dropped silently — this build cannot open any of them — the accepted
    // mixed-version degradation, the mirror image of old peers dropping our
    // v4 dms.
    expect(parseEnvelope(dmV1)).toBeNull()
    expect(parseEnvelope(dmV2)).toBeNull()
    expect(parseEnvelope(dmV3)).toBeNull()
    expect(parseEnvelope(dmV4)).toEqual(dmV4)
    expect(parseEnvelope(dmV4)?.v).toBe(4)
  })

  it('the normalized envelope preserves the ACTUAL accepted version', () => {
    const dmV4 = { ...validChat(), kind: 'dm' as const, to: 'peer-b', v: 4 }
    expect(parseEnvelope(dmV4)?.v).toBe(4)
    expect(parseEnvelope(validChat({ v: 1 }))?.v).toBe(1)
  })

  it('createEnvelope defaults to v1 and passes an explicit v through', () => {
    const legacy = createEnvelope({ from: 'x', nick: 'n', kind: 'dm', to: 'p', body: 'b' })
    expect(legacy.v).toBe(PROTOCOL_VERSION)

    const v3 = createEnvelope({
      from: 'x',
      nick: 'n',
      kind: 'dm',
      to: 'p',
      body: 'b',
      v: DM_PROTOCOL_VERSION,
    })
    expect(v3.v).toBe(DM_PROTOCOL_VERSION)
    expect(parseEnvelope(v3)).toEqual(v3)
  })
})

describe('message TTL (issue #96: additive field, NO version bump)', () => {
  function dmV3(overrides: Partial<Envelope> = {}): Envelope {
    return {
      ...validChat(),
      v: DM_PROTOCOL_VERSION,
      kind: 'dm',
      to: 'peer-b',
      body: 'secreto',
      ...overrides,
    }
  }

  it('keeps an envelope without ttl untouched (session-lived default)', () => {
    const parsed = parseEnvelope(validChat())
    expect(parsed?.ttl).toBeUndefined()
    // "Absent stays absent": the field never enters the normalized copy.
    expect(Object.keys(parsed as object)).not.toContain('ttl')
  })

  it('accepts and preserves integer ttls inside the inclusive bounds', () => {
    expect(MIN_MESSAGE_TTL_S).toBe(30)
    expect(MAX_MESSAGE_TTL_S).toBe(3600)
    expect(parseEnvelope(validChat({ ttl: MIN_MESSAGE_TTL_S }))?.ttl).toBe(30)
    expect(parseEnvelope(validChat({ ttl: 300 }))?.ttl).toBe(300)
    expect(parseEnvelope(validChat({ ttl: MAX_MESSAGE_TTL_S }))?.ttl).toBe(3600)

    // A valid ttl survives the normalized copy (only known fields), like
    // every other known field.
    const parsed = parseEnvelope({ ...validChat({ ttl: 45 }), unexpected: 'x' })
    expect(parsed).toEqual(validChat({ ttl: 45 }))
    expect(Object.keys(parsed as object)).not.toContain('unexpected')
  })

  it('drops the WHOLE envelope on an out-of-range, non-integer or non-number ttl', () => {
    expect(parseEnvelope(validChat({ ttl: 0 }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: -30 }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: MIN_MESSAGE_TTL_S - 1 }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: MAX_MESSAGE_TTL_S + 1 }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: 30.5 }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: Number.NaN }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: Number.POSITIVE_INFINITY }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: '30' as unknown as number }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: null as unknown as number }))).toBeNull()
    expect(parseEnvelope(validChat({ ttl: true as unknown as number }))).toBeNull()
  })

  it('test guard — TTL messages ship at the CURRENT per-kind version', () => {
    // No v bump: a ttl-bearing chat is v1 and a ttl-bearing dm is v2. Old
    // builds drop the unknown field silently and keep the message for the
    // session — the documented mixed-version degradation (§7.3).
    expect(parseEnvelope(validChat({ ttl: 30 }))?.v).toBe(PROTOCOL_VERSION)
    const dm = parseEnvelope(dmV3({ ttl: 60 }))
    expect(dm?.v).toBe(DM_PROTOCOL_VERSION)
    expect(dm?.ttl).toBe(60)
  })

  it('mixed-version simulation — old-shape parse keeps working, new-shape keeps ttl', () => {
    // An OLD build's envelope object (no ttl field): the current parser
    // accepts it exactly as before, no ttl in the copy.
    const parsedOld = parseEnvelope(validChat())
    expect(parsedOld).toEqual(validChat())
    expect(parsedOld?.ttl).toBeUndefined()

    // The same message from a NEW build: ttl survives and `v` stays
    // per-kind (1 for chat).
    const newShape = validChat({ ttl: 300 })
    const parsedNew = parseEnvelope(newShape)
    expect(parsedNew).toEqual(newShape)
    expect(parsedNew?.v).toBe(1)
  })

  it('createEnvelope leaves ttl off unless asked, and round-trips it when set', () => {
    const plain = createEnvelope({ from: 'x', nick: 'n', kind: 'chat', body: 'b' })
    // Default wire form byte-identical to pre-TTL builds: no ttl key.
    expect(Object.keys(plain)).not.toContain('ttl')

    const timed = createEnvelope({ from: 'x', nick: 'n', kind: 'chat', body: 'b', ttl: 120 })
    expect(timed.ttl).toBe(120)
    expect(parseEnvelope(timed)).toEqual(timed)
  })
})

describe('reply fields (issue #388: additive fields, NO version bump)', () => {
  function dmV4(overrides: Partial<Envelope> = {}): Envelope {
    return {
      ...validChat(),
      v: DM_PROTOCOL_VERSION,
      kind: 'dm',
      to: 'peer-b',
      body: 'secreto',
      ...overrides,
    }
  }

  // A well-formed reply triple: the referenced wire id (the envelope-id
  // namespace reactions already correlate by), the sender-side excerpt and
  // the original author's nick.
  const reply = {
    replyTo: '0aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    replyExcerpt: 'the original text',
    replyAuthor: 'luna',
  }

  it('pins the caps: 100 for the id class, 120 for the excerpt, the nick cap for the author', () => {
    expect(REPLY_TO_MAX_LENGTH).toBe(100)
    expect(REPLY_EXCERPT_MAX_LENGTH).toBe(120)
    // replyAuthor reuses the nick-length class — the same bound the
    // envelope `nick` itself is held to (issue #28), since it feeds the
    // quote header's author line.
    expect(NICKNAME_MAX_LENGTH).toBe(24)
  })

  it('test guard — reply messages ship at the CURRENT per-kind version', () => {
    // No v bump: a reply-bearing chat is v1 and a reply-bearing dm is v4.
    // Old builds drop the unknown fields silently and render the body as a
    // plain message — the documented mixed-build degradation (§7.3).
    expect(PROTOCOL_VERSION).toBe(1)
    expect(DM_PROTOCOL_VERSION).toBe(4)
    const chat = parseEnvelope(validChat(reply))
    expect(chat?.v).toBe(PROTOCOL_VERSION)
    const dm = parseEnvelope(dmV4(reply))
    expect(dm?.v).toBe(DM_PROTOCOL_VERSION)
    expect(dm?.replyTo).toBe(reply.replyTo)
  })

  it('accepts well-formed reply fields and mirrors them into the parsed payload', () => {
    const chat = parseEnvelope(validChat(reply))
    // All three survive the normalized copy (only known fields kept).
    expect(chat).toEqual(validChat(reply))
    expect(chat?.replyTo).toBe(reply.replyTo)
    expect(chat?.replyExcerpt).toBe('the original text')
    expect(chat?.replyAuthor).toBe('luna')
    // Replies work in rooms and DMs alike: the same fields ride a v4 dm.
    expect(parseEnvelope(dmV4(reply))).toEqual(dmV4(reply))
  })

  it('keeps an envelope without reply fields byte-identical to the pre-reply parse', () => {
    const parsed = parseEnvelope(validChat())
    expect(parsed).toEqual(validChat())
    // "Absent stays absent": none of the fields enters the normalized copy.
    for (const key of ['replyTo', 'replyExcerpt', 'replyAuthor']) {
      expect(Object.keys(parsed as object)).not.toContain(key)
    }
  })

  it('trims the excerpt with the chat-text treatment and caps it at 120 after the trim', () => {
    expect(parseEnvelope(validChat({ replyExcerpt: '  padded  ' }))?.replyExcerpt).toBe('padded')
    expect(
      parseEnvelope(validChat({ replyExcerpt: 'x'.repeat(REPLY_EXCERPT_MAX_LENGTH) }))?.replyExcerpt,
    ).toHaveLength(REPLY_EXCERPT_MAX_LENGTH)
  })

  it('drops an oversized or whitespace-only excerpt, never the message', () => {
    // The excerpt is decoration; the reply's text (body) is the content —
    // so an over-cap excerpt drops the FIELD alone and the chat proceeds.
    const oversized = parseEnvelope(
      validChat({ replyExcerpt: 'x'.repeat(REPLY_EXCERPT_MAX_LENGTH + 1) }),
    )
    expect(oversized).not.toBeNull()
    expect(oversized?.body).toBe('hola mundo')
    expect(oversized?.replyExcerpt).toBeUndefined()
    expect(Object.keys(oversized as object)).not.toContain('replyExcerpt')
    // Nothing legible remains after the trim: no excerpt to render.
    expect(parseEnvelope(validChat({ replyExcerpt: '   ' }))?.replyExcerpt).toBeUndefined()
  })

  it('drops an oversized or empty replyTo, and keeps one at the cap', () => {
    // At the id-class cap the field passes verbatim…
    expect(parseEnvelope(validChat({ replyTo: 'x'.repeat(REPLY_TO_MAX_LENGTH) }))?.replyTo).toHaveLength(
      REPLY_TO_MAX_LENGTH,
    )
    // …one char over it drops the FIELD alone: a truncated id would dangle
    // (no live message carries the shortened id), so it is never sliced.
    const oversized = parseEnvelope(validChat({ replyTo: 'x'.repeat(REPLY_TO_MAX_LENGTH + 1) }))
    expect(oversized).not.toBeNull()
    expect(oversized?.body).toBe('hola mundo')
    expect(oversized?.replyTo).toBeUndefined()
    expect(oversized?.replyExcerpt).toBeUndefined()
    // An empty string is not an id.
    expect(parseEnvelope(validChat({ replyTo: '' }))?.replyTo).toBeUndefined()
  })

  it('sanitizes replyAuthor with the remote-nick steps and drops an oversized one', () => {
    // Control/invisible characters stripped, trimmed (issue #28 steps).
    expect(parseEnvelope(validChat({ replyAuthor: ' lu\x00na\u200b ' }))?.replyAuthor).toBe('luna')
    // At the nick cap it passes; one over it drops (never sliced — a
    // truncated author would silently misattribute the quote).
    expect(
      parseEnvelope(validChat({ replyAuthor: 'x'.repeat(NICKNAME_MAX_LENGTH) }))?.replyAuthor,
    ).toHaveLength(NICKNAME_MAX_LENGTH)
    const oversized = parseEnvelope(validChat({ replyAuthor: 'x'.repeat(NICKNAME_MAX_LENGTH + 1) }))
    expect(oversized).not.toBeNull()
    expect(oversized?.replyAuthor).toBeUndefined()
  })

  it('drops non-string reply values field-by-field, keeping the message', () => {
    expect(parseEnvelope(validChat({ replyTo: 42 as unknown as string }))?.replyTo).toBeUndefined()
    expect(
      parseEnvelope(validChat({ replyExcerpt: 7 as unknown as string }))?.replyExcerpt,
    ).toBeUndefined()
    expect(
      parseEnvelope(validChat({ replyAuthor: {} as unknown as string }))?.replyAuthor,
    ).toBeUndefined()
    // null (JSON cannot produce it over the wire, but the value check still
    // rejects it) behaves like any other non-string: field dropped.
    expect(parseEnvelope(validChat({ replyTo: null as unknown as string }))?.replyTo).toBeUndefined()
    expect(parseEnvelope(validChat({ replyExcerpt: null as unknown as string }))?.replyExcerpt).toBeUndefined()
    expect(parseEnvelope(validChat({ replyAuthor: null as unknown as string }))?.replyAuthor).toBeUndefined()
    // And in every case the message itself is intact.
    expect(parseEnvelope(validChat({ replyTo: 42 as unknown as string }))?.body).toBe('hola mundo')
  })

  it('mixed-build safety — unknown extra fields stay ignored next to valid reply fields', () => {
    const parsed = parseEnvelope({ ...validChat(reply), futureField: { deep: true } })
    expect(parsed).toEqual(validChat(reply))
    expect(Object.keys(parsed as object)).not.toContain('futureField')
  })

  it('createEnvelope leaves the reply fields off unless asked, and round-trips them', () => {
    const plain = createEnvelope({ from: 'x', nick: 'n', kind: 'chat', body: 'b' })
    for (const key of ['replyTo', 'replyExcerpt', 'replyAuthor']) {
      // Default wire form byte-identical to pre-reply builds: no keys.
      expect(Object.keys(plain)).not.toContain(key)
    }

    const replyEnvelope = createEnvelope({
      from: 'x',
      nick: 'n',
      kind: 'chat',
      body: 'b',
      ...reply,
    })
    expect(parseEnvelope(replyEnvelope)).toEqual(replyEnvelope)
  })
})

describe('createEnvelope', () => {
  it('builds a valid envelope with fresh id/timestamp', () => {
    const before = Date.now()
    const envelope = createEnvelope({
      from: 'self-id',
      nick: 'yo',
      kind: 'chat',
      body: 'prueba',
    })
    const after = Date.now()
    expect(parseEnvelope(envelope)).toEqual(envelope)
    expect(envelope.v).toBe(1)
    expect(envelope.ts).toBeGreaterThanOrEqual(before)
    expect(envelope.ts).toBeLessThanOrEqual(after)
    expect(envelope.enc).toBe(false)
    expect(envelope.iv).toBeNull()
    expect(envelope.to).toBeUndefined()
  })

  it('keeps fresh ids across calls (dedup key)', () => {
    const a = createEnvelope({ from: 'x', nick: 'n', kind: 'chat', body: '1' })
    const b = createEnvelope({ from: 'x', nick: 'n', kind: 'chat', body: '2' })
    expect(a.id).not.toBe(b.id)
  })
})

describe('dedup helpers (spec §7.3)', () => {
  it('markSeen records the id once', () => {
    const seen = new Set<string>()
    expect(markSeen(seen, 'id-1')).toBe(true)
    expect(markSeen(seen, 'id-1')).toBe(false)
    expect(markSeen(seen, 'id-2')).toBe(true)
    expect(seen.has('id-1')).toBe(true)
  })

  it('shouldProcess gates in-window envelopes through the seen set', () => {
    const seen = new Set<string>()
    // Issue #19 — must be fresh: shouldProcess now also enforces the
    // freshness window (tested in its own suite below).
    const envelope = validChat({ ts: Date.now() })
    expect(shouldProcess(envelope, seen)).toBe(true)
    expect(shouldProcess(envelope, seen)).toBe(false) // full-mesh duplicate
    expect(seen.size).toBe(1)
  })
})

describe('BoundedSeenIds (issue #20: bounded dedup window)', () => {
  it('pins the cap constant at 10 000 entries', () => {
    expect(SEEN_IDS_CAP).toBe(10_000)
    expect(new BoundedSeenIds().cap).toBe(SEEN_IDS_CAP)
  })

  it('dedups like a Set while below the cap', () => {
    const seen = new BoundedSeenIds()
    expect(markSeen(seen, 'id-1')).toBe(true)
    expect(markSeen(seen, 'id-1')).toBe(false)
    expect(markSeen(seen, 'id-2')).toBe(true)
    expect(seen.has('id-1')).toBe(true)
    expect(seen.size).toBe(2)
    seen.clear()
    expect(seen.has('id-1')).toBe(false)
    expect(seen.size).toBe(0)
  })

  it('evicts the OLDEST entry first (FIFO) beyond the cap', () => {
    const seen = new BoundedSeenIds(4)
    for (let i = 0; i < 6; i += 1) {
      expect(markSeen(seen, `id-${i}`)).toBe(true)
    }
    expect(seen.size).toBe(4)
    expect(seen.has('id-0')).toBe(false) // evicted first
    expect(seen.has('id-1')).toBe(false)
    expect(seen.has('id-2')).toBe(true) // oldest survivor
    expect(seen.has('id-5')).toBe(true) // newest retained

    // Accepted semantics of a bounded window: a re-seen evicted id is
    // treated as unseen again (it may surface once more); the freshness
    // window (issue #19) still bounds any replay to 5 minutes.
    expect(markSeen(seen, 'id-0')).toBe(true)
    expect(seen.size).toBe(4)
    expect(seen.has('id-0')).toBe(true)
    expect(seen.has('id-2')).toBe(false) // now the oldest, evicted by id-0
  })

  it('keeps the default-cap set bounded: 10 001 unique ids stay at 10 000', () => {
    const seen = new BoundedSeenIds()
    for (let i = 0; i < SEEN_IDS_CAP + 1; i += 1) {
      markSeen(seen, `id-${i}`)
    }
    expect(seen.size).toBe(SEEN_IDS_CAP)
    expect(seen.has('id-0')).toBe(false)
    expect(seen.has('id-1')).toBe(true)
    expect(seen.has(`id-${SEEN_IDS_CAP}`)).toBe(true)
  })

  it('survives a 50k unique-id flood through shouldProcess within the cap', () => {
    const seen = new BoundedSeenIds()
    let allProcessed = true
    let maxSize = 0
    for (let i = 0; i < 50_000; i += 1) {
      if (!shouldProcess(validChat({ id: `flood-${i}`, ts: Date.now() }), seen)) {
        allProcessed = false
      }
      if (seen.size > maxSize) maxSize = seen.size
    }
    expect(allProcessed).toBe(true)
    expect(maxSize).toBeLessThanOrEqual(SEEN_IDS_CAP)
    expect(seen.size).toBe(SEEN_IDS_CAP)
    expect(seen.has('flood-0')).toBe(false)
    expect(seen.has('flood-49999')).toBe(true)
  })
})

describe('freshness window (issue #19: replay protection)', () => {
  const NOW = 1_800_000_000_000

  it('pins the window constants: 5 min past, 90 s future', () => {
    expect(MAX_ENVELOPE_AGE_MS).toBe(300_000)
    expect(MAX_CLOCK_SKEW_MS).toBe(90_000)
  })

  it('accepts timestamps up to the window edges around the clock', () => {
    expect(isWithinFreshnessWindow(NOW, NOW)).toBe(true)
    expect(isWithinFreshnessWindow(NOW - MAX_ENVELOPE_AGE_MS, NOW)).toBe(true)
    expect(isWithinFreshnessWindow(NOW + MAX_CLOCK_SKEW_MS, NOW)).toBe(true)
  })

  it('rejects stale and over-skewed future timestamps', () => {
    expect(isWithinFreshnessWindow(NOW - MAX_ENVELOPE_AGE_MS - 1, NOW)).toBe(false)
    expect(isWithinFreshnessWindow(NOW + MAX_CLOCK_SKEW_MS + 1, NOW)).toBe(false)
    expect(isWithinFreshnessWindow(0, NOW)).toBe(false)
  })

  describe('shouldProcess gating (fake clock)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('still accepts and dedups in-window envelopes', () => {
      const seen = new Set<string>()
      const envelope = validChat({ ts: NOW - 1_000 })
      expect(shouldProcess(envelope, seen)).toBe(true)
      expect(shouldProcess(envelope, seen)).toBe(false)
      expect(seen.size).toBe(1)
    })

    it('discards stale envelopes without consuming the dedup id', () => {
      const seen = new Set<string>()
      const stale = validChat({ ts: NOW - MAX_ENVELOPE_AGE_MS - 1 })
      expect(shouldProcess(stale, seen)).toBe(false)
      // Zero side effects: freshness runs BEFORE markSeen, so a later
      // in-window copy of the same id is not blocked by the rejected one.
      expect(seen.size).toBe(0)
      expect(shouldProcess({ ...stale, ts: NOW }, seen)).toBe(true)
    })

    it('discards future-dated envelopes beyond the skew tolerance', () => {
      const seen = new Set<string>()
      const future = validChat({ ts: NOW + MAX_CLOCK_SKEW_MS + 1 })
      expect(shouldProcess(future, seen)).toBe(false)
      expect(seen.size).toBe(0)
    })

    it('keeps boundary envelopes just inside both edges', () => {
      expect(shouldProcess(validChat({ ts: NOW - MAX_ENVELOPE_AGE_MS }), new Set())).toBe(true)
      expect(
        shouldProcess(
          validChat({ id: '22222222-2222-4222-8222-222222222222', ts: NOW + MAX_CLOCK_SKEW_MS }),
          new Set(),
        ),
      ).toBe(true)
    })
  })
})

describe('isOversized (spec §7.3: 64 KB binary cap)', () => {
  it('discards only payloads above 64 KB', () => {
    expect(MAX_PAYLOAD_BYTES).toBe(64 * 1024)
    expect(isOversized(MAX_PAYLOAD_BYTES)).toBe(false)
    expect(isOversized(MAX_PAYLOAD_BYTES + 1)).toBe(true)
    expect(isOversized(0)).toBe(false)
  })
})

describe('filterDmForSelf (spec §7.3: no relay)', () => {
  const dmForMe = { ...validChat(), kind: 'dm' as const, to: 'self-id' }
  const dmForOther = { ...validChat(), kind: 'dm' as const, to: 'peer-b' }

  it('keeps dms addressed to us', () => {
    expect(filterDmForSelf(dmForMe, 'self-id')).toEqual(dmForMe)
  })

  it('discards foreign dms', () => {
    expect(filterDmForSelf(dmForOther, 'self-id')).toBeNull()
  })

  it('discards envelopes without a to field (chat)', () => {
    expect(filterDmForSelf(validChat(), 'self-id')).toBeNull()
  })
})

describe('validateReceipt (spec §7.1: batch ≤ 50)', () => {
  it('accepts batches up to 50 non-empty string ids', () => {
    expect(validateReceipt({ ids: ['a'] })).toBe(true)
    const fifty = { ids: Array.from({ length: MAX_RECEIPT_BATCH }, (_, i) => `id-${i}`) }
    expect(validateReceipt(fifty)).toBe(true)
  })

  it('rejects oversized, empty or malformed batches', () => {
    const fiftyOne = { ids: Array.from({ length: MAX_RECEIPT_BATCH + 1 }, (_, i) => `id-${i}`) }
    expect(validateReceipt(fiftyOne)).toBe(false)
    expect(validateReceipt({ ids: [] })).toBe(false)
    expect(validateReceipt({ ids: ['a', 42] })).toBe(false)
    expect(validateReceipt({ ids: ['a', ''] })).toBe(false)
    expect(validateReceipt({})).toBe(false)
    expect(validateReceipt({ ids: 'a' })).toBe(false)
    expect(validateReceipt(null)).toBe(false)
    expect(validateReceipt('ids')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Issue #98 — emoji reactions (phase 1): whitelist, payload validation,
// replay dedup key
// ---------------------------------------------------------------------------

function reactPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ids: ['m-1'], emo: '👍', on: true, ...overrides }
}

describe('REACT_EMOJIS (issue #98: the canonical whitelist)', () => {
  it('is exactly the seven proposed emoji', () => {
    expect([...REACT_EMOJIS]).toEqual(['👍', '❤️', '😂', '😮', '😢', '🎉', '👎'])
  })
})

describe('parseReact (issue #98, spec §7.1/§9.5: cosmetic class, drop-whole)', () => {
  it('accepts and normalizes a valid payload', () => {
    expect(parseReact(reactPayload())).toEqual({ ids: ['m-1'], emo: '👍', on: true })
  })

  it('accepts every whitelisted emoji', () => {
    for (const emo of REACT_EMOJIS) {
      expect(parseReact(reactPayload({ emo }))).toEqual({ ids: ['m-1'], emo, on: true })
    }
  })

  it('drops a non-whitelisted or non-string emo whole', () => {
    expect(parseReact(reactPayload({ emo: '🚀' }))).toBeNull()
    expect(parseReact(reactPayload({ emo: 'like' }))).toBeNull()
    expect(parseReact(reactPayload({ emo: '' }))).toBeNull()
    expect(parseReact(reactPayload({ emo: 7 }))).toBeNull()
    expect(parseReact(reactPayload({ emo: undefined }))).toBeNull()
  })

  it('requires on to be a boolean', () => {
    expect(parseReact(reactPayload({ on: false }))).toEqual({ ids: ['m-1'], emo: '👍', on: false })
    expect(parseReact(reactPayload({ on: 'true' }))).toBeNull()
    expect(parseReact(reactPayload({ on: 1 }))).toBeNull()
    expect(parseReact(reactPayload({ on: null }))).toBeNull()
    expect(parseReact(reactPayload({ on: undefined }))).toBeNull()
  })

  it('accepts batches of 1..MAX_REACT_BATCH non-empty string ids', () => {
    const fifty = Array.from({ length: MAX_REACT_BATCH }, (_, i) => `id-${i}`)
    expect(parseReact(reactPayload({ ids: fifty }))?.ids).toEqual(fifty)
  })

  it('drops oversized, empty or malformed id batches whole', () => {
    const fiftyOne = Array.from({ length: MAX_REACT_BATCH + 1 }, (_, i) => `id-${i}`)
    expect(parseReact(reactPayload({ ids: fiftyOne }))).toBeNull()
    expect(parseReact(reactPayload({ ids: [] }))).toBeNull()
    expect(parseReact(reactPayload({ ids: 'm-1' }))).toBeNull()
    expect(parseReact(reactPayload({ ids: ['m-1', 42] }))).toBeNull()
    expect(parseReact(reactPayload({ ids: ['m-1', ''] }))).toBeNull()
    expect(parseReact(reactPayload({ ids: null }))).toBeNull()
  })

  it('dedups ids keeping first-occurrence order', () => {
    expect(parseReact(reactPayload({ ids: ['b', 'a', 'b', 'c', 'a'] }))?.ids).toEqual([
      'b',
      'a',
      'c',
    ])
  })

  it('keeps a valid directed `to` and drops a malformed one whole', () => {
    expect(parseReact(reactPayload({ to: 'peer-9' }))).toEqual({
      ids: ['m-1'],
      emo: '👍',
      on: true,
      to: 'peer-9',
    })
    expect(parseReact(reactPayload({ to: '' }))).toBeNull()
    expect(parseReact(reactPayload({ to: 42 }))).toBeNull()
    expect(parseReact(reactPayload({ to: null }))).toBeNull()
  })

  it('drops non-object payloads', () => {
    expect(parseReact(null)).toBeNull()
    expect(parseReact('react')).toBeNull()
    expect(parseReact(['m-1'])).toBeNull()
  })
})

describe('reactSeenKey (issue #98: content-keyed replay dedup)', () => {
  it('keys identical payloads identically', () => {
    const first = reactSeenKey(parseReact(reactPayload())!)
    const second = reactSeenKey(parseReact(reactPayload())!)
    expect(first).toBe(second)
  })

  it('keys directed payloads apart from broadcasts with the same ids', () => {
    const broadcast = reactSeenKey(parseReact(reactPayload())!)
    const directed = reactSeenKey(parseReact(reactPayload({ to: 'peer-9' }))!)
    expect(directed).not.toBe(broadcast)
  })

  it('keys the inverse toggle apart so toggles survive dedup', () => {
    const on = reactSeenKey(parseReact(reactPayload({ on: true }))!)
    const off = reactSeenKey(parseReact(reactPayload({ on: false }))!)
    expect(off).not.toBe(on)
  })

  it('keys different emo or id sets apart', () => {
    const base = reactSeenKey(parseReact(reactPayload())!)
    expect(reactSeenKey(parseReact(reactPayload({ emo: '🎉' }))!)).not.toBe(base)
    expect(reactSeenKey(parseReact(reactPayload({ ids: ['m-2'] }))!)).not.toBe(base)
    expect(reactSeenKey(parseReact(reactPayload({ ids: ['m-1', 'm-2'] }))!)).not.toBe(base)
  })

  it('never collides with the envelope-id namespace of the shared seen set', () => {
    expect(reactSeenKey(parseReact(reactPayload())!)).toMatch(/^react:/)
  })
})

// ---------------------------------------------------------------------------
// Issue #102 — history gossip (phase 1): request validation, batch
// validation, the replay-path skew bound and the sender-side chunking math.
// ---------------------------------------------------------------------------

describe('history gossip bounds (issue #102, §7.1)', () => {
  it('pins the constants: 50 per request/share, 20 per batch, 48 KiB margin', () => {
    expect(MAX_HISTORY_REQUEST).toBe(50)
    expect(MAX_HISTORY_BATCH).toBe(20)
    expect(MAX_HISTORY_BATCH_BYTES).toBe(48 * 1024)
    // The margin is real: an at-margin batch can never trip the 64 KB
    // transport discard after chunk reassembly.
    expect(MAX_HISTORY_BATCH_BYTES).toBeLessThan(MAX_PAYLOAD_BYTES)
    // The count cap alone cannot guarantee the fit: 20 envelopes of the
    // honest maximum (4000-char body + envelope overhead) exceed 64 KB —
    // hence the measured-size rule.
    const fat = validChat({ body: 'a'.repeat(MAX_PLAINTEXT_LENGTH) })
    expect(
      JSON.stringify({ batch: Array.from({ length: MAX_HISTORY_BATCH }, () => fat) }).length,
    ).toBeGreaterThan(MAX_PAYLOAD_BYTES)
  })
})

describe('parseHistReq (issue #102, §7.1)', () => {
  it('accepts integer n within [1, 50]', () => {
    expect(parseHistReq({ n: 1 })).toEqual({ n: 1 })
    expect(parseHistReq({ n: 25 })).toEqual({ n: 25 })
    expect(parseHistReq({ n: MAX_HISTORY_REQUEST })).toEqual({ n: MAX_HISTORY_REQUEST })
  })

  it('drops out-of-bounds, fractional and malformed n silently', () => {
    expect(parseHistReq({ n: 0 })).toBeNull()
    expect(parseHistReq({ n: -1 })).toBeNull()
    expect(parseHistReq({ n: MAX_HISTORY_REQUEST + 1 })).toBeNull()
    expect(parseHistReq({ n: 2.5 })).toBeNull()
    expect(parseHistReq({ n: Number.NaN })).toBeNull()
    expect(parseHistReq({ n: Number.POSITIVE_INFINITY })).toBeNull()
    expect(parseHistReq({ n: '5' })).toBeNull()
    expect(parseHistReq({ n: null })).toBeNull()
    expect(parseHistReq({})).toBeNull()
    expect(parseHistReq({ n: 5, unexpected: 'ignored-but-valid-n' })).toEqual({ n: 5 })
  })

  it('drops non-object payloads', () => {
    expect(parseHistReq(null)).toBeNull()
    expect(parseHistReq('50')).toBeNull()
    expect(parseHistReq(50)).toBeNull()
    expect(parseHistReq([50])).toBeNull()
    expect(parseHistReq(undefined)).toBeNull()
  })
})

describe('parseHistBatch (issue #102, §7.1: shape checks kept, chat-only)', () => {
  it('accepts and normalizes a valid batch (unknown fields dropped)', () => {
    const parsed = parseHistBatch({
      batch: [{ ...validChat(), unexpected: 'ignored per §7.3' }, validChat({ id: 'id-2' })],
    })
    expect(parsed).toEqual([validChat(), validChat({ id: 'id-2' })])
  })

  it('accepts a single-envelope batch at both count edges', () => {
    expect(parseHistBatch({ batch: [validChat()] })).toEqual([validChat()])
    const twenty = Array.from({ length: MAX_HISTORY_BATCH }, (_, i) => validChat({ id: `id-${i}` }))
    expect(parseHistBatch({ batch: twenty })).toEqual(twenty)
  })

  it('drops empty and over-cap batches whole', () => {
    expect(parseHistBatch({ batch: [] })).toBeNull()
    expect(
      parseHistBatch({
        batch: Array.from({ length: MAX_HISTORY_BATCH + 1 }, (_, i) =>
          validChat({ id: `id-${i}` }),
        ),
      }),
    ).toBeNull()
    expect(parseHistBatch({ batch: 'chat' })).toBeNull()
    expect(parseHistBatch({})).toBeNull()
  })

  it('drops the WHOLE batch when one envelope fails parseEnvelope', () => {
    const good = validChat({ id: 'id-good' })
    expect(parseHistBatch({ batch: [good, validChat({ id: '' })] })).toBeNull()
    expect(parseHistBatch({ batch: [good, { ...good, v: 3 }] })).toBeNull()
    expect(parseHistBatch({ batch: [good, { ...good, ts: Number.NaN }] })).toBeNull()
    expect(parseHistBatch({ batch: [good, null] })).toBeNull()
  })

  it('drops the WHOLE batch on a non-chat envelope — DMs are never gossiped', () => {
    const good = validChat({ id: 'id-good' })
    const dmV3 = {
      ...validChat(),
      id: 'id-dm',
      v: DM_PROTOCOL_VERSION,
      kind: 'dm' as const,
      to: 'peer-b',
    }
    // A structurally valid dm is still a protocol violation in a batch.
    expect(parseHistBatch({ batch: [good, dmV3] })).toBeNull()
    // A v3 chat is dropped by parseEnvelope's per-kind gate anyway.
    expect(parseHistBatch({ batch: [good, { ...good, v: DM_PROTOCOL_VERSION }] })).toBeNull()
  })

  it('drops non-object payloads', () => {
    expect(parseHistBatch(null)).toBeNull()
    expect(parseHistBatch('batch')).toBeNull()
    expect(parseHistBatch([validChat()])).toBeNull()
    expect(parseHistBatch(undefined)).toBeNull()
  })
})

describe('isWithinFutureSkew (issue #102: the freshness bound the replay path keeps)', () => {
  const NOW = 1_800_000_000_000

  it('admits up to MAX_CLOCK_SKEW_MS into the future, rejects beyond', () => {
    expect(isWithinFutureSkew(NOW, NOW)).toBe(true)
    expect(isWithinFutureSkew(NOW + MAX_CLOCK_SKEW_MS, NOW)).toBe(true)
    expect(isWithinFutureSkew(NOW + MAX_CLOCK_SKEW_MS + 1, NOW)).toBe(false)
  })

  it('has NO age bound — day-old timestamps pass, unlike the live window', () => {
    expect(isWithinFutureSkew(NOW - MAX_ENVELOPE_AGE_MS - 1, NOW)).toBe(true)
    expect(isWithinFutureSkew(NOW - 24 * 60 * 60 * 1000, NOW)).toBe(true)
    // The contrast that justifies the separate helper: the live path drops
    // the same stamps.
    expect(isWithinFreshnessWindow(NOW - MAX_ENVELOPE_AGE_MS - 1, NOW)).toBe(false)
  })
})

describe('chunkHistBatches (issue #102: sender-side size-margin chunking)', () => {
  function encodedBytes(batch: Envelope[]): number {
    return new TextEncoder().encode(JSON.stringify({ batch })).byteLength
  }

  it('splits 50 small envelopes by count: 20 / 20 / 10, in order', () => {
    const fifty = Array.from({ length: MAX_HISTORY_REQUEST }, (_, i) =>
      validChat({ id: `id-${i}` }),
    )
    const batches = chunkHistBatches(fifty)
    expect(batches.map((batch) => batch.length)).toEqual([20, 20, 10])
    expect(batches.flat()).toEqual(fifty)
    for (const batch of batches) {
      expect(encodedBytes(batch)).toBeLessThanOrEqual(MAX_HISTORY_BATCH_BYTES)
    }
  })

  it('chunks by encoded size before the count cap when bodies are fat', () => {
    // 13 envelopes of the 4000-char maximum: ~53 KB total, so a single
    // count-batch of 13 would be over the margin — size must split first.
    const fat = Array.from({ length: 13 }, (_, i) =>
      validChat({ id: `id-${i}`, body: 'a'.repeat(MAX_PLAINTEXT_LENGTH) }),
    )
    const batches = chunkHistBatches(fat)
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.flat()).toEqual(fat)
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(MAX_HISTORY_BATCH)
      expect(encodedBytes(batch)).toBeLessThanOrEqual(MAX_HISTORY_BATCH_BYTES)
      // Honest max bodies can never exceed the margin one envelope at a
      // time, so every batch is non-empty.
      expect(batch.length).toBeGreaterThan(0)
    }
  })

  it('drops an envelope whose own encoding exceeds the margin (defense)', () => {
    // Unreachable for parseEnvelope-valid input (body caps), pinned as
    // defense against future cap drift.
    const fat = validChat({ id: 'id-fat', body: 'a'.repeat(50_000) })
    const small = validChat({ id: 'id-small' })
    const batches = chunkHistBatches([fat, small])
    expect(batches).toEqual([[small]])
  })

  it('returns no batches for empty input', () => {
    expect(chunkHistBatches([])).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Issue #298 — the optional `presence` capability field `caps` (spec
// §7.1/§7.3/§12.1): the announce-side builder and the strict receive-side
// validation under the drop-whole discipline.
// ---------------------------------------------------------------------------

function presencePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { nick: 'zorro-bravo', fp: 'A31F 09BC 77D2 4E5A', ...overrides }
}

describe('buildPresenceCaps (issue #298, spec §7.1/§12.1: coarse announce)', () => {
  it('announces the exact current protocol constants', () => {
    expect(PROTOCOL_VERSION).toBe(1)
    expect(DM_PROTOCOL_VERSION).toBe(4)
    expect(buildPresenceCaps()).toEqual({ pv: 1, dmPv: 4 })
    expect(Object.keys(buildPresenceCaps())).toEqual(['pv', 'dmPv'])
  })

  it('returns a fresh pair per call, always inside the wire bounds', () => {
    const a = buildPresenceCaps()
    const b = buildPresenceCaps()
    expect(a).not.toBe(b) // no shared mutable reference
    expect(a).toEqual(b)
    for (const caps of [a, b]) {
      expect(caps.pv).toBeGreaterThanOrEqual(MIN_CAP_VALUE)
      expect(caps.pv).toBeLessThanOrEqual(MAX_CAP_VALUE)
      expect(caps.dmPv).toBeGreaterThanOrEqual(MIN_CAP_VALUE)
      expect(caps.dmPv).toBeLessThanOrEqual(MAX_CAP_VALUE)
    }
  })

  // Issue #405 (task 3) — the additive dmGate bit: armed only by the caller
  // that announces on a swarm where the contacts-only gate bites; the
  // gate-less form stays byte-identical to #298's (the wire-cheapest honest
  // form — absence IS the no-gate statement, so `false` is never sent).
  it('arms the dmGate bit exactly when asked; the default omits the key entirely', () => {
    const armed = buildPresenceCaps(true)
    expect(armed).toEqual({ pv: 1, dmPv: 4, dmGate: true })
    expect(Object.keys(armed)).toEqual(['pv', 'dmPv', 'dmGate'])
    expect(armed.dmGate).toBe(true)
    // A fresh object per call here too — no shared mutable reference.
    expect(buildPresenceCaps(true)).not.toBe(armed)
    expect(buildPresenceCaps(true)).toEqual(armed)

    // The no-gate forms: the explicit false AND the default both stay the
    // bare #298 pair — no `dmGate` key on the wire at all.
    expect(buildPresenceCaps(false)).toEqual({ pv: 1, dmPv: 4 })
    expect(Object.keys(buildPresenceCaps(false))).toEqual(['pv', 'dmPv'])
    expect('dmGate' in buildPresenceCaps(false)).toBe(false)
    expect('dmGate' in buildPresenceCaps()).toBe(false)
    expect(JSON.stringify(buildPresenceCaps())).toBe('{"pv":1,"dmPv":4}')
  })
})

describe('parsePresenceCaps (issue #298, spec §7.3: strict, drop-whole)', () => {
  it('pins the wire bounds at 1..99', () => {
    expect(MIN_CAP_VALUE).toBe(1)
    expect(MAX_CAP_VALUE).toBe(99)
  })

  it('ABSENT caps is valid — a legacy sender announces nothing (undefined)', () => {
    expect(parsePresenceCaps(presencePayload())).toBeUndefined()
    expect(parsePresenceCaps(presencePayload({ caps: undefined }))).toBeUndefined()
    // This validator decides the caps field alone: a payload missing fp
    // too is not its verdict — nick/fp stay the handler's loose checks.
    expect(parsePresenceCaps({ nick: 'solo' })).toBeUndefined()
  })

  it('accepts a valid announcement, normalized to exactly the two keys', () => {
    const parsed = parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4 } }))
    expect(parsed).toEqual({ pv: 1, dmPv: 4 })
    expect(Object.keys(parsed as PeerCaps)).toEqual(['pv', 'dmPv'])
  })

  it('accepts the boundary integers 1 and 99 on both members', () => {
    expect(
      parsePresenceCaps(presencePayload({ caps: { pv: MIN_CAP_VALUE, dmPv: MIN_CAP_VALUE } })),
    ).toEqual({ pv: 1, dmPv: 1 })
    expect(
      parsePresenceCaps(presencePayload({ caps: { pv: MAX_CAP_VALUE, dmPv: MAX_CAP_VALUE } })),
    ).toEqual({ pv: 99, dmPv: 99 })
    expect(
      parsePresenceCaps(presencePayload({ caps: { pv: MIN_CAP_VALUE, dmPv: MAX_CAP_VALUE } })),
    ).toEqual({ pv: 1, dmPv: 99 })
  })

  it('drops the WHOLE payload on an out-of-range member (0, 100, negative)', () => {
    for (const bad of [0, 100, -1, MIN_CAP_VALUE - 1, MAX_CAP_VALUE + 1]) {
      expect(parsePresenceCaps(presencePayload({ caps: { pv: bad, dmPv: 4 } }))).toBeNull()
      expect(parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: bad } }))).toBeNull()
    }
  })

  it('drops the WHOLE payload on a non-integer, NaN or non-number member', () => {
    for (const bad of [
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '1',
      null,
      true,
    ]) {
      expect(parsePresenceCaps(presencePayload({ caps: { pv: bad, dmPv: 4 } }))).toBeNull()
      expect(parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: bad } }))).toBeNull()
    }
  })

  it('drops the WHOLE payload on a missing or extra key', () => {
    expect(parsePresenceCaps(presencePayload({ caps: { pv: 1 } }))).toBeNull()
    expect(parsePresenceCaps(presencePayload({ caps: { dmPv: 4 } }))).toBeNull()
    expect(parsePresenceCaps(presencePayload({ caps: {} }))).toBeNull()
    expect(parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4, extra: 1 } }))).toBeNull()
    // A key present with an undefined value is NOT absent — it is a violation.
    expect(
      parsePresenceCaps(presencePayload({ caps: { pv: undefined, dmPv: 4 } })),
    ).toBeNull()
  })

  it('drops the WHOLE payload when caps is not a plain object', () => {
    for (const bad of [[1, 4], null, 42, 'caps', true]) {
      expect(parsePresenceCaps(presencePayload({ caps: bad }))).toBeNull()
    }
  })

  it('never mutates the payload and reads only the caps field', () => {
    const payload = presencePayload({ caps: { pv: 1, dmPv: 4 } })
    const snapshot = JSON.stringify(payload)
    parsePresenceCaps(payload)
    expect(JSON.stringify(payload)).toBe(snapshot)
  })

  it('mixed builds — an OLD build announce (no caps) parses as before', () => {
    const oldWire = JSON.parse(JSON.stringify({ nick: 'zorro-bravo', fp: 'A31F' }))
    expect(Object.keys(oldWire)).toEqual(['nick', 'fp'])
    expect(parsePresenceCaps(oldWire)).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 3) — the additive `dmGate` bit in the caps validator: the
// tri-state matrix. The bit joins the KEY contract (the valid shapes stay
// exactly the pair, or the pair + a boolean dmGate) but gets FIELD-LEVEL
// tolerance on its VALUE: junk reads as absent, never a guess, because the
// bit can only ever add a restriction downstream and the receiver-side gate
// does not depend on it.
// ---------------------------------------------------------------------------

describe('parsePresenceCaps dmGate bit (issue #405, task 3: additive tri-state)', () => {
  it('accepts dmGate:true, normalized to exactly the three keys', () => {
    const parsed = parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4, dmGate: true } }))
    expect(parsed).toEqual({ pv: 1, dmPv: 4, dmGate: true })
    expect(parsed?.dmGate).toBe(true)
    expect(Object.keys(parsed as PeerCaps)).toEqual(['pv', 'dmPv', 'dmGate'])
  })

  it('accepts an explicit dmGate:false — an honest no-gate claim, carried as stated', () => {
    const parsed = parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4, dmGate: false } }))
    expect(parsed).toEqual({ pv: 1, dmPv: 4, dmGate: false })
    expect(Object.keys(parsed as PeerCaps)).toEqual(['pv', 'dmPv', 'dmGate'])
  })

  it('absent dmGate stays the legacy two-key form (a pre-#405 announce)', () => {
    const parsed = parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4 } }))
    expect(parsed).toEqual({ pv: 1, dmPv: 4 })
    expect('dmGate' in (parsed as PeerCaps)).toBe(false)
  })

  it('junk bit values read as ABSENT — the announce stays valid, the value is never honored', () => {
    for (const junk of ['yes', 'true', 1, 0, NaN, null, { armed: true }, [true]]) {
      const parsed = parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4, dmGate: junk } }))
      // The announce is NOT dropped (field-level tolerance), but the bit is
      // normalized OUT — the pair states only what is honored, no guess.
      expect(parsed).toEqual({ pv: 1, dmPv: 4 })
      expect('dmGate' in (parsed as PeerCaps)).toBe(false)
    }
    // An in-memory key holding undefined is tolerated the same way (JSON
    // cannot produce it; the in-check matches it).
    const undefinedShaped = { pv: 1, dmPv: 4, dmGate: undefined }
    const parsed = parsePresenceCaps(presencePayload({ caps: undefinedShaped }))
    expect(parsed).toEqual({ pv: 1, dmPv: 4 })
    expect('dmGate' in (parsed as PeerCaps)).toBe(false)
  })

  it('the key-set contract stays strict around the bit: unknown fourth keys and half pairs still drop WHOLE', () => {
    // A fourth (unknown, future) key voids the announcement whole — the
    // additive contract runs one direction only.
    expect(
      parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4, dmGate: true, extra: 1 } })),
    ).toBeNull()
    expect(parsePresenceCaps(presencePayload({ caps: { pv: 1, dmPv: 4, extra: 1 } }))).toBeNull()
    // A missing pair member is a violation with or without the bit present.
    expect(parsePresenceCaps(presencePayload({ caps: { pv: 1, dmGate: true } }))).toBeNull()
    expect(parsePresenceCaps(presencePayload({ caps: { dmPv: 4, dmGate: true } }))).toBeNull()
    // The pair-member undefined-value pin (§7.3) is untouched by the bit.
    expect(parsePresenceCaps(presencePayload({ caps: { pv: undefined, dmPv: 4 } }))).toBeNull()
  })

  it('never mutates the payload, junk bit included', () => {
    const payload = presencePayload({ caps: { pv: 1, dmPv: 4, dmGate: 'yes' } })
    const snapshot = JSON.stringify(payload)
    parsePresenceCaps(payload)
    expect(JSON.stringify(payload)).toBe(snapshot)
  })

  it('the bit survives a JSON round trip; the bare pair round-trips without it', () => {
    const armed = { nick: 'zorro-bravo', fp: 'A31F', caps: buildPresenceCaps(true) }
    const armedRoundTrip = JSON.parse(JSON.stringify(armed)) as Record<string, unknown>
    expect(parsePresenceCaps(armedRoundTrip)).toEqual({
      pv: PROTOCOL_VERSION,
      dmPv: DM_PROTOCOL_VERSION,
      dmGate: true,
    })

    const bare = { nick: 'zorro-bravo', fp: 'A31F', caps: buildPresenceCaps(false) }
    const bareJson = JSON.stringify(bare)
    expect(bareJson).not.toContain('dmGate')
    expect(parsePresenceCaps(JSON.parse(bareJson) as Record<string, unknown>)).toEqual({
      pv: PROTOCOL_VERSION,
      dmPv: DM_PROTOCOL_VERSION,
    })
  })
})

describe('presence wire format (issue #298: byte-identical when caps is absent)', () => {
  it('the caps-less announce emits no new keys, both directions keep working', () => {
    // Exactly what the room manager builds and sends today: task 3 attaches
    // caps explicitly at the call site — the builder is never auto-merged.
    const legacy = { nick: 'zorro-bravo', fp: 'A31F' }
    const legacyJson = JSON.stringify(legacy)
    expect(legacyJson).toBe('{"nick":"zorro-bravo","fp":"A31F"}')
    expect(legacyJson).not.toContain('caps')

    // An old build's announce crossing the wire into this build: parses
    // fine, no announcement.
    const roundTripped = JSON.parse(legacyJson) as Record<string, unknown>
    expect(roundTripped).toEqual(legacy)
    expect(parsePresenceCaps(roundTripped)).toBeUndefined()

    // A new build's announce rides the same action: caps survives a JSON
    // round-trip intact and validates to the live constants.
    const announced = { nick: 'zorro-bravo', fp: 'A31F', caps: buildPresenceCaps() }
    const announcedRoundTrip = JSON.parse(JSON.stringify(announced)) as Record<string, unknown>
    expect(announcedRoundTrip).toEqual(announced)
    expect(parsePresenceCaps(announcedRoundTrip)).toEqual({
      pv: PROTOCOL_VERSION,
      dmPv: DM_PROTOCOL_VERSION,
    })
  })
})

describe('derivePeerCompat (issue #298, spec §12.1: the one pure compat derivation)', () => {
  // Table-driven over the exact §12.1 mixed-build matrix: (announce?, ephkeys?)
  // → channel state, with ownDmPv pinned at the live DM_PROTOCOL_VERSION.
  const matrix: Array<{
    what: string
    announced: PeerCaps | null | undefined
    hasEphkeys: boolean
    expected: PeerChannelCompat
  }> = [
    {
      what: 'announce matching dmPv → compatible (even with no ephkeys signal)',
      announced: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION },
      hasEphkeys: false,
      expected: 'compatible',
    },
    {
      what: 'announce matching dmPv with ephkeys too → compatible',
      announced: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION },
      hasEphkeys: true,
      expected: 'compatible',
    },
    {
      what: 'announce with a foreign dmPv → formatIncompatible (ephkeys irrelevant)',
      announced: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION - 1 },
      hasEphkeys: true,
      expected: 'formatIncompatible',
    },
    {
      what: 'announce with a foreign dmPv and no ephkeys → formatIncompatible',
      announced: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION + 1 },
      hasEphkeys: false,
      expected: 'formatIncompatible',
    },
    {
      what: 'a pv mismatch alone NEVER blocks — informational, dmPv decides',
      announced: { pv: PROTOCOL_VERSION + 1, dmPv: DM_PROTOCOL_VERSION },
      hasEphkeys: false,
      expected: 'compatible',
    },
    {
      what: 'announce absent + ephkeys → compatible (pre-#298 post-#93 build)',
      announced: undefined,
      hasEphkeys: true,
      expected: 'compatible',
    },
    {
      what: 'announce absent + no ephkeys → legacy (pre-#93 build)',
      announced: undefined,
      hasEphkeys: false,
      expected: 'legacy',
    },
    {
      what: 'a dropped announce (null) folds into absent — no announcement state',
      announced: null,
      hasEphkeys: true,
      expected: 'compatible',
    },
    {
      what: 'a dropped announce (null) with no ephkeys → legacy',
      announced: null,
      hasEphkeys: false,
      expected: 'legacy',
    },
    {
      what: 'boundary announce values stay plain integer comparisons',
      announced: { pv: MIN_CAP_VALUE, dmPv: MIN_CAP_VALUE },
      hasEphkeys: false,
      expected: 'formatIncompatible',
    },
    {
      what: 'boundary dmPv matching ours → compatible',
      announced: { pv: MAX_CAP_VALUE, dmPv: DM_PROTOCOL_VERSION },
      hasEphkeys: false,
      expected: 'compatible',
    },
  ]
  for (const row of matrix) {
    it(row.what, () => {
      expect(derivePeerCompat(row.announced, row.hasEphkeys, DM_PROTOCOL_VERSION)).toBe(
        row.expected,
      )
    })
  }

  // Issue #405 (task 3) — the additive dmGate bit NEVER moves the verdict:
  // compat folds `dmPv` alone (format truth), the bit is the sender's
  // acceptance POLICY. Pin the non-interaction over both announce states the
  // bit can ride and both bit values, against the exact bare-announce
  // verdicts the matrix above pins.
  it('a gate announce folds to the SAME verdict as the same announce without the bit (additive non-interaction)', () => {
    const matching: PeerCaps = { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION }
    const foreign: PeerCaps = { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION - 1 }
    for (const dmGate of [true, false] as const) {
      expect(derivePeerCompat({ ...matching, dmGate }, false, DM_PROTOCOL_VERSION)).toBe(
        derivePeerCompat(matching, false, DM_PROTOCOL_VERSION),
      )
      expect(derivePeerCompat({ ...matching, dmGate }, true, DM_PROTOCOL_VERSION)).toBe('compatible')
      expect(derivePeerCompat({ ...foreign, dmGate }, true, DM_PROTOCOL_VERSION)).toBe(
        'formatIncompatible',
      )
      expect(derivePeerCompat({ ...foreign, dmGate }, false, DM_PROTOCOL_VERSION)).toBe(
        'formatIncompatible',
      )
    }
  })
})

// ---------------------------------------------------------------------------
// Issue #389 — the session-only room topic: the capped drop-whole validator
// for the new NAMED `topic` action (mixed-build safe without a version
// bump; old builds park the unregistered name — pinned in
// tests/roomManager.test.ts).
// ---------------------------------------------------------------------------

describe('TOPIC_MAX_LENGTH (issue #389)', () => {
  it('pins the cap at 200 characters after sanitization', () => {
    expect(TOPIC_MAX_LENGTH).toBe(200)
  })
})

describe('parseTopic (issue #389, §7.1: capped validator, drop-whole)', () => {
  it('accepts a valid string topic', () => {
    expect(parseTopic({ topic: 'movie night' })).toEqual({ topic: 'movie night' })
  })

  it('trims surrounding whitespace (the chat-text send path, mirrored)', () => {
    expect(parseTopic({ topic: '  movie night  ' })).toEqual({ topic: 'movie night' })
    expect(parseTopic({ topic: '\tmovie night\n' })).toEqual({ topic: 'movie night' })
  })

  it('accepts exactly TOPIC_MAX_LENGTH characters after trimming', () => {
    const atCap = 'a'.repeat(TOPIC_MAX_LENGTH)
    expect(parseTopic({ topic: atCap })).toEqual({ topic: atCap })
    // The cap applies AFTER trim: pad a shorter topic with spaces.
    expect(parseTopic({ topic: `  ${atCap.slice(10)}${' '.repeat(10)}  ` })).toEqual({
      topic: atCap.slice(10),
    })
  })

  it('drops an oversized topic whole (no truncation — it would lie about what peers saw)', () => {
    expect(parseTopic({ topic: 'a'.repeat(TOPIC_MAX_LENGTH + 1) })).toBeNull()
    // Even when trimming would bring it under the cap: the trim runs first,
    // so the cap judges the SANITIZED length.
    expect(parseTopic({ topic: `${'a'.repeat(TOPIC_MAX_LENGTH)}  ` })).toEqual({
      topic: 'a'.repeat(TOPIC_MAX_LENGTH),
    })
    expect(parseTopic({ topic: `  ${'a'.repeat(TOPIC_MAX_LENGTH + 1)}` })).toBeNull()
  })

  it('accepts null as the explicit CLEAR', () => {
    expect(parseTopic({ topic: null })).toEqual({ topic: null })
  })

  it('drops a missing topic property (a clear is explicit, never implicit)', () => {
    expect(parseTopic({})).toBeNull()
    expect(parseTopic({ other: 'x' })).toBeNull()
  })

  it('drops non-string non-null topic values', () => {
    expect(parseTopic({ topic: 42 })).toBeNull()
    expect(parseTopic({ topic: true })).toBeNull()
    expect(parseTopic({ topic: ['movie night'] })).toBeNull()
    expect(parseTopic({ topic: { text: 'movie night' } })).toBeNull()
    // undefined ≡ missing: an honest sender states null to clear.
    expect(parseTopic({ topic: undefined })).toBeNull()
  })

  it('drops a topic that trims to empty (an honest sender never sends an empty topic)', () => {
    expect(parseTopic({ topic: '' })).toBeNull()
    expect(parseTopic({ topic: '   ' })).toBeNull()
  })

  it('tolerates unknown extra fields and returns only the normalized topic', () => {
    const parsed = parseTopic({ topic: 'picnic', junk: 'ignored', nested: { a: 1 } })
    expect(parsed).toEqual({ topic: 'picnic' })
    expect(Object.keys(parsed as object)).toEqual(['topic'])
  })

  it('drops non-object payloads', () => {
    expect(parseTopic(null)).toBeNull()
    expect(parseTopic('movie night')).toBeNull()
    expect(parseTopic(42)).toBeNull()
    expect(parseTopic(['movie night'])).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Issue #436 — the ephemeral app-data channel's pure half: reserved-action
// pinning, topic validation, frame caps and the binary frame codec.
// ---------------------------------------------------------------------------

describe('RESERVED_PROTOCOL_ACTIONS (issue #436: the pinned guard list)', () => {
  it('pins the app-data wire action itself alongside every protocol verb', () => {
    // The list is the collision guard's single source; its own membership
    // is what the drift test below (roomManagerAppData) checks against the
    // live registry. Pinned here so the guard can never silently shrink.
    expect(RESERVED_PROTOCOL_ACTIONS).toContain('app-data')
    expect(RESERVED_PROTOCOL_ACTIONS).toContain('chat')
    expect(RESERVED_PROTOCOL_ACTIONS).toContain('dm')
    expect(RESERVED_PROTOCOL_ACTIONS).toContain('keys')
    expect(RESERVED_PROTOCOL_ACTIONS.some((name) => name.startsWith('call-'))).toBe(true)
    expect(RESERVED_PROTOCOL_ACTIONS.some((name) => name.startsWith('file-'))).toBe(true)
    expect(RESERVED_PROTOCOL_ACTIONS.some((name) => name.startsWith('draw-'))).toBe(true)
  })
})

describe('validateAppDataTopic (issue #436, §7.3 gate)', () => {
  it('accepts namespaced identifier topics verbatim', () => {
    expect(validateAppDataTopic('game.ready')).toBe('game.ready')
    expect(validateAppDataTopic('cursor')).toBe('cursor')
    expect(validateAppDataTopic('poll:1')).toBe('poll:1')
    expect(validateAppDataTopic('doc-lock~hint_2')).toBe('doc-lock~hint_2')
    expect(validateAppDataTopic('Room7')).toBe('Room7')
    expect(validateAppDataTopic('9lives')).toBe('9lives')
  })

  it('accepts exactly APP_DATA_TOPIC_MAX_LENGTH characters', () => {
    const atCap = 'a'.repeat(APP_DATA_TOPIC_MAX_LENGTH)
    expect(validateAppDataTopic(atCap)).toBe(atCap)
    expect(validateAppDataTopic(`${atCap}x`)).toBeNull()
  })

  it('rejects empty, non-string and out-of-shape topics (no trimming — a topic is an identifier)', () => {
    expect(validateAppDataTopic('')).toBeNull()
    expect(validateAppDataTopic(undefined)).toBeNull()
    expect(validateAppDataTopic(42)).toBeNull()
    expect(validateAppDataTopic(null)).toBeNull()
    expect(validateAppDataTopic(['game'])).toBeNull()
    // Not trimmed: surrounding whitespace is a forbidden character.
    expect(validateAppDataTopic(' game ')).toBeNull()
  })

  it('rejects the forbidden character set (path tricks, @-prefix, whitespace, control, non-ASCII)', () => {
    expect(validateAppDataTopic('a/b')).toBeNull() // path-like
    expect(validateAppDataTopic('@internal')).toBeNull() // Trystero internal-action class
    expect(validateAppDataTopic('.hidden')).toBeNull() // must start alnum
    expect(validateAppDataTopic('_under')).toBeNull()
    expect(validateAppDataTopic('a b')).toBeNull()
    expect(validateAppDataTopic('a\tb')).toBeNull()
    expect(validateAppDataTopic('a\u0000b')).toBeNull()
    expect(validateAppDataTopic('añadir')).toBeNull()
    expect(validateAppDataTopic('🎮')).toBeNull()
  })

  it('rejects every reserved protocol action name as a topic', () => {
    for (const action of RESERVED_PROTOCOL_ACTIONS) {
      expect(validateAppDataTopic(action)).toBeNull()
    }
    expect(isReservedAppDataTopic('chat')).toBe(true)
    expect(isReservedAppDataTopic('not-an-action')).toBe(false)
  })
})

describe('MAX_APP_DATA_PAYLOAD_BYTES (issue #436: safe margin under the transport cap)', () => {
  it('keeps a worst-case frame well under MAX_PAYLOAD_BYTES', () => {
    expect(MAX_APP_DATA_PAYLOAD_BYTES).toBe(48 * 1024)
    // Header (4) + topic at the charset's byte-for-byte cap + payload,
    // then the binary seal's fixed overhead (IV + GCM tag = 28): the whole
    // wire form must clear the transport discard with room to spare.
    const worstFrame =
      4 + APP_DATA_TOPIC_MAX_LENGTH + MAX_APP_DATA_PAYLOAD_BYTES + CHUNK_SEAL_OVERHEAD_BYTES
    expect(isOversized(worstFrame)).toBe(false)
  })
})

describe('buildAppDataFrame / parseAppDataFrame (issue #436: the binary frame codec)', () => {
  it('round-trips a JSON payload', () => {
    const frame = buildAppDataFrame('game.ready', { ok: true, score: 3 })
    expect(frame).not.toBeNull()
    const parsed = parseAppDataFrame(frame)
    expect(parsed).toEqual({ topic: 'game.ready', payload: { ok: true, score: 3 } })
  })

  it('round-trips a binary payload byte-for-byte', () => {
    const bytes = new Uint8Array([1, 2, 3, 250, 251, 0xff])
    const frame = buildAppDataFrame('tick', bytes)
    expect(frame).not.toBeNull()
    const parsed = parseAppDataFrame(frame)
    expect(parsed?.topic).toBe('tick')
    expect(parsed?.payload).toBeInstanceOf(Uint8Array)
    expect(Array.from(parsed?.payload as Uint8Array)).toEqual([1, 2, 3, 250, 251, 0xff])
  })

  it('round-trips every JSON value class (string, number, bool, null, array, nested)', () => {
    for (const value of ['hi', 42, 1.5, true, false, null, [1, 'two', null], { a: { b: [1] } }]) {
      const parsed = parseAppDataFrame(buildAppDataFrame('misc', value))
      expect(parsed).toEqual({ topic: 'misc', payload: value })
    }
  })

  it('pins the frame layout: version, kind flag, uint16 BE topic length, then topic+payload', () => {
    const frame = buildAppDataFrame('ab', Uint8Array.from([9])) as Uint8Array
    expect(frame[0]).toBe(APP_DATA_FRAME_VERSION)
    expect(frame[1]).toBe(1) // binary kind
    expect(frame[2]).toBe(0)
    expect(frame[3]).toBe(2)
    expect(Array.from(frame.slice(4, 6))).toEqual([97, 98]) // 'ab'
    expect(Array.from(frame.slice(6))).toEqual([9])
    // JSON kind flags 0.
    expect((buildAppDataFrame('ab', 1) as Uint8Array)[1]).toBe(0)
  })

  it('rejects an invalid topic (charset, length, reserved) — nothing to send', () => {
    expect(buildAppDataFrame('chat', 'x')).toBeNull()
    expect(buildAppDataFrame('a/b', 'x')).toBeNull()
    expect(buildAppDataFrame('', 'x')).toBeNull()
    expect(buildAppDataFrame('a'.repeat(APP_DATA_TOPIC_MAX_LENGTH + 1), 'x')).toBeNull()
    expect(buildAppDataFrame(42, 'x')).toBeNull()
  })

  it('rejects a payload over MAX_APP_DATA_PAYLOAD_BYTES whole (never truncates)', () => {
    const over = new Uint8Array(MAX_APP_DATA_PAYLOAD_BYTES + 1)
    expect(buildAppDataFrame('big', over)).toBeNull()
    // At-cap binary payload builds.
    expect(buildAppDataFrame('big', new Uint8Array(MAX_APP_DATA_PAYLOAD_BYTES))).not.toBeNull()
  })

  it('rejects non-JSON-encodable payloads', () => {
    expect(buildAppDataFrame('f', () => 1)).toBeNull()
    expect(buildAppDataFrame('f', undefined)).toBeNull()
    expect(buildAppDataFrame('f', Symbol('x'))).toBeNull()
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(buildAppDataFrame('f', cyclic)).toBeNull()
  })

  it('parse rejects garbage, foreign versions, truncations, bad kind bytes and bad topics', () => {
    expect(parseAppDataFrame('not bytes')).toBeNull()
    expect(parseAppDataFrame(new Uint8Array(3))).toBeNull() // shorter than the header
    expect(parseAppDataFrame(null)).toBeNull()
    // Foreign frame version.
    const foreign = buildAppDataFrame('t', 1) as Uint8Array
    const mutated = Uint8Array.from(foreign)
    mutated[0] = 99
    expect(parseAppDataFrame(mutated)).toBeNull()
    // Kind byte outside {0, 1}.
    const badKind = Uint8Array.from(buildAppDataFrame('t', 1) as Uint8Array)
    badKind[1] = 2
    expect(parseAppDataFrame(badKind)).toBeNull()
    // Topic length overruns the frame.
    const overrun = Uint8Array.from(buildAppDataFrame('t', 1) as Uint8Array)
    overrun[3] = 200
    expect(parseAppDataFrame(overrun)).toBeNull()
    // Zero-length topic field.
    const zeroTopic = Uint8Array.from(buildAppDataFrame('t', 1) as Uint8Array)
    zeroTopic[2] = 0
    zeroTopic[3] = 0
    expect(parseAppDataFrame(zeroTopic)).toBeNull()
    // A hand-built frame whose topic is a reserved action: dropped at parse.
    const reserved = new TextEncoder().encode('chat')
    const hand = new Uint8Array(4 + reserved.length + 2)
    hand[0] = APP_DATA_FRAME_VERSION
    hand[1] = 0
    hand[2] = 0
    hand[3] = reserved.length
    hand.set(reserved, 4)
    hand.set(new TextEncoder().encode('{}'), 4 + reserved.length)
    expect(parseAppDataFrame(hand)).toBeNull()
    // Unparseable JSON payload (kind 0 with junk bytes).
    const junk = buildAppDataFrame('t', 1) as Uint8Array
    const payloadStart = 4 + junk[3]
    const junkFrame = new Uint8Array(payloadStart + 4)
    junkFrame.set(junk.slice(0, payloadStart))
    junkFrame[1] = 0
    junkFrame.set(new TextEncoder().encode('nope'), payloadStart)
    expect(parseAppDataFrame(junkFrame)).toBeNull()
  })

  it('parse rejects a frame whose topic violates the charset even with a well-formed header', () => {
    const bad = new TextEncoder().encode('a/b')
    const frame = new Uint8Array(4 + bad.length + 2)
    frame[0] = APP_DATA_FRAME_VERSION
    frame[1] = 0
    frame[2] = 0
    frame[3] = bad.length
    frame.set(bad, 4)
    frame.set(new TextEncoder().encode('{}'), 4 + bad.length)
    expect(parseAppDataFrame(frame)).toBeNull()
  })
})
