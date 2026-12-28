import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const worker = readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8')
const slug = 'yeye-agent-router'
const pluginKey = 'zcq19991029.' + slug
const code = worker.slice(worker.indexOf('function parseJsonSafe'), worker.indexOf('function writeSystemClipboard'))
const make = new Function('PLUGIN_SLUG','resolveOrcaBin','runShell','fs','path','compareVersion','setTimeout','writeSystemClipboard','downloadAndExtractZip','execFile',
  'const buildExecEnv=()=>({});'+stripTypeScriptTypes(code) + '\nreturn applyPluginUpdate')
const dir = path.resolve('本地 插件')
async function simulate(source, response = {ok:true}, mode = '') {
  const calls = []
  let version = mode ? '1' : '2'
  const apply = make(slug, ()=>'orca', async cmd => {
    calls.push(cmd)
    return {stdout:JSON.stringify(cmd.includes('plugin list') ?
      {ok:true,result:{plugins:[{pluginKey,source}]}} : response),stderr:''}
  }, {
    readFileSync(file) {
      assert.ok(file.startsWith(dir + path.sep))
      return file.endsWith('.json') ? JSON.stringify({id:slug}) : "const LOCAL_PLUGIN_VERSION = '" + version + "'"
    },
    existsSync:()=>mode==='dirty'
  }, path, (a,b)=>Number(a)-Number(b), ()=>{}, async ()=>({ok:true}),
  async (_,dest)=>{assert.equal(dest,dir); version='2'; calls.push('zip')},
  (_,args,opts,cb)=>cb(null,args.includes('branch')?'main':' M test'))
  const result = await apply(slug,'2','')
  assert.ok(calls.every(c=>!c.includes('plugin install')))
  return {result,calls}
}
test('本地 reference 与旧 path 均保留真实安装标识，源码已同步时不下载',async()=>{
  for(const source of [{kind:'local-path',reference:dir,path:null},{kind:'local-path',path:dir}]) {
    const {result,calls}=await simulate(source)
    assert.equal(result.installed,true)
    assert.deepEqual(calls,['orca plugin list --json','orca plugin update "'+pluginKey+'" --json'])
  }
})
test('普通目录更新原路径，来源缺失或工作区有改动时拒绝覆盖',async()=>{
  const source={kind:'local-path',reference:dir}
  assert.equal((await simulate(source,undefined,'zip')).calls[1],'zip')
  for(const r of [await simulate({kind:'local-path'}),await simulate(source,undefined,'dirty')]){
    assert.equal(r.result.ok,false)
    assert.equal(r.calls.length,1)
  }
})
test('GitHub 普通失败不转为安装，真正的宿主审批要求仍然保留',async()=>{
  const source={kind:'git'}
  const failed=await simulate(source,{ok:false,error:{code:'network',message:'网络失败'}})
  assert.equal(failed.result.error,'网络失败')
  const pending=await simulate(source,{ok:false,error:{code:'approval_required',data:{command:'review'}}})
  assert.equal(pending.result.approveCmd,'review')
  assert.equal(pending.result.installed,false)
})
