import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { FILAMENTS, FILAMENT_TABLE, ORB_PARAMS, PALETTE_LUT, RIBBON_ROWS, RIBBON_TABLE, RIBBON_W } from './orbdata'

type Signal = 'idle' | 'user' | 'jarvis'
type Props = { signal?: Signal; energy?: number; paused?: boolean }

/**
 * The Jarvis orb — procedural 3D ribbon bundles, evaluated on the GPU.
 *
 * Authored and validated in Blender (orbgen.py -> orb.blend), executed here.
 * The ring is 14 twisted ribbons, each a bundle of 24–36 hair-thin filaments
 * P(θ) = C(θ) + s·w(θ)·(cos φ(θ)·N + sin φ(θ)·Z): where a ribbon turns edge-on
 * its filaments collapse into a bright crossing, where it faces us they fan out.
 * Two open ribbons cross the interior and join the rim. Every profile (radius,
 * depth, width, twist, brightness) is a sum of integer harmonics, so the curves
 * close without a seam; each harmonic drifts at its own rate, so the motion is
 * coherent travelling waves, never a texture slide. The voice level widens the
 * waves and the bundle, brightens the filaments and speeds the flow.
 *
 * Pass 1 writes every filament sample into a float texture. Pass 2 draws one
 * 1px-wide, anti-aliased additive ribbon per segment into a half-float buffer.
 * Then a hue-preserving tone map and a 4-scale bloom, as calibrated in the proxy
 * and checked against the reference at native resolution.
 */

const NS = 384            // samples per filament
const GAIN_SHEET = ORB_PARAMS.sheet_scale
const STATES: Signal[] = ['idle', 'user', 'jarvis']

const FS_QUAD_VS = `
  out vec2 vUv;
  void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`

const POS_FS = `
  precision highp float; precision highp int;
  layout(location=0) out highp vec4 fragColor;
  uniform highp sampler2D uRib; uniform highp sampler2D uFil;
  uniform float uT; uniform float uE; uniform float uNS;
  const float TAU = 6.283185307179586;
  float nz(int row, int slot, float x){
    float v = 0.0;
    for (int h = 0; h < 6; h++){
      vec4 q = texelFetch(uRib, ivec2(8 + slot * 6 + h, row), 0);
      v += q.y * sin(q.x * x + q.z + q.w * uT);
    }
    return v;
  }
  void main(){
    ivec2 c = ivec2(gl_FragCoord.xy);
    int i = c.x, f = c.y;
    vec4 fl = texelFetch(uFil, ivec2(0, f), 0);
    int row = int(fl.x + 0.5);
    float s0 = fl.y, fan = fl.z, ln = fl.w;
    vec4 a = texelFetch(uRib, ivec2(0, row), 0), b = texelFetch(uRib, ivec2(1, row), 0);
    vec4 d = texelFetch(uRib, ivec2(2, row), 0), g = texelFetch(uRib, ivec2(3, row), 0);
    vec3 P; float inten;
    if (a.x < 0.5) {
      float th = TAU * float(i) / uNS;
      float amp = 1.0 + 0.9 * uE;
      float rho = 1.0 + a.y + amp * (a.z * nz(row, 0, th) + a.w * nz(row, 6, th));
      float z0 = b.x * nz(row, 1, th) * (1.0 + 0.5 * uE);
      float w = b.y * exp(b.z * nz(row, 5, th)) * (1.0 + 0.22 * uE);
      float phi = b.w * th + d.x + g.y * uT + d.y * nz(row, 2, th);
      float sw = 0.02 * nz(row, 3, th);
      float S = s0 + sw * (0.6 + 0.4 * s0);
      float ph = phi + fan * s0;
      float r = rho + S * w * cos(ph);
      float z = z0 + d.z * S * w * sin(ph);
      P = vec3(r * cos(th), r * sin(th), z);
      float bn = clamp(0.5 + 0.5 * nz(row, 4, th), 0.0, 1.0);
      inten = d.w * (0.25 + 0.75 * pow(bn, g.x)) * ln * (0.55 + 1.2 * pow(abs(s0), 4.0));
    } else {
      float t = float(i) / (uNS - 1.0);
      vec4 A4 = texelFetch(uRib, ivec2(4, row), 0), B4 = texelFetch(uRib, ivec2(5, row), 0);
      vec4 e = texelFetch(uRib, ivec2(6, row), 0), q = texelFetch(uRib, ivec2(7, row), 0);
      vec3 A = A4.xyz, B = B4.xyz; vec3 dd = B - A; float L = length(dd); vec3 dn = dd / L;
      vec3 nrm = vec3(-dn.y, dn.x, 0.0);
      float st = sin(3.141592653589793 * t);
      float off = A4.w * st * (1.0 + 0.6 * uE) + B4.w * sin(TAU * t + e.x + g.y * uT) * st * (1.0 + 1.0 * uE);
      vec3 C = A + t * dd + off * nrm;
      C.z += e.y * sin(3.141592653589793 * t + e.z) * st;
      float w = q.z * (0.12 + 0.88 * pow(st, e.w)) * exp(0.25 * nz(row, 0, t * 3.0)) * (1.0 + 0.25 * uE);
      float phi = q.x * 3.141592653589793 * (t - q.y) + 0.25 * nz(row, 1, t * 3.0);
      float ph = phi + fan * s0; float o2 = s0 * w;
      P = C + o2 * cos(ph) * nrm; P.z += q.w * o2 * sin(ph);
      inten = d.w * pow(st, 0.6) * ln * (0.6 + 0.9 * pow(abs(s0), 3.0));
    }
    fragColor = vec4(P, inten);
  }
`

const LINE_VS = `
  precision highp float; precision highp int;
  uniform highp sampler2D uPos; uniform highp sampler2D uFil; uniform highp sampler2D uRib; uniform highp sampler2D uLut;
  uniform float uNS; uniform vec2 uRes; uniform vec2 uC; uniform float uR; uniform float uCT; uniform float uST;
  uniform vec3 uW; uniform float uGain; uniform float uBoost; uniform float uSheetGain; uniform float uHalf;
  out vec3 vCol; out float vD;
  vec3 lut(float deg, float kind){
    float x = deg - 0.5; float x0 = floor(x); float f = x - x0;
    int i0 = int(mod(x0, 360.0)); int i1 = int(mod(x0 + 1.0, 360.0));
    vec3 c = vec3(0.0); float gn = 0.0;
    for (int s = 0; s < 3; s++){
      float wgt = s == 0 ? uW.x : (s == 1 ? uW.y : uW.z);
      vec4 p0 = texelFetch(uLut, ivec2(i0, s), 0), p1 = texelFetch(uLut, ivec2(i1, s), 0);
      vec4 p = mix(p0, p1, f);
      c += wgt * p.rgb; gn += wgt * p.a;
    }
    return c * (kind < 0.5 ? gn : uSheetGain);
  }
  vec3 scr(vec3 P){ float yp = P.y * uCT - P.z * uST; float zp = P.y * uST + P.z * uCT; return vec3(uC.x + uR * P.x, uC.y - uR * yp, zp); }
  void main(){
    int id = gl_InstanceID; int NS = int(uNS);
    int f = id / NS; int sg = id - f * NS;
    int row = int(texelFetch(uFil, ivec2(0, f), 0).x + 0.5);
    float kind = texelFetch(uRib, ivec2(0, row), 0).x;
    int sg2 = (sg + 1) % NS;
    if (kind > 0.5 && sg == NS - 1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vD = 0.0; return; }
    vec4 A = texelFetch(uPos, ivec2(sg, f), 0), B = texelFetch(uPos, ivec2(sg2, f), 0);
    vec3 sa = scr(A.xyz), sb = scr(B.xyz);
    vec2 dir = sb.xy - sa.xy; float len = length(dir); dir = len > 1e-5 ? dir / len : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);
    float ex = position.x, sd = position.y;
    vec2 p = mix(sa.xy, sb.xy, ex) + nrm * sd * uHalf;
    vec3 P = ex < 0.5 ? A.xyz : B.xyz; vec3 sp = ex < 0.5 ? sa : sb; float I = ex < 0.5 ? A.w : B.w;
    float deg = degrees(atan(uC.y - sp.y, sp.x - uC.x)); if (deg < 0.0) deg += 360.0;
    vec3 col = lut(deg, kind) * I * (1.0 + 0.25 * tanh(4.0 * sp.z)) * uGain * uBoost;
    vCol = col; vD = sd;
    gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
  }
`
const LINE_FS = `
  precision highp float;
  layout(location=0) out highp vec4 fragColor;
  in vec3 vCol; in float vD;
  void main(){ fragColor = vec4(vCol * (1.0 - abs(vD)), 1.0); }
`

const BLUR_FS = `
  precision highp float;
  layout(location=0) out highp vec4 fragColor;
  in vec2 vUv; uniform sampler2D tSrc; uniform vec2 uDir; uniform float uSigma;
  void main(){
    int R = int(ceil(3.0 * uSigma)); float inv = 1.0 / (2.0 * uSigma * uSigma);
    vec3 sum = vec3(0.0); float ws = 0.0;
    for (int i = -20; i <= 20; i++){
      if (i < -R || i > R) continue;
      float w = exp(-float(i * i) * inv);
      sum += texture(tSrc, vUv + uDir * float(i)).rgb * w; ws += w;
    }
    fragColor = vec4(sum / ws, 1.0);
  }
`
const DOWN_FS = `
  precision highp float;
  layout(location=0) out highp vec4 fragColor;
  in vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
  void main(){
    vec3 c = texture(tSrc, vUv + uTexel * vec2(-0.5, -0.5)).rgb + texture(tSrc, vUv + uTexel * vec2(0.5, -0.5)).rgb
           + texture(tSrc, vUv + uTexel * vec2(-0.5, 0.5)).rgb + texture(tSrc, vUv + uTexel * vec2(0.5, 0.5)).rgb;
    fragColor = vec4(c * 0.25, 1.0);
  }
`
const COMP_FS = `
  precision highp float;
  layout(location=0) out highp vec4 fragColor;
  in vec2 vUv; uniform sampler2D tAcc; uniform sampler2D tB1; uniform sampler2D tB2; uniform sampler2D tB3; uniform sampler2D tB4;
  uniform vec4 uBW; uniform float uExpo; uniform float uHeat; uniform float uHeat0; uniform vec3 uBgInt; uniform vec2 uRes; uniform vec2 uC; uniform float uR;
  void main(){
    vec3 acc = texture(tAcc, vUv).rgb;
    vec3 img = acc + uBW.x * texture(tB1, vUv).rgb + uBW.y * texture(tB2, vUv).rgb + uBW.z * texture(tB3, vUv).rgb + uBW.w * texture(tB4, vUv).rgb;
    vec2 px = vec2(vUv.x * uRes.x, (1.0 - vUv.y) * uRes.y);
    float d = length(vec2((px.x - uC.x) / (uR * 1.1), (px.y - uC.y) / uR));
    vec3 bg = mix(vec3(0.001, 0.0129, 0.054), uBgInt, exp(-pow(d / 0.8, 2.0)));
    float m = max(max(img.r, img.g), img.b);
    float sc = (1.0 - exp(-m * uExpo)) / (m + 1e-9);
    vec3 o = img * sc;
    float wht = clamp(1.0 - exp(-uHeat * max(m - uHeat0, 0.0)), 0.0, 1.0);
    o = o * (1.0 - wht) + wht;
    // dither: 8 bits over a dark gradient bands visibly
    float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    fragColor = vec4(clamp(o + bg, 0.0, 1.0) + (n - 0.5) / 255.0, 1.0);
  }
`

export function Orb({ signal = 'idle', energy = 0, paused = false }: Props) {
  const holder = useRef<HTMLDivElement>(null)
  const live = useRef({ signal, energy })
  useEffect(() => { live.current = { signal, energy } }, [signal, energy])

  useEffect(() => {
    const host = holder.current
    if (!host) return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false })
    } catch { return }
    const gl = renderer.getContext() as WebGL2RenderingContext
    if (!gl.getExtension('EXT_color_buffer_float')) { renderer.dispose(); return }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
    renderer.setClearColor(0x000000, 1)
    renderer.toneMapping = THREE.NoToneMapping
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace
    host.appendChild(renderer.domElement)
    Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' })

    const dt = (data: Float32Array, w: number, h: number) => {
      const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType)
      t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t
    }
    const tRib = dt(RIBBON_TABLE, RIBBON_W, RIBBON_ROWS)
    const tFil = dt(FILAMENT_TABLE, 1, FILAMENTS)
    const tLut = dt(PALETTE_LUT, 360, 4)

    const quad = new THREE.PlaneGeometry(2, 2)
    const orth = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    const mk = (fs: string, uniforms: Record<string, THREE.IUniform>, vs = FS_QUAD_VS) => new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, transparent: false,
    })
    const passScene = new THREE.Scene()
    const passMesh = new THREE.Mesh(quad, undefined); passMesh.frustumCulled = false; passScene.add(passMesh)
    const run = (mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => {
      passMesh.material = mat; renderer.setRenderTarget(target); renderer.render(passScene, orth)
    }

    // pass 1: filament samples
    const posRT = new THREE.WebGLRenderTarget(NS, FILAMENTS, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false })
    const posMat = mk(POS_FS, { uRib: { value: tRib }, uFil: { value: tFil }, uT: { value: 0 }, uE: { value: 0 }, uNS: { value: NS } })

    // pass 2: ribbons
    const lg = new THREE.InstancedBufferGeometry()
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3))
    lg.setIndex([0, 1, 2, 2, 1, 3])
    lg.instanceCount = FILAMENTS * NS
    const lu = {
      uPos: { value: posRT.texture }, uFil: { value: tFil }, uRib: { value: tRib }, uLut: { value: tLut },
      uNS: { value: NS }, uRes: { value: new THREE.Vector2(1, 1) }, uC: { value: new THREE.Vector2() }, uR: { value: 300 },
      uCT: { value: Math.cos(0.27) }, uST: { value: Math.sin(0.27) },
      uW: { value: new THREE.Vector3(1, 0, 0) }, uGain: { value: ORB_PARAMS.gain }, uBoost: { value: 1 }, uSheetGain: { value: GAIN_SHEET }, uHalf: { value: 1 },
    }
    const lineMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: LINE_VS, fragmentShader: LINE_FS, uniforms: lu,
      depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, side: THREE.DoubleSide,
    })
    const lines = new THREE.Mesh(lg, lineMat); lines.frustumCulled = false
    const lineScene = new THREE.Scene(); lineScene.add(lines)

    // post
    const rtOpts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false } as const
    let hdr: THREE.WebGLRenderTarget, lv: THREE.WebGLRenderTarget[] = [], tmp: THREE.WebGLRenderTarget[] = []
    const downMat = mk(DOWN_FS, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } })
    const blurMat = mk(BLUR_FS, { tSrc: { value: null }, uDir: { value: new THREE.Vector2() }, uSigma: { value: 1 } })
    const SIG = ORB_PARAMS.sig, BW = ORB_PARAMS.bloom
    // level L (1/2,1/4,1/8,1/16,1/32); bloom scale k uses level LV[k] with sigma SIG[k]/2^LV[k]
    const LVL = [1, 2, 3, 5]
    const compMat = mk(COMP_FS, {
      tAcc: { value: null }, tB1: { value: null }, tB2: { value: null }, tB3: { value: null }, tB4: { value: null },
      uBW: { value: new THREE.Vector4() }, uExpo: { value: ORB_PARAMS.expo }, uHeat: { value: ORB_PARAMS.heat }, uHeat0: { value: ORB_PARAMS.heat0 },
      uBgInt: { value: new THREE.Vector3(...ORB_PARAMS.bgint) }, uRes: { value: new THREE.Vector2(1, 1) }, uC: { value: new THREE.Vector2() }, uR: { value: 300 },
    })
    const disposeRT = () => { [hdr, ...lv, ...tmp].forEach((t) => t?.dispose()); lv = []; tmp = [] }
    let W = 1, H = 1
    const resize = () => {
      const w = host.clientWidth || 1280, h = host.clientHeight || 720
      renderer.setSize(w, h, false)
      const v = new THREE.Vector2(); renderer.getDrawingBufferSize(v); W = v.x; H = v.y
      disposeRT()
      hdr = new THREE.WebGLRenderTarget(W, H, rtOpts)
      for (let L = 1; L <= 5; L++) {
        const lw = Math.max(2, Math.ceil(W / 2 ** L)), lh = Math.max(2, Math.ceil(H / 2 ** L))
        lv.push(new THREE.WebGLRenderTarget(lw, lh, rtOpts)); tmp.push(new THREE.WebGLRenderTarget(lw, lh, rtOpts))
      }
      // composition of the reference: ring radius 0.359 H, centre 0.485 H from the top, centred horizontally
      const R = Math.min(0.335 * H, 0.38 * W), cx = W / 2, cy = 0.4846 * H
      lu.uRes.value.set(W, H); lu.uC.value.set(cx, cy); lu.uR.value = R
      compMat.uniforms.uRes.value.set(W, H); compMat.uniforms.uC.value.set(cx, cy); compMat.uniforms.uR.value = R
      lu.uHalf.value = renderer.getPixelRatio()
    }
    resize()
    const observer = new ResizeObserver(resize); observer.observe(host)

    // The downsample chain is kept energy-preserving (2x2 box), and blur is applied on a copy per scale
    // so that the same level can feed the next smaller one unblurred.
    const blurCopies: THREE.WebGLRenderTarget[] = []
    const renderFrame = (time: number, energy: number, w: THREE.Vector3) => {
      posMat.uniforms.uT.value = time; posMat.uniforms.uE.value = energy
      run(posMat, posRT)
      lu.uW.value.copy(w); lu.uBoost.value = 1 + 0.55 * energy
      renderer.setRenderTarget(hdr); renderer.setClearColor(0x000000, 1); renderer.clear()
      renderer.render(lineScene, orth)
      // chain
      let src = hdr
      for (let L = 0; L < 5; L++) {
        downMat.uniforms.tSrc.value = src.texture; downMat.uniforms.uTexel.value.set(1 / src.width, 1 / src.height)
        run(downMat, lv[L]); src = lv[L]
      }
      const outs: THREE.Texture[] = []
      for (let k = 0; k < 4; k++) {
        const L = LVL[k] - 1
        const copy = (blurCopies[k] ??= new THREE.WebGLRenderTarget(lv[L].width, lv[L].height, rtOpts))
        if (copy.width !== lv[L].width || copy.height !== lv[L].height) copy.setSize(lv[L].width, lv[L].height)
        downMat.uniforms.tSrc.value = lv[L].texture; downMat.uniforms.uTexel.value.set(0, 0); run(downMat, copy) // plain copy
        const sigma = Math.min(SIG[k] * renderer.getPixelRatio() / 2 ** LVL[k], 6.5)
        blurMat.uniforms.uSigma.value = sigma
        blurMat.uniforms.tSrc.value = copy.texture; blurMat.uniforms.uDir.value.set(1 / copy.width, 0); run(blurMat, tmp[L])
        blurMat.uniforms.tSrc.value = tmp[L].texture; blurMat.uniforms.uDir.value.set(0, 1 / copy.height); run(blurMat, copy)
        outs.push(copy.texture)
      }
      compMat.uniforms.tAcc.value = hdr.texture
      compMat.uniforms.tB1.value = outs[0]; compMat.uniforms.tB2.value = outs[1]; compMat.uniforms.tB3.value = outs[2]; compMat.uniforms.tB4.value = outs[3]
      for (let k = 0; k < 4; k++) (compMat.uniforms.uBW.value as THREE.Vector4).setComponent(k, BW[k] * Math.sqrt(SIG[k]) * 2.0)
      run(compMat, null)
    }

    const wTarget = new THREE.Vector3(1, 0, 0), wNow = new THREE.Vector3(1, 0, 0)
    let strength = 0, time = 0, previous = performance.now(), frame = 0, lastDraw = 0
    ;(window as unknown as { __orbStats?: unknown }).__orbStats = { frames: 0, ms: 0 }
    const draw = (energy: number) => { renderFrame(time, energy, wNow) }
    const tick = (now: number) => {
      const step = Math.min((now - previous) / 1000, 0.05); previous = now
      if (document.visibilityState === 'visible') {
        const want = Math.max(0, Math.min(1, Number.isFinite(live.current.energy) ? live.current.energy : 0))
        strength += (want - strength) * (1 - Math.exp(-step * (want > strength ? 16 : 5)))
        time += step * (1 + 1.2 * strength)
        const si = STATES.indexOf(live.current.signal)
        wTarget.set(si === 0 ? 1 : 0, si === 1 ? 1 : 0, si === 2 ? 1 : 0)
        wNow.lerp(wTarget, 1 - Math.exp(-step * 3.2))
        const t0 = performance.now(); draw(strength); lastDraw = performance.now() - t0
        const st = (window as unknown as { __orbStats: { frames: number; ms: number } }).__orbStats; st.frames++; st.ms += lastDraw
      }
      frame = requestAnimationFrame(tick)
    }
    // diagnostics: deterministic frame at a given time/energy/state, and a synchronous GPU benchmark
    const sync = () => { const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px) }
    const dbg = window as unknown as Record<string, unknown>
    dbg.__orbAt = (t: number, e = 0, sig: Signal = 'idle') => {
      const si = STATES.indexOf(sig); wNow.set(si === 0 ? 1 : 0, si === 1 ? 1 : 0, si === 2 ? 1 : 0)
      renderFrame(t, e, wNow); sync()
    }
    dbg.__orbBench = (n = 60, e = 0) => {
      sync(); const t0 = performance.now()
      for (let i = 0; i < n; i++) renderFrame(100 + i * 0.016, e, wNow)
      sync(); return (performance.now() - t0) / n
    }
    draw(0)
    if (!paused) frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame); observer.disconnect()
      disposeRT(); blurCopies.forEach((t) => t.dispose()); posRT.dispose(); lg.dispose(); lineMat.dispose(); quad.dispose()
      ;[tRib, tFil, tLut].forEach((t) => t.dispose())
      renderer.dispose(); renderer.domElement.remove()
    }
  }, [paused])

  return <div ref={holder} className="orb-stage" aria-label="Orbe do Jarvis"/>
}
