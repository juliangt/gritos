import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import spec from '../docs/spec.md?raw'
import { setLocale, t } from '../src/i18n/index'

/**
 * Release guard for audit E7 (RF-02's one-step leave-and-join offer at the
 * active-room cap; polish umbrella #166, #286). K3 marked the clause
 * "planned, not shipped" pending this audit point — this pins the coherent
 * flip to shipped:
 *
 *  1. spec RF-02's acceptance carries the offer as implemented (the notice
 *     plus the per-room "Leave & join" rows) and no longer carries the
 *     planned marker,
 *  2. roadmap item 12.9 flips to implemented with the shipped mechanics
 *     (sequential swap, B7 consent, D17 busy pattern, focused success),
 *  3. the manual QA matrix ships in `docs/qa-checklist.md` and the
 *     cap-behavior rows (M1-7, M2-16) quote the offer,
 *  4. the features reference stays coherent (its only "planned, not
 *     shipped" marker is E6's mention marker — E7 appears nowhere),
 *  5. the i18n contract holds: the offer's four keys resolve in en and es
 *     (tuteo), and the cap notice they hang under stays the single-sourced
 *     `errors.roomLimitReached` template.
 *
 * The docs are read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

describe('leave-and-join offer documentation (audit E7)', () => {
  it('flips spec RF-02: the offer is implemented, the planned marker is gone', () => {
    expect(spec).toContain(
      'the UI offers to leave an active room to join the new one in a single step — **implemented** (audit E7; roadmap 12.9)',
    )
    expect(spec).toContain('each row with a "Leave & join" button')
    expect(spec).toContain('the typed name/password carry through')
    // The K3-era planned marker must not survive the flip.
    expect(spec).not.toContain('planned, not shipped (audit E7)')
  })

  it('flips roadmap 12.9 to implemented with the shipped mechanics', () => {
    expect(spec).toContain(
      '9. At the active-room cap, a one-step "leave an active room to join the new one" offer in the join popover (RF-02; audit E7): **implemented**',
    )
    expect(spec).toContain('awaiting the leave before re-checking the cap')
    expect(spec).toContain('asks the B7 leave confirmation first')
    expect(spec).toContain('"Leaving & joining…"')
    expect(spec).not.toContain('planned, not implemented')
  })

  it('ships the manual QA matrix and quotes the offer in the cap rows', () => {
    expect(qaChecklist).toContain('## Audit E7 — leave-and-join offer at the active-room cap')
    expect(qaChecklist).toContain('Leave one of your active rooms to join #<name>:')
    expect(qaChecklist).toContain('QA-E7-1')
    expect(qaChecklist).toContain('QA-E7-6')
    // The M1/M2 rows that quoted the bare cap behavior grow the offer.
    expect(qaChecklist).toContain('each with a "Leave & join" button (audit E7)')
    expect(qaChecklist).toContain(
      '"Leave & join" button (audit E7) — clicking one leaves that room and joins the typed room',
    )
  })

  it('keeps the features reference coherent: E7 appears nowhere, the E6 mention marker stays', () => {
    // E7 shipped; the reference never carried an E7 marker to flip.
    expect(features).not.toContain('E7')
    // The only remaining "planned, not shipped" marker is E6's mention
    // marker — untouched by this flip.
    expect(features).toContain(
      'A distinct marker for conversations that mentioned you is **planned, not shipped**',
    )
  })

  it('resolves the offer strings in en and es (tuteo) under the cap template', () => {
    expect(t('errors.roomLimitReached', { count: 4 })).toBe('Active room limit reached (4)')
    expect(t('sidebar.leaveJoinHint', { name: 'tercera' })).toBe(
      'Leave one of your active rooms to join #tercera:',
    )
    expect(t('sidebar.leaveJoin')).toBe('Leave & join')
    expect(t('sidebar.leaveJoinAria', { room: 'lobby', name: 'tercera' })).toBe(
      'Leave lobby and join tercera',
    )
    expect(t('sidebar.leaveJoinBusy')).toBe('Leaving & joining…')

    setLocale('es')
    expect(t('errors.roomLimitReached', { count: 2 })).toBe('Límite de salas activas alcanzado (2)')
    expect(t('sidebar.leaveJoinHint', { name: 'tercera' })).toBe(
      'Abandona una de tus salas activas para entrar en #tercera:',
    )
    expect(t('sidebar.leaveJoin')).toBe('Dejar y entrar')
    expect(t('sidebar.leaveJoinAria', { room: 'lobby', name: 'tercera' })).toBe(
      'Dejar la sala lobby y entrar en tercera',
    )
    expect(t('sidebar.leaveJoinBusy')).toBe('Dejando y entrando…')
    setLocale('en')
  })
})
