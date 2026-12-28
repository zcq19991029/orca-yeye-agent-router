import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import gate from '../src/worker-gate.cjs'

test('工作区并发、跨进程状态、异常回执与恢复', t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-admission-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let ws='alpha', launches=0, uncertain=false
  const jobs=new Map()
  function cli(a){
    switch(a[1]){
      case 'current': return {worktree:{id:ws,hostId:'local'}}
      case 'worker-list': return {workers:[]}
      case 'worker-show': return jobs.get(a[3])
      case 'worker-start': {
        launches++
        if(uncertain) throw Error('timeout')
        const result={dispatchId:'ctx_'+launches,workspace:ws,stage:'working'}
        jobs.set(result.dispatchId,result)
        return result
      }
      default: throw Error('unexpected')
    }
  }
  const start=(n=1)=>gate.run(['--no-wait',String(n),'--agent','codex','--model','demo','--spec','demo'],dir,cli)
  assert.equal(start().ok,true)
  assert.equal(start(3).code,'LIMIT_REACHED')
  assert.equal(launches,1)
  ws='beta'
  assert.equal(start().ok,true)
  ws='alpha'
  jobs.get('ctx_1').stage='settled'
  uncertain=true
  const pending=start()
  assert.equal(pending.code,'START_UNCONFIRMED')
  assert.deepEqual(start().pending,[pending.ticket])
  assert.throws(()=>gate.run(['--resolve-ticket',pending.ticket,'ctx_2'],dir,cli))
  gate.run(['--resolve-ticket',pending.ticket,'--confirmed-not-started'],dir,cli)
  uncertain=false
  assert.equal(start().ok,true)
  assert.throws(()=>start(4))
})

test('排队进程退出后跳过空位，满额时不重复启动',async t=>{
  const {spawn}=await import('node:child_process')
  const {once}=await import('node:events')
  const dir=mkdtempSync(join(tmpdir(),'yeye-queue-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const args=['1','--agent','codex','--model','demo','--spec','demo']
  const code=`require('./src/worker-gate.cjs').run(process.argv.slice(2),process.argv[1],a=>a[1]==='current'
    ? {worktree:{id:'demo',hostId:'local'}}
    : {workers:[{dispatchId:'busy',terminalState:'active',resource:{worktreeId:'demo'}}]})`
  const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning','-e',code,dir,...args])
  const exit=once(child,'exit')
  const [line]=await once(child.stderr,'data')
  child.kill()
  await exit
  assert.equal(JSON.parse(line).position,1)
  let waited=0,launched=0
  const result=gate.run(args,dir,a=>{
    if(a[1]==='current') return {worktree:{id:'demo',hostId:'local'}}
    if(a[1]==='worker-list') return {workers:waited?[]:[{dispatchId:'busy',terminalState:'active',resource:{worktreeId:'demo'}}]}
    assert.equal(a[1],'worker-start')
    launched++
    return {dispatchId:'ctx_new',workspace:'demo'}
  },()=>{assert.equal(launched,0);assert.equal(++waited,1)})
  assert.equal(result.dispatchId,'ctx_new')
  assert.equal(launched,1)
  assert.equal(waited,1)
})
