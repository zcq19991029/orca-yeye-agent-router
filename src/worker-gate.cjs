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
  if (!/^[123]$/.test(limit)) throw Error('并发上限必须为 1～3')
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
    const record=()=>db.prepare('INSERT OR REPLACE INTO display VALUES(?,?,?,?,?)').run(ticket,...display,process.pid)
    for (;;) {
      db.exec('BEGIN IMMEDIATE')
      db.exec('DELETE FROM display WHERE ticket NOT IN (SELECT ticket FROM slots UNION ALL SELECT ticket FROM waiting)')
      const slots=db.prepare('SELECT * FROM slots WHERE ws=?').all(ws.id)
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
      const line=db.prepare('SELECT * FROM waiting WHERE ws=? ORDER BY seq').all(ws.id)
      const ahead=[]
      for(const row of line) {
        if(row.ticket===ticket) break
        if(alive(row.pid)) ahead.push(row)
        else db.prepare('DELETE FROM waiting WHERE ticket=?').run(row.ticket)
      }
      function park(reason) {
        if(!queued) record()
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
          if(r.dispatchId!==row.dispatch || r.workspace!==ws.id) throw Error('任务归属未确认')
          if(r.terminalState!=='released' && r.stage!=='settled') live.add(row.dispatch)
          if(!live.has(row.dispatch)) {
            db.prepare('DELETE FROM slots WHERE ticket=?').run(row.ticket)
            continue
          }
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
      record()
      db.prepare('INSERT INTO slots VALUES(?,?,?,NULL)').run(ticket,ws.id,limit)
      db.exec('COMMIT')
      queued=false
      // Serialize the launch receipt with inspection to avoid counting the same dispatch twice.
      db.exec('BEGIN IMMEDIATE')
      // A crash or ambiguous start must not silently give back a possibly occupied slot.
      try {
        const result=cli(['orchestration','worker-start','--worktree','current',...args])
        if(!result.dispatchId || result.workspace!==ws.id) throw Error('派工未确认')
        db.prepare('UPDATE slots SET dispatch=? WHERE ticket=?').run(result.dispatchId,ticket)
        db.exec('COMMIT')
        return {ok:true,dispatchId:result.dispatchId,taskId:result.taskId,runId:result.runId,limit:cap}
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
    rows=[...read('slots','x.dispatch','ORDER BY x.rowid'),...read('waiting','x.pid','ORDER BY x.seq').filter(r=>alive(r.pid))]
  } finally { db.close() }
  const items=[]
  let position=0
  for(const row of rows) {
    const item={title:row.label || '任务 '+(row.dispatch || row.ticket).slice(-6),agent:row.agent,effort:row.effort}
    if(row.pid) items.push({...item,state:'queued',position:++position})
    else if(!row.dispatch) items.push({...item,state:row.owner && alive(row.owner)?'starting':'unknown'})
    else {
      try {
        const result=cli(['orchestration','worker-show','--dispatch',row.dispatch])
        if(result.workspace!==ws || result.dispatchId!==row.dispatch) throw Error('任务归属不符')
        if(result.stage==='settled' || result.terminalState==='released') continue
        const blocked=result.waitingOnHuman===true || result.waitingOnHuman==='yes' || ['waiting','blocked'].includes(result.state)
        items.push({...item,state:blocked?'blocked':'running'})
      } catch { items.push({...item,state:'unknown'}) }
    }
  }
  return items
}
module.exports={run,snapshot}
if(require.main===module) {
  try {
    const dir=join(homedir(),'.orca','yeye-agent-router','admission')
    const result=process.argv[2]==='--snapshot'?{ok:true,result:snapshot(dir,process.argv[3])}:run(process.argv.slice(2),dir)
    console.log(JSON.stringify(result))
    if(!result.ok) process.exitCode=result.code==='LIMIT_REACHED'?3:2
  } catch(e) {
    console.error(JSON.stringify({ok:false,code:'GATE_ERROR',message:e.message}))
    process.exitCode=1
  }
}
