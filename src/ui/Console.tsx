import { useClientProfile } from '../lib/profile'
import { memo, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore, accentFor } from '../store'
import { BRIDGE_HTTP_URL } from '../config'
import { audioEnabled, chats, currentId, openConversation, selectedEffort, TEXT_ONLY } from '../lib/sessions'
import { microphoneStatus, startAnalyser, selectMicrophone } from '../lib/audio'
import { caps } from '../lib/capabilities'
import { HoloDeck, JarvisMark } from './Holographics'
import { hasDesktopWindow, closeDesktopWindow } from '../lib/desktop'
import { isFixedPhrase } from '../lib/assistant-cache'
import { voiceSignal } from './wave-ring'
import { Orb } from './Orb'

const STATUS = { offline: 'AGUARDANDO SEU COMANDO', boot: 'INICIALIZANDO VOZ', dormant: 'À SUA DISPOSIÇÃO', waking: 'ESTOU OUVINDO', listening: 'ESTOU OUVINDO', thinking: 'ANALISANDO O PEDIDO', tooling: 'EXECUTANDO', speaking: 'RESPONDENDO' }

const ICONS: Record<string, string> = {
  write: 'M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3z M14 7l3 3',
  commands: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M17 14v6 M14 17h6',
  chats: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-4 4v-4H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  outputs: 'M4 8a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8z',
  settings: 'M4 7h9 M17 7h3 M4 17h3 M11 17h9 M13 4v6 M7 14v6',
  voice: 'M4 10v4 M8 7v10 M12 4v16 M16 8v8 M20 11v2',
  motion: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7.5a4.5 4.5 0 0 1 4.5 4.5',
  play: 'M8 5l11 7-11 7z',
  mind: 'M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z',
  expand: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5',
  replay: 'M4 12a8 8 0 1 0 3-6.2 M4 4v4h4',
  close: 'M6 6l12 12 M18 6L6 18',
  power: 'M12 3v8 M6.3 6.6a8 8 0 1 0 11.4 0',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4',
  computer: 'M4 5h16v11H4z M9 20h6 M12 16v4',
  document: 'M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6',
  browser: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  code: 'M9 7l-5 5 5 5 M15 7l5 5-5 5 M13.5 5l-3 14',
  memory: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z M12 12l8-4.5 M12 12v9 M12 12L4 7.5',
  download: 'M12 4v11 M7 11l5 5 5-5 M5 20h14',
  plus: 'M12 5v14 M5 12h14',
  send: 'M5 12h14 M13 6l6 6-6 6',
}
const Ico = ({ n }: { n: string }) => <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[n]}/></svg>
const EFFORTS: [string, string][] = [['low', 'Rápido'], ['medium', 'Equilibrado'], ['high', 'Profundo']]
const MODULES = [
  { key: 'research', name: 'Pesquisar', sub: 'Fontes, análise e comparações', glyph: 'search', prompt: 'Pesquise a fundo sobre ' },
  { key: 'computer', name: 'Computador', sub: 'Aplicativos, sistema e tela', glyph: 'computer', prompt: 'Mostre o estado real do computador, com memória e programas em execução.' },
  { key: 'documents', name: 'Documentos', sub: 'PDF, Word e planilhas', glyph: 'document', prompt: 'Analise o arquivo anexado e prepare um relatório completo com os principais pontos.' },
  { key: 'browser', name: 'Navegar', sub: 'Páginas, buscas e formulários', glyph: 'browser', prompt: 'Abra o navegador e ' },
  { key: 'code', name: 'Programar', sub: 'Construir, corrigir e testar', glyph: 'code', prompt: 'Me ajude a implementar e testar ' },
  { key: 'memory', name: 'Memória', sub: 'Preferências e projetos', glyph: 'memory', prompt: 'Consulte sua memória e mostre o que você lembra sobre minhas preferências e projetos.' },
]
type Machine = { cpu: string; cpuPercent: number; cores: number; ramUsed: number; ramTotal: number; uptime: number }
type Attachment = { name: string; path: string; size: number }
type Output = { name: string; size: number; modified: string }
const gb = (n: number) => (n / 1024 ** 3).toFixed(1)
const displayText = (text: string) => text.replace(/:codex-[\w-]+\{[^}]*\}/g, '').replace(/:codex-[\w-]+\{[^}]*$/g, '').replace(/\*\*([^*]+)\*\*/g, '$1').trim()

const Reactor = memo(function Reactor({ paused }: { paused: boolean }) {
  const phase = useStore(s => s.phase), output = useStore(s => s.outputLevel)
  const talking = useStore(s => s.assistantSpeaking), input = useStore(s => s.micLevel)
  const signal = voiceSignal(phase, talking, input)
  const level = signal === 'jarvis' ? output : signal === 'user' ? input : 0
  return <div className={`orb-shell state-${phase} signal-${signal}`} data-signal={signal}>
    <Orb paused={paused} signal={signal} energy={level}/>
  </div>
})

function VoiceMonitor() {
  const level = useStore(s => s.micLevel), ready = useStore(s => s.voiceReady), caption = useStore(s => s.caption)
  const [status, setStatus] = useState(microphoneStatus())
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [heard, setHeard] = useState(''), [failure, setFailure] = useState('')
  const [engine, setEngine] = useState(''), [transcribing, setTranscribing] = useState(false)
  useEffect(() => {
    const update = () => {
      setStatus(microphoneStatus())
      const d = (window as unknown as { __voice?: { heard: string; lastError: string; engine: string; transcribing?: boolean } }).__voice
      setHeard(d?.heard || ''); setFailure(d?.lastError || ''); setEngine(d?.engine || ''); setTranscribing(Boolean(d?.transcribing))
    }
    const refresh = () => { void navigator.mediaDevices?.enumerateDevices().then(all => setDevices(all.filter(d => d.kind === 'audioinput' && d.deviceId !== 'communications'))).catch(() => {}) }
    update(); refresh(); const timer = setInterval(update, 250)
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => { clearInterval(timer); navigator.mediaDevices?.removeEventListener('devicechange', refresh) }
  }, [ready])
  return <div className="voice-monitor">
    <div className="microphone-meter" role="meter" aria-label="Nível do microfone" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}><i style={{ width: `${level * 100}%` }}/></div>
    <div className="microphone-signal">{!status.live ? 'Microfone fechado' : status.context !== 'running' ? 'Áudio pausado' : status.muted ? 'Microfone sem sinal' : level > .08 ? 'Captando som' : 'Microfone aberto, em silêncio'}</div>
    <label className="microphone-choice"><span>Entrada</span><select aria-label="Microfone de entrada" value={localStorage.getItem('jarvis.microphone.mode') === 'manual' ? localStorage.getItem('jarvis.microphone') || 'default' : 'webcam'} onChange={e => { selectMicrophone(e.target.value, e.target.selectedOptions[0]?.text || ''); location.reload() }}><option value="webcam">Microfone do sistema (automático)</option><option value="default">Padrão do Windows</option>{devices.filter(d => d.deviceId !== 'default').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microfone ${i + 1}`}</option>)}</select></label>
    {status.live && <span className="microphone-device">{status.label}</span>}
    <span className={`recognition-state ${failure ? 'failed' : ''}`}>{failure ? 'Falha na transcrição' : transcribing ? 'Transcrevendo…' : ready ? engine === 'local' ? 'Reconhecimento local, pt-BR' : 'Reconhecimento ativo, pt-BR' : 'Iniciando reconhecimento…'}</span>
    {status.live && status.context !== 'running' && <button onClick={() => void startAnalyser()}>Retomar áudio</button>}
    <p className="heard-preview"><b>{caption && caption !== '…' ? 'Ouvindo' : 'Último trecho'}</b>{caption && caption !== '…' ? caption : heard || 'O que você disser aparecerá aqui.'}</p>
    <div className="voice-legend"><span><i/>Você</span><span><i/>Jarvis</span></div>
  </div>
}

function SpeakerControls({ onTest, disabled }: { onTest: () => void; disabled: boolean }) {
  const ready = useStore(s => s.voiceReady)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [sink, setSink] = useState(localStorage.getItem('jarvis.speaker') || '')
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    const refresh = () => { void navigator.mediaDevices?.enumerateDevices().then(all => setDevices(all.filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications'))).catch(() => {}) }
    refresh(); const tick = setInterval(() => setPlaying(useStore.getState().assistantSpeaking), 150)
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => { clearInterval(tick); navigator.mediaDevices?.removeEventListener('devicechange', refresh) }
  }, [ready])
  return <div className="speaker-controls">
    <label><span>Saída de som</span><select aria-label="Saída de som" value={sink} onChange={e => { setSink(e.target.value); localStorage.setItem('jarvis.speaker', e.target.value) }}><option value="">Padrão do Windows</option>{devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Saída ${i + 1}`}</option>)}</select></label>
    <button type="button" aria-label="Testar voz" onClick={onTest} disabled={disabled || playing}>{playing ? 'Reproduzindo voz…' : 'Testar voz'}</button>
  </div>
}

export function Console({ onSend, onStart, onStop, onTestVoice, onRead, onMute }: { onSend: (text: string) => void; onStart: () => void; onStop: () => void; onTestVoice: () => void; onRead: (text: string) => void; onMute: () => void }) {
  const phase = useStore(s => s.phase), turns = useStore(s => s.turns), tool = useStore(s => s.activeTool)
  const connected = useStore(s => s.connected), error = useStore(s => s.error), reportedReady = useStore(s => s.voiceReady), ui = useStore(s => s.ui)
  const profile = useClientProfile()
  const [captureReady, setCaptureReady] = useState(false)
  const voiceReady = reportedReady && captureReady
  useEffect(() => {
    const update = () => { const mic = microphoneStatus(); setCaptureReady(Boolean(mic.live && mic.enabled && !mic.muted && mic.context === 'running')) }
    update(); const timer = setInterval(update, 250)
    return () => clearInterval(timer)
  }, [])
  const [motionPaused, setMotionPaused] = useState(localStorage.getItem('jarvis.motion.v2') === 'paused')
  const [draft, setDraft] = useState(''), [attachments, setAttachments] = useState<Attachment[]>([])
  const [tray, setTray] = useState<'modules' | 'history' | 'outputs' | 'settings' | null>(null)
  const [writing, setWriting] = useState(false)
  const [menu, setMenu] = useState(false)
  const [machine, setMachine] = useState<Machine | null>(null), [outputs, setOutputs] = useState<Output[]>([])
  const [clock, setClock] = useState(new Date()), [uploading, setUploading] = useState(false), [notice, setNotice] = useState('')
  const [muted, setMuted] = useState(!audioEnabled()), [effort, setEffort] = useState(selectedEffort())
  const [actions, setActions] = useState<{ name: string; time: string }[]>([])
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const input = useRef<HTMLTextAreaElement>(null), picker = useRef<HTMLInputElement>(null), transcript = useRef<HTMLDivElement>(null)
  const busy = ['thinking', 'tooling', 'speaking'].includes(phase)
  useEffect(() => {
    const sync = () => setMuted(!audioEnabled())
    window.addEventListener('jarvis-audio-change', sync)
    return () => window.removeEventListener('jarvis-audio-change', sync)
  }, [])
  useEffect(() => {
    const update = () => {
      void fetch(`${BRIDGE_HTTP_URL}/status`).then(r => { if (!r.ok) throw new Error(); return r.json() }).then(setMachine).catch(() => setMachine(null))
      void fetch(`${BRIDGE_HTTP_URL}/outputs`).then(r => r.json()).then(data => { if (Array.isArray(data)) setOutputs(data) }).catch(() => {})
    }
    update(); const id = setInterval(update, 6000); const tick = setInterval(() => setClock(new Date()), 1000)
    return () => { clearInterval(id); clearInterval(tick) }
  }, [])
  useEffect(() => { transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: 'smooth' }) }, [turns])
  useEffect(() => {
    if (!tool) return
    setActions(previous => [{ name: tool, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }, ...previous].slice(0, 5))
  }, [tool])
  useEffect(() => { if (!busy) setStartedAt(null) }, [busy])
  const upload = async (files: FileList | null) => {
    if (!files) return
    setUploading(true); setNotice('')
    try {
      for (const file of Array.from(files)) {
        if (file.size > 25 * 1024 ** 2) throw new Error(`${file.name}: limite de 25 MB.`)
        const response = await fetch(`${BRIDGE_HTTP_URL}/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Não foi possível anexar.')
        setAttachments(previous => [...previous, result].slice(-8))
      }
    } catch (e) { setNotice((e as Error).message) } finally { setUploading(false); if (picker.current) picker.current.value = '' }
  }
  const send = () => {
    if (!draft.trim() || uploading) return
    const files = attachments.length ? '\n\nArquivos anexados para esta tarefa:\n' + attachments.map(a => `${a.name}: ${a.path}`).join('\n') : ''
    onSend(draft.trim() + files); setDraft(''); setAttachments([]); setActions([]); setStartedAt(Date.now()); setTray(null)
  }
  const module = (prompt: string) => { setDraft(prompt); setTray(null); input.current?.focus() }
  const toggleAudio = () => { const next = !muted; setMuted(next); localStorage.setItem('jarvis.audio', next ? 'off' : 'on'); if (next) onMute() }
  const fullscreen = () => { const request = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); void request.catch(() => setNotice('Use F11 para tela cheia.')) }
  const name = (raw: string) => raw.replace(/^mcp__/, '').replace(/__/g, ' / ').replace(/[_-]/g, ' ')
  const modules = [
    { title: 'Windows', ready: connected.includes('windows'), detail: 'Aplicativos e sistema' },
    { title: 'Navegador', ready: connected.includes('chrome-devtools'), detail: 'Páginas e ações' },
    { title: 'Arquivos', ready: connected.includes('files'), detail: 'Leitura e documentos' },
    { title: 'Memória', ready: connected.includes('memory'), detail: 'Preferências persistentes' },
    { title: 'Visão', ready: connected.includes('jarvis_eyes'), detail: 'Sob seu comando' },
  ]
  return createPortal(<div className={`jarvis-console ${busy ? 'is-working' : ''} ${motionPaused ? 'motion-paused' : ''} ${writing ? 'is-writing' : ''}`}  style={{ '--accent': accentFor(phase, ui) } as React.CSSProperties} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void upload(e.dataTransfer.files) }}>
    <div className="holo-grid"/>
    <header className="console-header">
      <div className="console-identity"><JarvisMark className="identity-emblem" paused={motionPaused}/><div><span className="identity-mark">J<span>·</span>A<span>·</span>R<span>·</span>V<span>·</span>I<span>·</span>S</span><span className="identity-sub">PERSONAL INTELLIGENCE / {profile.displayName.toUpperCase()}</span></div></div>
      <div className="connection-indicator"><i className={connected.length ? 'live' : ''}/>{connected.length ? 'SISTEMA CONECTADO' : 'CONECTANDO'}</div>
      <div className="console-header-actions"><button aria-label={motionPaused ? "Ativar animação" : "Pausar animação"} title={motionPaused ? "Ativar animação" : "Pausar animação"} onClick={() => { setMotionPaused(!motionPaused); localStorage.setItem("jarvis.motion.v2", !motionPaused ? "paused" : "running") }}>◌</button><time>{clock.toLocaleTimeString('pt-BR', { timeZone: profile.timezone, hour: '2-digit', minute: '2-digit' })}</time><button title="Configurações" aria-label="Configurações" onClick={() => setTray(tray === 'settings' ? null : 'settings')}>⚙</button><button title="Conversas salvas" aria-label="Conversas salvas" onClick={() => setTray(tray === 'history' ? null : 'history')}>◷</button><button title="Tela cheia" aria-label="Tela cheia" onClick={fullscreen}>⛶</button>{hasDesktopWindow() && <button className="window-close" title="Fechar Jarvis (Esc)" aria-label="Fechar Jarvis" onClick={closeDesktopWindow}>×</button>}</div>
    </header>

    <Reactor paused={motionPaused}/>
    <button className="menu-fab" aria-label="Menu" aria-expanded={menu} title="Menu" onClick={() => setMenu(m => !m)}><i/><i/><i/></button>
    {menu && <div className="menu-scrim" onClick={() => setMenu(false)}/>}
    <aside className={`menu-drawer ${menu ? 'open' : ''}`} aria-hidden={!menu}>
      <div className="menu-head"><b>Jarvis</b><time>{clock.toLocaleTimeString('pt-BR', { timeZone: profile.timezone, hour: '2-digit', minute: '2-digit' })}</time></div>
      <nav aria-label="Menu principal">
        <button onClick={() => { setWriting(true); setMenu(false); setTimeout(() => input.current?.focus(), 60) }}><Ico n="write"/><span>Escrever</span></button>
        <button onClick={() => { setTray('modules'); setMenu(false) }}><Ico n="commands"/><span>Comandos</span></button>
        <button onClick={() => { setTray('history'); setMenu(false) }}><Ico n="chats"/><span>Conversas</span></button>
        <button onClick={() => { setTray('outputs'); setMenu(false) }}><Ico n="outputs"/><span>Entregas</span>{outputs.length > 0 && <em>{outputs.length}</em>}</button>
        <button onClick={() => { setTray('settings'); setMenu(false) }}><Ico n="settings"/><span>Configurações</span></button>
      </nav>
      <div className="menu-group">
        <button role="switch" aria-checked={!TEXT_ONLY && !muted} onClick={toggleAudio} disabled={TEXT_ONLY}><Ico n="voice"/><span>{TEXT_ONLY ? 'Modo texto' : 'Frases com voz'}</span>{!TEXT_ONLY && <i className="switch"/>}</button>
        <button role="switch" aria-checked={!motionPaused} onClick={() => { setMotionPaused(!motionPaused); localStorage.setItem('jarvis.motion.v2', !motionPaused ? 'paused' : 'running') }}><Ico n="motion"/><span>Animação</span><i className="switch"/></button>
        <div className="menu-effort"><div className="menu-effort-title"><Ico n="mind"/><span>Raciocínio</span></div>
          <div className="segmented" role="radiogroup" aria-label="Nível de raciocínio">{EFFORTS.map(([value, label]) => <button key={value} role="radio" aria-checked={effort === value} className={effort === value ? 'on' : ''} onClick={() => { setEffort(value); localStorage.setItem('jarvis.effort', value) }}>{label}</button>)}</div></div>
        <button onClick={fullscreen}><Ico n="expand"/><span>Tela cheia</span></button>
        <button onClick={() => { setMenu(false); window.dispatchEvent(new Event('jarvis-preview-boot')) }}><Ico n="replay"/><span>Rever inicialização</span></button>
        {hasDesktopWindow() && <button className="danger" onClick={closeDesktopWindow}><Ico n="power"/><span>Fechar Jarvis</span></button>}
      </div>
    </aside>
    {!TEXT_ONLY && !voiceReady && <button className="core-activate" onClick={onStart} disabled={phase === 'boot'}>{phase === 'boot' ? 'ABRINDO CANAL DE VOZ' : 'ATIVAR JARVIS'}<span>{phase === 'boot' ? 'Aguarde a inicialização' : 'Clique para conversar'}</span></button>}

    <HoloDeck paused={motionPaused}/>

    <div className="mission-state"><span className={`mission-dot ${busy ? 'busy' : ''}`}/><b>{STATUS[phase]}</b>{busy && startedAt && <time>{Math.max(0, Math.floor((clock.getTime() - startedAt) / 1000))}s</time>}{busy && <button onClick={onStop}>INTERROMPER □</button>}</div>
    {ui.chrome.transcript && <div className="conversation-stream" ref={transcript} aria-live="polite">{turns.length ? turns.slice(-12).map(t => <div className={`conversation-line from-${t.role}`} key={t.id}><span>{t.role === 'jarvis' ? 'JARVIS' : 'VOCÊ'}{t.role === 'jarvis' && (isFixedPhrase(displayText(t.text)) || t.id.startsWith('morning-')) && <button className="read-response" aria-label="Ouvir esta resposta" title="Ouvir esta resposta" disabled={busy} onClick={() => onRead(displayText(t.text))}>▶ OUVIR</button>}</span><p>{displayText(t.text.split('\n\nArquivos anexados para esta tarefa:')[0])}</p></div>) : <div className="conversation-empty"><p>Estou aqui. O que vamos fazer?</p><span>Fale comigo, digite um pedido ou arraste um arquivo.</span></div>}</div>}

    <div className="command-dock">
      {attachments.length > 0 && <div className="attachment-strip">{attachments.map((a, i) => <button key={a.path} title="Remover anexo" onClick={() => setAttachments(previous => previous.filter((_, n) => n !== i))}><Ico n="document"/>{a.name}<span>×</span></button>)}</div>}
      <form className="command-form" onSubmit={e => { e.preventDefault(); send() }}>
        <button type="button" className="dock-icon" aria-label="Anexar arquivos" title="Anexar arquivos" onClick={() => picker.current?.click()} disabled={uploading}>{uploading ? '…' : <Ico n="plus"/>}</button>
        <textarea ref={input} aria-label="Comando para Jarvis" placeholder="Jarvis, preciso que você…" rows={1} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { setWriting(false); e.currentTarget.blur(); return } if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}/>
        <button type="button" className="dock-icon voice-button" aria-label="Ativar voz" title={TEXT_ONLY ? 'Voz e microfone desativados nesta janela' : 'Ativar conversa por voz'} onClick={onStart} disabled={TEXT_ONLY || voiceReady || phase === 'boot'}>{<Ico n="voice"/>}</button>
        <button type="submit" className="send-command" aria-label="Enviar comando" disabled={!draft.trim() || uploading}>{<Ico n="send"/>}</button>
      </form>
      <input ref={picker} type="file" multiple hidden onChange={e => void upload(e.target.files)}/>
      <div className="dock-meta"><button onClick={() => { setTray(tray === 'outputs' ? null : 'outputs') }}>ENTREGAS {outputs.length > 0 && <b>{outputs.length}</b>}</button><label>RACIOCÍNIO <select aria-label="Nível de raciocínio" value={effort} onChange={e => { setEffort(e.target.value); localStorage.setItem('jarvis.effort', e.target.value) }}><option value="low">Rápido</option><option value="medium">Equilibrado</option><option value="high">Profundo</option></select></label><button onClick={toggleAudio} disabled={TEXT_ONLY}>{TEXT_ONLY ? 'MODO TEXTO' : muted ? 'VOZ SILENCIADA' : 'FRASES COM VOZ'}</button></div>
    </div>

    {(notice || error) && <div className="console-notice" role="alert"><span>{notice || error}</span><button aria-label="Fechar aviso" onClick={() => { setNotice(''); useStore.getState().setError(null) }}>×</button></div>}
    {tray && <div className="tray-scrim" onClick={() => setTray(null)}/>}
    {tray && <div className="console-tray"><header><span>{tray === 'modules' ? 'O que vamos fazer?' : tray === 'history' ? 'Conversas salvas' : tray === 'settings' ? 'Configurações' : 'Entregas'}</span><button aria-label="Fechar painel" onClick={() => setTray(null)}><Ico n="close"/></button></header>
      {tray === 'settings' && <div className="technical-settings">    <aside className="telemetry-cluster">
      <div className="instrument-heading">Computador</div>
      <div className="telemetry-main"><b>{machine ? machine.cpuPercent : '—'}<small>%</small></b><span>Processador</span></div>
      <div className="instrument-bar"><i style={{ width: `${machine?.cpuPercent ?? 0}%` }}/></div>
      <p className="processor-name">{machine?.cpu || 'Aguardando dados do computador'}</p>
      <div className="memory-readout"><span>Memória</span><b>{machine ? `${gb(machine.ramUsed)} / ${gb(machine.ramTotal)} GB` : '—'}</b></div>
      <div className="instrument-bar"><i style={{ width: `${machine ? machine.ramUsed / machine.ramTotal * 100 : 0}%` }}/></div>
      <div className="instrument-separator"/>
      <div className="instrument-heading">Voz</div>
      <div className={`voice-indicator ${voiceReady ? 'live' : ''}`}><i/>{voiceReady ? 'Escuta ativa' : 'Microfone desativado'}</div>
      <VoiceMonitor />
      <button className="voice-activate" onClick={onStart} disabled={voiceReady || phase === 'boot'}>{voiceReady ? 'Diga “Jarvis”' : phase === 'boot' ? 'Inicializando…' : 'Ativar conversa por voz'}</button>
      <p className="instrument-note">{voiceReady ? (hasDesktopWindow() ? 'Espaço para falar · Esc para fechar' : 'Espaço para falar · Escape para aguardar') : 'O acesso ao microfone depende da sua permissão.'}</p>
      <label className="voice-choice"><span>Voz</span><select aria-label="Voz do Jarvis" value="openspeaker" disabled><option value="openspeaker">{caps().tts ? "Jarvis · OpenSpeaker" : "OpenSpeaker · conexão pendente"}</option></select></label>
      <SpeakerControls onTest={onTestVoice} disabled={busy}/>
    </aside>

    <aside className="systems-cluster">
      <div className="instrument-heading">Sistemas</div>
      {modules.map(m => <div className="system-row" key={m.title}><i className={m.ready ? 'live' : ''}/><div><b>{m.title}</b><span>{m.detail}</span></div><em>{m.ready ? 'ON' : '…'}</em></div>)}
      <button className="module-trigger" onClick={() => setTray('modules')}>Explorar comandos</button>
      <div className="instrument-separator"/>
      <div className="instrument-heading">Atividade</div>
      <div className="activity-feed">{actions.length ? actions.map((a, i) => <div key={`${a.time}-${i}`}><time>{a.time}</time><span>{name(a.name)}</span></div>) : <p>As ações executadas aparecem aqui durante a tarefa.</p>}</div>
    </aside>

</div>}
      {tray === 'settings' && <button className="boot-replay" onClick={() => { setTray(null); window.dispatchEvent(new Event('jarvis-preview-boot')) }}>Rever inicialização</button>}
      {tray === 'settings' && <label className="settings-effort"><span>Raciocínio</span><select aria-label="Nível de raciocínio nas configurações" value={effort} onChange={e => { setEffort(e.target.value); localStorage.setItem('jarvis.effort', e.target.value) }}><option value="low">Rápido</option><option value="medium">Equilibrado</option><option value="high">Profundo</option></select></label>}
      {tray === 'modules' && <div className="module-grid">{MODULES.map(m => <button key={m.key} onClick={() => module(m.prompt)}><i><Ico n={m.glyph}/></i><b>{m.name}</b><span>{m.sub}</span></button>)}</div>}
      {tray === 'history' && <div className="session-list"><button className="new-session" onClick={() => openConversation()}>Nova conversa</button>{chats().map(c => <button key={c.id} className={c.id === currentId() ? 'selected' : ''} onClick={() => openConversation(c.id)}><b>{c.title}</b><span>{c.turns.length} mensagens · {new Date(c.updated).toLocaleDateString('pt-BR')}</span></button>)}{chats().length === 0 && <p>Suas conversas serão salvas automaticamente aqui.</p>}</div>}
      {tray === 'outputs' && <div className="output-list">{outputs.length ? outputs.map(o => <a key={o.name} href={`${BRIDGE_HTTP_URL}/download?name=${encodeURIComponent(o.name)}`} download><span className="out-ico"><Ico n="document"/></span><b>{o.name}</b><small>{Math.max(1, Math.round(o.size / 1024))} KB</small><em><Ico n="download"/></em></a>) : <p>Peça um relatório, planilha, documento ou arquivo. As entregas criadas aparecem aqui para baixar.</p>}</div>}
    </div>}
    <div className="console-bottomline"><span>JARVIS / PERSONAL OPERATING SYSTEM</span><span>{clock.toLocaleDateString('pt-BR', { timeZone: profile.timezone, day: '2-digit', month: 'short', year: 'numeric' })}</span></div>
  </div>, document.body)
}

