import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createTelegramInbox,superviseTelegram} from '../bridge/telegram-recovery.mjs'
import {replaceStateFile} from '../bridge/state-files.mjs'

const update={update_id:507,message:{message_id:85,text:'Avise a conversa do QuintoAndar que a sessão das 15:00 está pronta'}}
async function setup(t){const directory=await mkdtemp(join(tmpdir(),'jarvis-inbox-'));t.after(()=>rm(directory,{recursive:true,force:true}));return{directory,inbox:createTelegramInbox({directory})}}

test('a crash after receiving a Telegram update preserves the full request for restart',async t=>{
  const {directory,inbox}=await setup(t)
  await inbox.capture(update)
  const restarted=createTelegramInbox({directory})
  const recovered=await restarted.recover()
  assert.equal(recovered.pending.length,1)
  assert.deepEqual(recovered.pending[0].message,update.message)
  await restarted.mark(update.message,'interpreting')
  assert.equal((await createTelegramInbox({directory}).recover()).pending.length,1)
})
test('after execution starts, restart never automatically replays possible external actions',async t=>{
  const {directory,inbox}=await setup(t)
  await inbox.capture(update);await inbox.mark(update.message,'executing')
  const recovered=await createTelegramInbox({directory}).recover()
  assert.equal(recovered.pending.length,0);assert.equal(recovered.uncertain[0].message.message_id,85)
})
test('completed and cancelled commands stay terminal when Telegram repeats an update',async t=>{
  const {inbox}=await setup(t)
  for(const status of ['completed','cancelled','failed']){
    await inbox.capture(update);await inbox.mark(update.message,status)
    assert.equal((await inbox.capture(update)).status,status)
    assert.equal((await inbox.recover()).pending.length,0)
  }
})
test('startup network failures reconnect in the same supervisor instead of silently exiting',async()=>{
  let attempts=0;const delays=[],failures=[]
  await superviseTelegram({run:async()=>{attempts++;if(attempts<3)throw Error('fetch failed')},onFailure:async e=>failures.push(e.message),wait:async ms=>delays.push(ms)})
  assert.equal(attempts,3);assert.deepEqual(delays,[2000,4000]);assert.equal(failures.length,2)
})
test('temporary Windows rename contention retries the same receipt without sending again',async()=>{
  let attempts=0;const waits=[]
  await replaceStateFile('receipt.tmp','receipt.json',{move:async(from,to)=>{assert.equal(from,'receipt.tmp');assert.equal(to,'receipt.json');if(++attempts<3)throw Object.assign(Error('busy'),{code:'EPERM'})},wait:async ms=>waits.push(ms)})
  assert.equal(attempts,3);assert.deepEqual(waits,[25,50])
})
test('a permanent filesystem failure is bounded and remains a failure',async()=>{
  let attempts=0
  await assert.rejects(replaceStateFile('x','y',{move:async()=>{attempts++;throw Object.assign(Error('denied'),{code:'EACCES'})},wait:async()=>{}}),/denied/)
  assert.equal(attempts,6)
})
