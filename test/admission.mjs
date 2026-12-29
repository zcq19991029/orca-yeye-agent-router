import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync as execGit } from 'node:child_process'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import gate from '../src/worker-gate.cjs'

test('跨窗口按目录推荐主阶段，去重且不自动借用异阶段结论',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-plan-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=process.cwd(),plan=()=>gate.planStages(dir,root,['src'])
  assert.equal(plan().suggested,gate.planStages(dir,root,['./src/']).suggested)
  for(const [stage,files] of [['portal',['worker.ts','panel.css','panel.html']],['next',['panel.css','panel.js']]]){
    const paths=files.map(f=>'src/'+f)
    const marks=gate.reuse(root,['first',...paths.flatMap(p=>['stage:'+stage+':-',p])]).check
    gate.confirmShared(dir,root,['first',...marks.flatMap(([i,m])=>[m,paths[i-1]])])
  }
  const {suggested,items}=plan()
  assert.equal(suggested,'portal')
  assert.equal(items.length,4)
  assert.equal(items.find(x=>x.path==='src/panel.css').alternatives[0].selector,'stage:next:-')
  assert.equal(items.find(x=>x.path==='src/panel.js').selector,null)
  assert.equal(gate.audit(dir,root,[]).calls,0)
  assert.throws(()=>gate.planStages(dir,root,['../bad']))
})

test('同任务重复检测给出回执，必要和可避免次数可更正，未知保留',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-detail-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=process.cwd(),check=task=>gate.auditedReuse(dir,root,[task,'-','src/worker.ts'])
  const a=check('one'),b=check('one')
  assert.deepEqual(b.result.previouslyChecked,[[1,a.receipt,1]])
  assert.equal(check('two').result.previouslyChecked,undefined)
  const report=s=>gate.report(dir,root,['one',String(a.auditAfter),'main',b.receipt+':1:partial:'+s])
  const counts=()=>{const x=gate.savings(dir,root).total;return [x.repeats,x.needed,x.avoidable,x.unclassified]}
  report('4')
  assert.deepEqual(counts(),[3,0,0,3])
  report('4:1:1')
  assert.throws(()=>report('4:3:1'))
  assert.deepEqual(counts(),[3,1,1,1])
  report('4:2:1')
  assert.deepEqual(counts(),[3,2,1,0])
})

test('跳读反馈按阶段更正，隔离助手与任务，不把命中、局部读取或复查当成节省',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-feedback-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=process.cwd(),path='src/panel.js',other='src/panel.css'
  const stats=(...args)=>gate.savings(dir,root,args)
  const report=(...args)=>gate.report(dir,root,args)
  assert.equal(stats().total.calls,0)
  const a=gate.auditedReuse(dir,root,['task','-',path,'-',other])
  const b=gate.auditedReuse(dir,root,['task',a.result.check[0][1],path,'-',other])
  const first=String(a.auditAfter),hit=b.receipt+':1:skip'
  assert.equal(stats().total.bytes,0)
  assert.throws(()=>report('task',first,'main',hit,b.receipt+':2:skip'))
  assert.equal(stats().total.reported,0)
  assert.throws(()=>report('wrong',first,'main',hit))
  assert.throws(()=>report('task',first,'main',hit,hit))
  for(let i=0;i<2;i++) report('task',first,'main',hit,b.receipt+':2:partial:3')
  const bytes=readFileSync(path).length
  const s=stats().total
  assert.deepEqual([s.reported,s.skip,s.reads,s.repeats,s.bytes,s.estimatedTokens],[2,1,3,2,bytes,Math.round(bytes/4)])
  report('task',first,'worker',b.receipt+':1:read')
  assert.equal(stats(first,'task','worker').total.bytes,0)
  assert.equal(stats(first,'task','main').total.skip,1)
  assert.equal(stats(first,'task','-','2000-01-01').total.calls,0)
  assert.equal(stats(first,'other').total.calls,0)
  assert.equal(gate.savings(dir,dir).total.calls,0)
  report('task',first,'main',b.receipt+':1:verify:2')
  const final=stats()
  assert.deepEqual([final.total.bytes,final.total.verify,final.total.hitRead,final.total.repeats],[0,1,2,3])
  assert.equal(final.actualInput,null)
  gate.auditedReuse(dir,root,['new','-',other])
  assert.equal(stats().latest.reported,0)
  assert.equal(stats().total.calls,3)
  for(const value of [path,other,'private-name',root,a.result.check[0][1]]) assert.ok(!readFileSync(join(dir,'reuse.sqlite')).includes(value))
})

test('换页共享须确认，阶段、私有任务、工作树和变化隔离',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-share-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const a='src/worker.ts',b='src/panel.js',c='src/panel.css'
  const run=(task,stage='portal',root=process.cwd())=>gate.auditedReuse(dir,root,[task,'project:-',a,'stage:'+stage+':-',b,'-',c])
  const first=run('grant')
  const [[,p],[,s],[,privateMark]]=first.result.check
  assert.equal(run('skills').result.reuse.length,0)
  const confirm=(...args)=>gate.confirmShared(dir,process.cwd(),['grant',...args])
  assert.throws(()=>confirm(p,a,privateMark,c))
  assert.throws(()=>confirm(p,b))
  assert.equal(confirm(p,a,s,b).confirmed,2)
  const second=run('skills')
  assert.deepEqual(second.result.matched,[[1,p],[2,s]])
  assert.deepEqual(second.result.reuse,[1,2])
  assert.deepEqual(second.result.cross,{project:[1],stage:[2]})
  assert.notEqual(second.result.check[0][1],privateMark)
  assert.deepEqual(run('grant').result.cross,{project:[],stage:[]})
  assert.deepEqual(run('other','different').result.reuse,[1])
  assert.deepEqual(run('other','portal',dir).result.reuse,[])
  const stats=gate.audit(dir,process.cwd(),[String(second.auditAfter),'skills'])
  assert.deepEqual([stats.calls,stats.reuse,stats.crossProject,stats.crossStage],[1,2,1,1])
  assert.throws(()=>run('bad',''))
  for(const val of [a,p,s,'grant','portal']) assert.ok(!readFileSync(join(dir,'reuse.sqlite')).includes(val))
})

test('审计按目录和任务隔离，增量查询只读，失败不影响检测',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-audit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=process.cwd(),file=join(dir,'reuse.sqlite')
  const query=(...args)=>gate.audit(dir,root,args)
  assert.equal(query().calls,0)
  assert.equal(existsSync(file),false)
  const path='src/worker-gate.cjs',task='private-task-one'
  const first=gate.auditedReuse(dir,root,[task,'-',path,'-','missing-file'])
  assert.ok(first.audited)
  const proof=first.result.check[0][1]
  const base=query()
  assert.deepEqual([base.calls,base.check,base.unknown],[1,1,1])
  gate.auditedReuse(dir,root,['other','-',path])
  const next=gate.auditedReuse(dir,root,[task,proof,path])
  assert.equal(first.auditAfter,0)
  assert.equal(query(String(first.auditAfter),task).calls,2)
  assert.equal(query(String(next.auditAfter),task).calls,1)
  const delta=query(String(base.cursor),task)
  assert.deepEqual([delta.calls,delta.reuse,delta.check,delta.unknown],[1,1,0,0])
  assert.match(delta.lastAt,/\+08:00$/)
  assert.equal(query().calls,3)
  assert.equal(query(String(delta.cursor)).calls,0)
  assert.equal(gate.audit(dir,dir,[]).calls,0)
  assert.throws(()=>query('-1'))
  for(const value of [task,path,proof,root,'missing-file']) assert.ok(!readFileSync(file).includes(value))
  const failed=gate.auditedReuse(file,root,[task,proof,path])
  assert.equal(failed.audited,false)
  assert.equal(failed.auditAfter,undefined)
  assert.deepEqual(failed.result.reuse,[1])
})

test('续作核账包含本阶段首次调用，隔离历史与其他任务',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-stage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const invoke=(...args)=>JSON.parse(execGit(process.execPath,
    ['--no-warnings','src/worker-gate.cjs',...args],{env:{...process.env,USERPROFILE:dir,HOME:dir},encoding:'utf8'}))
  const check=(task,mark='-')=>invoke('--reuse',task,mark,'src/worker.ts')
  check('portal')
  const first=check('portal')
  check('parallel')
  const next=check('portal',first.result.check[0][1])
  assert.deepEqual(next.result.reuse,[1])
  const stats=invoke('--reuse-audit',String(first.auditAfter),'portal').result
  assert.deepEqual([stats.calls,stats.reuse,stats.check,stats.unknown],[2,1,1,0])
  const cursor=String(first.auditAfter)
  const report=invoke('--reuse-report','portal',cursor,'main',next.receipt+':1:skip')
  assert.equal(report.result.reported,1)
  const brief=invoke('--reuse-stats',cursor,'portal').result
  assert.equal(brief.total.skip,1)
  assert.equal(brief.recent,undefined)
  const panel=invoke('--panel-stats',process.cwd(),'--json').result
  assert.equal(panel.recent[0].id,next.receipt)
  assert.equal(panel.latest.bytes,readFileSync('src/worker.ts').length)
  assert.equal(panel.total.skip,1)
})

test('多进程首次检测并发记账不漏计，查询不增加次数',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reuse-parallel-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const invoke=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,
    ['src/worker-gate.cjs',...args],{env:{...process.env,USERPROFILE:dir,HOME:dir}})).stdout)
  const rows=await Promise.all(Array.from({length:6},()=>invoke('--reuse','demo','-','missing')))
  assert.ok(rows.every(r=>r.audited))
  const {result}=await invoke('--reuse-audit')
  assert.deepEqual([result.calls,result.unknown],[6,6])
  assert.deepEqual((await invoke('--reuse-audit')).result,result)
})

test('继续时批量复用，变更只补查相关文件，切换分支和任务使旧标记失效',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-reuse-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const git=(...args)=>execGit('git',args,{cwd:dir,stdio:'ignore'})
  const check=(scope='portal',a='-',b='-')=>gate.reuse(dir,[scope,a,'entry',b,'routes'])
  writeFileSync(join(dir,'entry'),'private')
  writeFileSync(join(dir,'routes'),'old')
  assert.deepEqual(check().unknown,[1,2])
  git('init','-b','main')
  git('add','entry','routes')
  git('-c','user.email=test@example.invalid','-c','user.name=test','-c','commit.gpgsign=false','commit','--allow-empty','-m','test')
  const [[,a],[,b]]=check().check
  const shared=()=>gate.auditedReuse(dir,dir,['pageB','project:-','entry','stage:v1:-','routes']).result
  const [[,entry],[,routes]]=gate.reuse(dir,['pageA','project:-','entry','stage:v1:-','routes']).check
  assert.deepEqual(shared().confirmAfterReview,[[1,'new'],[2,'new']])
  gate.confirmShared(dir,dir,['pageA',entry,'entry',routes,'routes'])
  const list=(...args)=>gate.listShared(dir,dir,args)
  const baseline=gate.audit(dir,dir,[])
  assert.deepEqual(list('v1').map(x=>x.state),['unchanged','unchanged'])
  assert.deepEqual(list('v1','routes').map(x=>x.selector),['stage:v1:-'])
  assert.deepEqual(list('v2').map(x=>x.path),['entry'])
  assert.throws(()=>list('v1','../'))
  assert.deepEqual(gate.audit(dir,dir,[]),baseline)
  assert.deepEqual(shared().reuse,[1,2])
  assert.deepEqual(check('portal',a,b),{reuse:[1,2],check:[],unknown:[]})
  assert.deepEqual(check('other',a,b).reuse,[])
  assert.deepEqual(check('portal',b,a).reuse,[])
  writeFileSync(join(dir,'routes'),'changed')
  assert.equal(list('v1','routes')[0].state,'changed')
  const changed=shared()
  assert.deepEqual(changed.reuse,[1])
  assert.deepEqual(changed.confirmAfterReview,[[2,'changed']])
  assert.throws(()=>gate.confirmShared(dir,dir,['pageA',routes,'routes']))
  gate.confirmShared(dir,dir,['pageB',changed.check[0][1],'routes'])
  assert.deepEqual(gate.auditedReuse(dir,dir,['pageC','project:-','entry','stage:v1:-','routes']).result.cross,{project:[1],stage:[2]})
  const delta=check('portal',a,b)
  assert.deepEqual(delta.reuse,[1])
  assert.deepEqual(delta.check.map(x=>x[0]),[2])
  assert.doesNotMatch(JSON.stringify(delta),/entry|routes|private/)
  git('checkout','-b','other')
  assert.deepEqual(list('v1'),[])
  assert.deepEqual(shared().reuse,[])
  assert.deepEqual(check('portal',a,delta.check[0][1]).reuse,[])
  assert.deepEqual(gate.reuse(dir,['portal','-','../entry','-','missing']).unknown,[1,2])
})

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
        assert.deepEqual(a.slice(2,4),['--worktree','id:'+ws])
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
  ws='five'
  for(let i=0;i<5;i++) assert.equal(start(5).ok,true)
  assert.equal(start(5).code,'LIMIT_REACHED')
  for(const n of [0,-1,1.2,'NaN','9007199254740992']) assert.throws(()=>start(n))
  ws='more'
  assert.equal(start(12).limit,12)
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

test('队列视图隔离项目，按序补位，不展示正文或已完成项',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-view-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let active=true,n=0
  function cli(a){
    if(a[1]==='current') return {worktree:{id:'a',hostId:'local'}}
    if(a[1]==='worker-list') return {workers:[]}
    if(a[1]==='worker-start') return {dispatchId:'ctx_'+(++n),workspace:'a'}
    if(a[1]==='worker-show') return {dispatchId:a.at(-1),workspace:'a',stage:active?'working':'settled'}
    throw Error('unexpected')
  }
  const submit=(title,wait)=>gate.run(['1','--task-title',title,'--agent','codex','--model','demo','--spec','private body'],dir,cli,wait)
  submit('任务一')
  submit('任务二',()=>{
    const rows=gate.snapshot(dir,'a',cli)
    assert.deepEqual(rows.map(r=>[r.title,r.state]),[['任务一','running'],['任务二','queued']])
    assert.equal(rows[1].position,1)
    assert.deepEqual(gate.snapshot(dir,'b',cli),[])
    assert(!JSON.stringify(rows).includes('private body'))
    active=false
  })
  active=true
  assert.deepEqual(gate.snapshot(dir,'a',cli).map(t=>t.title),['任务二'])
  active=false
  assert.deepEqual(gate.snapshot(dir,'a',cli),[])
})

test('暂停恢复、取消补位竞争、跨项目隔离与精确终止', t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-control-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let active=true, launches=0, stops=0, exited=false
  const cli=a=>{
    if(a[1]==='current')return {worktree:{id:'w',hostId:'local'}}
    if(a[1]==='worker-list')return {workers:active?[{dispatchId:'busy',resource:{worktreeId:'w'}}]:[]}
    if(a[1]==='worker-start')return {dispatchId:'ctx_'+(++launches),workspace:'w'}
    if(a[1]==='worker-show')return {workspace:'w',dispatchId:a[3],liveness:exited?'exited':'live',terminalState:exited?'released':'active'}
    if(a[1]==='worker-stop'){assert.equal(a[3],'ctx_1');stops++;exited=true;return {}}
    throw Error('unexpected')
  }
  const submit=wait=>gate.run(['1','--agent','codex','--model','demo','--spec','demo'],dir,cli,wait)
  const view=()=>gate.snapshot(dir,'w',cli)
  let ticket
  const change=(op,id='-',ws='w')=>gate.change(dir,ws,ticket,op,id,cli).result.ok
  let count=0
  const cancelled=submit(()=>{
    ticket=view()[0].ticket
    if(++count===1){
      assert.equal(change('cancel','-','other'),false)
      assert.ok(change('pause'))
      active=false
    }else{
      assert.equal(view()[0].state,'paused')
      assert.ok(change('resume'))
      assert.ok(change('cancel'))
    }
  })
  assert.equal(cancelled.code,'CANCELLED')
  assert.equal(launches,0)
  active=true
  submit(()=>{ticket=view()[0].ticket;active=false})
  assert.equal(change('cancel'),false)
  assert.equal(change('stop','ctx_other'),false)
  assert.equal(change('stop','ctx_1','other'),false)
  assert.equal(stops,0)
  assert.ok(change('stop','ctx_1'))
  assert.equal(change('stop','ctx_1'),false)
  assert.equal(stops,1)
})

test('上移下移改变实际派发顺序，跳过暂停任务并拒绝过期操作',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-order-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let busy=true, stage=0
  const started=[]
  const cli=a=>{
    if(a[1]==='current')return {worktree:{id:'w',hostId:'local'}}
    if(a[1]==='worker-list')return {workers:busy?[{resource:{worktreeId:'w'},terminalState:'active',dispatchId:'busy'}]:[]}
    if(a[1]==='worker-show')return {dispatchId:a[3],workspace:'w',stage:'settled'}
    if(a[1]==='worker-start'){started.push(a.at(-1));return {dispatchId:'ctx_'+started.length,workspace:'w'}}
    throw Error('unexpected')
  }
  const submit=(id,wait)=>gate.run(['1','--agent','codex','--model','demo','--spec','demo','--task-title',id],dir,cli,wait)
  const view=()=>gate.snapshot(dir,'w',cli)
  const move=(row,op,ws='w')=>gate.change(dir,ws,row.ticket,op,row[op],cli).result.ok
  submit('A',()=>{
    assert.equal(stage++,0)
    submit('B',()=>{
      if(stage===1){
        stage++
        assert(move(view()[1],'pause'))
        submit('C',()=>{
          assert.equal(stage++,2)
          const [a,b,c]=view()
          assert.equal(c.up,a.ticket)
          assert.equal(move(c,'up','other'),false)
          assert(move(c,'up'))
          assert.equal(move(c,'up'),false)
          assert(move(view()[0],'down'))
          assert(move(view()[0],'down'))
          assert.deepEqual(view().map(x=>x.title),['C','B','A'])
          assert(move(b,'resume'))
          busy=false
        })
      } else throw Error('排序后仍等待')
    })
  })
  assert.deepEqual(started,['C','B','A'])
})

test('上下文标记只核对指定文件，变化可见，缺失、越界及目录返回空',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-stamp-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'demo.txt')
  writeFileSync(file,'one')
  const [first]=gate.stamps(dir,['demo.txt'])
  assert.ok(first)
  assert.deepEqual(gate.stamps(dir,['demo.txt','missing','../demo.txt',file,'.']),[first,null,null,null,null])
  writeFileSync(file,'second')
  assert.notEqual(gate.stamps(dir,['demo.txt'])[0],first)
})

test('跨窗口回执不丢号，拒绝错配，释放后刷新实际清除名额',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yeye-receipt-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let workspace='window',terminalState='active'
  const cli=a=>({
    current:{worktree:{id:'project',hostId:'local'}},
    'worker-list':{workers:[]},
    'worker-start':{dispatchId:'ctx_one',workspace:'window'},
    'worker-show':{dispatchId:'ctx_one',workspace,terminalState}
  })[a[1]]
  const start=()=>gate.run(['--no-wait','1','--agent','codex','--model','demo','--spec','test'],dir,cli)
  assert.equal(start().dispatchId,'ctx_one')
  assert.equal(start().code,'LIMIT_REACHED')
  const view=()=>gate.snapshot(dir,'project',cli)
  terminalState='released'
  workspace='other'
  assert.equal(view()[0].state,'unknown')
  workspace='window'
  assert.deepEqual(view(),[])
  const db=new DatabaseSync(join(dir,'slots.sqlite'),{readOnly:true})
  try {
    for(const table of ['slots','receipts','display']) assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0)
  } finally {db.close()}
  assert.equal(start().ok,true)
})
