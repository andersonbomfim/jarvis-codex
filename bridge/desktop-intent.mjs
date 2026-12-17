import {interpretTelegramRequest as interpretAssistantRequest} from './telegram-intent.mjs'
import {quickReplyFor} from '../shared/quick-replies.mjs'
import {isMorningBriefingRequest} from '../shared/reply-policy.mjs'

// Only choose a recorded acknowledgement. The desktop still submits the
// original task through ask(), with the usual permissions and history.
function localDesktopIntent(text) {
  if (text.length > 240 || /[\r\n/]/.test(text)) return null
  const fixed = quickReplyFor(text)
  if (fixed) return {route:'social',presetId:fixed.id,source:'cached-social'}
  if (isMorningBriefingRequest(text)) return {route:'briefing',presetId:null,source:'direct'}
  const value = text.trim().normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase()
    .replace(/[,!?\.]+$/g,'').replace(/[,!]/g,' ').replace(/\s+/g,' ').trim()
    .replace(/^(?:ei )?jarvis /,'').replace(/ jarvis$/,'')
    .replace(/^por favor | por favor$/g,'').trim()
  if (/^(?:oi |ola |opa )?(?:bom dia|boa tarde|boa noite|tudo bem|tudo certo|esta me ouvindo|ta me ouvindo)(?: senhor)?$/.test(value)) {
    const greeting = quickReplyFor(value.replace(/^(?:oi|ola|opa) /,'')) || quickReplyFor('olá')
    return {route:'social',presetId:greeting.id,source:'cached-social'}
  }
  // Leave mixed, contextual or potentially misheard requests to Codex.
  if (/\b(?:brief\w*|brif\w*|resumo|dia|manha|panorama|relatorio|preparou|nao|mas|depois|isso|aquilo|isto|ou|e tambem)\b/.test(value)) return null
  const work = presetId => ({route:'work',presetId,source:'desktop-local'})
  if (/^(?:qual (?:a |e a )?previsao do tempo|como (?:esta|ta|fica|vai ficar) o (?:tempo|clima)|vai chover)(?: (?:hoje|amanha|agora))?(?: em [a-z]+(?: [a-z]+)*)?$/.test(value)) return work('weather')
  if (/^(?:veja|verifique|consulte|leia|confira) (?:os |meus |os meus )?(?:e-?mails|e mails)(?: novos| de hoje| recentes)?$/.test(value)) return work('email')
  if (/^(?:veja|verifique|consulte|confira|como esta) (?:a |minha |a minha )?agenda(?: de (?:hoje|amanha))?$/.test(value)) return work('calendar')
  if (/^(?:abra|inicie) (?:o |a )?(?:chrome|firefox|edge|spotify|bloco de notas|calculadora|obs|photoshop|codex|explorador de arquivos)$/.test(value)) return work('opening')
  if (/^(?:pesquise|busque|procure|investigue) (?:sobre |por )?(?:as |os |o |a )?(?:noticias|novidades|precos|informacoes|modelos|lentes|cameras|imoveis|artigos|estudos|resultados)(?: [a-z0-9 -]+)?$/.test(value)) return work('research')
  return null
}

export function createDesktopIntentRoute({interpret=interpretAssistantRequest}={}) {
 return async function route(req,res,cors) {
  if(req.url!=='/assistant/interpret'||req.method!=='POST')return false
  const send=(status,value)=>{res.writeHead(status,{...cors,'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true}
  const control={}
  const cancel=()=>control.cancel?.()
  const closed=()=>{if(!res.writableEnded)cancel()}
  req.on('aborted',cancel);res.on('close',closed)
  try {
   const chunks=[];let size=0
   for await(const chunk of req){size+=chunk.length;if(size>128*1024)return send(413,{error:'Pedido muito extenso para interpretar.'});chunks.push(chunk)}
   let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return send(400,{error:'Pedido inválido.'})}
   if(typeof input.text!=='string'||!input.text.trim())return send(400,{error:'O pedido está vazio.'})
   const context=Array.isArray(input.context)?input.context.filter(item=>item&&['user','jarvis','assistant'].includes(item.role)&&typeof item.text==='string').slice(-6):[]
   const local = input.eligible !== false ? localDesktopIntent(input.text) : null
   const intent=local ?? await interpret(input.text,{eligible:input.eligible!==false,context,control})
   return send(200,intent)
  }catch(error){return send(503,{error:error.message||'Não consegui interpretar o pedido agora.'})}
  finally{req.off('aborted',cancel);res.off('close',closed)}
 }
}
export const desktopIntentRoute=createDesktopIntentRoute()
