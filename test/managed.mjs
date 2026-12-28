// Node 24 · node --test test/managed.mjs · 不启动真实会话
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const worker = readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8')
const source = worker.match(/^const STORAGE_KEY = .*$/m)[0] + '\n' + worker.slice(worker.indexOf('const AUTO_KEY ='), worker.indexOf('export default function activate'))
const make = new Function('setInterval', 'loadConfig', 'const workerGatePath=()=>"worker-gate.cjs";'+stripTypeScriptTypes(source) +
  '\nreturn {routeTask, registerManaged, connect: fn => {autoCli = fn}}')

test('任务分档、禁用角色与用户设置的强度下限', () => {
  const {routeTask} = make()
  for (const [text,level] of [['只读检索','low'],['新增下载','medium'],['修改 UI','high'],['后端接口','high'],['架构终审','xhigh']]) {
    assert.equal(routeTask(text, [], 'codex-auto').effort,level)
  }
  const roles = [{id:'light',effort:'high',agent:'codex',model:'test',label:'检索'}]
  assert.equal(routeTask('只读检索',roles,'roles').effort,'high')
  roles[0].enabled = false
  assert.throws(()=>routeTask('只读检索',roles,'roles'))
})

test('串行、持久化、换窗防循环、工作区隔离、回执丢失不重派', async () => {
  let value = null, tick, request, seq = 0, fail = false, state = 'done', entries = []
  const api = make(fn=>{ tick = fn }, async()=>({roles:[]}))
  const boot = () => api.registerManaged({
    panels:{handle:(_,fn)=>{request=fn}},
    storage:{get:async()=>structuredClone(value),set:async(_,s)=>{value=structuredClone(s)}}
  })
  const calls = []
  api.connect(async args=>{
    const [cmd,op] = args
    const param = flag => args[args.indexOf(flag)+1]
    if (cmd === 'worktree') return {worktrees:[{hostId:'local',id:'w',path:'example'}]}
    if (op === 'models') return {models:[{id:'demo',efforts:['low','medium','high','xhigh'].map(value=>({value}))}]}
    if (op === 'show') return {places:[{state,kind:'chat',worktreeId:'w',orcaSessionId:String(seq)}]}
    if (op === 'read') return {state,entries,orcaSessionId:String(seq)}
    assert(['launch','send'].includes(op))
    calls.push(args)
    if (fail) throw Error('失联')
    if (op === 'launch') { seq++; entries=[] }
    entries.push({kind:'message',role:'user',text:param(op==='launch'?'--prompt':'--text')},
      {kind:'message',role:'assistant',text:'回执'+calls.length})
    return {worktreeId:'w',outcome:{kind:'structured',sessionId:String(seq)},prompt:{delivery:'submit'}}
  })
  const start = (opt={})=>request({action:'start',workspace:'w',role:'codex-auto',limit:2,text:'检索',...opt})
  boot()
  assert.equal((await start({workspace:'remote'})).ok,false)
  const pair = await Promise.all([start(),start()])
  assert.equal(pair.filter(r=>r.ok).length,1)
  state='working'
  await tick()
  assert.equal((await request({action:'rotate'})).ok,false)
  state='done'
  boot()
  await new Promise(resolve=>setImmediate(resolve))
  await tick()
  assert.equal(value.turns,1)
  assert.equal((await start()).ok,true)
  await tick()
  assert.deepEqual(calls.map(c=>c[1]),['launch','send','launch'])
  assert.match(calls[2].at(-1),/回执2/)
  await tick()
  await tick()
  assert.equal(value.turns,0)
  assert.equal(seq,2)
  assert.equal((await start({text:'架构评审',limit:0})).data.effort,'xhigh')
  await tick()
  assert.equal(seq,3)
  assert.equal((await request({action:'rotate',expected:'old'})).ok,false)
  assert.equal((await request({action:'rotate'})).ok,true)
  assert.equal(seq,4)
  await tick()
  fail=true
  assert.equal((await start()).ok,false)
  const n=calls.length
  await tick()
  assert.equal((await start()).ok,false)
  assert.equal(calls.length,n)
  await request({action:'stop'})
  assert.equal(value,null)
})

test('协作对话只绑定已确认的当前项目，初始化不计轮，未释放时阻止换窗', async () => {
  let request, tick, value, args, current='w', workers=[], entries=[]
  const api=make(fn=>{tick=fn},async()=>({roles:[{agent:'codex',label:'只读验收',model:'demo',effort:'low'}]}))
  api.connect(async a=>{
    if(a[1]==='list') return {worktrees:['w','b'].map(id=>({id,path:'/'+id,hostId:'local'}))}
    if(a[1]==='models') return {models:[{id:'demo',efforts:[{value:'low'}]}]}
    if(a[1]==='launch') {
      args=a
      entries=[{kind:'message',role:'user',text:a.at(-1)},{kind:'message',role:'assistant',text:'已就绪'}]
      return {worktreeId:'w',outcome:{kind:'structured',sessionId:'chat'},prompt:{delivery:'submit'}}
    }
    if(a[1]==='show') return {places:[{kind:'chat',state:'done',worktreeId:'w',orcaSessionId:'chat'}]}
    if(a[1]==='read') return {entries,state:'done',orcaSessionId:'chat'}
    if(a[1]==='worker-list') return {workers}
    throw Error('unexpected command')
  })
  api.registerManaged({
    host:{has:()=>true,call:async()=>({workspaceId:current})},
    panels:{handle:(_,fn)=>{request=fn}},
    storage:{get:async k=>k==='managed-chat-v1'?structuredClone(value):null,set:async(_,s)=>{value=structuredClone(s)}}
  })
  assert.equal((await request({action:'active'})).data.id,'w')
  const q={action:'start',workspace:'w',role:'captain',follow:true,limit:1,text:'',policy:{parallel:3},
    roles:[{agent:'codex',label:'只读验收',model:'demo',effort:'low'},{label:'禁用',enabled:false}]}
  current='b'
  assert.equal((await request(q)).ok,false)
  assert.equal(args,undefined)
  current='w'
  assert.equal((await request(q)).ok,true)
  assert.match(args.at(-1),/worker-release/)
  const brief=(await request({...q,action:'brief'})).data.split('\n').slice(1).join('\n')
  assert.ok(args.at(-1).includes(brief))
  assert.match(brief,/能力足够的简单任务直接完成/)
  assert.match(brief,/不转发整段会话.*避免重复通读/)
  assert.ok(brief.includes('worker-gate.cjs" 3 --agent'))
  assert.match(brief,/同时运行 3 个 Worker/)
  assert.match(brief,/每 1 轮/)
  assert.doesNotMatch(brief,/禁用/)
  const lean=(await request({...q,action:'brief',limit:0,policy:{parallel:1}})).data
  assert.match(lean,/能力足够的简单任务直接完成/)
  assert.match(lean,/同时运行 1 个 Worker/)
  assert.match(lean,/不按固定轮数/)
  assert.equal((await request({...q,action:'brief',roles:[]})).data,'')
  await tick()
  assert.equal(value.turns,0)
  entries.push({kind:'message',role:'user',text:'验收'},{kind:'message',role:'assistant',text:'验收通过'})
  workers=[{workspace:'w',terminalState:'active'}]
  await tick()
  assert.equal(value.handoffs,0)
  workers[0].terminalState='released'
  await tick()
  assert.equal(value.handoffs,1)
  assert.match(args.at(-1),/验收通过/)
  assert.ok(args.at(-1).includes(brief))
  await tick()
  assert.equal(value.turns,0)
})

test('宿主工作区身份按本机唯一标识解析，切换生效，远端和不匹配的项目拒绝跟随', async () => {
  const api=make(()=>{})
  let current='one', request, calls=0
  api.connect(async args=>{
    calls++
    assert.deepEqual(args,['worktree','show','--worktree','identity:wt2:local:'+current])
    return {worktree:{hostId:'local',path:'/'+current,id:'project-'+current,
      identity:{key:'wt2:local:'+(current==='bad'?'other':current)}}}
  })
  api.registerManaged({
    panels:{handle:(_,fn)=>{request=fn}},storage:{get:async()=>null},
    host:{has:()=>true,call:async()=>({workspaceId:'identity:wt2:'+(current==='remote'?'ssh':'local')+':'+current})}
  })
  const active=()=>request({action:'active'})
  assert.equal((await active()).data.id,'project-one')
  assert.equal((await active()).data.id,'project-one')
  assert.equal(calls,1)
  current='two'
  assert.equal((await active()).data.id,'project-two')
  current='bad'
  assert.equal((await active()).ok,false)
  current='remote'
  assert.equal((await active()).ok,false)
  assert.equal(calls,3)
})
