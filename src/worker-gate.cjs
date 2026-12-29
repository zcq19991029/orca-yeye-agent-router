// Node 24. Each invocation belongs to the calling Orca chat, never impersonate another coordinator.
const { DatabaseSync } = require('node:sqlite')
const { spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { join } = require('node:path')
const { homedir } = require('node:os')
const { mkdirSync } = require('node:fs')

function call(args) {
  const p = spawnSync('orca', [...args,'--json'], {
    encoding:'utf8', windowsHide:true, timeout:90000, maxBuffer:8*1024*1024
  })
  let r
  try { r=JSON.parse(p.stdout) } catch {}
  if (p.status!==0 || !r?.ok) throw Error('无法确认 Orca '+args.slice(0,2).join(' ')+' 的结果')
  return r.result
}

function parse(argv) {
  const [limit,...args]=argv
  if (!/^[1-9][0-9]*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw Error('并发路数须为正整数')
  const fields=new Map()
  for(let i=0;i<args.length;i+=2) {
    const key=args[i], value=args[i+1]
    if(!['--agent','--model','--effort','--spec','--task-title'].includes(key) ||
      fields.has(key) || !value?.trim() || value.startsWith('--')) throw Error('非法或重复的派工参数')
    fields.set(key,value)
  }
  for(const required of ['--agent','--model','--spec']) if(!fields.has(required)) throw Error('缺少 '+required)
  const title=(fields.get('--task-title') || '').replace(/[\r\n\t]/g,' ').trim().slice(0,60)
  const safe=s=>/密码|令牌|密钥|学号|token|secret|password|bearer|:\/\/|[A-Za-z0-9_-]{36,}/i.test(s)?'':s
  return {limit:Number(limit),args,display:[safe(title),safe(fields.get('--agent').slice(0,30)),safe((fields.get('--effort')||'').slice(0,16))]}
}

function alive(pid) {
  try { process.kill(pid,0); return true }
  catch(e) { return e.code!=='ESRCH' }
}

function finished(row,ws,result) {
  if(result.dispatchId!==row.dispatch || result.workspace!==(row.receiptWs || ws)) throw Error('任务归属未确认')
  return result.terminalState==='released' || result.stage==='settled'
}

function retire(db,ws,row) {
  const removed=db.prepare('DELETE FROM slots WHERE ticket=? AND ws=? AND dispatch=?').run(row.ticket,ws,row.dispatch)
  if(removed.changes) {
    db.prepare('DELETE FROM display WHERE ticket=?').run(row.ticket)
    if(row.receiptWs) db.prepare('DELETE FROM receipts WHERE ticket=?').run(row.ticket)
  }
}

function run(argv,dir,cli=call,wait=()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2500)) {
  const immediate=argv[0]==='--no-wait'
  if(immediate) argv=argv.slice(1)
  const recover=argv[0]==='--resolve-ticket'
  const {limit,args,display}=recover ? {} : parse(argv)
  const ws=cli(['worktree','current']).worktree
  if(!ws?.id || ws.hostId!=='local') throw Error('请在本机项目目录中运行')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const db=new DatabaseSync(join(dir,'slots.sqlite'))
  const ticket=randomUUID()
  let queued=false
  try {
    db.exec('PRAGMA busy_timeout=100000; CREATE TABLE IF NOT EXISTS slots(ticket TEXT PRIMARY KEY, ws TEXT NOT NULL, cap INTEGER NOT NULL, dispatch TEXT); CREATE TABLE IF NOT EXISTS waiting(seq INTEGER PRIMARY KEY, ws TEXT NOT NULL, ticket TEXT UNIQUE, pid INTEGER NOT NULL)')
    db.exec('CREATE TABLE IF NOT EXISTS display(ticket TEXT PRIMARY KEY,label TEXT,agent TEXT,effort TEXT,pid INTEGER)')
    db.exec("CREATE TABLE IF NOT EXISTS controls(ticket TEXT PRIMARY KEY,paused INTEGER NOT NULL)")
    db.exec('CREATE TABLE IF NOT EXISTS receipts(ticket TEXT PRIMARY KEY,receiptWs TEXT NOT NULL)')
    const record=()=>db.prepare('INSERT OR REPLACE INTO display VALUES(?,?,?,?,?)').run(ticket,...display,process.pid)
    for (;;) {
      db.exec('BEGIN IMMEDIATE')
      db.exec('DELETE FROM display WHERE ticket NOT IN (SELECT ticket FROM slots UNION ALL SELECT ticket FROM waiting)')
      const slots=db.prepare('SELECT * FROM slots LEFT JOIN receipts USING(ticket) WHERE ws=?').all(ws.id)
      if(recover) {
        const row=slots.find(s=>s.ticket===argv[1] && !s.dispatch)
        if(!row || argv.length!==3) throw Error('未找到本项目的待核对记录')
        const id=argv[2]
        if(id==='--confirmed-not-started') {
          db.prepare('DELETE FROM slots WHERE ticket=?').run(row.ticket)
        } else {
          if(!/^ctx_[a-z0-9_-]+$/i.test(id)) throw Error('请提供经过核对的派工编号')
          const r=cli(['orchestration','worker-show','--dispatch',id])
          if(r.workspace!==ws.id || r.dispatchId!==id || slots.some(s=>s.dispatch===id)) throw Error('无法关联此任务')
          db.prepare('UPDATE slots SET dispatch=? WHERE ticket=?').run(id,row.ticket)
        }
        db.exec('COMMIT')
        return {ok:true,reconciled:true}
      }
      db.exec('DELETE FROM controls WHERE ticket NOT IN (SELECT ticket FROM waiting)')
      const line=db.prepare('SELECT w.*,c.paused FROM waiting w LEFT JOIN controls c USING(ticket) WHERE w.ws=? ORDER BY seq').all(ws.id)
      const mine=line.find(r=>r.ticket===ticket)
      if(queued && !mine) {
        db.exec('COMMIT')
        return {ok:false,code:'CANCELLED',message:'用户取消排队，请勿重派'}
      }
      if(mine?.paused) { db.exec('COMMIT'); wait(); continue }
      const ahead=[]
      for(const row of line) {
        if(row.ticket===ticket) break
        if(alive(row.pid)) { if(!row.paused) ahead.push(row) }
        else db.prepare('DELETE FROM waiting WHERE ticket=?').run(row.ticket)
      }
      function park(reason) {
        if(!queued) { record(); db.prepare('INSERT INTO controls VALUES(?,0)').run(ticket) }
        if(!queued) db.prepare('INSERT INTO waiting(ws,ticket,pid) VALUES(?,?,?)').run(ws.id,ticket,process.pid)
        db.exec('COMMIT')
        if(!queued) console.error(JSON.stringify({code:'QUEUED',position:ahead.length+1,...reason}))
        queued=true
        wait()
      }
      if(ahead.length) {
        if(immediate) { db.exec('COMMIT'); return {ok:false,code:'LIMIT_REACHED',ahead:ahead.length} }
        park({})
        continue
      }
      const live=new Set()
      let cap=limit
      for(const row of slots) {
        if(!row.dispatch) {
          live.add(row.ticket)
        } else {
          const r=cli(['orchestration','worker-show','--dispatch',row.dispatch])
          if(finished(row,ws.id,r)) {
            retire(db,ws.id,row)
            continue
          }
          live.add(row.dispatch)
        }
        cap=Math.min(cap,row.cap)
      }
      // Also count workers started outside this gate that Orca exposes to this caller.
      let cursor
      do {
        const page=cli(['orchestration','worker-list','--full',...(cursor?['--cursor',cursor]:[])])
        if(!Array.isArray(page.workers) || (page.page?.hasMore && !page.page.nextCursor)) throw Error('任务列表不完整')
        for(const w of page.workers) {
          if(w.resource?.worktreeId===ws.id && w.terminalState!=='released' && w.projection?.stage?.detail!=='settled') live.add(w.dispatchId)
        }
        cursor=page.page?.nextCursor
      } while(cursor)
      if(live.size>=cap) {
        if(!immediate) {
          park({active:live.size,limit:cap,pending:slots.filter(s=>!s.dispatch).map(s=>s.ticket)})
          continue
        }
        db.exec('COMMIT')
        return {ok:false,code:'LIMIT_REACHED',active:live.size,limit:cap,pending:slots.filter(s=>!s.dispatch).map(s=>s.ticket)}
      }
      if(queued && cli(['worktree','current']).worktree?.id!==ws.id) throw Error('工作区已改变，取消排队')
      db.prepare('DELETE FROM waiting WHERE ticket=?').run(ticket)
      db.prepare('DELETE FROM controls WHERE ticket=?').run(ticket)
      record()
      db.prepare('INSERT INTO slots VALUES(?,?,?,NULL)').run(ticket,ws.id,limit)
      db.exec('COMMIT')
      queued=false
      // Serialize the launch receipt with inspection to avoid counting the same dispatch twice.
      db.exec('BEGIN IMMEDIATE')
      // A crash or ambiguous start must not silently give back a possibly occupied slot.
      try {
        const result=cli(['orchestration','worker-start','--worktree','id:'+ws.id,...args])
        if(!result.dispatchId || !result.workspace) throw Error('派工未确认')
        // Keep the exact receipt for accounting only. Never extend stop permissions.
        if(result.workspace!==ws.id) db.prepare('INSERT INTO receipts VALUES(?,?)').run(ticket,result.workspace)
        db.prepare('UPDATE slots SET dispatch=? WHERE ticket=?').run(result.dispatchId,ticket)
        db.exec('COMMIT')
        return {ok:true,dispatchId:result.dispatchId,taskId:result.taskId,runId:result.runId,limit:cap,...(result.workspace!==ws.id?{warning:'回执工作区不同，请核对实际文件落点，勿重复派发'}:{})}
      } catch {
        return {ok:false,code:'START_UNCONFIRMED',ticket,message:'请核对 Worker 列表，禁止重复派发'}
      }
    }
  } finally {
    try {
      if(db.isTransaction) db.exec('ROLLBACK')
      if(queued) db.prepare('DELETE FROM waiting WHERE ticket=?').run(ticket)
    } finally { db.close() }
  }
}
function snapshot(dir,ws,cli=call) {
  const file=join(dir,'slots.sqlite')
  if(!ws || !require('node:fs').existsSync(file)) return []
  const db=new DatabaseSync(file,{readOnly:true})
  let rows
  try {
    db.exec('PRAGMA busy_timeout=1500; BEGIN')
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name)
    const fields=tables.includes('display')?'d.label,d.agent,d.effort,d.pid AS owner':'NULL AS label,NULL AS agent,NULL AS effort,NULL AS owner'
    const link=tables.includes('display')?'LEFT JOIN display d ON d.ticket=x.ticket':''
    const read=(table,cols,order)=>tables.includes(table)?db.prepare(
      'SELECT x.ticket,'+cols+','+fields+' FROM '+table+' x '+link+' WHERE x.ws=? '+order
    ).all(ws):[]
    const receipt=tables.includes('receipts')?',(SELECT receiptWs FROM receipts WHERE ticket=x.ticket) AS receiptWs':''
    rows=[...read('slots','x.dispatch'+receipt,'ORDER BY x.rowid'),...read('waiting',tables.includes('controls')?'x.pid,(SELECT paused FROM controls WHERE ticket=x.ticket) AS paused':'x.pid','ORDER BY x.seq').filter(r=>alive(r.pid))]
  } finally { db.close() }
  const items=[],done=[]
  let position=0
  for(const row of rows) {
    const item={ticket:row.ticket,dispatch:row.dispatch,title:row.label || '任务 '+(row.dispatch || row.ticket).slice(-6),agent:row.agent,effort:row.effort}
    if(row.pid) items.push({...item,controllable:row.paused!=null,state:row.paused?'paused':'queued',position:row.paused?null:++position})
    else if(!row.dispatch) items.push({...item,state:row.owner && alive(row.owner)?'starting':'unknown'})
    else {
      try {
        const result=cli(['orchestration','worker-show','--dispatch',row.dispatch])
        if(finished(row,ws,result)) { done.push(row); continue }
        if(row.receiptWs) { items.push({...item,state:'unknown'}); continue }
        const blocked=result.waitingOnHuman===true || result.waitingOnHuman==='yes' || ['waiting','blocked'].includes(result.state)
        items.push({...item,state:blocked?'blocked':'running'})
      } catch { items.push({...item,state:'unknown'}) }
    }
  }
  if(done.length) {
    const writer=new DatabaseSync(file)
    try {
      writer.exec('PRAGMA busy_timeout=300; BEGIN IMMEDIATE')
      for(const row of done) retire(writer,ws,row)
      writer.exec('COMMIT')
    } catch(e) {
      if(e.errcode!==5) throw e // A concurrent launch holds the lock. Retry next refresh.
    } finally { writer.close() }
  }
  const queue=items.filter(t=>t.state==='queued')
  queue.forEach((t,i)=>{
    t.up=queue[i-1]?.ticket
    t.down=queue[i+1]?.ticket
  })
  return items
}
function change(dir,ws,ticket,action,dispatch,cli=call) {
  const file=join(dir,'slots.sqlite')
  const stale={ok:true,result:{ok:false,message:'任务状态已变化，请刷新后确认。'}}
  if(!ws || !ticket || !require('node:fs').existsSync(file)) return stale
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    if(action==='stop'){
      const row=db.prepare('SELECT dispatch FROM slots WHERE ticket=? AND ws=?').get(ticket,ws)
      if(!dispatch || row?.dispatch!==dispatch) return stale
      db.exec('COMMIT')
      const info=cli(['orchestration','worker-show','--dispatch',dispatch])
      if(info.dispatchId!==dispatch || info.workspace!==ws || info.stage==='settled' || info.terminalState==='released') return stale
      cli(['orchestration','worker-stop','--dispatch',dispatch])
      const after=cli(['orchestration','worker-show','--dispatch',dispatch])
      const ok=after.dispatchId===dispatch && after.workspace===ws && (after.liveness==='exited' || after.terminalState==='released')
      return {ok:true,result:{ok,message:ok?'已终止任务。':'已请求终止，尚未确认退出。'}}
    }
    const row=db.prepare('SELECT w.pid,c.paused FROM waiting w JOIN controls c USING(ticket) WHERE w.ticket=? AND w.ws=?').get(ticket,ws)
    if(!row || !alive(row.pid)) return stale
    let message
    if(action==='up'||action==='down'){
      const queue=db.prepare('SELECT w.* FROM waiting w LEFT JOIN controls c USING(ticket) WHERE ws=? AND COALESCE(c.paused,0)=0 ORDER BY seq').all(ws).filter(r=>alive(r.pid))
      const i=queue.findIndex(r=>r.ticket===ticket)
      const neighbor=queue[i+(action==='up'?-1:1)]
      if(i<0 || !neighbor || neighbor.ticket!==dispatch) return stale
      // Both positions stay inside this transaction. Paused rows keep their original slots.
      const move=db.prepare('UPDATE waiting SET seq=? WHERE ws=? AND ticket=?')
      move.run(0,ws,ticket)
      move.run(queue[i].seq,ws,neighbor.ticket)
      move.run(neighbor.seq,ws,ticket)
      message='已调整至排队第 '+(action==='up'?i:i+2)+' 位。'
    } else if(action==='cancel'){
      db.prepare('DELETE FROM waiting WHERE ticket=?').run(ticket)
      db.prepare('DELETE FROM controls WHERE ticket=?').run(ticket)
      message='已取消排队。'
    } else if((action==='pause' && !row.paused)||(action==='resume' && row.paused)){
      db.prepare('UPDATE controls SET paused=? WHERE ticket=?').run(action==='pause'?1:0,ticket)
      message=action==='pause'?'已暂停，其他任务可继续补位。':'已按原顺序恢复排队。'
    } else return stale
    db.exec('COMMIT')
    return {ok:true,result:{ok:true,message}}
  } finally {db.close()}
}
// Compare only metadata for explicitly named files. Never read file contents or persist paths.
function stamps(root,files,metadata) {
  const {lstatSync}=require('node:fs')
  const {isAbsolute}=require('node:path')
  if (!files.length) throw Error('请指定项目内相对路径')
  return files.map((file,index)=>{
    const parts=file.split(/[\\/]/)
    if (isAbsolute(file) || parts.some(p=>!p || p==='..' || p.includes(':'))) return null
    let location=root
    try {
      let stat
      for (const part of parts) {
        location=join(location,part)
        stat=lstatSync(location,{bigint:true})
        if (stat.isSymbolicLink()) return null
      }
      if(!stat.isFile()) return null
      if(metadata) metadata[index]={bytes:Number(stat.size),identity:stat.ino?String(stat.dev)+'/'+stat.ino:location}
      return [stat.size,stat.mtimeNs,stat.ctimeNs].map(n=>n.toString(36)).join('.')
    } catch { return null }
  })
}
// Stateless: each proof travels with one verified conclusion, never with file contents.
function reuse(root,args,shared=[],metadata) {
  const [scope,...pairs]=args
  if(!scope?.trim() || !pairs.length || pairs.length%2) throw Error('请给出任务代号及成对的旧标记和相对路径')
  const git=spawnSync('git',['rev-parse','--abbrev-ref','HEAD'],{cwd:root,windowsHide:true,encoding:'utf8'})
  const branch=git.status===0 && git.stdout.trim()
  const paths=pairs.filter((_,i)=>i%2)
  const marks=stamps(root,paths,metadata)
  const result={reuse:[],check:[],unknown:[]}
  marks.forEach((mark,i)=>{
    const input=pairs[2*i]
    const group=/^(project|stage:[a-zA-Z0-9_.-]{1,64}):(-|[a-f0-9]{24})$/.exec(input)
    if(!group && /^(project|stage):/.test(input)) throw Error('共享标记格式错误')
    if(!mark || !branch || branch==='HEAD') return result.unknown.push(i+1)
    if(metadata) metadata[i].revision=auditKey(root,[branch,paths[i],mark])
    const domain=group?['shared',group[1]]:scope
    const proof=require('node:crypto').createHash('sha256')
      .update(JSON.stringify([root,branch,domain,paths[i],mark])).digest('hex').slice(0,24)
    const token=group?group[1]+':'+proof:proof
    if(group) shared.push({index:i+1,key:auditKey(root,[branch,domain,paths[i]]),digest:auditKey(root,token),level:group[1]==='project'?'project':'stage',auto:group[2]==='-',stage:group[1].split(':')[1],branch})
    if(input===token) result.reuse.push(i+1)
    else result.check.push([i+1,token])
  })
  return result
}
// Separate from admission locks. No file names, proofs, task text or command lines.
function auditKey(root,scope) {
  const path=require('node:fs').realpathSync.native(root)
  return scopedKey(process.platform==='win32'?path.toLowerCase():path,scope)
}
function scopedKey(root,scope) {
  return require('node:crypto').createHash('sha256')
    .update(JSON.stringify([root,scope])).digest('hex')
}
// Resolve hashes against the Git index without storing names or reading source.
function listShared(dir,root,[stage,...folders],discover=false) {
  if(!/^[a-zA-Z0-9_.-]{1,64}$/.test(stage||'') || folders.some(p=>!p || /[:\\]/.test(p) || p.startsWith('/') || p.split('/').includes('..')))
    throw Error('请指定阶段名及可选的仓库相对目录')
  const file=join(dir,'reuse.sqlite')
  if(!require('node:fs').existsSync(file)) return []
  const db=new DatabaseSync(file,{readOnly:true})
  let saved
  try {
    db.exec('PRAGMA busy_timeout=2000')
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='verified'").get()) return []
    saved=new Map(db.prepare('SELECT key,digest FROM verified').all().map(r=>[r.key,r.digest]))
  } finally {db.close()}
  if(!saved.size) return []
  const git=args=>{
    const r=spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024})
    if(r.status!==0) throw Error('无法查询 Git 索引')
    return r.stdout
  }
  const branch=git(['rev-parse','--abbrev-ref','HEAD']).trim()
  if(!branch || branch==='HEAD' || git(['rev-parse','--show-prefix']).trim()) throw Error('请在有分支的仓库根目录查询')
  const real=require('node:fs').realpathSync.native(root)
  const base=process.platform==='win32'?real.toLowerCase():real
  const levels=new Set([stage])
  if(discover) {
    const catalog=join(dir,'stage-index.sqlite')
    if(require('node:fs').existsSync(catalog)){
      const index=new DatabaseSync(catalog,{readOnly:true})
      try {
        for(const row of index.prepare('SELECT name FROM stages WHERE context=?').all(auditKey(root,['stages',branch]))) levels.add(row.name)
      } finally {index.close()}
    }
    for(const name of discover) levels.add(name)
  }
  const found=[]
  const domains=['project',...Array.from(levels,n=>'stage:'+n)]
  for(const path of new Set(git(['--literal-pathspecs','ls-files','-z','--',...folders]).split('\0').filter(Boolean))) {
    for(const level of domains) {
      const key=scopedKey(base,[branch,['shared',level],path])
      if(saved.has(key)) found.push({path,selector:level+':-',key})
    }
  }
  if(!found.length) return []
  const entries=[]
  reuse(root,['list',...found.flatMap(r=>[r.selector,r.path])],entries)
  const actual=new Map(entries.map(e=>[e.key,e.digest]))
  return found.map(({path,selector,key})=>({path,selector,state:!actual.has(key)?'unknown':saved.get(key)===actual.get(key)?'unchanged':'changed'}))
}
// Only public stage codes, never task labels or file paths. Older hashes can
// be located by directory components and explicit legacy names.
function rememberStages(dir,root,entries) {
  const stages=entries.filter(e=>e.stage)
  if(!stages.length) return
  const db=new DatabaseSync(join(dir,'stage-index.sqlite'))
  try {
    db.exec('PRAGMA busy_timeout=2000;CREATE TABLE IF NOT EXISTS stages(context TEXT,name TEXT,PRIMARY KEY(context,name))')
    const add=db.prepare('INSERT OR IGNORE INTO stages VALUES(?,?)')
    for(const e of stages) add.run(auditKey(root,['stages',e.branch]),e.stage)
  } finally {db.close()}
}
function planStages(dir,root,[folder,...legacy]) {
  const valid=n=>/^[a-zA-Z0-9_.-]{1,64}$/.test(n)
  if(!folder || /^(?:[\\/]|[A-Za-z]:)/.test(folder) || legacy.some(n=>!valid(n))) throw Error('请提供模块相对目录及可选的历史阶段代号')
  folder=folder.replace(/\\/g,'/').split('/').filter(n=>n && n!=='.').join('/')||'.'
  const names=folder.split('/').filter(n=>valid(n) && n!=='.')
  const fallback='scope-'+auditKey(root,['module',folder]).slice(0,12)
  const candidates=listShared(dir,root,[fallback,folder],[...names,...legacy])
  const counts=new Map(),byPath=new Map()
  for(const item of candidates){
    const stage=item.selector.split(':')[1]
    if(item.selector.startsWith('stage:')){
      const count=counts.get(stage)||{stage,files:0,unchanged:0}
      count.files++
      if(item.state==='unchanged') count.unchanged++
      counts.set(stage,count)
    }
    if(!byPath.has(item.path)) byPath.set(item.path,[])
    byPath.get(item.path).push(item)
  }
  const ranked=[...counts.values()].sort((a,b)=>b.files-a.files||b.unchanged-a.unchanged||a.stage.localeCompare(b.stage))
  const suggested=ranked[0]?.stage||fallback
  const items=[]
  for(const [path,rows] of byPath){
    const selected=rows.find(r=>r.selector==='stage:'+suggested+':-')||rows.find(r=>r.selector==='project:-')
    const alternatives=rows.filter(r=>r!==selected).map(({selector,state})=>({selector,state}))
    items.push({path,selector:selected?.selector||null,state:selected?.state||'review',...(alternatives.length?{alternatives}:{})})
  }
  return {suggested,ranked,items}
}
function sharedTables(db) {
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS verified(key TEXT PRIMARY KEY,digest TEXT,owner TEXT);
    CREATE TABLE IF NOT EXISTS cross_hits(id INTEGER PRIMARY KEY,projectHits INTEGER,stageHits INTEGER)`)
}
function confirmShared(dir,root,args) {
  const entries=[]
  const current=reuse(root,args,entries)
  if(!entries.length || current.reuse.length!==entries.length || current.check.length || current.unknown.length)
    throw Error('只能确认已核实且未变化的共享标记，请重新核对相关片段')
  mkdirSync(dir,{recursive:true,mode:0o700})
  rememberStages(dir,root,entries)
  const db=new DatabaseSync(join(dir,'reuse.sqlite'))
  try {
    sharedTables(db)
    db.exec('BEGIN IMMEDIATE')
    const save=db.prepare('INSERT OR REPLACE INTO verified VALUES(?,?,?)')
    for(const e of entries) save.run(e.key,e.digest,auditKey(root,args[0]))
    db.exec('COMMIT')
    return {confirmed:entries.length}
  } finally {db.close()}
}
function auditedReuse(dir,root,args) {
  const entries=[],metadata=[]
  const result=reuse(root,args,entries,metadata)
  try {
    mkdirSync(dir,{recursive:true,mode:0o700})
    const db=new DatabaseSync(join(dir,'reuse.sqlite'))
    try {
      db.exec(`PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS checks(id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER,project TEXT,task TEXT,hits INTEGER,recheck INTEGER,unknown INTEGER);
        CREATE INDEX IF NOT EXISTS by_project ON checks(project,id)`)
      sharedTables(db)
      db.exec(`CREATE TABLE IF NOT EXISTS samples(
        id INTEGER,pos INTEGER,item TEXT,bytes INTEGER,hit INTEGER,PRIMARY KEY(id,pos));
        CREATE TABLE IF NOT EXISTS feedback(
        phase INTEGER,item TEXT,actor TEXT,id INTEGER,pos INTEGER,outcome TEXT,reads INTEGER,
        PRIMARY KEY(phase,item,actor));
        CREATE INDEX IF NOT EXISTS by_detection ON feedback(id,pos);
        CREATE TABLE IF NOT EXISTS revisions(task TEXT,revision TEXT,id INTEGER,pos INTEGER,PRIMARY KEY(task,revision));
        CREATE TABLE IF NOT EXISTS repeat_detail(phase INTEGER,item TEXT,actor TEXT,needed INTEGER,avoidable INTEGER,PRIMARY KEY(phase,item,actor))`)
      db.exec('BEGIN IMMEDIATE')
      const lookup=db.prepare('SELECT owner,digest FROM verified WHERE key=?')
      const task=auditKey(root,args[0])
      const cross={project:[],stage:[]}
      for(const e of entries){
        const saved=lookup.get(e.key)
        if(!saved || saved.digest!==e.digest) {
          if(!result.confirmAfterReview) result.confirmAfterReview=[]
          result.confirmAfterReview.push([e.index,saved?'changed':'new'])
          continue
        }
        if(e.auto) {
          ;(result.matched ??= []).push(result.check.find(([i])=>i===e.index))
          result.check=result.check.filter(([i])=>i!==e.index)
          result.reuse.push(e.index)
        }
        if(saved.owner!==task && result.reuse.includes(e.index)) cross[e.level].push(e.index)
      }
      result.reuse.sort((a,b)=>a-b)
      if(entries.length) result.cross=cross
      const receipt=db.prepare('INSERT INTO checks(at,project,task,hits,recheck,unknown) VALUES(?,?,?,?,?,?)')
        .run(Date.now(),auditKey(root),auditKey(root,args[0]),result.reuse.length,result.check.length,result.unknown.length)
      if(cross.project.length || cross.stage.length) db.prepare('INSERT INTO cross_hits VALUES(?,?,?)').run(receipt.lastInsertRowid,cross.project.length,cross.stage.length)
      const sample=db.prepare('INSERT INTO samples VALUES(?,?,?,?,?)')
      const hits=new Set(result.reuse)
      const prior=db.prepare('SELECT id,pos FROM revisions WHERE task=? AND revision=?')
      const track=db.prepare('INSERT OR REPLACE INTO revisions VALUES(?,?,?,?)')
      metadata.forEach(({bytes,identity,revision},i)=>{
        sample.run(receipt.lastInsertRowid,i+1,auditKey(root,['file',identity]),bytes,Number(hits.has(i+1)))
        if(!revision) return
        const previous=prior.get(task,revision)
        if(previous) (result.previouslyChecked??=[]).push([i+1,previous.id,previous.pos])
        track.run(task,revision,receipt.lastInsertRowid,i+1)
      })
      db.exec('COMMIT')
      // Audit uses an exclusive cursor. Include this call without a separate baseline query.
      return {ok:true,result,audited:true,auditAfter:receipt.lastInsertRowid-1,receipt:receipt.lastInsertRowid}
    } finally {db.close()}
  } catch {
    return {ok:true,result,audited:false,warning:'本次检测未确认记账，检测结果仍可用'}
  }
}
function audit(dir,root,args) {
  const [after='0',scope]=args
  if(args.length>2 || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) throw Error('请提供有效的起始序号')
  const file=join(dir,'reuse.sqlite')
  const empty={cursor:Number(after),calls:0,reuse:0,check:0,unknown:0,lastAt:null,crossProject:0,crossStage:0}
  if(!require('node:fs').existsSync(file)) return empty
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    db.exec('PRAGMA busy_timeout=2000')
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name)
    if(!tables.includes('checks')) return empty
    const linked=tables.includes('cross_hits')
    const row=db.prepare(`SELECT coalesce(max(id),?) cursor,count(*) calls,
      ${linked?'coalesce(sum(projectHits),0) crossProject,coalesce(sum(stageHits),0) crossStage':'0 crossProject,0 crossStage'},
      coalesce(sum(hits),0) reuse,coalesce(sum(recheck),0) AS "check",
      coalesce(sum(unknown),0) unknown,max(at) lastAt FROM checks
      ${linked?'LEFT JOIN cross_hits USING(id)':''}
      WHERE project=? AND id>? AND (? IS NULL OR task=?)`)
      .get(Number(after),auditKey(root),Number(after),scope?1:null,scope?auditKey(root,scope):null)
    if(row.lastAt!==null) row.lastAt=new Date(row.lastAt+8*3600000).toISOString().replace('Z','+08:00')
    return {...row}
  } finally {db.close()}
}
function report(dir,root,[task,after,actor,...rows]) {
  if(!task || !/^\d+$/.test(after) || !Number.isSafeInteger(+after) || !actor || actor==='-' || !rows.length)
    throw Error('请提供任务、首次 auditAfter、助手代号和反馈项')
  const file=join(dir,'reuse.sqlite')
  if(!require('node:fs').existsSync(file)) throw Error('未找到检测记录')
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=2000; BEGIN IMMEDIATE')
    const phase=Number(after)+1
    const project=auditKey(root),owner=auditKey(root,task)
    if(!db.prepare('SELECT 1 FROM checks WHERE id=? AND project=? AND task=?').get(phase,project,owner))
      throw Error('阶段起点与项目或任务不符')
    const lookup=db.prepare('SELECT item,hit FROM samples JOIN checks USING(id) WHERE id=? AND pos=? AND project=? AND task=?')
    const save=db.prepare(`INSERT INTO feedback VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(phase,item,actor) DO UPDATE SET id=excluded.id,pos=excluded.pos,outcome=excluded.outcome,reads=excluded.reads`)
    const who=auditKey(root,['actor',actor]),seen=new Set()
    db.exec('CREATE TABLE IF NOT EXISTS repeat_detail(phase INTEGER,item TEXT,actor TEXT,needed INTEGER,avoidable INTEGER,PRIMARY KEY(phase,item,actor))')
    const detail=db.prepare('INSERT OR REPLACE INTO repeat_detail VALUES(?,?,?,?,?)')
    for(const row of rows){
      const m=/^(\d+):(\d+):(skip|partial|read|verify)(?::([1-9]\d{0,5})(?::(\d{1,6}):(\d{1,6}))?)?$/.exec(row)
      if(!m || +m[1]<phase || (m[3]==='skip' && m[4])) throw Error('反馈格式或回执范围错误')
      const item=lookup.get(+m[1],+m[2],project,owner)
      if(!item || (m[3]==='skip' && !item.hit)) throw Error('检测项不存在或未命中，不能登记跳读')
      if(seen.has(item.item)) throw Error('同一文件请合并为一项最终反馈')
      seen.add(item.item)
      const count=m[3]==='skip'?0:Number(m[4]||1)
      const needed=Number(m[5]||0),avoidable=Number(m[6]||0)
      if(needed+avoidable>Math.max(0,count-1)) throw Error('分类次数超过重复访问总数')
      save.run(phase,item.item,who,+m[1],+m[2],m[3],count)
      detail.run(phase,item.item,who,needed,avoidable)
    }
    db.exec('COMMIT')
    return {reported:seen.size}
  } finally {db.close()}
}

function savings(dir,root,[after='0',task='-',actor='-',day='-']=[]) {
  if(!/^\d+$/.test(after) || !Number.isSafeInteger(+after) || (day!=='-' && !/^\d{4}-\d\d-\d\d$/.test(day))) throw Error('统计筛选条件错误')
  const empty=()=>({calls:0,items:0,hits:0,reported:0,skip:0,partial:0,read:0,verify:0,reads:0,repeats:0,needed:0,avoidable:0,unclassified:0,hitRead:0,bytes:0,estimatedTokens:0})
  const result={total:empty(),latest:empty(),recent:[],actualInput:null,actualOutput:null}
  const file=join(dir,'reuse.sqlite')
  if(!require('node:fs').existsSync(file)) return result
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    db.exec('PRAGMA busy_timeout=2000; BEGIN')
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name)
    if(!tables.includes('checks')) return result
    const modern=tables.includes('feedback')
    const who=actor==='-'?null:auditKey(root,['actor',actor])
    const checks=db.prepare(`SELECT id,task,at,hits,hits+recheck+unknown items FROM checks
      WHERE project=? AND id>? AND (?='-' OR task=?) AND (?='-' OR date(at/1000,'unixepoch','+8 hours')=?)
      ORDER BY id DESC`).all(auditKey(root),+after,task,auditKey(root,task),day,day)
    const classified=tables.includes('repeat_detail')
    const feedback=modern && db.prepare(`SELECT outcome,reads,bytes,hit${classified?',needed,avoidable':''}
      FROM feedback JOIN samples USING(id,pos,item)
      ${classified?'LEFT JOIN repeat_detail USING(phase,item,actor)':''}
      WHERE id=? AND (? IS NULL OR actor=?)`)
    let latestTask
    for(const c of checks){
      const rows=modern?feedback.all(c.id,who,who):[]
      if(who && !rows.length) continue
      const one=empty()
      one.calls=1
      one.items=who?rows.length:c.items
      one.hits=who?rows.reduce((n,r)=>n+r.hit,0):c.hits
      for(const r of rows){
        one.reported++
        one[r.outcome]++
        one.reads+=r.reads
        one.repeats+=Math.max(0,r.reads-1)
        one.needed+=r.needed||0
        one.avoidable+=r.avoidable||0
        if(r.outcome==='skip') one.bytes+=r.bytes
        else one.hitRead+=r.hit
      }
      one.unclassified=one.repeats-one.needed-one.avoidable
      latestTask??=c.task
      for(const key of Object.keys(one)){
        result.total[key]+=one[key]
        if(c.task===latestTask) result.latest[key]+=one[key]
      }
      one.estimatedTokens=Math.round(one.bytes/4)
      if(result.recent.length<20) result.recent.push({...one,id:c.id,time:new Date(c.at+28800000).toISOString().slice(0,16).replace('T',' ')})
    }
    result.total.estimatedTokens=Math.round(result.total.bytes/4)
    result.latest.estimatedTokens=Math.round(result.latest.bytes/4)
    return result
  } finally {db.close()}
}
module.exports={run,snapshot,change,stamps,reuse,auditedReuse,audit,confirmShared,listShared,report,savings,planStages}
if(require.main===module) {
  try {
    const dir=join(homedir(),'.orca','yeye-agent-router','admission')
    const mode=process.argv[2]
    const args=process.argv.slice(3)
    if(args.at(-1)==='--json') args.pop()
    if(mode==='--reuse-report' || mode==='--reuse-stats' || mode==='--panel-stats'){
      const root=mode==='--panel-stats'?args.shift():process.cwd()
      const result=mode==='--reuse-report'?report(dir,root,args):savings(dir,root,args)
      if(mode==='--reuse-stats') delete result.recent
      console.log(JSON.stringify({ok:true,result}))
      return
    }
    const result=mode==='--reuse'?auditedReuse(dir,process.cwd(),process.argv.slice(3))
      :mode==='--stage-plan'?{ok:true,result:planStages(dir,process.cwd(),args)}
      :mode==='--reuse-list'?{ok:true,result:listShared(dir,process.cwd(),process.argv.slice(3))}
      :mode==='--reuse-confirm'?{ok:true,result:confirmShared(dir,process.cwd(),process.argv.slice(3))}
      :mode==='--reuse-audit'?{ok:true,result:audit(dir,process.cwd(),process.argv.slice(3))}
      :mode==='--stamps'?{ok:true,result:stamps(process.cwd(),process.argv.slice(3))}
      :mode==='--change'?change(dir,...process.argv.slice(3,7))
      :mode==='--snapshot'?{ok:true,result:snapshot(dir,process.argv[3])}:run(process.argv.slice(2),dir)
    console.log(JSON.stringify(result))
    if(!result.ok) process.exitCode=result.code==='LIMIT_REACHED'?3:2
  } catch(e) {
    console.error(JSON.stringify({ok:false,code:'GATE_ERROR',message:e.message}))
    process.exitCode=1
  }
}
