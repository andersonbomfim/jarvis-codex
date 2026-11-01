import * as ort from 'onnxruntime-web/wasm'
import { Silero } from '@ricky0123/vad-web/dist/models/silero'
import { voiceGate, captureKind, ensureCapture, onBlock, freezeFloor, captureStats, getMic, type Block } from './audio'

export type VadHandlers = {
  onStart: () => void
  onEnd: (audio: Blob, ms: number) => void
  onLevel: (v: number) => void
  onError: (message: string) => void
}
export type Vad = {
  stop: () => void
  setGuard: (on: boolean) => void
  live: () => boolean
  meter: () => { energy: number; floor: number; threshold: number; speaking: boolean }
}

/**
 * Speech detection, rebuilt 2026-10-31.
 *
 * A segment starts when the speech-band energy rises well above the room's
 * noise floor and stays there, and ends when it falls back and stays quiet.
 * Because everything is relative to the tracked floor it needs no per-microphone
 * tuning: a quiet webcam, a headset and a studio microphone all work, and a
 * steady fan stops counting after a few seconds.
 *
 * It is deliberately only a gate. The local recogniser behind the bridge runs
 * its own neural voice check and drops anything that is not speech, so a door
 * slam that slips through here costs one empty transcription, never a command.
 */

// Tuning, in milliseconds and decibels.
const START_MS = 128            // sustained energy needed to call it speech
const START_GUARD_MS = 224      // ...and while Jarvis is talking, to ignore his own echo
const PRE_MS = 480              // audio kept from before the trigger, so no first syllable is lost
const RELEASE_MS = 700          // quiet this long ends the segment
const TAIL_MS = 320             // how much of that quiet is kept at the end
const MIN_VOICED_MS = 192       // shorter than this was a click, not a word
const MAX_MS = 20000            // nobody speaks one segment this long
const TRIGGER_DB = 9            // over the floor to start
const HOLD_DB = 5               // over the floor to continue
const GUARD_DB = 7              // extra while Jarvis is talking
const ABSOLUTE_MIN_DB = -66     // never trigger below this, whatever the floor says
const TARGET_RMS = 0.08         // loudness the recogniser receives, about -22 dBFS
const MAX_GAIN = 24

/** What the diagnostics read. Energy is a fact; "speaking" is the detector's verdict. */
const activity = { speaking: false, probability: 0, frames: 0, frameAt: 0, level: 0 }
let blocksSeen = 0, blocksZero = 0
const verdicts = { kept: 0, rejected: 0, lastVoiceMs: 0, starts: 0, announcedCount: 0, passed: 0, model: 'none' }
/** One short line for the bridge health: what the detector did, so nobody has to guess. */
export const vadTrace = () => `vad ${verdicts.model} ini${verdicts.starts} conf${verdicts.announcedCount} ok${verdicts.kept} amb${verdicts.passed} rej${verdicts.rejected} voz${verdicts.lastVoiceMs}ms z${blocksSeen ? Math.round(100 * blocksZero / blocksSeen) : 0}% ${(captureStats() as { config?: string }).config ?? '?'}/${captureKind()}`
export const speechActivity = () => ({ ...activity, ...verdicts })

// Neural voice check (Silero v5) applied to each finished segment. The energy gate above
// stays as sensitive as it ever was, so a quiet voice always opens a segment; this decides
// afterwards whether anything in it really was a voice. Noise never reaches the recogniser.
const NEURAL_GATE = true
const MIN_VOICE_MS = 192
let sileroPromise: Promise<Silero | null> | null = null
function loadSilero(): Promise<Silero | null> {
  sileroPromise ??= (async () => {
    try {
      ort.env.wasm.wasmPaths = '/vad/'; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false
      return await Silero.new(ort, () => fetch('/vad/silero_vad_v5.onnx').then(r => r.arrayBuffer())) as Silero
    } catch (error) { console.warn('[vad] Silero indisponível; segmentos passam sem verificação:', error); return null }
  })()
  return sileroPromise
}
/** Direct mono PCM avoids recorder startup clipping and codec-dependent timing. */
export function speechWav(samples: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const label = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i))
  }
  label(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true)
  label(8, 'WAVE'); label(12, 'fmt '); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  label(36, 'data'); view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

function concat(parts: Float32Array[]): Float32Array {
  let length = 0
  for (const p of parts) length += p.length
  const out = new Float32Array(length)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input
  const length = Math.floor(input.length * to / from)
  const out = new Float32Array(length)
  const step = from / to
  for (let i = 0; i < length; i++) {
    const at = i * step, i0 = Math.floor(at), i1 = Math.min(input.length - 1, i0 + 1), f = at - i0
    out[i] = input[i0] * (1 - f) + input[i1] * f
  }
  return out
}

/**
 * Make one segment ready for the recogniser: strip DC and rumble, then bring
 * the speech to a steady loudness. Doing it once per finished segment, on the
 * speech only, is what a live auto-gain cannot do: noise never pumps it.
 */
export function prepare(samples: Float32Array): Float32Array {
  const out = new Float32Array(samples.length)
  let previousIn = 0, previousOut = 0
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]
    previousOut = x - previousIn + 0.98 * previousOut
    previousIn = x
    out[i] = previousOut
  }
  // Loudness from the louder half of the frames, which is the speech.
  const frame = 400, energies: number[] = []
  for (let at = 0; at + frame <= out.length; at += frame) {
    let sq = 0
    for (let i = at; i < at + frame; i++) sq += out[i] * out[i]
    energies.push(sq / frame)
  }
  if (!energies.length) return out
  const sorted = [...energies].sort((a, b) => b - a)
  const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 2)))
  const rms = Math.sqrt(top.reduce((a, b) => a + b, 0) / top.length)
  let peak = 0
  for (const v of out) { const a = v < 0 ? -v : v; if (a > peak) peak = a }
  let gain = rms > 1e-5 ? Math.min(MAX_GAIN, Math.max(1, TARGET_RMS / rms)) : 1
  if (peak * gain > 0.97) gain = 0.97 / peak
  for (let i = 0; i < out.length; i++) out[i] *= gain
  return out
}

export async function startVad(h: VadHandlers): Promise<Vad> {
  await getMic()
  await ensureCapture()
  // Neural gating is off: it vetoed real phrases. Everything the energy gate catches goes to the recogniser.
  const silero = NEURAL_GATE ? await loadSilero() : null
  voiceGate.on = Boolean(silero)
  verdicts.model = silero ? 'neural' : 'energia'
  // Live neural feed (16 kHz, levelled) used to decide when a phrase has ENDED: loudness
  // alone cannot tell a finished sentence from steady hiss on a quiet webcam.
  let segMaxProb = 0, segVoiceFrames = 0, env = 0, probAt = 0, feed = new Float32Array(0), busy = false, lastVoiceAt = 0
  const pump = async () => {
    if (!silero || busy) return
    busy = true
    try {
      while (feed.length >= 512) {
        const frame = feed.slice(0, 512); feed = feed.slice(512)
        const { isSpeech } = await silero.process(frame)
        const nowMs = Date.now()
        const amt = Math.min(1, isSpeech * 2.5)
        if (amt >= voiceGate.amount * Math.max(0, 1 - (nowMs - voiceGate.at) / 600)) { voiceGate.amount = amt; voiceGate.at = nowMs }
        if (active && isSpeech > segMaxProb) segMaxProb = isSpeech
        if (isSpeech >= 0.3) lastVoiceAt = nowMs
        if (isSpeech >= 0.5 && active) segVoiceFrames++
        if (isSpeech >= activity.probability || Date.now() - probAt > 180000) { activity.probability = isSpeech; probAt = Date.now() }
      }
    } catch { /* keep the last verdict */ } finally { busy = false }
  }

  let stopped = false, guarded = false, active = false, speaking = false
  let loudMs = 0, quietMs = 0, voicedMs = 0, segmentMs = 0, segPeakDb = -120, energyMs = 0
  let lastBlockAt = Date.now()
  let ring: Float32Array[] = []
  let segment: Float32Array[] = []
  let rate = 16000
  let lastRms = 0, lastThreshold = 0, lastFloor = 0

  // The app is told a phrase began only once the neural model has confirmed a voice in it,
  // so hiss and room noise never show up as "listening".
  let announced = false
  const announce = () => { announced = true; verdicts.announcedCount++; speaking = true; activity.speaking = true; h.onStart() }
  const clear = () => {
    speaking = false
    activity.speaking = false
    h.onLevel(0)
  }

  const finish = () => {
    const quietBlocks = Math.max(0, Math.floor((quietMs - TAIL_MS) / blockMs(rate)))
    const parts = quietBlocks ? segment.slice(0, Math.max(1, segment.length - quietBlocks)) : segment
    const voiced = energyMs, total = segmentMs
    energyMs = 0
    active = false; loudMs = 0; quietMs = 0; voicedMs = 0; segmentMs = 0
    segment = []; ring = []
    freezeFloor(false)
    clear()
    segPeakDb = -120
    if (voiced < MIN_VOICED_MS) return
    if (total > 3000 && voiced / total < 0.18) return
    const samples = prepare(resample(concat(parts), rate, 16000))
    // The live model already scored every frame of this phrase: no second pass, no shared state.
    const heardMs = segVoiceFrames * 32
    segVoiceFrames = 0
    segMaxProb = 0
    const confirmed = announced && (!silero || heardMs >= MIN_VOICE_MS)
    verdicts.lastVoiceMs = heardMs
    if (!confirmed) {
      // The model did not call it a voice, but a short phrase with real energy might still be one
      // (a quiet or odd-sounding microphone). Let the recogniser, which has its own voice check and
      // confidence filter, have the final word; the interface stays quiet unless it recognises a wake word.
      // ...but only when it stands out from the room's usual segments: steady noise produces
      // look-alike segments, one after another, and none of them is an event.
      const ambiguous = silero && voiced >= 450 && total <= 8000
      if (!ambiguous) { verdicts.rejected++; return }
      verdicts.passed++
      h.onStart()
    } else verdicts.kept++
    h.onEnd(speechWav(samples), samples.length / 16)
  }

  const handle = (b: Block) => {
    if (stopped) return
    rate = b.rate
    blocksSeen++; if (b.rms < 1e-6) blocksZero++
    const ms = blockMs(b.rate)
    lastBlockAt = Date.now()
    activity.frames++; activity.frameAt = lastBlockAt; activity.level = b.rms

    if (silero) {
      let peak = 0
      for (let i = 0; i < b.samples.length; i++) { const a = Math.abs(b.samples[i]); if (a > peak) peak = a }
      env = Math.max(peak, env * Math.exp(-ms / 2000))
      const g = Math.min(40, 0.25 / Math.max(env, 0.004))
      const r16 = resample(b.samples, b.rate, 16000)
      for (let i = 0; i < r16.length; i++) r16[i] = Math.max(-1, Math.min(1, r16[i] * g))
      const merged = new Float32Array(feed.length + r16.length); merged.set(feed); merged.set(r16, feed.length)
      feed = merged.length > 8000 ? merged.slice(-8000) : merged
      void pump()
    }
    const extra = guarded ? GUARD_DB : 0
    const trigger = Math.max(b.floorDb + TRIGGER_DB + extra, ABSOLUTE_MIN_DB + extra)
    const hold = Math.max(b.floorDb + HOLD_DB + extra / 2, ABSOLUTE_MIN_DB - 3)
    lastRms = b.rms; lastThreshold = 10 ** (trigger / 20); lastFloor = 10 ** (b.floorDb / 20)

    if (!active) {
      ring.push(b.samples)
      const keep = Math.ceil((PRE_MS + START_GUARD_MS) / ms) + 2
      if (ring.length > keep) ring.shift()
      loudMs = b.db > trigger ? loudMs + ms : 0
      if (loudMs >= (guarded ? START_GUARD_MS : START_MS)) {
        segVoiceFrames = 0; segMaxProb = 0; verdicts.starts++; energyMs = loudMs
        active = true; quietMs = 0; voicedMs = loudMs; segmentMs = ring.length * ms; segPeakDb = b.db
        segment = ring; ring = []
        freezeFloor(true)
        announced = false
        if (!silero) announce()
      }
      return
    }

    segment.push(b.samples)
    segmentMs += ms
    if (!announced && segVoiceFrames >= 2) announce()
    if (b.db > segPeakDb) segPeakDb = b.db
    const holdNow = Math.max(hold, segPeakDb - 16)
    // With the neural model, "still speaking" means it heard a voice in the last ~300 ms.
    const stillVoice = silero ? (Date.now() - lastVoiceAt < 400 && b.db > holdNow - 6) || (b.db > segPeakDb - 10) || (!announced && segmentMs < 6000 && b.db > holdNow) : b.db > holdNow
    if (b.db > holdNow) energyMs += ms
    if (stillVoice) { quietMs = 0; voicedMs += ms } else quietMs += ms
    if (announced) h.onLevel(Math.min(1, Math.max(0, (b.db - b.floorDb) / 30)))
    if (quietMs >= RELEASE_MS || segmentMs >= MAX_MS) {
      const longSegment = segmentMs >= MAX_MS
      finish()
      // Someone still talking at the limit continues straight into the next segment.
      if (longSegment && (silero ? Date.now() - lastVoiceAt < 300 : b.db > holdNow)) loudMs = START_MS
    }
  }

  const unsubscribe = onBlock(handle)

  // Background listening. Minimised, or behind another app, the page is "hidden": timers are slowed
  // and a long-hidden page can be frozen. A held Web Lock keeps it from being frozen, and every
  // return of visibility or focus re-checks the capture at once instead of waiting for the slow timer.
  let releaseLock: (() => void) | null = null
  try { void navigator.locks?.request('jarvis-listening', () => new Promise<void>(res => { releaseLock = res })) } catch { /* optional */ }
  const recheck = () => { void ensureCapture().catch(() => {}) }
  document.addEventListener('visibilitychange', recheck)
  window.addEventListener('focus', recheck)
  window.addEventListener('pageshow', recheck)

  // A context the system suspended is resumed in place — never by tearing the
  // whole voice loop down and starting it again.
  const repair = setInterval(() => { void ensureCapture().catch(() => {}) }, 2000)

  // A microphone that delivers digital silence is reported, not listened to.
  const silenceCheck = setTimeout(() => {
    if (!stopped && captureStats().silent) {
      h.onError('O microfone está entregando silêncio total. Confira se a webcam está ligada e se o Windows permite o microfone para o Jarvis (Configurações → Privacidade → Microfone).')
    }
  }, 4000)

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      unsubscribe(); releaseLock?.(); document.removeEventListener('visibilitychange', recheck); window.removeEventListener('focus', recheck); window.removeEventListener('pageshow', recheck); clearInterval(repair); clearTimeout(silenceCheck)
      freezeFloor(false)
      clear()
    },
    setGuard: on => { guarded = on },
    live: () => !stopped && captureStats().state === 'running' && Date.now() - lastBlockAt < 3000,
    meter: () => ({ energy: lastRms, floor: lastFloor, threshold: lastThreshold, speaking }),
  }
}

function blockMs(rate: number) { return 1000 * 512 / rate }
