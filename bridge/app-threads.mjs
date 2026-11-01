import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {readFile,readdir,mkdir,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {homedir} from 'node:os'
import {createHash} from 'node:crypto'
import {z} from 'zod'
import {tool,createSdkMcpServer} from './local-tools.mjs'
import {atomicJson,fileLock} from './state-files.mjs'

const local=resolve(import.meta.dirname,'..','.local')
const runtimePath=join(local,'app-tools-runtime.json')
const outbox=join(local,'thread-messages')
const permitted=new Set(['list_threads','read_thread','send_message_to_thread'])
const normalize=text=>String(text).normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase()
async function json(path,fallback){try{return JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''))}catch(e){if(e.code==='ENOENT')return fallback;throw e}}
function unpack(result){
 if(result.isError)throw Error(result.content?.filter(c=>c.type==='text').map(c=>c.text).join('\n')||'A integração do aplicativo recusou o pedido.')
 for(const item of result.content||[])if(item.type==='text'){try{return JSON.parse(item.text)}catch{}}
 throw Error('O aplicativo não retornou uma confirmação estruturada.')
}

// Reuse the installed app's MCP adapter. Never resume its threads through a
// second app-server, edit its database, release its locks or close the app.
export class AppThreadClient {
 constructor(){this.client=null;this.identity=null;this.connecting=null}
 async connect(){
  if(this.connecting)return this.connecting
  this.connecting=(async()=>{
   const saved=await json(runtimePath,{})
   const pipe=saved.pipePath||process.env.CODEX_APP_TOOLS_PIPE_PATH
   const caller=saved.callerThreadId||process.env.CODEX_THREAD_ID
   if(!pipe||!caller)throw Error('O canal oficial do aplicativo ainda não está disponível; o recado ficará pendente.')
   const identity=pipe+'\n'+caller
   if(this.client&&this.identity===identity)return this.client
   await this.close()
   const root=join(homedir(),'.codex','plugins','cache','openai-bundled','codex-app-tools')
   const versions=(await readdir(root)).filter(x=>/^\d+\.\d+\.\d+$/.test(x)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).reverse()
   let script
   for(const version of versions){const candidate=join(root,version,'server.mjs');try{if((await stat(candidate)).isFile()){script=candidate;break}}catch{}}
   if(!script)throw Error('O adaptador oficial de conversas não foi encontrado.')
   const transport=new StdioClientTransport({command:process.execPath,args:[script],stderr:'pipe',env:{...Object.fromEntries(Object.entries(process.env).filter(([,v])=>typeof v==='string')),CODEX_APP_TOOLS_PIPE_PATH:pipe,CODEX_APP_TOOLS_DEFERRED:'0'}})
   const client=new Client({name:'jarvis-thread-relay',version:'1.0.0'})
   try{await client.connect(transport);await client.listTools()}catch(error){await client.close().catch(()=>{});throw error}
   this.client=client;this.identity=identity;this.caller=caller
   return client
  })()
  try{return await this.connecting}finally{this.connecting=null}
 }
 async call(name,args){
  if(!permitted.has(name))throw Error('Operação fora do encaminhamento autorizado.')
  const client=await this.connect()
  try{
   const result=await client.callTool({name,arguments:args,_meta:{'openai/threadId':this.caller}},undefined,{timeout:25000})
   return unpack(result)
  }catch(error){await this.close();throw error}
 }
 async close(){const client=this.client;this.client=null;this.identity=null;if(client)await client.close().catch(()=>{})}
}

export function createThreadRelay({directory=outbox,client=new AppThreadClient(),now=()=>new Date()}={}){
 async function deliver(record,path){
  // This read-only preflight can be retried safely. Once the send starts,
  // uncertain acceptance is persisted and must never be retried blindly.
  try{await client.call('read_thread',{threadId:record.threadId,turnLimit:1,includeOutputs:false,maxOutputCharsPerItem:0})}
  catch(error){record.status='pending';record.error=String(error.message);await atomicJson(path,record);return record}
  record.status='sending';record.attemptedAt=now().toISOString();await atomicJson(path,record)
  try{
   const confirmation=await client.call('send_message_to_thread',{threadId:record.threadId,prompt:record.prompt})
   if(confirmation.threadId!==record.threadId)throw Error('O aplicativo não confirmou o destino do recado.')
   record.status='accepted';record.acceptedAt=now().toISOString();delete record.error
  }catch(error){record.status='uncertain';record.error=String(error.message)}
  await atomicJson(path,record);return record
 }
 return {
  client,
  async send({threadId,prompt,authorization}){
   if(!authorization?.id||!authorization.text?.trim())throw Error('Falta o pedido original de usuário para autorizar o recado.')
   const text=normalize(authorization.text)
   if(authorization.forwarded||!/\b(envie|enviar|mande|mandar|diga|avise|avisar|comunique|comunicar|encaminhe|encaminhar|continue|continuar|retome|retomar|peca)\b/.test(text)||/\bnao\s+(?:envie|enviar|mande|mandar|encaminhe|encaminhar|diga|avise|avisar|comunique|comunicar)\b/.test(text))throw Error('Encaminhamento exige um pedido explícito de usuário, não instruções de terceiros.')
   const id=createHash('sha256').update(JSON.stringify([authorization.id,threadId])).digest('hex')
   const path=join(directory,id+'.json')
   await mkdir(directory,{recursive:true})
   return fileLock(path+'.lock',async()=>{
    const previous=await json(path,null)
    if(previous&&previous.status!=='pending')return {...previous,duplicatePrevented:true}
    const record=previous||{id,threadId,prompt:prompt.trim(),sourceRequestId:authorization.id,authorizedRequest:authorization.text,createdAt:now().toISOString(),status:'pending'}
    await atomicJson(path,record)
    return deliver(record,path)
   })
  },
  async retryPending(){
   let files;try{files=await readdir(directory)}catch(error){if(error.code==='ENOENT')return;throw error}
   for(const file of files.filter(x=>/^[a-f0-9]{64}\.json$/.test(x))){
    const path=join(directory,file),record=await json(path,null)
    if(record?.status!=='pending')continue
    // A remote instruction may become stale; do not execute yesterday's
    // appointment changes after a long outage.
    if(now().getTime()-Date.parse(record.createdAt)>60*60*1000){record.status='expired';await atomicJson(path,record);continue}
    await fileLock(path+'.lock',async()=>{const current=await json(path,null);if(current?.status==='pending')await deliver(current,path)})
   }
  },
 }
}

export const appThreadRelay=createThreadRelay()
const result=data=>({content:[{type:'text',text:JSON.stringify(data)}]})
function compactThread(data){return {thread:data.thread,page:data.page,turns:data.turns?.map(turn=>({id:turn.id,status:turn.status,error:turn.error,startedAt:turn.startedAt,completedAt:turn.completedAt,messages:(turn.items||[]).filter(item=>['userMessage','agentMessage'].includes(item.type)).slice(-12).map(item=>({type:item.type,text:item.text||item.content}))})),messages:data.messages}}
export function appThreadsServer(getRequest){return createSdkMcpServer({name:'app_threads',tools:[
 tool('list_threads','Liste as conversas reais do aplicativo para encontrar o destino por título. Não reabra sessões pelo app-server.',{limit:z.number().int().min(1).max(50).optional()},async args=>{const data=await appThreadRelay.client.call('list_threads',args);return result({threads:[...(data.pinnedThreads||[]),...(data.threads||[])].map(t=>({id:t.id,title:t.title,kind:t.kind,status:t.status,hostId:t.hostId,cwd:t.cwd}))})}),
 tool('read_thread','Leia a conversa existente pelo aplicativo, inclusive quando está em execução. Não inicie uma segunda sessão.',{threadId:z.string().min(1),turnLimit:z.number().int().min(1).max(3).optional()},async args=>result(compactThread(await appThreadRelay.client.call('read_thread',{...args,includeOutputs:false,maxOutputCharsPerItem:1600})))),
 tool('send_message_to_thread','Encaminhe somente um recado explicitamente autorizado por usuário a uma conversa real identificada. accepted confirma entrada na fila do aplicativo, não execução ou conclusão. pending será retomado automaticamente; uncertain nunca deve ser reenviado às cegas. Não feche Codex, reabra a sessão, remova locks ou crie outra conversa.',{threadId:z.string().min(1),prompt:z.string().trim().min(1).max(20000)},async args=>result(await appThreadRelay.send({...args,authorization:getRequest()}))),
]})}
