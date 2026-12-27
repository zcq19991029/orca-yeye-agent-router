export interface RoleRoute {
  id: string
  label: string
  agent: string
  model: string
  effort: string
  scope?: string
  enabled?: boolean
}

export interface KickoffMode {
  id: string
  kind: 'builtin' | 'skill' | 'custom'
  title: string
  hint: string
  enabled: boolean
  skillSlug?: string
  promptText?: string
}

export interface LocalSkillPreview {
  slug: string
  title: string
  summary: string
  origSummary?: string
  toolTag?: string
  previewLines: string[]
  rawSnippet: string
}

export interface RoutingConfig {
  roles: RoleRoute[]
  presetId?: string
  deepBrief?: boolean
  kickoffModes?: KickoffMode[]
  updatedAt: string
}

export interface DetectedAgent {
  id: string
  name: string
  isDefault: boolean
}

export interface DetectedModel {
  id: string
  label: string
  efforts?: string[]
}

export interface HostEnvInfo {
  agents: DetectedAgent[]
  modelsByAgent: Record<string, DetectedModel[]>
  modelUnsupportedAgents?: string[]
  detectedAt: string
}

export interface UpdateItem {
  slug: string
  kind: 'skill' | 'plugin'
  title: string
  localVersion: string
  remoteVersion: string
  zipUrl: string
  hasUpdate: boolean
  sourceType?: 'community' | 'github'
  githubRepo?: string
  isGitRepo?: boolean
  remoteSha?: string
}

export interface ManagedSkillItem {
  slug: string
  title: string
  desc: string
  origDesc?: string
  toolTag?: string
  source: 'community' | 'local' | 'github'
  sourceType?: 'community' | 'github' | 'local'
  githubRepo?: string
  isGitRepo?: boolean
  localSha?: string
  remoteSha?: string
  originTag: 'orca-builtin' | 'codex-builtin' | 'antigravity-builtin' | 'plugin-core' | 'app-builtin' | 'community' | 'user'
  protected: boolean
  daysAgo: number
  localVersion: string
  remoteVersion: string
  zipUrl: string
  covMask: number
  status: 'not_installed' | 'update_available' | 'missing_targets' | 'synced'
}

export interface UpdatesCheckResult {
  ok: boolean
  localVersion?: string
  pluginUpdate: UpdateItem | null
  skillUpdates: UpdateItem[]
  skillsCatalog: ManagedSkillItem[]
  syncedAgentNames: string[]
  allDetectedNames?: string[]
  disabledTargets?: string[]
  newAgentsDetected: string[]
  totalMissingCount: number
  autoInstalledCore?: boolean
  checkedAt: string
  error?: string
}

declare module 'orca' {
  interface PluginRequests {
    'routing.get': { output: RoutingConfig }
    'routing.save': { input: { roles: RoleRoute[]; presetId?: string; deepBrief?: boolean; kickoffModes?: KickoffMode[] }; output: RoutingConfig }
    'kickoff.listSkills': { output: LocalSkillPreview[] }
    'routing.reset': { output: RoutingConfig }
    'env.detect': { output: HostEnvInfo }
    'updates.check': { output: UpdatesCheckResult }
    'updates.applySkill': {
      input: {
        slug: string
        version: string
        zipUrl: string
        sourceType?: 'community' | 'github'
        githubRepo?: string
        isGitRepo?: boolean
        remoteSha?: string
      }
      output: { ok: boolean; syncedCount?: number; error?: string }
    }
    'updates.syncSkill': { input: { slug: string }; output: { ok: boolean; syncedCount?: number; error?: string } }
    'updates.syncAllMissing': { output: { ok: boolean; fixedSkills: number; error?: string } }
    'updates.toggleTarget': { input: { name: string }; output: { ok: boolean; disabledTargets: string[] } }
    'updates.pruneDisabled': { output: { ok: boolean; removedCount: number; error?: string } }
    'updates.removeSkill': { input: { slug: string }; output: { ok: boolean; error?: string } }
    'updates.importGithub': { input: { url: string }; output: { ok: boolean; imported?: string[]; error?: string } }
    'updates.applyPlugin': { input: { slug: string; version: string; zipUrl: string }; output: { ok: boolean; approveCmd?: string; installed?: boolean; reloading?: boolean; error?: string } }
    'clipboard.copy': { input: { text: string }; output: { ok: boolean; error?: string } }
  }
  interface PluginPanelEvents {
    'routing.changed': RoutingConfig
  }
}
