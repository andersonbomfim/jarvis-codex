import {readFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {atomicJson} from './state-files.mjs'

export function createTelegramInbox({directory,now=()=>new Date()}={}) {
  const file=id=>{if(!Number.isSafeInteger(id)||id<1)throw Error('Identificador de mensagem inválido.');return join(directory,id+'.json')}
  async function read(id){try{return JSON.parse(await readFile(file(id),'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e}}
  return {
    async capture(update){
      const previous=await read(update.message.message_id)
      if(previous)return previous
      const entry={updateId:update.update_id,message:update.message,status:'received',receivedAt:now().toISOString()}
      await atomicJson(file(update.message.message_id),entry)
      return entry
    },
    async mark(message,status,details={}){
      const previous=await read(message.message_id)
      if(!previous)throw Error('Mensagem não foi preservada antes do processamento.')
      const entry={...previous,...details,status,updatedAt:now().toISOString()}
      await atomicJson(file(message.message_id),entry)
      return entry
    },
    async recover(){
      let names;try{names=await readdir(directory)}catch(e){if(e.code==='ENOENT')return {pending:[],uncertain:[]};throw e}
      const pending=[],uncertain=[]
      for(const name of names.filter(x=>/^\d+\.json$/.test(x))){
        const item=await read(Number(name.slice(0,-5)))
        if(['received','interpreting'].includes(item.status))pending.push(item)
        else if(item.status==='executing')uncertain.push(item)
      }
      pending.sort((a,b)=>a.updateId-b.updateId)
      return {pending,uncertain}
    },
  }
}

// Startup network failures must not terminate the only Telegram worker.
export async function superviseTelegram({run,onFailure,wait=ms=>new Promise(r=>setTimeout(r,ms)),shouldContinue=()=>true}={}){
  let backoff=2000
  while(shouldContinue()){
    try{await run();return}
    catch(error){
      await onFailure(error).catch(()=>{})
      await wait(backoff)
      backoff=Math.min(30000,backoff*2)
    }
  }
}
