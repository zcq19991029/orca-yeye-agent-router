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
  const start=(n=1)=>gate.run([String(n),'--agent','codex','--model','demo','--spec','demo'],dir,cli)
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
