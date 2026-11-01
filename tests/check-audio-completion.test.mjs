import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'

const source=await readFile(new URL('../src/lib/tts.ts',import.meta.url),'utf8')
const tree=ts.createSourceFile('tts.ts',source,ts.ScriptTarget.Latest,true)
const declaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createSpeaker')
assert.ok(declaration)
const compiled=ts.transpileModule(declaration.getText(tree).replace(/^export\s+/, '')+'\nglobalThis.makeSpeaker=createSpeaker', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText

function fixture(){
 const audios=[]
 class FakeAudio {
  paused=true;ended=false;currentTime=0;duration=180
  constructor(url){this.url=url;audios.push(this)}
  async play(){this.paused=false;this.onplaying?.()}
  pause(){this.paused=true;this.onpause?.()}
 }
 const sandbox=vm.createContext({Audio:FakeAudio,audible:false,speaking:'',diag:{spoken:0,started:0,failures:0},
  setSpeaking(){},outputContext:()=>null,requestAnimationFrame:()=>1,cancelAnimationFrame(){},
  isPresetClip:()=>false,URL:{revokeObjectURL(){}},localStorage:{getItem:()=>null},console,
  caps:()=>({speechEngine:'openspeaker'}),isFixedPhrase:()=>true,presetAudio:()=>Promise.resolve('preset'),
  shape:text=>text,speechPolicy:{interactiveGeneration:false},BRIDGE_HTTP_URL:'http://localhost',
 })
 vm.runInContext(compiled,sandbox)
 return{speaker:sandbox.makeSpeaker(),audios,diag:sandbox.diag}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve))

test('natural end can emit pause before ended without reporting failure',async()=>{
 const f=fixture();f.speaker.clip('briefing.mp3','Briefing completo')
 let drained=false;const end=f.speaker.end().then(()=>{drained=true})
 await flush();const audio=f.audios[0]
 audio.currentTime=audio.duration;audio.ended=true;audio.pause()
 await flush()
 assert.ok(!drained||f.speaker.clipCompleted(),'the queue must not finish with a false playback result')
 audio.onended?.();await end
 assert.equal(f.speaker.clipCompleted(),true);assert.equal(f.diag.failures,0)
})
test('ended without a preceding pause completes playback',async()=>{
 const f=fixture();f.speaker.clip('briefing.mp3','Briefing')
 const end=f.speaker.end();await flush();f.audios[0].onended?.();await end
 assert.equal(f.speaker.clipCompleted(),true)
})
test('a real pause before the end settles without claiming completion',async()=>{
 const f=fixture();f.speaker.clip('briefing.mp3','Briefing')
 const end=f.speaker.end();await flush();f.audios[0].pause();await end
 assert.equal(f.speaker.clipCompleted(),false)
})
test('cancellation still settles and cannot become a completed briefing',async()=>{
 const f=fixture();f.speaker.clip('briefing.mp3','Briefing')
 const end=f.speaker.end();await flush();f.speaker.cancel();await end
 f.audios[0].onended?.();assert.equal(f.speaker.clipCompleted(),false)
})
test('an audio error remains a failure even if a late ended event arrives',async()=>{
 const f=fixture();f.speaker.clip('briefing.mp3','Briefing')
 const end=f.speaker.end();await flush();const audio=f.audios[0];audio.onerror?.();await end
 audio.onended?.();assert.equal(f.speaker.clipCompleted(),false);assert.equal(f.diag.failures,1)
})
