import { exec, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  DetectedAgent,
  DetectedModel,
  HostEnvInfo,
  KickoffMode,
  LocalSkillPreview,
  ManagedSkillItem,
  RoleRoute,
  RoutingConfig,
  UpdateItem,
  UpdatesCheckResult
} from './protocol'

const STORAGE_KEY = 'orca_orchestration_routing_v1'
const KNOWN_TARGETS_KEY = 'orca_known_skill_targets_v1'
const DISABLED_TARGETS_KEY = 'orca_disabled_skill_targets_v1'
const SITE_ORIGIN = 'https://zcq1029zjy1216.cn'
const API_KEY = 'sb_publishable_FcVnLx3TNrj6HnbgarYnRw_DW4-yFzd'
const PLUGIN_SLUG = 'yeye-agent-router'
const CORE_SKILL_SLUG = 'orca-supervised-orchestration'
const LOCAL_PLUGIN_VERSION = '2026.12.13-0110'

const ORCA_BUILTIN_SLUGS = new Set([
  'orca-cli',
  'orca-computer-use',
  'orca-per-workspace-env',
  'orchestration'
])

const APP_BUILTIN_SLUGS = new Set([
  'agy-customizations',
  'antigravity-guide',
  'conversations',
  'run-workflow',
  'swarm_monitor',
  'swarm_pane'
])

function classifySkillOrigin(slug: string, source: 'community' | 'local'): {
  originTag: 'orca-builtin' | 'codex-builtin' | 'antigravity-builtin' | 'plugin-core' | 'app-builtin' | 'community' | 'user'
  isProtected: boolean
} {
  if (slug === CORE_SKILL_SLUG) return { originTag: 'plugin-core', isProtected: true }
  if (ORCA_BUILTIN_SLUGS.has(slug)) return { originTag: 'orca-builtin', isProtected: true }
  if (APP_BUILTIN_SLUGS.has(slug)) return { originTag: 'app-builtin', isProtected: true }
  if (source === 'community') return { originTag: 'community', isProtected: false }
  return { originTag: 'user', isProtected: false }
}

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'] as const

function splitModelEffortSuffix(modelId: string, label?: string): { baseId: string; baseLabel: string; effort: string } {
  const m = /^(.*)-(low|medium|high|xhigh)$/i.exec(modelId.trim())
  if (!m) {
    return { baseId: modelId.trim(), baseLabel: (label || modelId).trim(), effort: '' }
  }
  const baseId = m[1]
  const effort = m[2].toLowerCase()
  const rawLabel = (label || baseId).trim()
  const baseLabel = rawLabel.replace(/\s*\((low|medium|high|xhigh)\)\s*$/i, '').trim() || baseId
  return { baseId, baseLabel, effort }
}

function collapseEffortSuffixedModels(items: DetectedModel[]): DetectedModel[] {
  const byId = new Map<string, DetectedModel>()
  const order: string[] = []
  for (const item of items) {
    const { baseId, baseLabel, effort } = splitModelEffortSuffix(item.id, item.label)
    let entry = byId.get(baseId)
    if (!entry) {
      entry = { id: baseId, label: baseLabel, efforts: Array.isArray(item.efforts) ? [...item.efforts] : [] }
      byId.set(baseId, entry)
      order.push(baseId)
    }
    if (effort && !entry.efforts!.includes(effort)) {
      entry.efforts!.push(effort)
    }
  }
  return order.map((id) => {
    const e = byId.get(id)!
    const sortedEfforts = (e.efforts || []).sort(
      (a, b) => EFFORT_ORDER.indexOf(a as (typeof EFFORT_ORDER)[number]) - EFFORT_ORDER.indexOf(b as (typeof EFFORT_ORDER)[number])
    )
    return sortedEfforts.length > 0 ? { id: e.id, label: e.label, efforts: sortedEfforts } : { id: e.id, label: e.label }
  })
}

const ANTIGRAVITY_MODELS: DetectedModel[] = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] }
]

const LEGACY_ANTIGRAVITY_MODEL_MAP: Record<string, string> = {
  'gemini-neon': 'gemini-4-neon',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'orchestrator-neon': 'gemini-pro-orchestrator-neon',
  'orchestrator-carbon': 'gemini-pro-orchestrator',
  'orchestrator-argon': 'gemini-pro-orchestrator-argon',
  'claude-opus-5.5': 'claude-opus-5-5',
  'claude-sonnet-5.5': 'claude-sonnet-5-5'
}

async function detectAntigravityModels(): Promise<DetectedModel[]> {
  const r = await runShell('agy models', 6000)
  if (r.code !== 0 || !r.stdout) return ANTIGRAVITY_MODELS
  const out: DetectedModel[] = []
  const seen = new Set<string>()
  for (const line of r.stdout.split(/\r?\n/)) {
    const s = line.trim()
    if (!s || /^Fetching\b/i.test(s) || /^ERROR\b/i.test(s) || /^WARN\b/i.test(s)) continue
    const parts = s.split(/\t+/)
    const id = (parts[0] || '').trim()
    const label = (parts[1] || id).trim()
    if (!id || !/^[a-z0-9][a-z0-9._:/-]{1,80}$/i.test(id) || seen.has(id)) continue
    seen.add(id)
    out.push({ id, label })
  }
  return out.length > 0 ? collapseEffortSuffixedModels(out) : ANTIGRAVITY_MODELS
}

function buildExecEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  if (process.platform === 'win32') {
    const extra: string[] = []
    if (process.env.LOCALAPPDATA) {
      extra.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin'))
    }
    if (process.env.APPDATA) {
      extra.push(path.join(process.env.APPDATA, 'npm'))
    }
    const cur = env.Path || env.PATH || ''
    const merged = [...extra, cur].filter(Boolean).join(';')
    env.Path = merged
    env.PATH = merged
  }
  return env
}

function runShell(commandLine: string, timeoutMs = 8000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    exec(commandLine, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: buildExecEnv() }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || '')
      })
    })
  })
}

function compareVersion(remote: string, local: string): number {
  const norm = (s: string) =>
    String(s || '0')
      .replace(/^v/i, '')
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((n) => parseInt(n, 10) || 0)
  const a = norm(remote)
  const b = norm(local)
  const len = Math.max(a.length, b.length, 3)
  for (let i = 0; i < len; i++) {
    const va = a[i] || 0
    const vb = b[i] || 0
    if (va !== vb) return va > vb ? 1 : -1
  }
  return 0
}

function resolveFullUrl(u: string): string {
  const s = String(u || '').trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  return `${SITE_ORIGIN}${s.startsWith('/') ? '' : '/'}${s}`
}

function readCodexCachedModels(): DetectedModel[] {
  try {
    const cacheFile = path.join(os.homedir(), '.codex', 'models_cache.json')
    if (!fs.existsSync(cacheFile)) return []
    const raw = fs.readFileSync(cacheFile, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as {
      models?: {
        slug?: string
        display_name?: string
        visibility?: string
        supported_reasoning_levels?: { effort?: string }[]
      }[]
    }
    if (!Array.isArray(parsed.models)) return []
    return parsed.models
      .filter((m) => m && m.slug && m.visibility !== 'hide')
      .map((m) => {
        const slug = String(m.slug)
        const display = m.display_name && m.display_name !== slug ? `${m.display_name} (${slug})` : slug
        const efforts = Array.isArray(m.supported_reasoning_levels)
          ? m.supported_reasoning_levels.map((x) => String(x.effort || '')).filter(Boolean)
          : undefined
        return { id: slug, label: display, efforts }
      })
  } catch {
    return []
  }
}

function readOpenCodeConfigModels(): DetectedModel[] {
  const candidates = [
    path.join(os.homedir(), '.config', 'opencode', 'opencode.json'),
    path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc')
  ]
  const out: DetectedModel[] = []
  const seen = new Set<string>()
  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue
      const raw = fs
        .readFileSync(fp, 'utf8')
        .replace(/^\uFEFF/, '')
        .replace(/^\s*\/\/.*$/gm, '')
      const parsed = JSON.parse(raw) as {
        provider?: Record<string, { models?: Record<string, { name?: string }> }>
      }
      if (!parsed.provider || typeof parsed.provider !== 'object') continue
      for (const [prov, cfg] of Object.entries(parsed.provider)) {
        if (!cfg || !cfg.models || typeof cfg.models !== 'object') continue
        for (const [mid, mobj] of Object.entries(cfg.models)) {
          const fullId = `${prov}/${mid}`
          if (seen.has(fullId)) continue
          seen.add(fullId)
          const label = mobj && mobj.name ? `${mobj.name} (${fullId})` : fullId
          out.push({ id: fullId, label })
        }
      }
    } catch {
      // ignore malformed config
    }
  }
  return out
}

let envCache: { info: HostEnvInfo; at: number } | null = null

async function detectModelsViaOrca(agentId: string): Promise<DetectedModel[]> {
  if (!/^[a-z0-9._-]+$/i.test(agentId)) return []
  const r = await runShell(`${resolveOrcaBin()} agent models --agent ${agentId} --json`, 12000)
  if (!r.stdout) return []
  try {
    const parsed = JSON.parse(r.stdout) as {
      ok?: boolean
      result?: {
        models?: {
          id?: string
          label?: string
          efforts?: ({ value?: string } | string)[]
        }[]
      }
    }
    if (!parsed.ok || !Array.isArray(parsed.result?.models)) return []
    const out: DetectedModel[] = []
    const seen = new Set<string>()
    for (const m of parsed.result.models) {
      const id = String(m?.id || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const label = String(m?.label || id).trim()
      const efforts = Array.isArray(m?.efforts)
        ? m.efforts
            .map((e) => (typeof e === 'string' ? e : String(e?.value || '')))
            .map((s) => s.trim())
            .filter(Boolean)
        : []
      out.push(efforts.length > 0 ? { id, label, efforts } : { id, label })
    }
    return agentId === 'antigravity' ? collapseEffortSuffixedModels(out) : out
  } catch {
    return []
  }
}

async function detectHostEnv(force = false): Promise<HostEnvInfo> {
  if (!force && envCache && Date.now() - envCache.at < 30_000) {
    return envCache.info
  }
  let agents: DetectedAgent[] = []
  const rAgents = await runShell(`${resolveOrcaBin()} agent installed --json`, 8000)
  if (rAgents.stdout) {
    try {
      const parsed = JSON.parse(rAgents.stdout) as {
        ok?: boolean
        result?: { agents?: { id: string; name: string; default?: boolean }[] }
      }
      if (parsed.ok && Array.isArray(parsed.result?.agents)) {
        agents = parsed.result.agents.map((a) => ({
          id: String(a.id),
          name: String(a.name || a.id),
          isDefault: Boolean(a.default)
        }))
      }
    } catch {
      // ignore
    }
  }

  // 对每一个 Orca 已安装的 Agent 并发执行实时模型探测（orca agent models --agent <id> --json）
  const modelsByAgent: Record<string, DetectedModel[]> = {}
  const liveEntries = await Promise.all(
    agents.map(async (a) => [a.id, await detectModelsViaOrca(a.id)] as const)
  )
  for (const [id, list] of liveEntries) {
    if (list.length > 0) modelsByAgent[id] = list
  }

  // 仅当实时探测失败/为空时，对已知 Agent 降级使用本地缓存兜底
  if (!modelsByAgent.antigravity || modelsByAgent.antigravity.length === 0) {
    modelsByAgent.antigravity = await detectAntigravityModels()
  }
  if (!modelsByAgent.codex || modelsByAgent.codex.length === 0) {
    const codexModels = readCodexCachedModels()
    if (codexModels.length > 0) modelsByAgent.codex = codexModels
  }
  if (agents.some((a) => a.id === 'opencode') && (!modelsByAgent.opencode || modelsByAgent.opencode.length === 0)) {
    const ocModels = readOpenCodeConfigModels()
    if (ocModels.length > 0) modelsByAgent.opencode = ocModels
  }

  // Kimi 模型自动探测（读取 ~/.kimi/config.toml 或 config.json，并附官方常用模型兜底）
  const home = os.homedir()
  const kimiModels: DetectedModel[] = []
  const kimiSeen = new Set<string>()
  const addKimi = (id: string, label?: string) => {
    const clean = String(id || '').trim()
    if (!clean || kimiSeen.has(clean)) return
    kimiSeen.add(clean)
    kimiModels.push({ id: clean, label: label || clean })
  }
  try {
    const tomlPath = path.join(home, '.kimi', 'config.toml')
    if (fs.existsSync(tomlPath)) {
      const txt = fs.readFileSync(tomlPath, 'utf8')
      for (const m of txt.matchAll(/^\s*model\s*=\s*["']([^"']+)["']/gm)) addKimi(m[1])
      for (const m of txt.matchAll(/^\s*\[models\.["']?([^"'\]]+)["']?\]/gm)) addKimi(m[1])
    }
    const jsonPath = path.join(home, '.kimi', 'config.json')
    if (fs.existsSync(jsonPath)) {
      const cfg = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
      if (typeof cfg?.model === 'string') addKimi(cfg.model)
      if (cfg?.models && typeof cfg.models === 'object') {
        for (const k of Object.keys(cfg.models)) addKimi(k)
      }
    }
  } catch { /* 静默跳过 */ }
  for (const [id, label] of [
    ['kimi-k2-0711-preview', 'Kimi K2 (kimi-k2-0711-preview)'],
    ['kimi-k2-turbo-preview', 'Kimi K2 Turbo (kimi-k2-turbo-preview)'],
    ['kimi-latest', 'Kimi Latest (kimi-latest)'],
    ['moonshot-v1-128k', 'Moonshot V1 128K (moonshot-v1-128k)'],
    ['moonshot-v1-32k', 'Moonshot V1 32K (moonshot-v1-32k)']
  ]) addKimi(id, label)
  modelsByAgent.kimi = kimiModels

  // Claude 模型自动探测（读取 ~/.claude/settings.json 与 ~/.claude.json，附常用 Claude 模型兜底）
  const claudeModels: DetectedModel[] = []
  const claudeSeen = new Set<string>()
  const addClaude = (id: string, label?: string) => {
    const clean = String(id || '').trim()
    if (!clean || claudeSeen.has(clean)) return
    claudeSeen.add(clean)
    claudeModels.push({ id: clean, label: label || clean })
  }
  for (const fp of [path.join(home, '.claude', 'settings.json'), path.join(home, '.claude.json')]) {
    try {
      if (!fs.existsSync(fp)) continue
      const cfg = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
      if (typeof cfg?.model === 'string') addClaude(cfg.model)
      if (typeof cfg?.defaultModel === 'string') addClaude(cfg.defaultModel)
      if (Array.isArray(cfg?.models)) {
        for (const item of cfg.models) {
          if (typeof item === 'string') addClaude(item)
          else if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
            addClaude((item as { id: string }).id, typeof (item as { name?: unknown }).name === 'string' ? (item as { name: string }).name : undefined)
          }
        }
      } else if (cfg?.models && typeof cfg.models === 'object') {
        for (const k of Object.keys(cfg.models as Record<string, unknown>)) addClaude(k)
      }
      const envObj = cfg?.env as Record<string, unknown> | undefined
      if (envObj && typeof envObj === 'object') {
        for (const key of ['ANTHROPIC_MODEL', 'CLAUDE_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
          if (typeof envObj[key] === 'string') addClaude(envObj[key] as string)
        }
      }
    } catch { /* 静默跳过 */ }
  }
  for (const [id, label] of [
    ['claude-sonnet-4-6', 'Claude Sonnet 4.6 (claude-sonnet-4-6)'],
    ['claude-opus-4-6', 'Claude Opus 4.6 (claude-opus-4-6)'],
    ['claude-haiku-4-5', 'Claude Haiku 4.5 (claude-haiku-4-5)']
  ]) addClaude(id, label)
  modelsByAgent.claude = claudeModels

  // Gemini CLI 模型自动探测（读取 ~/.gemini/settings.json，附常用 Gemini 模型兜底）
  const geminiModels: DetectedModel[] = []
  const geminiSeen = new Set<string>()
  const addGemini = (id: string, label?: string) => {
    const clean = String(id || '').trim()
    if (!clean || geminiSeen.has(clean)) return
    geminiSeen.add(clean)
    geminiModels.push({ id: clean, label: label || clean })
  }
  try {
    const geminiSettings = path.join(home, '.gemini', 'settings.json')
    if (fs.existsSync(geminiSettings)) {
      const cfg = JSON.parse(fs.readFileSync(geminiSettings, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
      if (typeof cfg?.model === 'string') addGemini(cfg.model)
      else if (cfg?.model && typeof cfg.model === 'object') {
        const mObj = cfg.model as Record<string, unknown>
        if (typeof mObj.name === 'string') addGemini(mObj.name)
        if (typeof mObj.default === 'string') addGemini(mObj.default)
      }
      if (typeof cfg?.selectedModel === 'string') addGemini(cfg.selectedModel)
      if (Array.isArray(cfg?.models)) {
        for (const item of cfg.models) {
          if (typeof item === 'string') addGemini(item)
        }
      }
    }
  } catch { /* 静默跳过 */ }
  for (const [id, label] of [
    ['gemini-2.5-pro', 'Gemini 2.5 Pro (gemini-2.5-pro)'],
    ['gemini-2.5-flash', 'Gemini 2.5 Flash (gemini-2.5-flash)']
  ]) addGemini(id, label)
  modelsByAgent.gemini = geminiModels

  // 通用额外 Agent 探测（cursor / aider / goose 等若被 Orca 探测到或在 PATH 中，自动归入可用列表并读取配置）
  const extraAgentSpecs: {
    id: string
    name: string
    bins: string[]
    readModels: () => DetectedModel[]
    fallback: [string, string][]
  }[] = [
    {
      id: 'cursor',
      name: 'Cursor',
      bins: ['cursor-agent', 'cursor'],
      readModels: () => {
        const res: DetectedModel[] = []
        for (const fp of [path.join(home, '.cursor', 'cli-config.json'), path.join(home, '.cursor', 'settings.json')]) {
          try {
            if (!fs.existsSync(fp)) continue
            const cfg = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
            if (typeof cfg?.model === 'string') res.push({ id: cfg.model, label: cfg.model })
            if (typeof cfg?.defaultModel === 'string') res.push({ id: cfg.defaultModel, label: cfg.defaultModel })
          } catch { /* 静默 */ }
        }
        return res
      },
      fallback: [
        ['claude-sonnet-4-6', 'Claude Sonnet 4.6 (claude-sonnet-4-6)'],
        ['gpt-5', 'GPT-5 (gpt-5)'],
        ['gemini-2.5-pro', 'Gemini 2.5 Pro (gemini-2.5-pro)']
      ]
    },
    {
      id: 'aider',
      name: 'Aider',
      bins: ['aider'],
      readModels: () => {
        const res: DetectedModel[] = []
        try {
          const fp = path.join(home, '.aider.conf.yml')
          if (fs.existsSync(fp)) {
            const txt = fs.readFileSync(fp, 'utf8')
            for (const m of txt.matchAll(/^\s*model\s*:\s*["']?([^\s"'#]+)["']?/gm)) {
              res.push({ id: m[1], label: m[1] })
            }
          }
        } catch { /* 静默 */ }
        return res
      },
      fallback: [
        ['sonnet', 'Claude Sonnet (sonnet)'],
        ['gpt-4o', 'GPT-4o (gpt-4o)'],
        ['deepseek/deepseek-chat', 'DeepSeek Chat (deepseek/deepseek-chat)']
      ]
    },
    {
      id: 'goose',
      name: 'Goose',
      bins: ['goose'],
      readModels: () => {
        const res: DetectedModel[] = []
        try {
          const fp = path.join(home, '.config', 'goose', 'config.yaml')
          if (fs.existsSync(fp)) {
            const txt = fs.readFileSync(fp, 'utf8')
            for (const m of txt.matchAll(/^\s*(?:GOOSE_MODEL|model)\s*:\s*["']?([^\s"'#]+)["']?/gm)) {
              res.push({ id: m[1], label: m[1] })
            }
          }
        } catch { /* 静默 */ }
        return res
      },
      fallback: [
        ['claude-sonnet-4-6', 'Claude Sonnet 4.6 (claude-sonnet-4-6)'],
        ['gpt-4o', 'GPT-4o (gpt-4o)']
      ]
    }
  ]

  const agentIds = new Set(agents.map((a) => a.id))
  const checkCmd = process.platform === 'win32' ? 'where' : 'which'
  for (const spec of extraAgentSpecs) {
    let present = agentIds.has(spec.id)
    if (!present) {
      for (const bin of spec.bins) {
        const r = await runShell(`${checkCmd} ${bin}`, 1500)
        if (r.code === 0 && r.stdout.trim()) {
          present = true
          break
        }
      }
    }
    if (present) {
      if (!agentIds.has(spec.id)) {
        agents.push({ id: spec.id, name: spec.name, isDefault: false })
        agentIds.add(spec.id)
      }
      const list: DetectedModel[] = []
      const seen = new Set<string>()
      const addM = (id: string, label?: string) => {
        const clean = String(id || '').trim()
        if (!clean || seen.has(clean)) return
        seen.add(clean)
        list.push({ id: clean, label: label || clean })
      }
      for (const m of spec.readModels()) addM(m.id, m.label)
      for (const [id, label] of spec.fallback) addM(id, label)
      modelsByAgent[spec.id] = list
    }
  }

  const info: HostEnvInfo = {
    agents,
    modelsByAgent,
    detectedAt: new Date().toISOString()
  }
  envCache = { info, at: Date.now() }
  return info
}

function normalizeEffort(val: unknown): string {
  const s = String(val ?? '').trim()
  return s === '' ? 'auto' : s
}

function pickConcreteModel(env: HostEnvInfo, agent: string, prefer?: 'fast' | 'pro'): string {
  const list = env.modelsByAgent[agent] || []
  if (list.length === 0) return agent === 'antigravity' ? 'gemini-4-neon' : ''
  if (prefer === 'fast') {
    const hit = list.find((m) => /flash|mini|luna|hydrogen|haiku|lite/i.test(m.id))
    if (hit) return hit.id
  }
  if (prefer === 'pro') {
    const hit = list.find((m) => /neon|pro|astra|sol|sonnet|reasoner/i.test(m.id))
    if (hit) return hit.id
  }
  return list[0].id
}

function normalizeRoles(roles: RoleRoute[], env?: HostEnvInfo): RoleRoute[] {
  return roles
    .filter((r) => r && String(r.id) !== 'coordinator')
    .map((r) => {
      let model = String(r.model || '').trim()
      let effort = normalizeEffort(r.effort)
      if (r.agent === 'antigravity') {
        if (LEGACY_ANTIGRAVITY_MODEL_MAP[model]) {
          model = LEGACY_ANTIGRAVITY_MODEL_MAP[model]
        }
        const split = splitModelEffortSuffix(model)
        if (split.effort) {
          model = split.baseId
          if (effort === 'auto') effort = split.effort
        }
      }
      if ((!model || model === 'default') && env) {
        model = pickConcreteModel(env, r.agent, r.id === 'light' ? 'fast' : 'pro') || model
      }
      return {
        id: String(r.id),
        label: String(r.label),
        agent: String(r.agent),
        model,
        effort,
        enabled: r.enabled !== false
      }
    })
}

async function makeAdaptiveDefault(): Promise<RoutingConfig> {
  const env = await detectHostEnv()
  const ids = env.agents.map((a) => a.id)
  const primary = env.agents.find((a) => a.isDefault)?.id || ids[0] || 'antigravity'
  const coder = ids.includes('codex') ? 'codex' : ids.includes('claude') ? 'claude' : primary
  const liteAgent = ids.includes('opencode') ? 'opencode' : primary

  const roles: RoleRoute[] = [
    {
      id: 'complex',
      label: '复杂任务 / 架构复核',
      agent: primary,
      model: pickConcreteModel(env, primary, 'pro') || 'gemini-4-neon',
      effort: primary === 'opencode' ? 'auto' : 'high',
      enabled: true
    },
    {
      id: 'backend',
      label: '后端实现 / 生图任务',
      agent: coder,
      model: pickConcreteModel(env, coder, 'pro') || 'gpt-6.2-sol',
      effort: coder === 'opencode' ? 'auto' : 'high',
      enabled: true
    },
    {
      id: 'medium',
      label: '局部实现 / 单元测试',
      agent: liteAgent,
      model: pickConcreteModel(env, liteAgent, 'pro') || 'deepseek/deepseek-v4-pro',
      effort: 'auto',
      enabled: true
    },
    {
      id: 'light',
      label: '普通检索 / 机械修改',
      agent: liteAgent,
      model: pickConcreteModel(env, liteAgent, 'fast') || 'deepseek/deepseek-flash',
      effort: 'auto',
      enabled: true
    }
  ]

  return {
    roles,
    presetId: 'balanced',
    updatedAt: new Date().toISOString()
  }
}

const DEFAULT_DEEP_ASK_ID = 'builtin_orca_deep_ask'

function normalizeKickoffModes(raw: unknown, legacyDeepBrief?: boolean): KickoffMode[] {
  const list = Array.isArray(raw) ? raw : []
  const cleaned: KickoffMode[] = []
  const seen = new Set<string>()
  let hasBuiltin = false

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = String(rec.id || '').trim()
    if (!id || seen.has(id)) continue
    const kind = rec.kind === 'builtin' || rec.kind === 'skill' || rec.kind === 'custom' ? rec.kind : 'custom'
    if (id === DEFAULT_DEEP_ASK_ID || (kind === 'builtin' && rec.skillSlug === 'orca-deep-ask')) {
      hasBuiltin = true
      seen.add(DEFAULT_DEEP_ASK_ID)
      cleaned.push({
        id: DEFAULT_DEEP_ASK_ID,
        kind: 'builtin',
        title: '开局先做深度追问',
        hint: '先复述、每次只问 1 题、8-12 专业词重写、实证交付',
        enabled: Boolean(rec.enabled),
        skillSlug: 'orca-deep-ask'
      })
      continue
    }
    seen.add(id)
    const title = String(rec.title || '').trim() || (kind === 'skill' ? String(rec.skillSlug || '未命名 Skill') : '自定义模式')
    const hint = String(rec.hint || '').trim()
    const skillSlug = typeof rec.skillSlug === 'string' ? rec.skillSlug.trim() : undefined
    const promptText = typeof rec.promptText === 'string' ? rec.promptText : undefined
    cleaned.push({
      id,
      kind,
      title,
      hint,
      enabled: Boolean(rec.enabled),
      ...(skillSlug ? { skillSlug } : {}),
      ...(promptText !== undefined ? { promptText } : {})
    })
  }

  if (!hasBuiltin) {
    cleaned.unshift({
      id: DEFAULT_DEEP_ASK_ID,
      kind: 'builtin',
      title: '开局先做深度追问',
      hint: '先复述、每次只问 1 题、8-12 专业词重写、实证交付',
      enabled: Boolean(legacyDeepBrief),
      skillSlug: 'orca-deep-ask'
    })
  }
  return cleaned
}

function extractSkillPromptPreview(skillDir: string, fallbackSummary: string): { previewLines: string[]; rawSnippet: string } {
  const mdPath = path.join(skillDir, 'SKILL.md')
  if (!fs.existsSync(mdPath)) {
    const lines = fallbackSummary ? [fallbackSummary] : []
    return { previewLines: lines, rawSnippet: fallbackSummary || '' }
  }
  try {
    const raw = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n')
    const body = raw.replace(/^---\n[\s\S]*?\n---\n*/, '').trim()
    const lines = body.split('\n')
    const numbered: string[] = []
    const bullets: string[] = []
    for (const ln of lines) {
      const t = ln.trim()
      if (!t || t.startsWith('#') || t.startsWith('```') || t.startsWith('---') || t.startsWith('|')) continue
      const clean = t.replace(/\*\*/g, '').replace(/`/g, '')
      if (/^\d+\.\s+/.test(clean)) {
        numbered.push(clean.replace(/^\d+\.\s+/, ''))
      } else if (/^[-*]\s+/.test(clean)) {
        bullets.push(clean.replace(/^[-*]\s+/, ''))
      }
      if (numbered.length >= 8) break
    }
    const chosen = (numbered.length >= 3 ? numbered : (numbered.length > 0 ? numbered : bullets)).slice(0, 8)
    const previewLines = chosen.length > 0 ? chosen : (fallbackSummary ? [fallbackSummary] : ['已挂载本地 Skill（调用时由 Agent 读取完整 SKILL.md）'])
    const rawSnippet = previewLines.map((l, i) => `${i + 1}. ${l}`).join('\n')
    return { previewLines, rawSnippet }
  } catch {
    const lines = fallbackSummary ? [fallbackSummary] : []
    return { previewLines: lines, rawSnippet: fallbackSummary || '' }
  }
}

function listLocalSkillPreviews(): LocalSkillPreview[] {
  const scanned = scanLocalSkills()
  const seen = new Set<string>()
  const out: LocalSkillPreview[] = []
  for (const [slug, info] of scanned.entries()) {
    seen.add(slug)
    const extracted = extractSkillPromptPreview(info.sourceDir, info.summary)
    out.push({
      slug,
      title: info.title || slug,
      summary: info.summary || '',
      previewLines: extracted.previewLines,
      rawSnippet: extracted.rawSnippet
    })
  }
  for (const b of scanReadonlyBuiltinSkills()) {
    if (seen.has(b.slug)) continue
    seen.add(b.slug)
    const extracted = extractSkillPromptPreview(b.sourceDir, b.summary)
    out.push({
      slug: b.slug,
      title: b.title || b.slug,
      summary: b.summary || '',
      previewLines: extracted.previewLines,
      rawSnippet: extracted.rawSnippet
    })
  }
  out.sort((a, b) => a.slug.localeCompare(b.slug))
  return out
}

/* ---------- 插件键切换时的存储自动迁移 ----------
 * 事故背景：`orca plugin install` 会把插件键从 local.yeye-agent-router 换成
 * zcq19991029.yeye-agent-router，面板于是读到新键的空存储，用户的 Skill 挂载项
 * 与自定义提示词全部「消失」（数据其实还躺在旧键目录里）。
 * `orca.storage` 是插件级 API，不能跨插件键读取，所以这里用 node:fs 直接读
 * %APPDATA%/orca/plugins-data/<旧键>/storage.json 补一次，且只补空缺、只做一次。 */
type RawRoutingCfg = Record<string, any>

function resolvePluginsDataRoots(): string[] {
  const roots: string[] = []
  const push = (p: string) => { if (p && !roots.includes(p)) roots.push(p) }
  const appData = process.env.APPDATA
  if (appData) push(path.join(appData, 'orca', 'plugins-data'))
  const home = os.homedir()
  push(path.join(home, 'Library', 'Application Support', 'orca', 'plugins-data'))
  push(path.join(home, '.config', 'orca', 'plugins-data'))
  push(path.join(home, '.orca', 'plugins-data'))
  return roots
}

/** 是否属于本插件（含换键前的旧键，如 local.yeye-agent-router） */
function isOwnPluginKeyDir(name: string): boolean {
  const n = String(name || '').trim().toLowerCase()
  if (!n) return false
  return n === PLUGIN_SLUG || n.endsWith('.' + PLUGIN_SLUG)
}

function readPluginsStorageConfig(file: string): RawRoutingCfg | null {
  if (!fs.existsSync(file)) return null
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const cfg = parsed[STORAGE_KEY]
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null
  return cfg as RawRoutingCfg
}

function rawKickoffList(cfg: RawRoutingCfg | null | undefined): RawRoutingCfg[] {
  if (!cfg || !Array.isArray(cfg.kickoffModes)) return []
  return cfg.kickoffModes.filter(
    (m: unknown): m is RawRoutingCfg => Boolean(m) && typeof m === 'object' && !Array.isArray(m)
  )
}

/** 内置「开局先做深度追问」不算用户数据，空判定要排除它 */
function isUserOwnedMode(mode: RawRoutingCfg): boolean {
  const id = String(mode.id || '').trim()
  const kind = String(mode.kind || '').trim()
  const slug = String(mode.skillSlug || '').trim()
  if (id === DEFAULT_DEEP_ASK_ID) return false
  if (kind === 'builtin' && slug === 'orca-deep-ask') return false
  return Boolean(id || slug || String(mode.title || '').trim())
}

function countUserOwnedModes(cfg: RawRoutingCfg | null | undefined): number {
  return rawKickoffList(cfg).filter(isUserOwnedMode).length
}

function legacyCfgScore(cfg: RawRoutingCfg): number {
  const userModes = countUserOwnedModes(cfg)
  const roles = Array.isArray(cfg.roles) ? cfg.roles.length : 0
  return userModes * 100 + roles
}

function legacyCfgUpdatedAt(cfg: RawRoutingCfg): number {
  const t = Date.parse(String(cfg.updatedAt || ''))
  return Number.isFinite(t) ? t : 0
}

function mergeKickoffLists(current: RawRoutingCfg, source: RawRoutingCfg): { list: RawRoutingCfg[]; added: number } {
  const cur = rawKickoffList(current)
  const inc = rawKickoffList(source)
  const known = new Set<string>()
  const remember = (m: RawRoutingCfg) => {
    const id = String(m.id || '').trim()
    const kind = String(m.kind || 'custom').trim() || 'custom'
    const slug = String(m.skillSlug || '').trim()
    const title = String(m.title || '').trim().toLowerCase()
    if (id) known.add('id:' + id)
    known.add('sem:' + kind + '|' + (slug || title))
  }
  for (const m of cur) remember(m)
  const list = cur.slice()
  let added = 0
  for (const m of inc) {
    const id = String(m.id || '').trim()
    const kind = String(m.kind || 'custom').trim() || 'custom'
    const slug = String(m.skillSlug || '').trim()
    const title = String(m.title || '').trim().toLowerCase()
    if (id && known.has('id:' + id)) continue
    if (known.has('sem:' + kind + '|' + (slug || title))) continue
    remember(m)
    list.push(m)
    added += 1
  }
  return { list, added }
}

/**
 * 只在当前存储「空」时，从同插件的其它插件键目录补一次。
 * - 只补空缺，role 路由始终以当前存储为准；
 * - 迁移成功写 storageMigratedFrom 标记，避免每次启动重复合并（幂等）；
 * - 任何异常都吞掉并原样返回当前存储，绝不让面板加载失败。
 */
async function migrateLegacyPluginStorage(orca: OrcaWorkerApi, current: RawRoutingCfg): Promise<RawRoutingCfg> {
  try {
    if (!current || typeof current !== 'object') return current
    if (String(current.storageMigratedFrom || '').trim()) return current
    if (countUserOwnedModes(current) > 0) return current

    const candidates: { key: string; cfg: RawRoutingCfg }[] = []
    for (const root of resolvePluginsDataRoots()) {
      let names: string[] = []
      try { names = fs.readdirSync(root) } catch { continue }
      for (const name of names) {
        if (!isOwnPluginKeyDir(name)) continue
        let cfg: RawRoutingCfg | null = null
        try {
          cfg = readPluginsStorageConfig(path.join(root, name, 'storage.json'))
        } catch { cfg = null }
        if (!cfg) continue
        if (countUserOwnedModes(cfg) <= 0) continue
        candidates.push({ key: name, cfg })
      }
    }
    if (!candidates.length) return current

    candidates.sort((a, b) => {
      const d = legacyCfgScore(b.cfg) - legacyCfgScore(a.cfg)
      if (d !== 0) return d
      return legacyCfgUpdatedAt(b.cfg) - legacyCfgUpdatedAt(a.cfg)
    })
    const picked = candidates[0]

    const merged = mergeKickoffLists(current, picked.cfg)
    if (merged.added <= 0) return current

    const next: RawRoutingCfg = { ...current, kickoffModes: merged.list, storageMigratedFrom: picked.key }
    if (!Array.isArray(next.roles) || next.roles.length === 0) {
      const roles = Array.isArray(picked.cfg.roles) ? picked.cfg.roles : []
      if (roles.length) next.roles = roles
    }
    await orca.storage.set(STORAGE_KEY, next)
    return next
  } catch {
    return current
  }
}

async function loadConfig(orca: OrcaWorkerApi): Promise<RoutingConfig> {
  const env = await detectHostEnv()
  const savedRaw = await orca.storage.get(STORAGE_KEY)
  if (savedRaw && typeof savedRaw === 'object' && Array.isArray((savedRaw as RoutingConfig).roles)) {
    // 插件键被换过时，这里拿到的是新键的空存储——先尝试从旧键目录补一次
    const raw = await migrateLegacyPluginStorage(orca, savedRaw as RawRoutingCfg)
    const kickoffModes = normalizeKickoffModes(raw.kickoffModes, raw.deepBrief)
    const deepBrief = kickoffModes.some((m) => m.id === DEFAULT_DEEP_ASK_ID && m.enabled)
    return {
      roles: normalizeRoles(raw.roles as RoleRoute[], env),
      presetId: typeof raw.presetId === 'string' ? raw.presetId : 'custom',
      deepBrief,
      kickoffModes,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
    }
  }
  const base = (await makeAdaptiveDefault()) as unknown as RawRoutingCfg
  base.kickoffModes = []
  base.deepBrief = false
  const raw = await migrateLegacyPluginStorage(orca, base)
  const kickoffModes = normalizeKickoffModes(raw.kickoffModes, raw.deepBrief)
  await orca.storage.set(STORAGE_KEY, { ...raw, kickoffModes })
  return {
    roles: normalizeRoles((Array.isArray(raw.roles) ? raw.roles : []) as RoleRoute[], env),
    presetId: typeof raw.presetId === 'string' ? raw.presetId : 'custom',
    deepBrief: kickoffModes.some((m) => m.id === DEFAULT_DEEP_ASK_ID && m.enabled),
    kickoffModes,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
  }
}

/* ---------- 云端版本检测、全盘 Skill 扫描、遗漏雷达与一键补齐 ---------- */
interface SkillTargetRoot {
  name: string
  skillsDir: string
}

function getSkillTargetRoots(): SkillTargetRoot[] {
  const home = os.homedir()
  const roots: SkillTargetRoot[] = [
    { name: 'Agents 通用', skillsDir: path.join(home, '.agents', 'skills') },
    { name: 'Codex (Orca)', skillsDir: path.join(home, '.codex', 'skills') }
  ]

  const optionalRoots: { name: string; root: string; skillsSub: string }[] = [
    { name: 'Claude', root: path.join(home, '.claude'), skillsSub: 'skills' },
    { name: 'WorkBuddy', root: path.join(home, '.workbuddy'), skillsSub: 'skills' },
    { name: 'OpenCode (Orca)', root: path.join(home, '.config', 'opencode'), skillsSub: 'skills' },
    { name: 'Gemini', root: path.join(home, '.gemini', 'config'), skillsSub: 'skills' },
    { name: 'Cursor', root: path.join(home, '.cursor'), skillsSub: 'skills' },
    { name: 'Windsurf', root: path.join(home, '.codeium', 'windsurf'), skillsSub: 'skills' }
  ]
  const agyConfigRoot = process.platform === 'win32'
    ? (process.env.APPDATA ? path.join(process.env.APPDATA, 'orca', 'antigravity-chat', 'config') : '')
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'orca', 'antigravity-chat', 'config')
      : path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'orca', 'antigravity-chat', 'config')
  if (agyConfigRoot) {
    optionalRoots.push({
      name: 'Antigravity (Orca)',
      root: agyConfigRoot,
      skillsSub: 'skills'
    })
  }

  for (const opt of optionalRoots) {
    if (fs.existsSync(opt.root)) {
      roots.push({ name: opt.name, skillsDir: path.join(opt.root, opt.skillsSub) })
    }
  }
  return roots
}

function getSkillTargets(slug: string): { name: string; dir: string }[] {
  return getSkillTargetRoots().map((r) => ({ name: r.name, dir: path.join(r.skillsDir, slug) }))
}

function isValidSkillDir(dir: string): boolean {
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false
    return fs.existsSync(path.join(dir, 'SKILL.md')) || fs.existsSync(path.join(dir, 'skill.md'))
  } catch {
    return false
  }
}

function parseFrontmatterField(fm: string, key: string): string {
  const lines = fm.split(/\r?\n/)
  const re = new RegExp(`^${key}:\\s*(.*)$`)
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i])
    if (!m) continue
    let val = m[1].trim()
    if (!val || /^[>|][-+]?$/.test(val)) {
      const parts: string[] = []
      for (let j = i + 1; j < lines.length; j++) {
        if (/^[a-zA-Z0-9_-]+:/.test(lines[j])) break
        const sub = lines[j].trim()
        if (sub) parts.push(sub)
      }
      val = parts.join(' ')
    }
    return val.replace(/^["']|["']$/g, '').trim()
  }
  return ''
}

function extractGithubRepoFromText(text: string): string {
  const s = String(text || '')
  const m = /(?:https?:\/\/|git@)github\.com[:/]([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)/i.exec(s)
  if (!m) return ''
  const owner = m[1]
  const repo = m[2].replace(/\.git$/i, '').replace(/[.,;:!?)\]"'>]+$/, '')
  if (!owner || !repo) return ''
  return `${owner}/${repo}`
}

function readGithubSourceFromDir(dir: string): { githubRepo: string; isGitRepo: boolean; localSha: string } {
  let githubRepo = ''
  let isGitRepo = false
  let localSha = ''

  // 1. 检查 .git/config
  const gitDir = path.join(dir, '.git')
  const gitConfig = path.join(gitDir, 'config')
  if (fs.existsSync(gitDir)) {
    isGitRepo = true
    if (fs.existsSync(gitConfig)) {
      try {
        const cfg = fs.readFileSync(gitConfig, 'utf8')
        const originSec = /\[remote\s+"origin"\]([\s\S]*?)(?:\r?\n\[|$)/.exec(cfg)
        const block = originSec ? originSec[1] : cfg
        const urlMatch = /^\s*url\s*=\s*(.+)$/m.exec(block)
        if (urlMatch) {
          githubRepo = extractGithubRepoFromText(urlMatch[1].trim())
        }
      } catch { /* ignore */ }
    }
  }

  // 2. 检查 .source.json 与 .yeye-version.json
  for (const fname of ['.source.json', '.yeye-version.json']) {
    const fp = path.join(dir, fname)
    if (!fs.existsSync(fp)) continue
    try {
      const j = JSON.parse(fs.readFileSync(fp, 'utf8')) as Record<string, unknown>
      if (!githubRepo) {
        for (const k of ['repo', 'githubRepo', 'github', 'repository', 'url', 'source']) {
          const v = j[k]
          if (typeof v === 'string' && v.trim()) {
            const found = extractGithubRepoFromText(v) || (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(v.trim()) ? v.trim() : '')
            if (found) {
              githubRepo = found
              break
            }
          }
        }
      }
      if (!localSha) {
        const sha = j.sha || j.commit || j.remoteSha
        if (typeof sha === 'string' && /^[0-9a-f]{7,40}$/i.test(sha.trim())) {
          localSha = sha.trim()
        }
      }
    } catch { /* ignore */ }
  }

  // 3. 检查 SKILL.md / skill.md 中的 github.com/<owner>/<repo> 链接
  if (!githubRepo) {
    const mdPath = fs.existsSync(path.join(dir, 'SKILL.md')) ? path.join(dir, 'SKILL.md') : path.join(dir, 'skill.md')
    if (fs.existsSync(mdPath)) {
      try {
        const text = fs.readFileSync(mdPath, 'utf8').slice(0, 4000)
        githubRepo = extractGithubRepoFromText(text)
      } catch { /* ignore */ }
    }
  }

  return { githubRepo, isGitRepo, localSha }
}

async function getGitHeadSha(dir: string): Promise<string> {
  const r = await runShell(`git -C "${dir.replace(/"/g, '\\"')}" rev-parse HEAD`, 2500)
  if (r.code !== 0) return ''
  const sha = r.stdout.trim()
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : ''
}

async function checkGithubRemoteHead(repo: string): Promise<{ sha: string; zipUrl: string } | null> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) return null
  try {
    const resp = await fetch(`https://api.github.com/repos/${repo}/commits/HEAD`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'yeye-agent-router'
      },
      signal: AbortSignal.timeout(5000)
    })
    if (!resp.ok) return null
    const data = (await resp.json()) as { sha?: string }
    const sha = typeof data?.sha === 'string' ? data.sha.trim() : ''
    if (!sha) return null
    return {
      sha,
      zipUrl: `https://api.github.com/repos/${repo}/zipball/HEAD`
    }
  } catch {
    return null
  }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  async function worker(): Promise<void> {
    while (nextIdx < items.length) {
      const i = nextIdx++
      results[i] = await fn(items[i])
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

function readSkillMetaFromDir(dir: string): {
  title: string
  summary: string
  version: string
  lastUsedMs: number
  githubRepo: string
  isGitRepo: boolean
  localSha: string
} {
  let title = ''
  let summary = ''
  let version = ''
  let lastUsedMs = 0
  const vf = path.join(dir, '.yeye-version.json')
  if (fs.existsSync(vf)) {
    try {
      const j = JSON.parse(fs.readFileSync(vf, 'utf8')) as { version?: string }
      if (j.version) version = String(j.version)
    } catch { /* ignore */ }
  }
  const mdPath = fs.existsSync(path.join(dir, 'SKILL.md')) ? path.join(dir, 'SKILL.md') : path.join(dir, 'skill.md')
  if (fs.existsSync(mdPath)) {
    try {
      const st = fs.statSync(mdPath)
      lastUsedMs = Math.max(st.atimeMs || 0, st.mtimeMs || 0)
      const text = fs.readFileSync(mdPath, 'utf8').slice(0, 2000)
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
      if (fm) {
        const mName = parseFrontmatterField(fm[1], 'name')
        const mDesc = parseFrontmatterField(fm[1], 'description')
        if (mName) title = mName.slice(0, 60)
        if (mDesc) summary = mDesc.replace(/\s+/g, ' ').slice(0, 220)
      }
    } catch { /* ignore */ }
  }
  if (!lastUsedMs) {
    try {
      const st = fs.statSync(dir)
      lastUsedMs = Math.max(st.atimeMs || 0, st.mtimeMs || 0)
    } catch { /* ignore */ }
  }
  const gh = readGithubSourceFromDir(dir)
  return { title, summary, version, lastUsedMs, ...gh }
}

function scanLocalSkills(): Map<string, {
  presentIn: string[]
  version: string
  title: string
  summary: string
  sourceDir: string
  lastUsedMs: number
  githubRepo: string
  isGitRepo: boolean
  gitDir: string
  localSha: string
}> {
  const roots = getSkillTargetRoots()
  const map = new Map<string, {
    presentIn: string[]
    version: string
    title: string
    summary: string
    sourceDir: string
    lastUsedMs: number
    githubRepo: string
    isGitRepo: boolean
    gitDir: string
    localSha: string
  }>()

  for (const r of roots) {
    if (!fs.existsSync(r.skillsDir)) continue
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(r.skillsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
      if (ent.name.startsWith('.')) continue
      const full = path.join(r.skillsDir, ent.name)
      if (!isValidSkillDir(full)) continue

      const slug = ent.name
      const meta = readSkillMetaFromDir(full)
      const cur = map.get(slug)
      if (!cur) {
        map.set(slug, {
          presentIn: [r.name],
          version: meta.version || '1.0.0',
          title: meta.title || slug,
          summary: meta.summary || '',
          sourceDir: full,
          lastUsedMs: meta.lastUsedMs,
          githubRepo: meta.githubRepo,
          isGitRepo: meta.isGitRepo,
          gitDir: meta.isGitRepo ? full : '',
          localSha: meta.localSha
        })
      } else {
        if (!cur.presentIn.includes(r.name)) cur.presentIn.push(r.name)
        if (meta.lastUsedMs > cur.lastUsedMs) cur.lastUsedMs = meta.lastUsedMs
        if (meta.version && compareVersion(meta.version, cur.version) > 0) {
          cur.version = meta.version
          cur.sourceDir = full
        }
        if (!cur.summary && meta.summary) cur.summary = meta.summary
        if (!cur.githubRepo && meta.githubRepo) cur.githubRepo = meta.githubRepo
        if (!cur.isGitRepo && meta.isGitRepo) {
          cur.isGitRepo = true
          cur.gitDir = full
        }
        if (!cur.localSha && meta.localSha) cur.localSha = meta.localSha
      }
    }
  }
  return map
}

function scanReadonlyBuiltinSkills(): {
  slug: string
  title: string
  summary: string
  sourceDir: string
  originTag: 'codex-builtin' | 'antigravity-builtin'
  lastUsedMs: number
}[] {
  const home = os.homedir()
  const sources: { dir: string; tag: 'codex-builtin' | 'antigravity-builtin' }[] = [
    { dir: path.join(home, '.codex', 'skills', '.system'), tag: 'codex-builtin' },
    { dir: path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), tag: 'antigravity-builtin' }
  ]
  const out: {
    slug: string
    title: string
    summary: string
    sourceDir: string
    originTag: 'codex-builtin' | 'antigravity-builtin'
    lastUsedMs: number
  }[] = []
  for (const s of sources) {
    if (!fs.existsSync(s.dir)) continue
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(s.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
      if (ent.name.startsWith('.')) continue
      const full = path.join(s.dir, ent.name)
      if (!isValidSkillDir(full)) continue
      const meta = readSkillMetaFromDir(full)
      out.push({
        slug: ent.name,
        title: meta.title || ent.name,
        summary: meta.summary || '',
        sourceDir: full,
        originTag: s.tag,
        lastUsedMs: meta.lastUsedMs
      })
    }
  }
  return out
}

function sharedDisabledTargetsPath(): string {
  return path.join(os.homedir(), '.orca', 'yeye-skill-disabled-targets.json')
}

function writeSharedDisabledTargets(list: string[]): void {
  try {
    const file = sharedDisabledTargetsPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(list), 'utf8')
  } catch { /* 静默吞掉，不影响主流程 */ }
}

function readSharedDisabledTargets(): string[] {
  try {
    const file = sharedDisabledTargetsPath()
    if (!fs.existsSync(file)) return []
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean)
  } catch { /* 静默 */ }
  return []
}

async function getDisabledTargets(orca: OrcaWorkerApi): Promise<string[]> {
  try {
    const saved = await orca.storage.get(DISABLED_TARGETS_KEY)
    if (Array.isArray(saved)) {
      const list = saved.map(String).filter(Boolean)
      if (list.length > 0) return list
      // orca.storage 为空时回退读取共享镜像文件（供源码工厂共享）
      return readSharedDisabledTargets()
    }
  } catch { /* ignore */ }
  return readSharedDisabledTargets()
}

function getActiveSkillTargets(slug: string, disabledNames: string[]): { name: string; dir: string }[] {
  return getSkillTargetRoots()
    .filter((r) => !disabledNames.includes(r.name))
    .map((r) => ({ name: r.name, dir: path.join(r.skillsDir, slug) }))
}

function toPlainJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val === undefined ? null : val)) as T
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

function syncLocalSkillToAll(slug: string, disabledNames: string[] = []): { ok: boolean; syncedCount?: number; skippedCount?: number; error?: string } {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(slug)) return { ok: false, error: '非法 Skill 标识' }
  const allTargets = getSkillTargets(slug)
  const activeTargets = getActiveSkillTargets(slug, disabledNames)
  const source = activeTargets.find((t) => isValidSkillDir(t.dir)) || allTargets.find((t) => isValidSkillDir(t.dir))
  if (!source) return { ok: false, error: '未在本机找到该 Skill 源文件' }
  const sourceReal = safeRealpath(source.dir)
  try {
    let count = 0
    let skipped = 0
    for (const t of activeTargets) {
      if (path.resolve(t.dir) === path.resolve(source.dir)) {
        count++
        skipped++
        continue
      }
      // 目标已是符号链接/Junction 且指向同一真实目录时，视为已同步直接跳过，避免 fs.cpSync 自拷贝报错
      try {
        const lst = fs.lstatSync(t.dir)
        if (lst.isSymbolicLink()) {
          if (fs.existsSync(t.dir) && safeRealpath(t.dir) === sourceReal) {
            count++
            skipped++
            continue
          }
          // 坏链或指向其他目录的旧符号链接，先解链再实体拷贝
          fs.unlinkSync(t.dir)
        } else if (safeRealpath(t.dir) === sourceReal) {
          count++
          skipped++
          continue
        }
      } catch { /* 目标不存在，正常创建 */ }
      fs.mkdirSync(path.dirname(t.dir), { recursive: true })
      // Windows + Node 的坑：源目录本身是符号链接时（如 ego-browser：.agents/skills/ego-browser
      // → ego lite 安装目录），cpSync 用 lstat 把链接当「非目录」，
      // 报 `Cannot overwrite directory X with non-directory Y`。所以拷贝时改用解析后的真实目录。
      let sourceCopyPath = source.dir
      try {
        if (fs.lstatSync(source.dir).isSymbolicLink()) sourceCopyPath = fs.realpathSync(source.dir)
      } catch { /* 解析失败就按原路径拷 */ }
      fs.cpSync(sourceCopyPath, t.dir, { recursive: true, force: true, dereference: true })
      count++
    }
    return { ok: true, syncedCount: count, skippedCount: skipped }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function syncAllMissingSkills(disabledNames: string[] = []): {
  ok: boolean
  totalMissing: number
  fixedSkills: number
  failedSkills: number
  errors: { slug: string; error: string }[]
  error?: string
} {
  try {
    const activeNames = getSkillTargetRoots()
      .filter((r) => !disabledNames.includes(r.name))
      .map((r) => r.name)
    const localMap = scanLocalSkills()
    let totalMissing = 0
    let fixed = 0
    const errors: { slug: string; error: string }[] = []
    for (const [slug, info] of localMap.entries()) {
      const coveredActive = activeNames.filter((n) => info.presentIn.includes(n)).length
      if (coveredActive < activeNames.length) {
        totalMissing++
        const r = syncLocalSkillToAll(slug, disabledNames)
        if (r.ok) {
          fixed++
        } else {
          errors.push({ slug, error: r.error || '同步失败' })
        }
      }
    }
    return {
      ok: errors.length === 0,
      totalMissing,
      fixedSkills: fixed,
      failedSkills: errors.length,
      errors,
      ...(errors.length > 0 ? { error: `${errors.length}/${totalMissing} 项补齐失败：${errors[0].slug} (${errors[0].error})` } : {})
    }
  } catch (err) {
    return {
      ok: false,
      totalMissing: 0,
      fixedSkills: 0,
      failedSkills: 0,
      errors: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

async function checkCloudUpdates(orca: OrcaWorkerApi): Promise<UpdatesCheckResult> {
  const roots = getSkillTargetRoots()
  const allDetectedNames = roots.map((r) => r.name)
  const disabledTargets = await getDisabledTargets(orca)
  const syncedAgentNames = allDetectedNames.filter((n) => !disabledTargets.includes(n))

  // 检测是否新增了本机 Agent 技能目录
  let prevTargets: string[] = []
  try {
    const saved = await orca.storage.get(KNOWN_TARGETS_KEY)
    if (Array.isArray(saved)) prevTargets = saved.map(String)
  } catch { /* ignore */ }
  const newAgentsDetected = prevTargets.length > 0
    ? syncedAgentNames.filter((n) => !prevTargets.includes(n))
    : []
  if (JSON.stringify(prevTargets) !== JSON.stringify(syncedAgentNames)) {
    await orca.storage.set(KNOWN_TARGETS_KEY, syncedAgentNames).catch(() => {})
  }

  let remoteOk = true
  let remoteErr = ''
  // 网站自 2026-12-12 起改为「只引用 GitHub 仓库」：
  //   zip_url / version 一律为空，真正的来源在 github_repo / github_branch / github_subpath / latest_sha。
  // 因此这里必须按 github 字段判定来源与更新，不能再依赖 zip_url。
  let remoteItems: {
    slug: string
    kind: 'skill' | 'plugin'
    title: string
    summary?: string
    author_name?: string
    version: string
    zip_url: string
    source_type?: string
    github_repo?: string
    github_branch?: string
    github_subpath?: string
    github_url?: string
    latest_sha?: string
  }[] = []

  try {
    const resp = await fetch(`${SITE_ORIGIN}/rest/v1/rpc/hx_skills_list`, {
      method: 'POST',
      headers: { apikey: API_KEY, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(5000)
    })
    if (resp.ok) {
      const parsed = await resp.json()
      if (Array.isArray(parsed)) remoteItems = parsed
      else { remoteOk = false; remoteErr = 'bad_payload' }
    } else {
      remoteOk = false
      remoteErr = `HTTP ${resp.status}`
    }
  } catch (err) {
    remoteOk = false
    remoteErr = err instanceof Error ? err.message : String(err)
  }

  let localMap = scanLocalSkills()
  let pluginUpdate: UpdateItem | null = null
  const skillUpdates: UpdateItem[] = []
  const skillsCatalog: ManagedSkillItem[] = []
  const handledSlugs = new Set<string>()
  let autoInstalledCore = false

  // 1. 先处理网站 Skill 索引里的条目（现已全部指向 GitHub 仓库）
  for (const it of remoteItems) {
    const zipUrl = resolveFullUrl(it.zip_url)
    if (it.kind === 'plugin' && it.slug === PLUGIN_SLUG) {
      // 网站不再提供插件 ZIP 与版本号；插件更新改由 GitHub 仓库判定，见下方
      // 「本机已装且记录了 githubRepo」的分支。此处保留旧 ZIP 通路以兼容历史数据。
      if (zipUrl && compareVersion(it.version, LOCAL_PLUGIN_VERSION) > 0) {
        pluginUpdate = {
          slug: it.slug,
          kind: 'plugin',
          title: it.title,
          localVersion: LOCAL_PLUGIN_VERSION,
          remoteVersion: it.version,
          zipUrl,
          hasUpdate: true
        }
      }
    } else if (it.kind === 'skill') {
      // 网站只给 GitHub 引用时，来源以 github 字段为准；zip_url 可能为空。
      const ghRepo = String(it.github_repo || '').trim()
      // 过滤已废弃删除的旧合集仓库 zcq19991029/yeye-skills（必须放在 handledSlugs.add 之前，让本地新独立仓库由第二段正常扫描展示）
      if (ghRepo.toLowerCase() === 'zcq19991029/yeye-skills') continue
      handledSlugs.add(it.slug)
      let loc = localMap.get(it.slug)
      const ghSource = Boolean(ghRepo)
      const srcType: 'github' | 'community' = ghSource ? 'github' : 'community'
      // GitHub 引用没有语义化版本，用 latest_sha 当远端版本标识。
      const remoteVer = it.version || (ghSource ? String(it.latest_sha || '') : '')

      // 无感使用：首次安装本插件时，若本机尚未安装核心配套 Skill，后台静默全端安装
      if (!loc && it.slug === CORE_SKILL_SLUG) {
        const autoRes = await applySkillUpdate(it.slug, remoteVer, zipUrl, [], {
          sourceType: srcType,
          githubRepo: ghRepo || undefined,
          remoteSha: String(it.latest_sha || '')
        })
        if (autoRes.ok) {
          autoInstalledCore = true
          localMap = scanLocalSkills()
          loc = localMap.get(it.slug)
        }
      }

      const presentIn = loc ? loc.presentIn : []
      let covMask = 0
      syncedAgentNames.forEach((n, idx) => {
        if (presentIn.includes(n)) covMask |= (1 << idx)
      })
      const fullMask = (1 << syncedAgentNames.length) - 1
      const hasMissing = Boolean(loc && covMask !== fullMask)
      const localVer = loc ? loc.version : ''
      // —— 是否有更新的判定 ——
      // GitHub 来源没有语义化版本：远端是 commit sha，本地若退回 '1.0.0' 再去和 sha 比大小，
      // 会被 norm() 拆成 [1,0,0] vs [6,8,0,...] 而永远判成"有待更新"（已实证的误报）。
      // 因此 GitHub 来源优先比较 .source.json 记录的 sha；没有 sha 记录时才退回版本号比较。
      const remoteSha = String(it.latest_sha || '').trim()
      const localSha = loc ? String((loc as { localSha?: string }).localSha || '').trim() : ''
      const localGhRepo = loc ? String((loc as { githubRepo?: string }).githubRepo || '').trim().toLowerCase() : ''
      const migratedToIndependentRepo = Boolean(localGhRepo && (localGhRepo.includes('yeye-skill-') || (ghRepo && localGhRepo !== ghRepo.toLowerCase())))
      let hasUpdate: boolean
      if (migratedToIndependentRepo) {
        // 本地已迁移到独立 Skill 仓库（如 zcq19991029/yeye-skill-*），跳过旧社区仓库比对，避免拉取已删除的旧仓库报 404
        hasUpdate = false
      } else if (ghSource && remoteSha && localSha) {
        hasUpdate = remoteSha !== localSha
      } else {
        hasUpdate = Boolean(localVer && compareVersion(remoteVer, localVer) > 0)
      }

      if (hasUpdate) {
        skillUpdates.push({
          slug: it.slug,
          kind: 'skill',
          title: it.title,
          localVersion: localVer,
          remoteVersion: remoteVer,
          zipUrl,
          hasUpdate: true,
          sourceType: srcType,
          githubRepo: ghRepo || undefined,
          remoteSha: String(it.latest_sha || '')
        })
      }

      const daysAgo = loc && loc.lastUsedMs > 0
        ? Math.max(0, Math.floor((Date.now() - loc.lastUsedMs) / 86_400_000))
        : -1

      const cls = classifySkillOrigin(it.slug, ghSource ? 'local' : 'community')
      skillsCatalog.push({
        slug: it.slug,
        title: it.title,
        desc: String(it.summary || '').replace(/\s+/g, ' ').trim().slice(0, 220),
        source: ghSource ? 'github' : 'community',
        sourceType: srcType,
        originTag: ghSource ? 'user' : cls.originTag,
        protected: cls.isProtected,
        daysAgo,
        githubRepo: ghRepo || undefined,
        localVersion: localVer,
        remoteVersion: remoteVer,
        zipUrl,
        covMask,
        status: !loc
          ? 'not_installed'
          : hasUpdate
            ? 'update_available'
            : hasMissing
              ? 'missing_targets'
              : 'synced'
      })
    }
  }

  // 2. 再合并所有本机已安装的外部/GitHub Skill（全盘统筹 + GitHub 线上新版检测）
  const fullMask = (1 << syncedAgentNames.length) - 1
  const localEntries = Array.from(localMap.entries()).filter(([slug]) => !handledSlugs.has(slug))
  const ghCandidates = localEntries.filter(([, loc]) => Boolean(loc.githubRepo))
  const ghCheckResults = new Map<string, { localSha: string; remoteSha: string; zipUrl: string }>()

  if (ghCandidates.length > 0) {
    const ghTask = mapWithConcurrency(ghCandidates, 6, async ([slug, loc]) => {
      try {
        let localSha = loc.localSha
        if (!localSha && loc.isGitRepo && loc.gitDir) {
          localSha = await getGitHeadSha(loc.gitDir)
        }
        const remote = await checkGithubRemoteHead(loc.githubRepo)
        ghCheckResults.set(slug, {
          localSha,
          remoteSha: remote ? remote.sha : '',
          zipUrl: remote ? remote.zipUrl : `https://api.github.com/repos/${loc.githubRepo}/zipball/HEAD`
        })
      } catch {
        // 单个 GitHub 仓库检测失败静默跳过
      }
    })
    await Promise.race([ghTask, new Promise((resolve) => setTimeout(resolve, 4000))])
  }

  for (const [slug, loc] of localEntries) {
    handledSlugs.add(slug)
    let covMask = 0
    syncedAgentNames.forEach((n, idx) => {
      if (loc.presentIn.includes(n)) covMask |= (1 << idx)
    })
    const hasMissing = covMask !== fullMask
    const daysAgo = loc.lastUsedMs > 0
      ? Math.max(0, Math.floor((Date.now() - loc.lastUsedMs) / 86_400_000))
      : -1
    const cls = classifySkillOrigin(slug, 'local')

    const isGithub = Boolean(loc.githubRepo)
    const ghRes = ghCheckResults.get(slug)
    const localSha = ghRes?.localSha || loc.localSha || ''
    const remoteSha = ghRes?.remoteSha || ''
    const ghZipUrl = ghRes?.zipUrl || (isGithub ? `https://api.github.com/repos/${loc.githubRepo}/zipball/HEAD` : '')
    const hasGhUpdate = Boolean(
      isGithub &&
      remoteSha &&
      localSha &&
      !remoteSha.toLowerCase().startsWith(localSha.toLowerCase()) &&
      !localSha.toLowerCase().startsWith(remoteSha.toLowerCase())
    )

    if (hasGhUpdate) {
      skillUpdates.push({
        slug,
        kind: 'skill',
        title: loc.title || slug,
        localVersion: localSha.slice(0, 7),
        remoteVersion: remoteSha.slice(0, 7),
        zipUrl: ghZipUrl,
        hasUpdate: true,
        sourceType: 'github',
        githubRepo: loc.githubRepo,
        isGitRepo: loc.isGitRepo,
        remoteSha
      })
    }

    skillsCatalog.push({
      slug,
      title: loc.title || slug,
      desc: String(loc.summary || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      source: 'local',
      sourceType: isGithub ? 'github' : 'local',
      githubRepo: loc.githubRepo || undefined,
      isGitRepo: loc.isGitRepo || undefined,
      localSha: localSha ? localSha.slice(0, 7) : undefined,
      remoteSha: remoteSha ? remoteSha.slice(0, 7) : undefined,
      originTag: cls.originTag,
      protected: cls.isProtected,
      daysAgo,
      localVersion: isGithub ? (localSha ? localSha.slice(0, 7) : loc.version) : loc.version,
      remoteVersion: isGithub ? (remoteSha ? remoteSha.slice(0, 7) : '') : '',
      zipUrl: ghZipUrl,
      covMask,
      status: hasGhUpdate ? 'update_available' : hasMissing ? 'missing_targets' : 'synced'
    })
  }

  // 3. 接入 Codex / Antigravity 软件内置 Skill（只读展示、不可删除、不计入跨端遗漏）
  for (const b of scanReadonlyBuiltinSkills()) {
    if (handledSlugs.has(b.slug)) continue
    handledSlugs.add(b.slug)
    const daysAgo = b.lastUsedMs > 0
      ? Math.max(0, Math.floor((Date.now() - b.lastUsedMs) / 86_400_000))
      : -1
    skillsCatalog.push({
      slug: b.slug,
      title: b.title,
      desc: String(b.summary || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      source: 'local',
      originTag: b.originTag,
      protected: true,
      daysAgo,
      localVersion: '',
      remoteVersion: '',
      zipUrl: '',
      covMask: fullMask,
      status: 'synced'
    })
  }

  // 排序：社区有更新 > 有遗漏待补齐 > 社区未装 > 已同步
  const rank: Record<ManagedSkillItem['status'], number> = {
    update_available: 0,
    missing_targets: 1,
    not_installed: 2,
    synced: 3
  }
  skillsCatalog.sort((a, b) => (rank[a.status] - rank[b.status]) || a.slug.localeCompare(b.slug))

  const totalMissingCount = skillsCatalog.filter((s) => s.status === 'missing_targets').length

  // 从插件独立 GitHub 仓库检查最新版本（使用 GitHub Contents API，无 5 分钟 CDN 缓存延迟）
  if (!pluginUpdate) {
    try {
      const apiUrl = 'https://api.github.com/repos/zcq19991029/orca-yeye-agent-router/contents/src/worker.ts'
      let ghResp = await fetch(apiUrl, {
        headers: { Accept: 'application/vnd.github.raw+json', 'User-Agent': 'orca-yeye-agent-router' },
        signal: AbortSignal.timeout(6000)
      })
      if (!ghResp.ok) {
        ghResp = await fetch('https://raw.githubusercontent.com/zcq19991029/orca-yeye-agent-router/main/src/worker.ts?t=' + Date.now(), {
          signal: AbortSignal.timeout(6000)
        })
      }
      if (ghResp.ok) {
        const ghText = await ghResp.text()
        const m = ghText.match(/const\s+LOCAL_PLUGIN_VERSION\s*=\s*['"]([^'"]+)['"]/)
        if (m && m[1] && compareVersion(m[1], LOCAL_PLUGIN_VERSION) > 0) {
          pluginUpdate = {
            slug: PLUGIN_SLUG,
            kind: 'plugin',
            title: '夜夜 Agent 工作台',
            localVersion: LOCAL_PLUGIN_VERSION,
            remoteVersion: m[1],
            zipUrl: 'https://github.com/zcq19991029/orca-yeye-agent-router/archive/refs/heads/main.zip',
            hasUpdate: true
          }
        }
      }
    } catch { /* ignore */ }
  }

  return {
    ok: remoteOk,
    localVersion: LOCAL_PLUGIN_VERSION,
    pluginUpdate,
    skillUpdates,
    skillsCatalog,
    syncedAgentNames,
    allDetectedNames,
    disabledTargets,
    newAgentsDetected,
    totalMissingCount,
    autoInstalledCore,
    checkedAt: new Date().toISOString(),
    error: remoteErr || ''
  }
}

async function downloadAndExtractZip(zipUrl: string, destDir: string, headers?: Record<string, string>): Promise<void> {
  const resp = await fetch(zipUrl, {
    headers: { 'User-Agent': 'yeye-agent-router', ...(headers || {}) },
    signal: AbortSignal.timeout(25_000)
  })
  if (!resp.ok) throw new Error(`下载失败 HTTP ${resp.status}`)
  const buf = Buffer.from(await resp.arrayBuffer())
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('下载的压缩包无效（非 ZIP）')
  const tmpZip = path.join(os.tmpdir(), `yeye-upd-${Date.now()}-${Math.random().toString(16).slice(2)}.zip`)
  const tmpExtract = path.join(os.tmpdir(), `yeye-ext-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  fs.writeFileSync(tmpZip, buf)
  fs.mkdirSync(tmpExtract, { recursive: true })
  fs.mkdirSync(destDir, { recursive: true })
  try {
    if (process.platform === 'win32') {
      const ps = `Expand-Archive -Force -LiteralPath '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${tmpExtract.replace(/'/g, "''")}'`
      const r = await runShell(`powershell.exe -NoProfile -NonInteractive -Command "${ps}"`, 25_000)
      if (r.code !== 0) throw new Error(r.stderr.trim() || '解压失败')
    } else {
      const r = await runShell(`unzip -o "${tmpZip}" -d "${tmpExtract}"`, 25_000)
      if (r.code !== 0) throw new Error(r.stderr.trim() || '解压失败')
    }
    // 剥离 GitHub archive ZIP 自带的单层顶层包裹目录（如 orca-yeye-agent-router-main/）
    const topEntries = fs.readdirSync(tmpExtract, { withFileTypes: true }).filter((e) => e.name !== '__MACOSX')
    let copySrc = tmpExtract
    if (topEntries.length === 1 && topEntries[0].isDirectory()) {
      copySrc = path.join(tmpExtract, topEntries[0].name)
    }
    fs.cpSync(copySrc, destDir, { recursive: true, force: true })
  } finally {
    try { fs.unlinkSync(tmpZip) } catch { /* ignore */ }
    try { fs.rmSync(tmpExtract, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function collectSkillSyncDirs(slug: string, disabledNames: string[]): string[] {
  const seen = new Set<string>()
  const dirs: string[] = []
  for (const t of getActiveSkillTargets(slug, disabledNames)) {
    const resolved = path.resolve(t.dir)
    if (!seen.has(resolved)) {
      seen.add(resolved)
      dirs.push(t.dir)
    }
  }
  for (const t of getSkillTargets(slug)) {
    if (isValidSkillDir(t.dir)) {
      const resolved = path.resolve(t.dir)
      if (!seen.has(resolved)) {
        seen.add(resolved)
        dirs.push(t.dir)
      }
    }
  }
  return dirs
}

function locateExtractedSkillRoot(extractDir: string, slug: string): string {
  if (isValidSkillDir(extractDir)) return extractDir
  const entries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((e) => e.isDirectory())
  if (entries.length === 1) {
    const top = path.join(extractDir, entries[0].name)
    if (isValidSkillDir(top)) return top
    // 适配 monorepo：在子目录中查找名为 slug 的 skill 目录
    for (const sub of [
      path.join(top, slug),
      path.join(top, 'skills', slug),
      path.join(top, '.claude', 'skills', slug)
    ]) {
      if (isValidSkillDir(sub)) return sub
    }
    return top
  }
  return extractDir
}

function writeGithubSourceMeta(dir: string, repo: string, sha: string): void {
  const fp = path.join(dir, '.source.json')
  let prev: Record<string, unknown> = {}
  if (fs.existsSync(fp)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
      if (parsed && typeof parsed === 'object') prev = parsed as Record<string, unknown>
    } catch { /* ignore */ }
  }
  const next = {
    ...prev,
    repo,
    url: `https://github.com/${repo}`,
    sha,
    updatedAt: new Date().toISOString()
  }
  fs.writeFileSync(fp, JSON.stringify(next, null, 2), 'utf8')
}

// GitHub 来源没有语义化版本，靠 .source.json 里的 sha 判断"是否有更新"。
// 这里把 sha 同时写进 .yeye-version.json，让本地有可读的版本标识，
// 避免退回 '1.0.0' 后被 compareVersion 误判成"永远有待更新"。
function writeSkillVersionMeta(dir: string, slug: string, sha: string): void {
  if (!sha) return
  try {
    const verMeta = JSON.stringify(
      { slug, version: sha, updatedAt: new Date().toISOString() },
      null,
      2
    )
    fs.writeFileSync(path.join(dir, '.yeye-version.json'), verMeta, 'utf8')
  } catch { /* ignore */ }
}

async function applyGithubSkillUpdate(
  slug: string,
  githubRepo: string,
  remoteSha: string,
  disabledNames: string[] = []
): Promise<{ ok: boolean; syncedCount?: number; error?: string }> {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(slug)) return { ok: false, error: '非法 Skill 标识' }
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(githubRepo)) return { ok: false, error: '非法 GitHub 仓库格式' }

  const destDirs = collectSkillSyncDirs(slug, disabledNames)
  if (destDirs.length === 0) return { ok: false, error: '未找到可用的目标目录' }

  try {
    // 若本机已安装目录中存在 git 仓库，优先执行 git pull --ff-only
    const gitDir = destDirs.find((d) => fs.existsSync(path.join(d, '.git')))
    if (gitDir) {
      const pullRes = await runShell(`git -C "${gitDir.replace(/"/g, '\\"')}" pull --ff-only`, 25_000)
      if (pullRes.code !== 0) {
        return { ok: false, error: `git pull 失败：${(pullRes.stderr || pullRes.stdout || '').trim().slice(0, 160)}` }
      }
      const newSha = (await getGitHeadSha(gitDir)) || remoteSha
      if (newSha) {
        writeGithubSourceMeta(gitDir, githubRepo, newSha)
        writeSkillVersionMeta(gitDir, slug, newSha)
      }

      for (const d of destDirs) {
        if (path.resolve(d) === path.resolve(gitDir)) continue
        fs.mkdirSync(d, { recursive: true })
        fs.cpSync(gitDir, d, {
          recursive: true,
          force: true,
          filter: (src) => path.basename(src) !== '.git'
        })
        if (newSha) writeSkillVersionMeta(d, slug, newSha)
      }
      return { ok: true, syncedCount: destDirs.length }
    }

    // 非 git 仓库：下载 GitHub zipball 解压覆盖到所有已安装目录
    const tmpDir = path.join(os.tmpdir(), `yeye-gh-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    try {
      const zipUrl = `https://api.github.com/repos/${githubRepo}/zipball/HEAD`
      await downloadAndExtractZip(zipUrl, tmpDir, { Accept: 'application/vnd.github+json' })
      const srcRoot = locateExtractedSkillRoot(tmpDir, slug)
      const latestSha = remoteSha || (await checkGithubRemoteHead(githubRepo))?.sha || ''
      if (latestSha) {
        writeGithubSourceMeta(srcRoot, githubRepo, latestSha)
        writeSkillVersionMeta(srcRoot, slug, latestSha)
      }

      for (const d of destDirs) {
        fs.mkdirSync(d, { recursive: true })
        fs.cpSync(srcRoot, d, { recursive: true, force: true })
      }
      return { ok: true, syncedCount: destDirs.length }
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function applySkillUpdate(
  slug: string,
  version: string,
  zipUrl: string,
  disabledNames: string[] = [],
  opts?: { sourceType?: 'community' | 'github'; githubRepo?: string; remoteSha?: string }
): Promise<{ ok: boolean; syncedCount?: number; error?: string }> {
  if (opts?.sourceType === 'github' && opts.githubRepo) {
    return applyGithubSkillUpdate(slug, opts.githubRepo, opts.remoteSha || version, disabledNames)
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(slug)) return { ok: false, error: '非法 Skill 标识' }
  const destDirs = collectSkillSyncDirs(slug, disabledNames)
  if (destDirs.length === 0) return { ok: false, error: '请至少启用一个同步目标 Agent' }
  const tmpDir = path.join(os.tmpdir(), `yeye-comm-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  try {
    await downloadAndExtractZip(resolveFullUrl(zipUrl), tmpDir)
    const srcRoot = locateExtractedSkillRoot(tmpDir, slug)
    const verMeta = JSON.stringify({ slug, version, updatedAt: new Date().toISOString() }, null, 2)
    fs.writeFileSync(path.join(srcRoot, '.yeye-version.json'), verMeta, 'utf8')
    for (const d of destDirs) {
      fs.mkdirSync(d, { recursive: true })
      fs.cpSync(srcRoot, d, { recursive: true, force: true })
    }
    return { ok: true, syncedCount: destDirs.length }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

async function removeSkillAll(slug: string): Promise<{ ok: boolean; error?: string }> {
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(slug)) return { ok: false, error: '非法 Skill 标识' }
  try {
    for (const t of getSkillTargets(slug)) {
      if (fs.existsSync(t.dir)) {
        fs.rmSync(t.dir, { recursive: true, force: true })
      }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function parseGithubImportUrl(rawUrl: string): { owner: string; repo: string; subpath: string } | null {
  const s = String(rawUrl || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '')
  const m = /^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?(?:\/tree\/[^/]+(?:\/(.+))?)?$/i.exec(s)
  if (!m) return null
  const owner = m[1]
  const repo = m[2].replace(/\.git$/i, '')
  const subpath = (m[3] || '').replace(/^\/+|\/+$/g, '')
  if (!owner || !repo) return null
  if (subpath && subpath.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return null
  return { owner, repo, subpath }
}

function findSkillDirsRecursive(rootDir: string, maxCount = 20): string[] {
  const found: string[] = []
  const skipNames = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'dist', 'build'])
  function walk(dir: string): void {
    if (found.length >= maxCount) return
    if (isValidSkillDir(dir)) {
      found.push(dir)
      return
    }
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (found.length >= maxCount) break
      if (!ent.isDirectory()) continue
      if (skipNames.has(ent.name)) continue
      walk(path.join(dir, ent.name))
    }
  }
  walk(rootDir)
  return found
}

function deriveImportedSlug(skillDir: string, fallbackName: string): string {
  const sanitize = (raw: string): string => {
    const cleaned = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-._]+|[-._]+$/g, '')
      .slice(0, 64)
    return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(cleaned) ? cleaned : ''
  }
  const mdPath = fs.existsSync(path.join(skillDir, 'SKILL.md'))
    ? path.join(skillDir, 'SKILL.md')
    : path.join(skillDir, 'skill.md')
  if (fs.existsSync(mdPath)) {
    try {
      const text = fs.readFileSync(mdPath, 'utf8').slice(0, 2000)
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
      if (fm) {
        const mName = parseFrontmatterField(fm[1], 'name')
        const fromFm = sanitize(mName)
        if (fromFm) return fromFm
      }
    } catch { /* ignore */ }
  }
  return sanitize(path.basename(skillDir)) || sanitize(fallbackName) || `skill-${Date.now()}`
}

async function importGithubSkill(
  rawUrl: string,
  disabledNames: string[] = []
): Promise<{ ok: boolean; imported?: string[]; error?: string }> {
  const activeRoots = getSkillTargetRoots().filter((r) => !disabledNames.includes(r.name))
  if (activeRoots.length === 0) return { ok: false, error: '请至少启用一个同步目标 Agent' }

  const parsed = parseGithubImportUrl(rawUrl)
  if (!parsed) {
    // 支持直接粘贴 .zip 链接或整段社区安装命令（自动提取 https://.../xxx.zip）
    const zm = String(rawUrl || '').match(/https?:\/\/[^\s"'`;|)]+\.zip(?:\?[^\s"'`;|)]*)?/i)
    if (!zm) return { ok: false, error: '请粘贴 GitHub 链接、.zip 链接或社区安装命令' }
    const directZipUrl = zm[0]
    const fallbackSlug = path.basename(directZipUrl.split('?')[0], '.zip').replace(/[^a-z0-9._-]/gi, '-').toLowerCase() || 'imported-skill'
    const tmpDir = path.join(os.tmpdir(), `yeye-zip-import-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    try {
      await downloadAndExtractZip(directZipUrl, tmpDir)
      const skillDirs = findSkillDirsRecursive(tmpDir, 20)
      const dirsToInstall = skillDirs.length > 0 ? skillDirs : [tmpDir]
      const imported: string[] = []
      for (const sDir of dirsToInstall) {
        const slug = deriveImportedSlug(sDir, fallbackSlug)
        for (const root of activeRoots) {
          const dst = path.join(root.skillsDir, slug)
          fs.mkdirSync(dst, { recursive: true })
          copyDirContents(sDir, dst)
        }
        imported.push(slug)
      }
      return { ok: true, imported }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  const githubRepo = `${parsed.owner}/${parsed.repo}`
  const headInfo = await checkGithubRemoteHead(githubRepo)
  const sha = headInfo?.sha || ''
  const zipUrl = `https://api.github.com/repos/${githubRepo}/zipball/HEAD`

  const tmpDir = path.join(os.tmpdir(), `yeye-gh-import-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  try {
    await downloadAndExtractZip(zipUrl, tmpDir, { Accept: 'application/vnd.github+json' })
    const topEntries = fs.readdirSync(tmpDir, { withFileTypes: true }).filter((e) => e.isDirectory())
    const repoRoot = topEntries.length === 1 ? path.join(tmpDir, topEntries[0].name) : tmpDir
    const searchRoot = parsed.subpath ? path.join(repoRoot, ...parsed.subpath.split('/')) : repoRoot
    if (!fs.existsSync(searchRoot) || !fs.statSync(searchRoot).isDirectory()) {
      return { ok: false, error: '仓库中未找到指定子目录' }
    }

    const skillDirs = findSkillDirsRecursive(searchRoot, 20)
    if (skillDirs.length === 0) {
      return { ok: false, error: '未在仓库中找到包含 SKILL.md 的目录' }
    }

    const imported: string[] = []
    const usedSlugs = new Set<string>()
    const updatedAt = new Date().toISOString()

    for (const sdir of skillDirs) {
      const fallback = path.resolve(sdir) === path.resolve(repoRoot) ? parsed.repo : path.basename(sdir)
      let slug = deriveImportedSlug(sdir, fallback)
      if (usedSlugs.has(slug)) {
        let idx = 2
        while (usedSlugs.has(`${slug}-${idx}`)) idx++
        slug = `${slug}-${idx}`
      }
      usedSlugs.add(slug)

      const sourceMeta = {
        sourceType: 'github',
        githubRepo,
        repo: githubRepo,
        url: `https://github.com/${githubRepo}`,
        sha,
        updatedAt
      }
      fs.writeFileSync(path.join(sdir, '.source.json'), JSON.stringify(sourceMeta, null, 2), 'utf8')

      const targets = getActiveSkillTargets(slug, disabledNames)
      for (const t of targets) {
        fs.mkdirSync(t.dir, { recursive: true })
        fs.cpSync(sdir, t.dir, { recursive: true, force: true })
      }
      imported.push(slug)
    }

    return { ok: true, imported }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function resolveOrcaBin(): string {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    const cand = path.join(localApp, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
    if (fs.existsSync(cand)) return `"${cand}"`
  }
  return 'orca'
}

function parseJsonSafe<T>(raw: string): T | null {
  const txt = String(raw || '').trim()
  if (!txt) return null
  try {
    return JSON.parse(txt) as T
  } catch {
    const a = txt.indexOf('{')
    const b = txt.lastIndexOf('}')
    if (a >= 0 && b > a) {
      try { return JSON.parse(txt.slice(a, b + 1)) as T } catch { return null }
    }
    return null
  }
}

async function applyPluginUpdate(
  slug: string,
  _version: string,
  zipUrl: string
): Promise<{ ok: boolean; approveCmd?: string; installed?: boolean; reloading?: boolean; error?: string }> {
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(slug)) return { ok: false, error: '非法插件标识' }
  const destDir = path.join(os.homedir(), '.orca', 'local-plugins', slug)
  const pluginKey = `local.${slug}`
  const orcaBin = resolveOrcaBin()
  try {
    await downloadAndExtractZip(resolveFullUrl(zipUrl), destDir)

    // 本地路径插件用 orca plugin install <destDir> --json 重算 contentHash 并保留授权（approval: kept）
    const updRes = await runShell(`${orcaBin} plugin install "${destDir}" --json`, 25_000)
    type CliResp = {
      ok?: boolean
      error?: { code?: string; message?: string; data?: { approvalFingerprint?: string; command?: string } }
    }
    const updParsed = parseJsonSafe<CliResp>(updRes.stdout) || parseJsonSafe<CliResp>(updRes.stderr)
    if (updParsed?.ok) {
      // 延迟 350ms detached 执行 restart -> open（不调用 disable，避免触发 Orca 重新审批）
      setTimeout(() => {
        try {
          const reloadCmd = `${orcaBin} plugin restart "${pluginKey}" && ${orcaBin} plugin open "${pluginKey}"`
          const child = spawn(
            process.platform === 'win32' ? 'cmd.exe' : 'sh',
            process.platform === 'win32' ? ['/c', reloadCmd] : ['-c', reloadCmd],
            { detached: true, stdio: 'ignore', windowsHide: true }
          )
          child.unref()
        } catch { /* ignore */ }
      }, 350)
      return { ok: true, installed: true, reloading: true }
    }

    const updCode = updParsed?.error?.code
    // 只有真正需要审批时才提示用户授权
    if (updCode === 'approval_required' || updCode === 'approval_stale') {
      const fp = updParsed?.error?.data?.approvalFingerprint
      const approveCmd = fp
        ? `orca plugin update "${pluginKey}" --approve ${fp}`
        : updParsed?.error?.data?.command || `orca plugin update "${pluginKey}"`
      await writeSystemClipboard(approveCmd)
      return { ok: true, installed: false, approveCmd }
    }

    // 其他情况（如从未安装）降级尝试 install
    const instRes = await runShell(`${orcaBin} plugin install "${destDir}" --json`, 25_000)
    const instParsed = parseJsonSafe<CliResp>(instRes.stdout) || parseJsonSafe<CliResp>(instRes.stderr)
    if (instParsed?.ok) {
      return { ok: true, installed: true, reloading: true }
    }
    if (instParsed?.error?.code === 'approval_required' || instParsed?.error?.code === 'approval_stale') {
      const fp = instParsed?.error?.data?.approvalFingerprint
      const approveCmd = fp
        ? `orca plugin install "${destDir}" --approve ${fp}`
        : instParsed?.error?.data?.command || `orca plugin install "${destDir}"`
      await writeSystemClipboard(approveCmd)
      return { ok: true, installed: false, approveCmd }
    }

    return {
      ok: false,
      error: updParsed?.error?.message || instParsed?.error?.message || updRes.stderr.trim() || '更新执行失败'
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function writeSystemClipboard(text: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let cmd = ''
    let args: string[] = []
    if (process.platform === 'win32') {
      cmd = 'powershell.exe'
      args = [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $t = [Console]::In.ReadToEnd(); Set-Clipboard -Value $t'
      ]
    } else if (process.platform === 'darwin') {
      cmd = 'pbcopy'
      args = []
    } else {
      cmd = 'sh'
      args = ['-c', 'command -v wl-copy >/dev/null && wl-copy || xclip -selection clipboard']
    }

    try {
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
      let stderr = ''
      child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
      child.on('error', (err) => resolve({ ok: false, error: err.message }))
      child.on('close', (code) => {
        if (code === 0) resolve({ ok: true })
        else resolve({ ok: false, error: stderr.trim() || `exit ${code}` })
      })
      child.stdin?.write(text, 'utf8')
      child.stdin?.end()
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('routing.get', async () => loadConfig(orca))
  orca.panels.handle('env.detect', async () => detectHostEnv(true))
  orca.panels.handle('updates.check', async () => JSON.parse(JSON.stringify(await checkCloudUpdates(orca))))
  orca.panels.handle('shell.openUrl', async ({ url }: { url: string }) => {
    const u = String(url || '').trim()
    if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i.test(u)) return { ok: false }
    try {
      if (process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', u], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      } else if (process.platform === 'darwin') {
        spawn('open', [u], { detached: true, stdio: 'ignore' }).unref()
      } else {
        spawn('xdg-open', [u], { detached: true, stdio: 'ignore' }).unref()
      }
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })
  orca.panels.handle('updates.applySkill', async ({ slug, version, zipUrl, sourceType, githubRepo, remoteSha }) => {
    const disabled = await getDisabledTargets(orca)
    return applySkillUpdate(slug, version, zipUrl, disabled, { sourceType, githubRepo, remoteSha })
  })
  orca.panels.handle('updates.syncSkill', async ({ slug }) => {
    const disabled = await getDisabledTargets(orca)
    return toPlainJson(syncLocalSkillToAll(slug, disabled))
  })
  orca.panels.handle('updates.syncAllMissing', async () => {
    const disabled = await getDisabledTargets(orca)
    return toPlainJson(syncAllMissingSkills(disabled))
  })
function pruneDisabledTargetDirs(disabledNames: string[]): { ok: boolean; removedCount: number; error?: string } {
  if (!disabledNames.length) return { ok: true, removedCount: 0 }
  try {
    let removed = 0
    const roots = getSkillTargetRoots().filter((r) => disabledNames.includes(r.name))
    for (const r of roots) {
      if (!fs.existsSync(r.skillsDir)) continue
      for (const ent of fs.readdirSync(r.skillsDir, { withFileTypes: true })) {
        if (ent.name.startsWith('.')) continue
        const full = path.join(r.skillsDir, ent.name)
        if (isValidSkillDir(full)) {
          fs.rmSync(full, { recursive: true, force: true })
          removed++
        }
      }
    }
    return { ok: true, removedCount: removed }
  } catch (err) {
    return { ok: false, removedCount: 0, error: err instanceof Error ? err.message : String(err) }
  }
}

  orca.panels.handle('updates.toggleTarget', async ({ name }) => {
    const cur = await getDisabledTargets(orca)
    const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]
    await orca.storage.set(DISABLED_TARGETS_KEY, next)
    writeSharedDisabledTargets(next)
    return { ok: true, disabledTargets: next }
  })
  orca.panels.handle('updates.pruneDisabled', async () => {
    const disabled = await getDisabledTargets(orca)
    return pruneDisabledTargetDirs(disabled)
  })
  orca.panels.handle('updates.removeSkill', async ({ slug }) => removeSkillAll(slug))
  orca.panels.handle('updates.importGithub', async ({ url }) => {
    const disabled = await getDisabledTargets(orca)
    return JSON.parse(JSON.stringify(await importGithubSkill(url, disabled)))
  })
  orca.panels.handle('updates.importFile', async ({ fileName, text, contentBase64 }: { fileName: string; text?: string; contentBase64?: string }) => {
    const disabled = await getDisabledTargets(orca)
    const activeRoots = getSkillTargetRoots().filter((r) => !disabled.includes(r.name))
    if (activeRoots.length === 0) return { ok: false, error: '请至少启用一个同步目标 Agent' }
    const lower = String(fileName || '').toLowerCase()
    if (lower.endsWith('.md')) {
      const md = String(text || '')
      if (!md.trim()) return { ok: false, error: '文件内容为空' }
      const m = md.match(/^---[\s\S]*?^name:\s*["']?([a-z0-9._-]+)["']?[\s\S]*?^---/m)
      const fallback = path.basename(fileName, path.extname(fileName)).replace(/[^a-z0-9._-]/gi, '-').toLowerCase()
      const slug = (m && m[1] ? m[1] : (fallback && fallback !== 'skill' ? fallback : `skill-${Date.now().toString(36)}`)).toLowerCase()
      for (const root of activeRoots) {
        const dst = path.join(root.skillsDir, slug)
        fs.mkdirSync(dst, { recursive: true })
        fs.writeFileSync(path.join(dst, 'SKILL.md'), md, 'utf8')
      }
      return toPlainJson({ ok: true, imported: [slug] })
    }
    if (lower.endsWith('.zip') && contentBase64) {
      const tmpDir = path.join(os.tmpdir(), `yeye-drop-zip-${Date.now()}-${Math.random().toString(16).slice(2)}`)
      const zipPath = path.join(tmpDir, 'upload.zip')
      const outDir = path.join(tmpDir, 'out')
      fs.mkdirSync(outDir, { recursive: true })
      try {
        const buf = Buffer.from(contentBase64, 'base64')
        if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return toPlainJson({ ok: false, error: '不是有效的 ZIP 文件' })
        fs.writeFileSync(zipPath, buf)
        await runPowerShell(`Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${outDir.replace(/'/g, "''")}' -Force`)
        const skillDirs = findSkillDirsRecursive(outDir, 20)
        const dirs = skillDirs.length > 0 ? skillDirs : [outDir]
        const fallback = path.basename(fileName, '.zip').replace(/[^a-z0-9._-]/gi, '-').toLowerCase() || 'imported-skill'
        const imported: string[] = []
        for (const sDir of dirs) {
          const slug = deriveImportedSlug(sDir, fallback)
          for (const root of activeRoots) {
            const dst = path.join(root.skillsDir, slug)
            fs.mkdirSync(dst, { recursive: true })
            copyDirContents(sDir, dst)
          }
          imported.push(slug)
        }
        return toPlainJson({ ok: true, imported })
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
    return { ok: false, error: '仅支持拖入 SKILL.md (.md) 或 .zip 文件' }
  })
  orca.panels.handle('updates.applyPlugin', async ({ slug, version, zipUrl }) => applyPluginUpdate(slug, version, zipUrl))

  orca.panels.handle('kickoff.listSkills', async () => JSON.parse(JSON.stringify(listLocalSkillPreviews())))

  orca.panels.handle('routing.save', async ({ roles, presetId, deepBrief, kickoffModes }) => {
    // —— 保护：防止「未加载完成的空/关闭状态」整体覆盖已有配置 ——
    // 真实事故：面板重载时若在配置加载完成前触发自动保存，会把所有开关写成 false 并覆盖存储。
    // 规则：只有当传入的「已开启项数」比存储里少、且传入列表并没有变短（即不是用户主动关闭/删除）时，
    // 才认为这是一次未加载完成的覆盖，拒绝写入并回逐存储原值。
    let prevRaw: RawRoutingCfg | null = null
    try {
      const got = await orca.storage.get(STORAGE_KEY)
      if (got && typeof got === 'object' && !Array.isArray(got)) prevRaw = got as RawRoutingCfg
    } catch { /* ignore */ }

    const incoming = Array.isArray(kickoffModes) ? kickoffModes : []
    if (prevRaw && Array.isArray(prevRaw.kickoffModes)) {
      const prevList = prevRaw.kickoffModes
      const prevOn = prevList.filter((m) => m && (m as Record<string, unknown>).enabled).length
      const nextOn = incoming.filter((m) => m && (m as Record<string, unknown>).enabled).length
      const sameOrMoreItems = incoming.length >= prevList.length
      // 条数没减少、但开启数却从有变全无 → 典型的"加载未完成"覆盖，拒绝
      if (sameOrMoreItems && prevOn > 0 && nextOn === 0) {
        orca.panels.post('routing.changed', prevRaw)
        return JSON.parse(JSON.stringify(prevRaw))
      }
    }

    const normalizedModes = normalizeKickoffModes(kickoffModes, deepBrief)
    const next: RoutingConfig = {
      roles: normalizeRoles(roles),
      presetId: presetId || 'custom',
      deepBrief: normalizedModes.some((m) => m.id === DEFAULT_DEEP_ASK_ID && m.enabled),
      kickoffModes: normalizedModes,
      updatedAt: new Date().toISOString()
    }
    // 保住一次性迁移标记，否则下次启动可能重复合并旧插件键的数据
    const prevMark = prevRaw && typeof prevRaw === 'object' && !Array.isArray(prevRaw)
      ? String((prevRaw as RawRoutingCfg).storageMigratedFrom || '').trim()
      : ''
    const payload: RawRoutingCfg = prevMark ? { ...next, storageMigratedFrom: prevMark } : next
    await orca.storage.set(STORAGE_KEY, payload)
    orca.panels.post('routing.changed', next)
    return JSON.parse(JSON.stringify(next))
  })

  orca.panels.handle('routing.reset', async () => {
    const next = await makeAdaptiveDefault()
    await orca.storage.set(STORAGE_KEY, next)
    orca.panels.post('routing.changed', next)
    return next
  })

  orca.panels.handle('clipboard.copy', async ({ text }) => {
    return writeSystemClipboard(String(text ?? ''))
  })

  const getRulesFilePath = () => {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'orca', 'plugins-data', 'local.yeye-agent-router', 'rules.json')
  }

  orca.panels.handle('rules.load', async () => {
    try {
      const fp = getRulesFilePath()
      if (fs.existsSync(fp)) {
        const arr = JSON.parse(fs.readFileSync(fp, 'utf8'))
        if (Array.isArray(arr)) return { ok: true, rules: arr }
      }
      // 兼容旧 storage.json 里的 rules_v1
      const legacy = path.join(path.dirname(fp), 'storage.json')
      if (fs.existsSync(legacy)) {
        const data = JSON.parse(fs.readFileSync(legacy, 'utf8'))
        if (Array.isArray(data?.rules_v1)) return { ok: true, rules: data.rules_v1 }
      }
      const saved = await orca.storage.get('rules_v1')
      return { ok: true, rules: Array.isArray(saved) ? saved : [] }
    } catch {
      return { ok: false, rules: [] }
    }
  })

  orca.panels.handle('rules.save', async ({ rules }) => {
    try {
      const arr = Array.isArray(rules) ? rules : []
      const fp = getRulesFilePath()
      fs.mkdirSync(path.dirname(fp), { recursive: true })
      fs.writeFileSync(fp, JSON.stringify(arr, null, 2), 'utf8')
      await orca.storage.set('rules_v1', arr).catch(() => {})
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
}
