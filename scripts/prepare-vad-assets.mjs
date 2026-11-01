import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
const root = join(import.meta.dirname, '..'), target = join(root, 'public/vad')
await mkdir(target, {recursive:true})
for (const [source, names] of [
  ['@ricky0123/vad-web', ['vad.worklet.bundle.min.js', 'silero_vad_v5.onnx']],
  ['onnxruntime-web', ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']],
]) for (const name of names) await copyFile(join(root, 'node_modules', source, 'dist', name), join(target, name))
