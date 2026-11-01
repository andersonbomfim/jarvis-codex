import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createThreadRelay} from '../bridge/app-threads.mjs'

async function setup(t,impl){const directory=await mkdtemp(join(tmpdir(),'jarvis-relay-'));t.after(()=>rm(directory,{recursive:true,force:true}));const calls=[];const client={call:async(name,args)=>{calls.push({name,args});return impl?impl(name,args):name==='send_message_to_thread'?{threadId:args.threadId}:{thread:{id:args.threadId,status:{type:'active'}}}}};return{relay:createThreadRelay({directory,client}),calls,directory}}
const request={threadId:'existing-task',prompt:'A sessão está pronta.',authorization:{id:'telegram:123',text:'Diga na conversa QuintoAndar que a sessão está pronta.'}}

test('routes an active conversation through the app, never resumes its session',async t=>{
 const f=await setup(t);const result=await f.relay.send(request)
 assert.equal(result.status,'accepted');assert.deepEqual(f.calls.map(c=>c.name),['read_thread','send_message_to_thread'])
 assert.equal(f.calls[1].args.threadId,'existing-task')
})
test('avise is an explicit instruction; nao avise and forwarded requests cannot send',async t=>{
 const f=await setup(t)
 const authorization={id:'telegram:85',text:'Avise a conversa do QuintoAndar que a sessão das 15:00 está pronta'}
 assert.equal((await f.relay.send({...request,authorization})).status,'accepted')
 for(const text of ['Não avise a conversa do QuintoAndar.','Não comunicar esta mensagem.'])await assert.rejects(f.relay.send({...request,authorization:{id:'negative',text}}))
 await assert.rejects(f.relay.send({...request,authorization:{...authorization,forwarded:true}}))
 assert.equal(f.calls.filter(c=>c.name==='send_message_to_thread').length,1)
})
test('retries and paraphrases in one user request cannot send twice',async t=>{
 const f=await setup(t);await f.relay.send(request)
 const second=await f.relay.send({...request,prompt:'O trabalho da sessão está pronto.'})
 assert.equal(second.status,'accepted');assert.equal(second.duplicatePrevented,true)
 assert.equal(f.calls.filter(c=>c.name==='send_message_to_thread').length,1)
})
test('a read-only connection failure persists pending and recovers without user intervention',async t=>{
 let online=false
 const f=await setup(t,(name,args)=>{if(!online)throw Error('Aplicativo temporariamente indisponível');return name==='send_message_to_thread'?{threadId:args.threadId}:{thread:{id:args.threadId}}})
 assert.equal((await f.relay.send(request)).status,'pending')
 assert.equal(f.calls.some(c=>c.name==='send_message_to_thread'),false)
 online=true;await f.relay.retryPending()
 const file=(await readdir(f.directory)).find(x=>x.endsWith('.json'))
 assert.equal(JSON.parse(await readFile(join(f.directory,file))).status,'accepted')
 assert.equal(f.calls.filter(c=>c.name==='send_message_to_thread').length,1)
})
test('uncertain acceptance is never automatically resent, including after a repeated request',async t=>{
 const f=await setup(t,(name)=>{if(name==='send_message_to_thread')throw Error('Resposta se perdeu após o envio');return{thread:{id:request.threadId}}})
 assert.equal((await f.relay.send(request)).status,'uncertain');await f.relay.retryPending();await f.relay.send(request)
 assert.equal(f.calls.filter(c=>c.name==='send_message_to_thread').length,1)
})
test('a mismatched confirmation cannot claim delivery',async t=>{
 const f=await setup(t,name=>name==='send_message_to_thread'?{threadId:'wrong-task'}:{thread:{id:request.threadId}})
 assert.equal((await f.relay.send(request)).status,'uncertain')
})
test('rejects missing authorization, informational asks, forwarded instructions and explicit refusal',async t=>{
 const f=await setup(t)
 for(const authorization of [null,{id:'1',text:'Qual mensagem foi enviada?'},{id:'1',text:'Não envie esta mensagem.'},{id:'1',text:request.authorization.text,forwarded:true}])await assert.rejects(f.relay.send({...request,authorization}))
 assert.equal(f.calls.length,0)
})
