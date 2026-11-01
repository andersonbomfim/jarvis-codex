/**
 * Microphone capture — rebuilt from scratch on 2026-10-31.
 *
 * One microphone, one audio graph, one place that knows the truth about the
 * signal. Everything else (the speech detector, the orb, the diagnostics) reads
 * from here.
 *
 *   mic ──► MediaStreamSource ──► ScriptProcessor ──► (muted) ──► destination
 *                                       │
 *                                       └─► blocks of 512 samples with their
 *                                           band-limited energy and the room's
 *                                           noise floor, delivered to listeners
 *
 * What changed from the old version, and why:
 *
 *  - The browser's noise suppression and auto gain are OFF. They are black
 *    boxes that pump (noise lowers the gain, then your voice is too quiet until
 *    they recover) and on some devices they gate the signal to exact zero.
 *    Echo cancellation stays on because Jarvis talks through speakers.
 *
 *  - The signal is checked right after opening. A microphone that delivers
 *    digital silence is not "quiet", it is broken or blocked, and the capture
 *    reopens with other settings and other devices until it finds one that
 *    carries sound. If none does, that is reported instead of listening to
 *    nothing forever.
 *
 *  - Loudness is always RELATIVE TO THE ROOM. A tracked noise floor decides
 *    what counts as sound, so a quiet webcam microphone and a loud studio one
 *    behave the same, and a steady fan stops registering after a few seconds.
 */

export type Block = {
  /** Raw mono samples at `rate`. A private copy: safe to keep. */
  samples: Float32Array
  rate: number
  /** Energy of this block in the speech band (150 Hz – 3.8 kHz), in dBFS. */
  db: number
  /** Linear RMS of the speech-band signal. */
  rms: number
  /** The room's tracked noise floor, in dBFS. */
  floorDb: number
}

export const BLOCK_SIZE = 512
let chosenCapture = 'none'
export const captureKind = () => chosenCapture
/** Below this a block is digital silence rather than a quiet room. */
const DEAD_PEAK = 1e-5
const webcamLabel = /\bUSB Audio\b/i

// -- state ------------------------------------------------------------------

let stream: MediaStream | null = null
let ctx: AudioContext | null = null
let processor: ScriptProcessorNode | null = null
let source: MediaStreamAudioSourceNode | null = null
let opening: Promise<void> | null = null
let chosen: { label: string; config: string } = { label: '', config: '' }

const listeners = new Set<(b: Block) => void>()
const stats = {
  frames: 0,
  frameAt: 0,
  db: -120,
  floorDb: -90,
  peak: 0,
  /** Highest peak seen in the last two seconds. */
  recentPeak: 0,
  silent: false,
  level: 0,
}
let recentPeaks: number[] = []
let floorFrames = 0
let floorFrozen = false

export function selectMicrophone(deviceId: string, label: string) {
  localStorage.setItem('jarvis.microphone', deviceId)
  localStorage.setItem('jarvis.microphone.label', label)
  localStorage.setItem('jarvis.microphone.mode', deviceId === 'webcam' ? 'auto' : 'manual')
}

// -- filters ----------------------------------------------------------------

/** RBJ biquad, transposed direct form II. */
class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0
  private z1 = 0; private z2 = 0
  static high(rate: number, hz: number, q = 0.7071) { return new Biquad().set(rate, hz, q, true) }
  static low(rate: number, hz: number, q = 0.7071) { return new Biquad().set(rate, hz, q, false) }
  private set(rate: number, hz: number, q: number, high: boolean) {
    const w = 2 * Math.PI * Math.min(hz, rate * 0.45) / rate
    const cos = Math.cos(w), alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha
    if (high) { this.b0 = (1 + cos) / 2 / a0; this.b1 = -(1 + cos) / a0; this.b2 = this.b0 }
    else { this.b0 = (1 - cos) / 2 / a0; this.b1 = (1 - cos) / a0; this.b2 = this.b0 }
    this.a1 = -2 * cos / a0; this.a2 = (1 - alpha) / a0
    return this
  }
  run(x: number) {
    const y = this.b0 * x + this.z1
    this.z1 = this.b1 * x - this.a1 * y + this.z2
    this.z2 = this.b2 * x - this.a2 * y
    return y
  }
}

// -- opening the microphone -------------------------------------------------

type Candidate = { id: string; label: string }

async function candidates(): Promise<Candidate[]> {
  const md = navigator.mediaDevices
  let devices = await md.enumerateDevices()
  // Device names stay hidden until permission is granted once.
  if (!devices.some(d => d.kind === 'audioinput' && d.label)) {
    const permission = await md.getUserMedia({ audio: true })
    permission.getTracks().forEach(t => t.stop())
    devices = await md.enumerateDevices()
  }
  const inputs = devices.filter(d => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId))
  const manual = localStorage.getItem('jarvis.microphone.mode') === 'manual'
  const savedId = localStorage.getItem('jarvis.microphone')
  const savedLabel = localStorage.getItem('jarvis.microphone.label')
  const preferred = manual
    ? inputs.find(d => d.deviceId === savedId) ?? inputs.find(d => d.label === savedLabel)
    : inputs.find(d => webcamLabel.test(d.label))
  const list: Candidate[] = []
  const add = (d?: { deviceId: string; label: string }) => {
    if (d && !list.some(c => c.id === d.deviceId)) list.push({ id: d.deviceId, label: d.label })
  }
  add(preferred)
  // The chosen microphone is tried first, but a dead one must not end the
  // search: the system default and every other input are fallbacks.
  list.push({ id: '', label: 'Entrada padrão do Windows' })
  inputs.forEach(add)
  return list
}

const CONFIGS: Array<{ name: string; audio: MediaTrackConstraints }> = [
  // Every browser/driver stage off. The captured evidence showed half of all blocks arriving as exact
  // digital zeros with the stage chain on (echo canceller): a gate that chops phrases into pieces.
  { name: 'cru-total', audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false, advanced: [{ echoCancellation: false }, { noiseSuppression: false }, { autoGainControl: false }] } as MediaTrackConstraints },
  { name: 'eco', audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } },
  { name: 'cru', audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
]

function teardown() {
  processor?.disconnect(); source?.disconnect()
  if (processor && 'onaudioprocess' in processor) processor.onaudioprocess = null
  if (processor && (processor as unknown as AudioWorkletNode).port) (processor as unknown as AudioWorkletNode).port.onmessage = null
  processor = null; source = null
  stream?.getTracks().forEach(t => t.stop())
  stream = null
  if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {})
  ctx = null
}

async function build(s: MediaStream) {
  // 16 kHz is all speech recognition needs; the browser does the resampling.
  let context: AudioContext
  // The device's own rate: forcing 16 kHz makes the browser resample inside the capture path, and on this
  // webcam half of the blocks came out as digital silence. The detector resamples to 16 kHz itself.
  context = new AudioContext({ latencyHint: 'interactive' })
  ctx = context
  stream = s
  source = context.createMediaStreamSource(s)
  const mute = context.createGain()
  mute.gain.value = 0
  const rate = context.sampleRate
  const high = Biquad.high(rate, 150), low = Biquad.low(rate, 3800)
  recentPeaks = []; floorFrames = 0; floorFrozen = false
  stats.frames = 0; stats.silent = false; stats.floorDb = -90

  const onInput = (input: Float32Array) => {
    const n = input.length
    let peak = 0, square = 0
    for (let i = 0; i < n; i++) {
      const x = input[i]
      const a = x < 0 ? -x : x
      if (a > peak) peak = a
      const y = low.run(high.run(x))
      square += y * y
    }
    const rms = Math.sqrt(square / n)
    const db = 20 * Math.log10(rms + 1e-7)
    trackFloor(db)
    const now = Date.now()
    stats.frames++; stats.frameAt = now; stats.db = db; stats.peak = peak
    recentPeaks.push(peak); if (recentPeaks.length > Math.ceil(2 * rate / n)) recentPeaks.shift()
    stats.recentPeak = Math.max(...recentPeaks)
    stats.silent = stats.frames > 40 && stats.recentPeak < DEAD_PEAK
    // The orb's number: how far above the room this block is, 0..1.
    // Graded, not on/off: a clear voice moves the orb fully, a doubtful one partly, hiss hardly.
    const factor = !voiceGate.on ? 1 : Math.max(0, voiceGate.amount * Math.max(0, 1 - (now - voiceGate.at) / 600))
    const raw = db > -72 ? Math.min(1, Math.max(0, (db - stats.floorDb - 3) / 24)) * factor : 0
    stats.level += (raw - stats.level) * (raw > stats.level ? 0.6 : 0.18)
    if (listeners.size) {
      const copy = new Float32Array(n); copy.set(input)
      const block: Block = { samples: copy, rate, db, rms, floorDb: stats.floorDb }
      listeners.forEach(cb => { try { cb(block) } catch { /* one listener must not stop the rest */ } })
    }
  }
  // Capture runs on the audio thread (AudioWorklet). A ScriptProcessorNode runs on the page's own
  // thread, and when that thread is busy drawing, whole blocks arrive as digital silence: the
  // phrase reaches the recogniser in pieces. The worklet queues blocks instead of losing them.
  let node: AudioNode | null = null
  try {
    await context.audioWorklet.addModule('/capture-worklet.js')
    const worklet = new AudioWorkletNode(context, 'jarvis-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, processorOptions: { size: BLOCK_SIZE } })
    worklet.port.onmessage = e => { if (ctx === context) onInput(e.data as Float32Array) }
    node = worklet; chosenCapture = 'worklet'
  } catch {
    const legacy = context.createScriptProcessor(BLOCK_SIZE, 1, 1)
    legacy.onaudioprocess = event => onInput(event.inputBuffer.getChannelData(0))
    node = legacy; chosenCapture = 'script'
  }
  processor = node as ScriptProcessorNode
  source.connect(node)
  node.connect(mute)
  mute.connect(context.destination)
}

/** Slow to rise (a fan spinning up), fast to fall (a door closing). */
function trackFloor(db: number) {
  if (floorFrames < 24) {
    // First ~0.8 s: settle on the room as it is.
    stats.floorDb = floorFrames === 0 ? db : stats.floorDb + (db - stats.floorDb) / (floorFrames + 1)
    floorFrames++
    return
  }
  if (db < stats.floorDb) stats.floorDb += (db - stats.floorDb) * 0.25
  else if (!floorFrozen) stats.floorDb += (db - stats.floorDb) * 0.002
  if (stats.floorDb < -90) stats.floorDb = -90
}

async function waitForSignal(ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (stats.frames > 20 && stats.recentPeak >= DEAD_PEAK) return true
    await new Promise(r => setTimeout(r, 60))
  }
  return stats.recentPeak >= DEAD_PEAK
}

async function open(): Promise<void> {
  const list = await candidates()
  let firstWorking: { s: MediaStream; label: string; config: string } | null = null
  let lastError: unknown
  let fallback: { id: string; label: string; config: MediaTrackConstraints; name: string } | null = null
  for (const device of list) {
    for (const cfg of CONFIGS) {
      let s: MediaStream
      try {
        s = await navigator.mediaDevices.getUserMedia({ audio: {
          ...cfg.audio, channelCount: 1, ...(device.id ? { deviceId: { exact: device.id } } : {}),
        } })
      } catch (error) { lastError = error; continue }
      if (!fallback) fallback = { id: device.id, label: device.label, config: cfg.audio, name: cfg.name }
      await build(s)
      // Resume must not hang the whole opening if autoplay policy objects.
      await Promise.race([ctx!.resume(), new Promise(r => setTimeout(r, 1200))])
      if (await waitForSignal(1500)) {
        const track = s.getAudioTracks()[0]
        chosen = { label: track?.label || device.label, config: cfg.name }
        firstWorking = { s, label: chosen.label, config: cfg.name }
        break
      }
      teardown()
    }
    if (firstWorking) break
  }
  if (firstWorking) return
  // Nothing carried sound. Keep the first microphone that opened so the
  // diagnostics show what is wrong, instead of failing silently.
  if (fallback) {
    const s = await navigator.mediaDevices.getUserMedia({ audio: {
      ...fallback.config, channelCount: 1, ...(fallback.id ? { deviceId: { exact: fallback.id } } : {}),
    } })
    await build(s)
    await Promise.race([ctx!.resume(), new Promise(r => setTimeout(r, 1200))])
    chosen = { label: s.getAudioTracks()[0]?.label || fallback.label, config: fallback.name }
    return
  }
  throw lastError instanceof Error ? lastError : new Error('Não foi possível abrir nenhum microfone.')
}

// Browsers keep a context suspended until the page is touched. Any touch
// resumes it, which also repairs a context the system paused behind our back.
if (typeof window !== 'undefined') {
  const wake = () => { if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => {}) }
  for (const type of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(type, wake, { passive: true })
}

// -- public API -------------------------------------------------------------

/** Open the microphone and build the graph. Safe to call any number of times. */
export async function ensureCapture(): Promise<void> {
  if (stream?.getAudioTracks().some(t => t.readyState === 'live') && ctx && ctx.state !== 'closed') {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return
  }
  if (opening) return opening
  teardown()
  opening = Promise.race([
    open(),
    new Promise<void>((_, reject) => setTimeout(() => reject(new Error('O navegador não liberou o microfone. Você pode continuar por texto e ativar a voz depois.')), 20000)),
  ]).finally(() => { opening = null })
  return opening
}

export async function getMic(): Promise<MediaStream> {
  await ensureCapture()
  return stream!
}

export async function startAnalyser(): Promise<void> {
  await ensureCapture()
  if (ctx?.state === 'suspended') await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 1000))])
}

/** Subscribe to every 512-sample block. Returns the unsubscribe function. */
export function onBlock(cb: (b: Block) => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Stop the noise floor creeping up while someone is talking. */
export function freezeFloor(on: boolean) { floorFrozen = on }

export function captureStats() {
  return { ...stats, rate: ctx?.sampleRate ?? 0, state: ctx?.state ?? 'closed', ...chosen }
}

export function microphoneStatus() {
  const track = stream?.getAudioTracks()[0]
  return {
    label: track?.label ?? '', live: track?.readyState === 'live', enabled: track?.enabled ?? false,
    muted: track?.muted ?? false, context: ctx?.state ?? 'closed', deviceId: track?.getSettings().deviceId ?? '',
    silent: stats.silent, floorDb: Math.round(stats.floorDb), signalDb: Math.round(stats.db), config: chosen.config,
  }
}

/** 0..1: how far above the room's noise the microphone is right now. */
export function micLevel(): number { return stats.level }
/** Set by the neural detector: while on, the orb moves only for frames it heard as a voice. */
export const voiceGate = { on: false, until: 0, amount: 0, at: 0 }

/** Analyser fed from an <audio> element, so the orb reacts while JARVIS talks. */
export function attachOutputAnalyser(el: HTMLAudioElement): () => number {
  const c = new AudioContext()
  void c.resume()
  const src = c.createMediaElementSource(el)
  const a = c.createAnalyser()
  a.fftSize = 512
  a.smoothingTimeConstant = 0.7
  src.connect(a)
  a.connect(c.destination)
  const b = new Uint8Array(a.frequencyBinCount)
  return () => {
    a.getByteFrequencyData(b as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (let i = 2; i < b.length; i++) sum += b[i]
    return Math.min(1, sum / (b.length - 2) / 255 * 3)
  }
}
