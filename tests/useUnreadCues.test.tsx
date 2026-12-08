// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import {
  totalUnread,
  unreadTitle,
  useUnreadCues,
} from '../src/hooks/useUnreadCues'
import { resetFaviconBadgeForTests, setFaviconBadge } from '../src/lib/faviconBadge'
import {
  INITIAL_APP_STATE,
  useAppStore,
  type DmChannel,
  type Room,
} from '../src/stores/useAppStore'

/**
 * Audit H3 — attention cues for a visible-but-unfocused window. The
 * useUnreadCues hook (mounted at App level) prefixes the document title
 * with the total unread across rooms + DMs + manual DMs while the window
 * is unfocused, restoring the base title on the window focus event, when
 * the unread drains, or on unmount; the same rule drives the favicon
 * badge (lib/faviconBadge), which swaps the first <link rel="icon"> href
 * for a canvas-drawn data URL and restores it. Canvas and Image are
 * stubbed: jsdom has no canvas implementation and never loads images.
 */

const BASE_TITLE = 'gritos — serverless p2p chat'
const BADGE_DATA_URL = 'data:image/png;base64,QkFESUdl'
const ICON_HREF = './favicon.svg'

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

function makeChannel(overrides: Partial<DmChannel> = {}): DmChannel {
  return {
    peerId: 'peer-1',
    peerNick: 'luna-cauta',
    peerFingerprint: null,
    messages: [],
    unread: 0,
    expiredCount: 0,
    available: true,
    typing: {},
    keyChanged: false,
    verified: false,
    compat: 'compatible',
    ...overrides,
  }
}

/**
 * An Image stand-in that "loads" every src asynchronously (or fails when
 * failAll is set) — jsdom never fires load/error events on its own.
 */
class FakeImage {
  static instances: FakeImage[] = []
  static failAll = false
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private source = ''

  set src(value: string) {
    this.source = value
    FakeImage.instances.push(this)
    queueMicrotask(() => {
      if (FakeImage.failAll) this.onerror?.()
      else this.onload?.()
    })
  }

  get src(): string {
    return this.source
  }

  static reset(): void {
    FakeImage.instances = []
    FakeImage.failAll = false
  }
}

function stubCanvasFailing(): void {
  // No canvas implementation (the jsdom default, made explicit): the
  // badge must skip silently.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
}

function stubCanvasWorking(): {
  drawImage: ReturnType<typeof vi.fn>
  arc: ReturnType<typeof vi.fn>
  fill: ReturnType<typeof vi.fn>
} {
  const drawImage = vi.fn()
  const beginPath = vi.fn()
  const arc = vi.fn()
  const fill = vi.fn()
  const context = { drawImage, beginPath, arc, fill }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(BADGE_DATA_URL)
  return { drawImage, arc, fill }
}

function stubImage(): void {
  vi.stubGlobal('Image', FakeImage)
}

/** Lets the FakeImage load microtask (the draw tail) settle, inside act. */
async function flushImageLoad(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function blurWindow(): void {
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })
}

function focusWindow(): void {
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

function installIconLink(href: string = ICON_HREF): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (link === null) {
    link = document.createElement('link')
    link.setAttribute('rel', 'icon')
    document.head.appendChild(link)
  }
  link.setAttribute('href', href)
  return link
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  document.title = BASE_TITLE
  FakeImage.reset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetFaviconBadgeForTests()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  document.title = BASE_TITLE
  document.querySelector('link[rel="icon"]')?.remove()
})

describe('totalUnread (pure)', () => {
  it('sums rooms, DM channels and manual DM channels', () => {
    useAppStore.setState({
      rooms: { r1: makeRoom({ unread: 2 }) },
      dms: { p1: makeChannel({ unread: 3 }) },
      manualDms: { 'manual:ab': makeChannel({ peerId: 'manual:ab', unread: 5 }) },
    })
    expect(totalUnread(useAppStore.getState())).toBe(10)
  })

  it('is zero on a fresh state', () => {
    expect(totalUnread(useAppStore.getState())).toBe(0)
  })

  it('reads the single field the E6 sidebar emphasis derives from (audit E6)', () => {
    // Audit E6 — the unread row emphasis (bold `text-text` in
    // RoomList/DmList) and the count pill are presentation over the SAME
    // `unread` field this cue sum reads: there is no parallel emphasis
    // state, so draining a conversation retires the title badge, the pill
    // and the bold text in one store write.
    useAppStore.setState({ rooms: { r1: makeRoom({ unread: 2 }) } })
    expect(totalUnread(useAppStore.getState())).toBe(2)
    useAppStore.setState({ rooms: { r1: makeRoom({ unread: 0 }) } })
    expect(totalUnread(useAppStore.getState())).toBe(0)
  })
})

describe('unreadTitle (pure)', () => {
  it('prefixes the count onto the base title', () => {
    expect(unreadTitle(3, BASE_TITLE)).toBe('(3) gritos — serverless p2p chat')
  })
})

describe('useUnreadCues — title cue', () => {
  it('badges "(N) " onto the base title only while the window is unfocused', () => {
    renderHook(() => useUnreadCues())
    expect(document.title).toBe(BASE_TITLE)

    // Unread arriving while focused: no badge — the user is present.
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 3 }))
    })
    expect(document.title).toBe(BASE_TITLE)

    // The audit H3 case: the window stays visible but loses focus.
    blurWindow()
    expect(document.title).toBe(`(3) ${BASE_TITLE}`)

    // Live updates while blurred: the count follows the store.
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ id: 'room-2', name: 'dev', unread: 2 }))
    })
    expect(document.title).toBe(`(5) ${BASE_TITLE}`)
  })

  it('counts unread from DMs and manual DMs too', () => {
    renderHook(() => useUnreadCues())
    blurWindow()
    act(() => {
      useAppStore.setState({
        dms: { p1: makeChannel({ unread: 2 }) },
        manualDms: { 'manual:ab': makeChannel({ peerId: 'manual:ab', unread: 1 }) },
      })
    })
    expect(document.title).toBe(`(3) ${BASE_TITLE}`)
  })

  it('restores the base title on the window focus event', () => {
    renderHook(() => useUnreadCues())
    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 3 }))
    })
    expect(document.title).toBe(`(3) ${BASE_TITLE}`)

    focusWindow()
    expect(document.title).toBe(BASE_TITLE)
  })

  it('restores the base title when the unread drains while still blurred', () => {
    renderHook(() => useUnreadCues())
    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 3 }))
    })
    expect(document.title).toBe(`(3) ${BASE_TITLE}`)

    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 0 }))
    })
    expect(document.title).toBe(BASE_TITLE)
  })

  it('captures the base title from the DOM at mount and restores exactly it', () => {
    document.title = 'my custom tab title'
    renderHook(() => useUnreadCues())
    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 1 }))
    })
    expect(document.title).toBe('(1) my custom tab title')
    focusWindow()
    expect(document.title).toBe('my custom tab title')
  })

  it('restores the base title on unmount with a live badge', () => {
    const { unmount } = renderHook(() => useUnreadCues())
    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 4 }))
    })
    expect(document.title).toBe(`(4) ${BASE_TITLE}`)
    unmount()
    expect(document.title).toBe(BASE_TITLE)
  })
})

describe('useUnreadCues — favicon badge', () => {
  it('swaps the icon href for a drawn data URL while blurred, restores on focus', async () => {
    const link = installIconLink()
    stubCanvasWorking()
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    await flushImageLoad()

    expect(link.getAttribute('href')).toBe(BADGE_DATA_URL)
    // The dot was actually drawn on the canvas.
    expect(FakeImage.instances).toHaveLength(1)
    expect(FakeImage.instances[0]?.src).toBe(ICON_HREF)

    focusWindow()
    expect(link.getAttribute('href')).toBe(ICON_HREF)
  })

  it('restores the href when the unread clears while still blurred', async () => {
    const link = installIconLink()
    stubCanvasWorking()
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    await flushImageLoad()
    expect(link.getAttribute('href')).toBe(BADGE_DATA_URL)

    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 0 }))
    })
    expect(link.getAttribute('href')).toBe(ICON_HREF)
  })

  it('never re-badges from a draw that was in flight when the cue cleared', async () => {
    const link = installIconLink()
    stubCanvasWorking()
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    // The draw is pending (the fake image has not loaded yet) — clear the
    // cue first, then let the stale load land: it must be dropped.
    focusWindow()
    await flushImageLoad()
    expect(link.getAttribute('href')).toBe(ICON_HREF)
  })

  it('keeps the base icon reference from the DOM, not a hardcoded path', async () => {
    const link = installIconLink('./my-custom-icon.png')
    stubCanvasWorking()
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    await flushImageLoad()

    expect(FakeImage.instances[0]?.src).toBe('./my-custom-icon.png')
    expect(link.getAttribute('href')).toBe(BADGE_DATA_URL)
    focusWindow()
    expect(link.getAttribute('href')).toBe('./my-custom-icon.png')
  })

  it('is idempotent: an already-badged href never triggers a second draw', async () => {
    installIconLink()
    stubCanvasWorking()
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    await flushImageLoad()
    expect(FakeImage.instances).toHaveLength(1)

    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ id: 'room-2', name: 'dev', unread: 3 }))
    })
    await flushImageLoad()
    expect(FakeImage.instances).toHaveLength(1)
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(BADGE_DATA_URL)
  })

  it('skips silently without a canvas implementation and never swaps the href', async () => {
    const link = installIconLink()
    stubCanvasFailing()
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 1 }))
    })
    await flushImageLoad()

    expect(link.getAttribute('href')).toBe(ICON_HREF)
    expect(document.title).toBe(`(1) ${BASE_TITLE}`) // the title cue still works
  })

  it('skips silently when the icon image fails to load', async () => {
    const link = installIconLink()
    stubCanvasWorking()
    FakeImage.failAll = true
    stubImage()
    renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    await flushImageLoad()

    expect(link.getAttribute('href')).toBe(ICON_HREF)
  })

  it('restores the favicon on unmount with a live badge', async () => {
    const link = installIconLink()
    stubCanvasWorking()
    stubImage()
    const { unmount } = renderHook(() => useUnreadCues())

    blurWindow()
    act(() => {
      useAppStore.getState().upsertRoom(makeRoom({ unread: 2 }))
    })
    await flushImageLoad()
    expect(link.getAttribute('href')).toBe(BADGE_DATA_URL)

    unmount()
    expect(link.getAttribute('href')).toBe(ICON_HREF)
  })
})

describe('setFaviconBadge (direct guards)', () => {
  it('no-ops without an icon link in the DOM', () => {
    expect(document.querySelector('link[rel="icon"]')).toBeNull()
    expect(() => setFaviconBadge(true)).not.toThrow()
    expect(() => setFaviconBadge(false)).not.toThrow()
  })

  it('clearing without a badge is a no-op that keeps the href', () => {
    const link = installIconLink()
    expect(() => setFaviconBadge(false)).not.toThrow()
    expect(link.getAttribute('href')).toBe(ICON_HREF)
  })
})
