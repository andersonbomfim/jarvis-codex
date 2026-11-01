/** Shared geometry for the live emblem and its app icons, in a 128 × 128 frame. */
export const WAVE_STRANDS = 58
export const WAVE_SAMPLES = 160
export const VOICE_COLORS = { idle: '#8fa6bd', user: '#4b8dff', jarvis: '#ff8a2a' } as const
export function voiceSignal(phase: string, playing: boolean, input: number): 'idle' | 'user' | 'jarvis' {
  return playing || phase === 'speaking' ? 'jarvis' : input > .08 ? 'user' : 'idle'
}
export const WAVE_PALETTES = {
  idle: ['#c9d6e4', '#8fa6bd', '#5d7390', '#3b4d66'],
  user: ['#d6eaff', '#7ab6ff', '#3d82ff', '#1f46d6'],
  jarvis: ['#ffe6bd', '#ffb347', '#ff7a1a', '#d9480b'],
} as const

/** Follow syllables quickly, then settle between phrases; independent of frame rate. */
export function waveRingEnergy(current: number, target: number, seconds: number) {
  const next = Number.isFinite(target) ? Math.max(0, Math.min(1, target)) : 0
  return current + (next - current) * (1 - Math.exp(-Math.max(0, seconds) * (next > current ? 24 : 9)))
}
export function waveRingPoints(strand: number, time: number, energy: number, out: Float32Array) {
  energy = Number.isFinite(energy) ? Math.max(0, Math.min(1, energy)) : 0
  const phase = strand * .155, radius = 34 + strand * .365
  for (let i = 0; i <= WAVE_SAMPLES; i++) {
    const a = i / WAVE_SAMPLES * Math.PI * 2
    const wave = Math.sin(a * 7 + phase - time * .74) * 2.5 + Math.sin(a * 11 - phase * .72 + time * .43) * 1.2 + Math.sin(a * 3 + phase * .55 - time * .31) * 1.9
    const r = radius * (1 + energy * .1) + wave * (.72 + .28 * Math.sin(a - .8)) * (1 + energy * .85)
    out[i * 2] = 64 + Math.cos(a + time * .035) * r
    out[i * 2 + 1] = 64 + Math.sin(a + time * .035) * r
  }
  return out
}
export function waveRingOpacity(strand: number) { return .12 + .72 * Math.pow(1 - strand / WAVE_STRANDS, .65) }
