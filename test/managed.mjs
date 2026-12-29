// Node 24 · node --test test/managed.mjs · 不启动真实会话
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const worker = readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8')
const source = worker.match(/^const STORAGE_KEY = .*$/m)[0] + '\n' + worker.slice(worker.indexOf('function autoCli('), worker.indexOf('export default function activate'))
const make = new Function('setInterval', 'loadConfig', 'const CORE_SKILL_SLUG="orca-supervised-orchestration";const workerGatePath=()=>"worker-gate.cjs";'+stripTypeScriptTypes(source) +
  '\nreturn {registerManaged, connect: fn => {autoCli = fn}}')

function setup() {
  let request
  const api=make(()=>assert.fail('不应启动定时换窗'))
  api.connect(()=>assert.fail('复制时不应调用 CLI'))
  api.registerManaged({panels:{handle:(_,fn)=>{request=fn}}})
  return request
}
const roles=[{label:'视觉',agent:'demo',model:'local',effort:'medium'},{label:'禁用',enabled:false}]
test('原生对话按启用角色数生成指令，显式加载协作技能且保留无技能降级路径',async()=>{
  const request=setup()
  for (const parallel of [1,5,12]) {
    const enabled=Array.from({length:parallel},(_,i)=>({...roles[0],id:String(i)}))
    const {data}=await request({action:'brief',roles:[...enabled,roles[1]],policy:{parallel:99}})
    assert.ok(data.includes('同时运行 '+parallel+' 个 Worker'))
    assert.ok(data.includes('worker-gate.cjs" '+parallel+' --agent'))
    assert.match(data,/沿用用户选定.*手动换窗/)
    assert.match(data,/不转发整段会话/)
    assert.match(data,/--reuse.*传结论、标记和缺口/)
    assert.match(data,/--reuse-audit 0 任务代号/)
    assert.match(data,/worker-release/)
    assert.equal(data.split('\n')[0],'$orca-supervised-orchestration')
    assert.match(data,/技能缺失或不支持/)
    assert.match(data,/在途助手.*增量整理状态/)
    assert.doesNotMatch(data,/禁用|codex|astra|worker-start/i)
  }
  assert.equal((await request({action:'brief',roles:[roles[1]]})).data,'')
  assert.equal((await request({action:'brief',roles:[]})).data,'')
})
test('旧版启动和换窗请求不再创建主对话，单角色指令只影响本次',async()=>{
  const request=setup()
  for(const action of ['start','rotate','tick']) assert.equal((await request({action})).ok,false)
  const {data}=await request({action:'brief',single:true,roles,policy:{parallel:5}})
  assert.match(data,/仅本次按指定角色/)
})
test('队列操作重新校验当前项目，防止切换瞬间误操作',async()=>{
  const api=make()
  let request
  api.connect(async a=>{
    assert.equal(a[0],'worktree')
    return {worktrees:[{id:'b',path:'/b',hostId:'local'}]}
  })
  api.registerManaged({panels:{handle:(_,fn)=>{request=fn}},host:{has:()=>true,call:async()=>({workspaceId:'b'})}})
  const r=await request({action:'queueChange',workspace:'a',op:'cancel',ticket:'test'})
  assert.match(r.error,/工作区已切换/)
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
