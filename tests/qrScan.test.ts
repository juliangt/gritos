// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  QR_SCAN_LONG_EDGE_PX,
  isBarcodeScanSupported,
  parseContactFingerprint,
  scanFrame,
  scanWorkingSize,
  startCamera,
  stopCamera,
} from '../src/lib/qrScan'

/**
 * Issue #392 (task 1) — the QR scanner module: the decode side of the QR
 * stack. Structural fakes throughout, in the `boardExport` mold (jsdom
 * ships no canvas implementation): a recording 2D context plus a
 * createElement spy pin the jsqr path's canvas grab, a fake detector class
 * exercises the BarcodeDetector route via vi.stubGlobal, a fake
 * `navigator.mediaDevices` drives the camera lifecycle, and the jsqr
 * package itself is replaced by `vi.mock` — vitest's module mocking
 * intercepts the module's DYNAMIC `import('jsqr')` exactly like a static
 * one (factory hoisted above the imports), which is what keeps the real
 * ~250 KB decoder out of the suite. No real camera, no real decoding.
 */

/**
 * The jsqr seam: the module loads the decoder through a dynamic import and
 * caches it; the mock's default export IS the decode function every test
 * records. The hoisting keeps the factory usable from the `vi.mock` call.
 */
const { jsqrDecode } = vi.hoisted(() => ({ jsqrDecode: vi.fn() }))
vi.mock('jsqr', () => ({ default: jsqrDecode }))

/** One recording 2D context: the two ops the jsqr grab performs. */
class RecordingContext {
  readonly drawImageCalls: Array<{ source: unknown; x: number; y: number; w: number; h: number }> =
    []
  readonly getImageDataCalls: Array<{ x: number; y: number; w: number; h: number }> = []
  /** The exact buffer the last getImageData handed back (identity-pinned). */
  lastImageData: Uint8ClampedArray | null = null

  drawImage(source: unknown, x: number, y: number, w: number, h: number): void {
    this.drawImageCalls.push({ source, x, y, w, h })
  }

  getImageData(x: number, y: number, w: number, h: number): ImageData {
    this.getImageDataCalls.push({ x, y, w, h })
    const data = new Uint8ClampedArray(w * h * 4)
    this.lastImageData = data
    return { data, width: w, height: h } as unknown as ImageData
  }
}

/** Per-element recording contexts (each canvas gets exactly one). */
let contexts: WeakMap<HTMLCanvasElement, RecordingContext>
/** Canvases in document.createElement order (the jsqr grab creates one). */
let createdCanvases: HTMLCanvasElement[]

function installCanvasStubs(): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    let context = contexts.get(this)
    if (context === undefined) {
      context = new RecordingContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  })
  const originalCreate = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const element = originalCreate(tagName)
    if (element instanceof HTMLCanvasElement) createdCanvases.push(element)
    return element
  }) as typeof document.createElement)
}

/** The recording context of a canvas under the stubs (the grab's context). */
function ctxOf(canvas: HTMLCanvasElement): RecordingContext {
  if (!contexts.has(canvas)) canvas.getContext('2d')
  const context = contexts.get(canvas)
  if (context === undefined) throw new Error('canvas was never given a recording context')
  return context
}

/** A structural video: the module reads only the frame dimensions. */
function fakeVideo(videoWidth: number, videoHeight: number): HTMLVideoElement {
  return { videoWidth, videoHeight } as unknown as HTMLVideoElement
}

/** A structural BarcodeDetector: records construction options and detect
 * sources, returns the barcodes (or the error) configured per test. */
class FakeBarcodeDetector {
  static instances: FakeBarcodeDetector[] = []
  readonly options: { formats?: string[] } | undefined
  readonly detectSources: unknown[] = []
  barcodes: Array<{ rawValue: string }> = []
  detectError: Error | null = null

  constructor(options?: { formats?: string[] }) {
    this.options = options
    FakeBarcodeDetector.instances.push(this)
  }

  async detect(source: unknown): Promise<Array<{ rawValue: string }>> {
    this.detectSources.push(source)
    if (this.detectError !== null) throw this.detectError
    return this.barcodes
  }
}

/** A structural MediaStream whose tracks record their stop() calls. */
interface FakeTrack {
  kind: string
  stop: Mock
}

function fakeStream(trackCount = 2): { getTracks: () => FakeTrack[] } {
  const tracks: FakeTrack[] = Array.from({ length: trackCount }, (_, index) => ({
    kind: `track-${index}`,
    stop: vi.fn(),
  }))
  return { getTracks: () => tracks }
}

/** Installs a structural `navigator.mediaDevices` (jsdom ships none). */
function installMediaDevices(getUserMedia: Mock): void {
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
  })
}

/** A fingerprint fixture: the exact canonical 32-hex shape. */
const FP = 'A31F09BC77D24E5A51C0FFEE12345678'
/** The same fingerprint in the issue #23 spaced 8×4 display form. */
const FP_SPACED = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'

beforeEach(() => {
  contexts = new WeakMap()
  createdCanvases = []
  jsqrDecode.mockReset()
  FakeBarcodeDetector.instances = []
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('isBarcodeScanSupported (issue #392, task 1)', () => {
  it('is true when BarcodeDetector exists in the global scope', () => {
    vi.stubGlobal('BarcodeDetector', FakeBarcodeDetector)
    expect(isBarcodeScanSupported()).toBe(true)
  })

  it('is false when BarcodeDetector is absent — the jsqr-fallback signal, not "cannot scan"', () => {
    // jsdom ships no BarcodeDetector; the guard against stray stubs from a
    // leaked test keeps this honest either way.
    expect('BarcodeDetector' in globalThis).toBe(false)
    expect(isBarcodeScanSupported()).toBe(false)
  })

  it('is false when the global exists but is not a constructor', () => {
    vi.stubGlobal('BarcodeDetector', { detect: () => [] })
    expect(isBarcodeScanSupported()).toBe(false)
  })
})

describe('scanFrame — the BarcodeDetector route', () => {
  it('constructs the detector with the qr_code format hint and reads the first rawValue', async () => {
    // The detector is constructed lazily inside scanFrame, so the decoded
    // payload arrives on the subclass.
    class SingleBarcodeDetector extends FakeBarcodeDetector {
      barcodes = [{ rawValue: 'https://gritos.example/#contact=X' }]
    }
    vi.stubGlobal('BarcodeDetector', SingleBarcodeDetector)
    const video = fakeVideo(1280, 720)

    await expect(scanFrame(video)).resolves.toEqual({
      text: 'https://gritos.example/#contact=X',
      source: 'barcode-detector',
    })

    expect(FakeBarcodeDetector.instances).toHaveLength(1)
    expect(FakeBarcodeDetector.instances[0]?.options).toEqual({ formats: ['qr_code'] })
    // Detection runs straight over the video element — no canvas grab on
    // this route.
    expect(FakeBarcodeDetector.instances[0]?.detectSources).toEqual([video])
    expect(createdCanvases).toHaveLength(0)
    expect(jsqrDecode).not.toHaveBeenCalled()
  })

  it('returns the FIRST barcode when the frame carries several', async () => {
    // The detector is constructed lazily INSIDE scanFrame, so the multi-
    // barcode frame arrives via a pre-loaded subclass.
    class MultiBarcodeDetector extends FakeBarcodeDetector {
      barcodes = [{ rawValue: 'first' }, { rawValue: 'second' }]
    }
    vi.stubGlobal('BarcodeDetector', MultiBarcodeDetector)
    expect(await scanFrame(fakeVideo(640, 480))).toEqual({
      text: 'first',
      source: 'barcode-detector',
    })
  })

  it('returns null when the detector reports no barcode — without falling back to jsqr', async () => {
    vi.stubGlobal('BarcodeDetector', FakeBarcodeDetector)
    expect(await scanFrame(fakeVideo(640, 480))).toBeNull()
    // Exclusive routing: the native detector is authoritative where it
    // exists; the fallback never double-decodes the same frame.
    expect(jsqrDecode).not.toHaveBeenCalled()
  })

  it('returns null before constructing any detector when the video has no frame yet', async () => {
    vi.stubGlobal('BarcodeDetector', FakeBarcodeDetector)
    expect(await scanFrame(fakeVideo(0, 0))).toBeNull()
    expect(FakeBarcodeDetector.instances).toHaveLength(0)
  })

  it('propagates a detect() rejection — a broken detector is a broken state, not "no barcode"', async () => {
    class RejectingDetector extends FakeBarcodeDetector {
      detectError = new Error('Unsupported source type')
    }
    vi.stubGlobal('BarcodeDetector', RejectingDetector)
    await expect(scanFrame(fakeVideo(640, 480))).rejects.toThrow('Unsupported source type')
  })

  it('retries construction without the format hint when the hint is rejected', async () => {
    class HintRejectingDetector {
      static constructions = 0
      constructor(options?: { formats?: string[] }) {
        HintRejectingDetector.constructions += 1
        if (options !== undefined) throw new Error('unknown format: qr_code')
      }
      async detect(): Promise<Array<{ rawValue: string }>> {
        return [{ rawValue: 'RETRIED' }]
      }
    }
    vi.stubGlobal('BarcodeDetector', HintRejectingDetector)
    await expect(scanFrame(fakeVideo(640, 480))).resolves.toEqual({
      text: 'RETRIED',
      source: 'barcode-detector',
    })
    expect(HintRejectingDetector.constructions).toBe(2)
  })

  it('falls back to jsqr when the detector cannot be constructed at all', async () => {
    class AlwaysFailingDetector {
      constructor() {
        throw new Error('NotSupportedError')
      }
    }
    vi.stubGlobal('BarcodeDetector', AlwaysFailingDetector)
    installCanvasStubs()
    jsqrDecode.mockImplementation(() => ({ data: 'FELLBACK' }))

    await expect(scanFrame(fakeVideo(1280, 720))).resolves.toEqual({
      text: 'FELLBACK',
      source: 'jsqr',
    })
    expect(jsqrDecode).toHaveBeenCalledTimes(1)
  })
})

describe('scanFrame — the jsqr fallback route (no BarcodeDetector)', () => {
  it('draws the frame at the capped working resolution and decodes its exact pixels', async () => {
    installCanvasStubs()
    jsqrDecode.mockImplementation(() => ({ data: 'https://gritos.example/#contact=X' }))
    const video = fakeVideo(1280, 720)

    await expect(scanFrame(video)).resolves.toEqual({
      text: 'https://gritos.example/#contact=X',
      source: 'jsqr',
    })

    // One offscreen canvas, sized to the aspect-preserving cap: 1280×720 →
    // long edge 640 → 640×360.
    expect(createdCanvases).toHaveLength(1)
    const canvas = createdCanvases[0]
    expect(canvas?.width).toBe(640)
    expect(canvas?.height).toBe(360)

    const context = ctxOf(canvas as HTMLCanvasElement)
    expect(context.drawImageCalls).toEqual([{ source: video, x: 0, y: 0, w: 640, h: 360 }])
    expect(context.getImageDataCalls).toEqual([{ x: 0, y: 0, w: 640, h: 360 }])

    // jsQR receives the grab's EXACT buffer with its dimensions.
    expect(jsqrDecode).toHaveBeenCalledTimes(1)
    const [data, width, height, options] = jsqrDecode.mock.calls[0] as [
      Uint8ClampedArray,
      number,
      number,
      { inversionAttempts: string },
    ]
    expect(data).toBe(context.lastImageData)
    expect(data).toBeInstanceOf(Uint8ClampedArray)
    expect(data.length).toBe(640 * 360 * 4)
    expect(width).toBe(640)
    expect(height).toBe(360)
    expect(options).toEqual({ inversionAttempts: 'attemptBoth' })
  })

  it('returns null when jsQR decodes nothing — the poll continues, no throw', async () => {
    installCanvasStubs()
    jsqrDecode.mockImplementation(() => null)
    expect(await scanFrame(fakeVideo(1280, 720))).toBeNull()
    expect(jsqrDecode).toHaveBeenCalledTimes(1)
  })

  it('never upscales a small frame — 320×240 stays 320×240', async () => {
    installCanvasStubs()
    jsqrDecode.mockImplementation(() => null)
    await scanFrame(fakeVideo(320, 240))
    expect(createdCanvases[0]?.width).toBe(320)
    expect(createdCanvases[0]?.height).toBe(240)
  })

  it('caps the LONG edge in portrait: 480×960 → 320×640', async () => {
    installCanvasStubs()
    jsqrDecode.mockImplementation(() => null)
    await scanFrame(fakeVideo(480, 960))
    expect(createdCanvases[0]?.width).toBe(320)
    expect(createdCanvases[0]?.height).toBe(640)
  })

  it('rounds the scaled dimensions to whole pixels: 900×500 → 640×356', async () => {
    installCanvasStubs()
    jsqrDecode.mockImplementation(() => null)
    await scanFrame(fakeVideo(900, 500))
    expect(createdCanvases[0]?.width).toBe(640)
    expect(createdCanvases[0]?.height).toBe(356)
  })

  it('degrades quietly without a 2D context — null, and jsqr never even loads', async () => {
    // No canvas stubs: jsdom's native getContext('2d') returns null (the
    // same shape paintQr degrades on).
    expect(await scanFrame(fakeVideo(1280, 720))).toBeNull()
    expect(createdCanvases).toHaveLength(0)
    expect(jsqrDecode).not.toHaveBeenCalled()
  })

  it('returns null for a zero-size video before creating any canvas', async () => {
    installCanvasStubs()
    expect(await scanFrame(fakeVideo(0, 0))).toBeNull()
    expect(createdCanvases).toHaveLength(0)
    expect(jsqrDecode).not.toHaveBeenCalled()
  })
})

describe('scanWorkingSize (the documented resolution cap)', () => {
  it('caps the long edge at QR_SCAN_LONG_EDGE_PX = 640, aspect preserved', () => {
    expect(QR_SCAN_LONG_EDGE_PX).toBe(640)
    expect(scanWorkingSize(1280, 720)).toEqual({ width: 640, height: 360 })
    expect(scanWorkingSize(480, 960)).toEqual({ width: 320, height: 640 })
  })

  it('never upscales, rounds to whole pixels and never drops below 1×1', () => {
    expect(scanWorkingSize(320, 240)).toEqual({ width: 320, height: 240 })
    expect(scanWorkingSize(900, 500)).toEqual({ width: 640, height: 356 })
    expect(scanWorkingSize(0, 0)).toEqual({ width: 1, height: 1 })
  })
})

describe('parseContactFingerprint (issue #392, task 1)', () => {
  it('accepts the app contact link: bare hash, full URL, missing #, extra params', () => {
    expect(parseContactFingerprint(`#contact=${FP}`)).toBe(FP)
    expect(parseContactFingerprint(`contact=${FP}`)).toBe(FP)
    expect(parseContactFingerprint(`https://gritos.example/app/#contact=${FP}`)).toBe(FP)
    expect(parseContactFingerprint(`https://gritos.example/#room=lobby&contact=${FP}`)).toBe(FP)
    expect(parseContactFingerprint(`#contact=${FP}&utm_source=qr`)).toBe(FP)
  })

  it('tolerates percent-encoding of the value and of the whole payload', () => {
    expect(parseContactFingerprint(`#contact=${encodeURIComponent(FP_SPACED)}`)).toBe(FP)
    expect(parseContactFingerprint(encodeURIComponent(`#contact=${FP}`))).toBe(FP)
  })

  it('accepts a bare fingerprint: compact upper/lowercase and the spaced 8×4 form', () => {
    expect(parseContactFingerprint(FP)).toBe(FP)
    expect(parseContactFingerprint(FP.toLowerCase())).toBe(FP)
    expect(parseContactFingerprint(FP_SPACED)).toBe(FP)
    expect(parseContactFingerprint(FP_SPACED.toLowerCase())).toBe(FP)
    expect(parseContactFingerprint(`  ${FP_SPACED}  `)).toBe(FP)
  })

  it('returns null for foreign payloads and junk', () => {
    expect(parseContactFingerprint('')).toBeNull()
    expect(parseContactFingerprint('   ')).toBeNull()
    expect(parseContactFingerprint('hello world')).toBeNull()
    expect(parseContactFingerprint('WIFI:T:WPA;S:gritos;P:secret;;')).toBeNull()
    expect(parseContactFingerprint('BEGIN:VCARD\nVERSION:3.0\nFN:Peer')).toBeNull()
    expect(parseContactFingerprint('https://gritos.example/#room=lobby')).toBeNull()
  })

  it('returns null when the fingerprint shape is wrong — including after the contact marker', () => {
    expect(parseContactFingerprint('#contact=')).toBeNull()
    expect(parseContactFingerprint('#contact=short')).toBeNull()
    expect(parseContactFingerprint(`#contact=${FP.slice(0, 31)}`)).toBeNull()
    expect(parseContactFingerprint(`#contact=${FP.slice(0, 31)}G`)).toBeNull()
    expect(parseContactFingerprint(`${FP}AB`)).toBeNull()
    expect(parseContactFingerprint('#contact=%ZZ')).toBeNull()
    // The wrong-length gate rides the WHOLE payload, not just the marker:
    // a spaced 7-group form (24 hex) is not a fingerprint either.
    expect(parseContactFingerprint('A31F 09BC 77D2 4E5A 51C0 FFEE')).toBeNull()
  })
})

describe('startCamera (issue #392, task 1)', () => {
  it('requests the rear camera with audio-free constraints and attaches the stream', async () => {
    const stream = fakeStream(1)
    const getUserMedia = vi.fn(async () => stream as unknown as MediaStream)
    installMediaDevices(getUserMedia)
    const video = document.createElement('video')

    await expect(startCamera(video)).resolves.toBe(stream as unknown as MediaStream)

    // The app's FIRST non-call getUserMedia: environment-facing, no audio.
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: 'environment' },
      audio: false,
    })
    expect(video.srcObject).toBe(stream as unknown as MediaStream)
  })

  it('propagates the getUserMedia rejection and attaches nothing', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new Error('NotAllowedError: Permission dismissed')
    })
    installMediaDevices(getUserMedia)
    const video = document.createElement('video')

    await expect(startCamera(video)).rejects.toThrow('Permission dismissed')
    // Attached nothing: jsdom's never-assigned srcObject reads undefined.
    expect(video.srcObject).toBeFalsy()
  })
})

describe('stopCamera (issue #392, task 1)', () => {
  it('stops every track and clears the video source', () => {
    const stream = fakeStream(3)
    const video = document.createElement('video')
    video.srcObject = stream as unknown as MediaStream

    stopCamera(stream as unknown as MediaStream, video)

    const tracks = stream.getTracks()
    expect(tracks).toHaveLength(3)
    for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(video.srcObject).toBeNull()
  })

  it('is idempotent — a repeated close never throws and stays cleared', () => {
    const stream = fakeStream(2)
    const video = document.createElement('video')
    video.srcObject = stream as unknown as MediaStream

    const mediaStream = stream as unknown as MediaStream
    stopCamera(mediaStream, video)
    expect(() => stopCamera(mediaStream, video)).not.toThrow()
    expect(() => stopCamera(mediaStream, video)).not.toThrow()

    const tracks = stream.getTracks()
    for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(3)
    expect(video.srcObject).toBeNull()
  })

  it('survives nulls in any position', () => {
    const video = document.createElement('video')
    const stream = fakeStream(1) as unknown as MediaStream

    expect(() => stopCamera(null, video)).not.toThrow()
    expect(video.srcObject).toBeNull() // cleared even without a stream
    expect(() => stopCamera(stream, null)).not.toThrow()
    expect(stream.getTracks()[0]?.stop).toHaveBeenCalledTimes(1)
    expect(() => stopCamera(null, null)).not.toThrow()
  })

  it('never throws even when a wedged track.stop() throws — still clears the source', () => {
    const wedged = { kind: 'video', stop: vi.fn(() => { throw new Error('InvalidStateError') }) }
    const stream = { getTracks: () => [wedged] }
    const video = document.createElement('video')
    video.srcObject = stream as unknown as MediaStream

    expect(() => stopCamera(stream as unknown as MediaStream, video)).not.toThrow()
    expect(wedged.stop).toHaveBeenCalledTimes(1)
    expect(video.srcObject).toBeNull()
  })
})
