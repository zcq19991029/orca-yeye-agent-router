// Node 24 · node --test test/managed.mjs · 不启动真实会话
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'

const worker = readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8')
test('同一固定入口随 current 升级和回滚，保留项目目录、参数及退出码，失效时拒绝旧版',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'路由 测试-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const folder=path.join(root,'plugins','zcq19991029.yeye-agent-router')
  const current=path.join(folder,'current')
  const versions=['a'.repeat(64),'b'.repeat(64)]
  for(const hash of versions){
    const dir=path.join(folder,hash,'src')
    fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,'worker-gate.cjs'),`if(require.main===module) console.log(JSON.stringify(['${hash}',process.cwd(),...process.argv.slice(2)]));process.exitCode=3`)
  }
  fs.writeFileSync(current,versions[0])
  const code=worker.slice(worker.indexOf('function stableGate('),worker.indexOf('function autoCli('))
  const resolve=new Function('fs','os','path','resolvePluginsDataRoots',stripTypeScriptTypes(code)+';return workerGatePath')(
    fs,{homedir:()=>root},path,()=>[path.join(root,'plugins-data')])
  const entry=resolve()
  assert.equal(entry,path.join(root,'.orca','yeye-agent-router','worker-gate.cjs'))
  const args=['--reuse','含 空格','-','demo.ts']
  const run=()=>spawnSync(process.execPath,[entry,...args],{cwd:root,encoding:'utf8'})
  for(const hash of [...versions,versions[0]]){
    fs.writeFileSync(current,hash)
    const result=run()
    assert.equal(result.status,3,result.stderr)
    assert.deepEqual(JSON.parse(result.stdout),[hash,root,...args])
  }
  for(const hash of ['../bad','c'.repeat(64)]){
    fs.writeFileSync(current,hash)
    assert.equal(JSON.parse(run().stderr).code,'GATE_UNAVAILABLE')
  }
})
const source = worker.match(/^const STORAGE_KEY = .*$/m)[0] + '\n' + worker.slice(worker.indexOf('function autoCli('), worker.indexOf('export default function activate'))
const make = new Function('setInterval', 'loadConfig', worker.match(/^const LOCAL_PLUGIN_VERSION = .*$/m)[0]+';const CORE_SKILL_SLUG="orca-supervised-orchestration";const workerGatePath=()=>"worker-gate.cjs";'+stripTypeScriptTypes(source) +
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
    assert.match(data,/即使不派工也必须执行.*继续前先运行.*--reuse /)
    assert.match(data,/--reuse-audit auditAfter 任务代号.*零调用须说明原因/)
    assert.match(data,/--reuse-report .*skip.*partial.*verify.*--reuse-stats/)
    assert.match(data,/--stage-plan .*suggested.*project:- .*stage:阶段名:- /)
    assert.match(data,/previouslyChecked.*可避免/)
    assert.match(data,/confirmAfterReview.*最终标记.*--reuse-confirm/)
    assert.match(data,/worker-release/)
    assert.equal(data.split('\n')[0],'$orca-supervised-orchestration')
    assert.equal(data.split('\n')[1],'通用智能协作指令')
    assert.equal(data.split('\n')[2],'来源：夜夜 Agent 工作台 v'+worker.match(/const LOCAL_PLUGIN_VERSION = '([^']+)'/)[1])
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
