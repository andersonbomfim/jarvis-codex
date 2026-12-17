import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {EventEmitter} from 'node:events'
import {createDesktopIntentRoute} from '../bridge/desktop-intent.mjs'
import presets from '../shared/voice-presets.json' with {type:'json'}

async function request(text, eligible=true) {
  const calls=[]
  const route=createDesktopIntentRoute({interpret:async (input,options)=>{
    calls.push({input,eligible:options.eligible,context:options.context})
    return {source:'fallback'}
  }})
  const context=[{role:'user',text:'Anterior'}]
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({text,eligible,context}))]),{method:'POST',url:'/assistant/interpret'})
  let answer
  const res=Object.assign(new EventEmitter(),{
    writeHead(status){assert.equal(status,200)},
    end(body){answer=JSON.parse(body)}
  })
  assert.equal(await route(req,res,{}),true)
  return {answer,calls,context}
}

for(const [text,id,route='work'] of [
  ['Jarvis, abra o Chrome!','opening'],
  ['Verifique minha agenda de hoje','calendar'],
  ['Leia meus e-mails','email'],
  ['Pesquise notícias sobre fotografia','research'],
  ['Como está o tempo em São Paulo?','weather'],
  ['Olá, bom dia!','good-morning','social'],
  ['Você está aí?','presence','social'],
  ['Quero ouvir o briefing',null,'briefing'],
]) test(text,async()=>{
  const {answer,calls}=await request(text)
  assert.equal(calls.length,0)
  assert.equal(answer.route,route)
  assert.equal(answer.presetId,id)
  if(id) assert.ok(presets.some(item=>item.id===id))
})

for(const [text,eligible=true] of [
  ['Abra o Chrome',false],['O que preparou para mim?'],['Não abra o Chrome'],
  ['Bom dia, leia meus e-mails'],['Abra isso'],['Pesquise'],['Abra o Chrome e leia o briefing'],
  ['Confira minha agenda e meus e-mails'],['Continue aquele projeto'],['Converse com o Nicolas'],
]) test('Preserva contexto — '+text,async()=>{
  const {answer,calls,context}=await request(text,eligible)
  assert.equal(answer.source,'fallback')
  assert.deepEqual(calls,[{input:text,eligible,context}])
})
