(function () {
  const orcaApi = window.orca;
  const FALLBACK_AGENTS = [
    { id: 'antigravity', name: 'Antigravity', isDefault: true },
    { id: 'codex', name: 'Codex', isDefault: false },
    { id: 'dsh', name: 'DeepSeek Harness', isDefault: false }
  ];
  const EFFORT_LABELS = {
    off: 'off（无思考）',
    disabled: 'disabled（无思考）',
    minimal: 'minimal（极简）',
    low: 'low（轻量）',
    medium: 'medium（中等）',
    high: 'high（高强度）',
    xhigh: 'xhigh（极高）',
    max: 'max（最高）',
    ultra: 'ultra（极致）'
  };
  const DEFAULT_EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh'];

  const state = {
    activeTab: 'dispatch',
    seenSkillsTab: false,
    roles: [],
    presetId: 'balanced',
    deepBrief: false,
    kickoffModes: [],
    localSkills: [],
    localSkillMap: {},
    dirty: false,
    confirmReset: false,
    env: { agents: [], modelsByAgent: {}, modelUnsupportedAgents: [], detectedAt: '' },
    lastUpd: null,
    skillFilter: 'all',
    skillToolFilter: 'all',
    skillQuery: '',
    customRoles: new Set(),
    expandedRoles: new Set()
  };

  let autoSaveTimer = null;
  let isAutoSaving = false;
  const $ = (id) => document.getElementById(id);

  /* Glisse 液态玻璃：与 Orca 宿主深/浅色同步 data-theme，由 hx-glisse.js 绘 1.22px rimMap 与 SVG 折射 */
  function syncGlisseTheme() {
    const isLight = document.documentElement.classList.contains('light');
    document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
    if (window.HXGlisse && window.HXGlisse.repaintAll) window.HXGlisse.repaintAll();
  }
  syncGlisseTheme();

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function agentClass(agent) {
    const a = String(agent || '').toLowerCase();
    if (a.includes('antigravity') || a.includes('gemini')) return 'agent-gemini';
    if (a.includes('claude')) return 'agent-claude';
    if (a.includes('codex')) return 'agent-codex';
    if (a.includes('opencode')) return 'agent-opencode';
    if (a.includes('codebuddy')) return 'agent-codebuddy';
    if (a === 'dsh' || a.includes('deepseek')) return 'agent-deepseek';
    if (a.includes('trae')) return 'agent-trae';
    if (a.includes('copilot')) return 'agent-copilot';
    if (a.includes('kimi')) return 'agent-kimi';
    return 'agent-other';
  }

  function getAgentOptions(currentAgent) {
    const list = state.env.agents.length > 0 ? state.env.agents : FALLBACK_AGENTS;
    const opts = list.map((a) => ({
      value: a.id,
      label: a.isDefault ? `${a.name}（本机默认）` : a.name
    }));
    if (currentAgent && !opts.some((o) => o.value === currentAgent)) {
      opts.push({ value: currentAgent, label: `${currentAgent}（未检测到）` });
    }
    return opts;
  }

  function getDetectedModels(agent) {
    const raw = state.env.modelsByAgent[agent];
    if (Array.isArray(raw) && raw.length > 0) return raw;
    if (agent === 'antigravity') {
      return [
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
        { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
        { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
        { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
        { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] }
      ];
    }
    return [];
  }

  function getModelOptions(agent) {
    const detected = getDetectedModels(agent);
    return [
      ...detected.map((m) => ({ value: m.id, label: m.label || m.id })),
      { value: '__custom__', label: '自定义模型名…' }
    ];
  }

  function isEffortUnsupported(agent, modelId) {
    const id = String(modelId || '').trim();
    if (!id) return false;
    const detected = getDetectedModels(agent);
    const found = detected.find((m) => m.id === id);
    return !!(found && (!Array.isArray(found.efforts) || found.efforts.length === 0));
  }

  function getEffortOptions(agent, modelId) {
    if (isEffortUnsupported(agent, modelId)) {
      return [{ value: 'auto', label: '不指定' }];
    }
    const detected = getDetectedModels(agent);
    const found = detected.find((m) => m.id === modelId);
    const levels = found && Array.isArray(found.efforts) && found.efforts.length > 0
      ? found.efforts
      : DEFAULT_EFFORTS;
    return [
      { value: 'auto', label: '不指定' },
      ...levels.map((lv) => ({ value: lv, label: EFFORT_LABELS[lv] || lv }))
    ];
  }

  function pickConcreteModel(agent, prefer) {
    const list = getDetectedModels(agent);
    if (list.length === 0) return '';
    if (prefer === 'fast') {
      const hit = list.find((m) => /flash|mini|luna|hydrogen|haiku|lite/i.test(m.id));
      if (hit) return hit.id;
    }
    if (prefer === 'pro') {
      const hit = list.find((m) => /neon|pro|astra|sol|sonnet|reasoner/i.test(m.id));
      if (hit) return hit.id;
    }
    return list[0].id;
  }

  function buildAdaptivePresets() {
    const list = state.env.agents.length > 0 ? state.env.agents : FALLBACK_AGENTS;
    const ids = list.map((a) => a.id);
    const primary = (list.find((a) => a.isDefault) || list[0] || FALLBACK_AGENTS[0]).id;
    const coder = ids.includes('codex') ? 'codex' : ids.includes('claude') ? 'claude' : primary;
    const liteAgent = ids.includes('codebuddy')
      ? 'codebuddy'
      : ids.includes('dsh')
        ? 'dsh'
        : ids.includes('copilot')
          ? 'copilot'
          : ids.includes('opencode')
            ? 'opencode'
            : primary;
    const effOf = (agent, level) => (agent === 'opencode' ? 'auto' : level);

    const primaryPro = pickConcreteModel(primary, 'pro') || 'gemini-4-neon';
    const coderPro = pickConcreteModel(coder, 'pro') || 'gpt-6.3-astra';
    const liteFast = pickConcreteModel(liteAgent, 'fast') || 'deepseek-v4-flash';
    const liteEff = liteAgent === 'dsh' ? 'off' : 'auto';

    return [
      {
        id: 'balanced',
        label: '能力均衡',
        desc: '架构/UI审美/后端走强模型，简单业务低思考，验收执行走轻量',
        roles: [
          { id: 'complex', label: '复杂任务 / 架构复核', agent: primary, model: primaryPro, effort: effOf(primary, 'medium'), scope: '架构设计、跨模块复杂排错、方案评审', enabled: true },
          { id: 'ui_design', label: 'UI 审美 / 生图 / 视觉复刻', agent: coder, model: coderPro, effort: effOf(coder, 'medium'), scope: 'UI 设计与审美调整、配色排版微动效、生图及视觉复刻（先 Codex 生图，Codex/Antigravity 复刻；禁止降级）', enabled: true },
          { id: 'backend', label: '后端核心 / 接口与数据', agent: coder, model: coderPro, effort: effOf(coder, 'medium'), scope: '后端业务逻辑、API 接口、数据库与状态机实现', enabled: true },
          { id: 'medium', label: '简单业务实现', agent: primary, model: primaryPro, effort: effOf(primary, 'low'), scope: '逻辑清晰的单点功能补齐、常规小需求（不含视觉审美）', enabled: true },
          { id: 'light', label: '验收测试 / 机械执行', agent: liteAgent, model: liteFast, effort: liteEff, scope: '无需思考、代码检索、机械替换、跑测试、简单验收与命令执行', enabled: true }
        ]
      },
      {
        id: 'turbo',
        label: '高配冲刺',
        desc: '全线高推理，适合大型重构与高难度视觉攻坚',
        roles: [
          { id: 'complex', label: '复杂任务 / 架构复核', agent: primary, model: primaryPro, effort: effOf(primary, 'high'), scope: '架构设计、跨模块复杂排错、方案评审', enabled: true },
          { id: 'ui_design', label: 'UI 审美 / 生图 / 视觉复刻', agent: coder, model: coderPro, effort: effOf(coder, 'high'), scope: 'UI 设计与审美调整、配色排版微动效、生图及视觉复刻（先 Codex 生图，Codex/Antigravity 复刻；禁止降级）', enabled: true },
          { id: 'backend', label: '后端核心 / 接口与数据', agent: coder, model: coderPro, effort: effOf(coder, 'high'), scope: '后端业务逻辑、API 接口、数据库与状态机实现', enabled: true },
          { id: 'medium', label: '简单业务实现', agent: primary, model: primaryPro, effort: effOf(primary, 'medium'), scope: '逻辑清晰的单点功能补齐、常规小需求（不含视觉审美）', enabled: true },
          { id: 'light', label: '验收测试 / 机械执行', agent: liteAgent, model: liteFast, effort: liteEff, scope: '无需思考、代码检索、机械替换、跑测试、简单验收与命令执行', enabled: true }
        ]
      },
      {
        id: 'economy',
        label: '极省 Token',
        desc: '仅保留 UI 审美与核心架构强模型，其余下沉轻量',
        roles: [
          { id: 'complex', label: '复杂任务 / 架构复核', agent: primary, model: primaryPro, effort: effOf(primary, 'low'), scope: '架构设计、跨模块复杂排错、方案评审', enabled: true },
          { id: 'ui_design', label: 'UI 审美 / 生图 / 视觉复刻', agent: coder, model: coderPro, effort: effOf(coder, 'low'), scope: 'UI 设计与审美调整、配色排版微动效、生图及视觉复刻（禁止降级）', enabled: true },
          { id: 'backend', label: '后端核心 / 接口与数据', agent: coder, model: coderPro, effort: effOf(coder, 'low'), scope: '后端业务逻辑、API 接口、数据库与状态机实现', enabled: true },
          { id: 'medium', label: '简单业务实现', agent: liteAgent, model: liteFast, effort: liteEff, scope: '逻辑清晰的单点功能补齐、常规小需求（不含视觉审美）', enabled: true },
          { id: 'light', label: '验收测试 / 机械执行', agent: liteAgent, model: liteFast, effort: liteEff, scope: '无需思考、代码检索、机械替换、跑测试、简单验收与命令执行', enabled: true }
        ]
      }
    ];
  }

  const DEFAULT_DEEP_ASK_ID = 'builtin_orca_deep_ask';
  const DEEP_ASK_RULES = [
    '目标定得有点“妄想”，不要最小改动、不要打补丁式的方案；',
    '开始前，先用你自己的话复述我的目标和我要解决的问题，先别执行；',
    '每次只问我一个问题，挖出我没说的：我怎么做决定、从哪拿信息、怎么检查结果；',
    '如果我表达不清，先给我 8-12 个这个领域专家会用的专业词，再用专业语言重写需求；',
    '让任务更深而不是更大，说出顶级专家会做而我没问的事，该看的一手材料、具体方法工具、能证明结果正确的客观证据；',
    '所有结论都要实证，给我可以检验的证据，而不是只说“已完成”；未实测的项必须显式标注 [未验证]。'
  ];

  function ensureKickoffModes(raw, legacyDeepBrief) {
    const list = Array.isArray(raw) ? raw : [];
    const out = [];
    const seen = new Set();
    let hasBuiltin = false;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      if (!id || seen.has(id)) continue;
      const kind = item.kind === 'builtin' || item.kind === 'skill' || item.kind === 'custom' ? item.kind : 'custom';
      if (id === DEFAULT_DEEP_ASK_ID || (kind === 'builtin' && item.skillSlug === 'orca-deep-ask')) {
        hasBuiltin = true;
        seen.add(DEFAULT_DEEP_ASK_ID);
        out.push({
          id: DEFAULT_DEEP_ASK_ID,
          kind: 'builtin',
          title: '开局先做深度追问',
          hint: '先复述、每次只问 1 题、8-12 专业词重写、实证交付',
          enabled: Boolean(item.enabled),
          skillSlug: 'orca-deep-ask'
        });
        continue;
      }
      seen.add(id);
      out.push({
        id,
        kind,
        title: String(item.title || '').trim() || (kind === 'skill' ? String(item.skillSlug || '未命名 Skill') : '自定义模式'),
        hint: String(item.hint || '').trim(),
        enabled: Boolean(item.enabled),
        ...(item.skillSlug ? { skillSlug: String(item.skillSlug).trim() } : {}),
        ...(item.promptText !== undefined ? { promptText: String(item.promptText) } : {})
      });
    }
    if (!hasBuiltin) {
      out.unshift({
        id: DEFAULT_DEEP_ASK_ID,
        kind: 'builtin',
        title: '开局先做深度追问',
        hint: '先复述、每次只问 1 题、8-12 专业词重写、实证交付',
        enabled: Boolean(legacyDeepBrief),
        skillSlug: 'orca-deep-ask'
      });
    }
    return out;
  }

  function getModePreviewData(mode, skillMap) {
    const map = skillMap || state.localSkillMap || {};
    if (mode.kind === 'builtin' && mode.skillSlug === 'orca-deep-ask') {
      const live = map['orca-deep-ask'];
      const lines = (live && Array.isArray(live.previewLines) && live.previewLines.length >= 6)
        ? live.previewLines.slice(0, 6)
        : DEEP_ASK_RULES;
      return { header: '$orca-deep-ask · 完整 6 条开局约束', type: 'list', lines };
    }
    if (mode.kind === 'skill') {
      const slug = mode.skillSlug || '';
      const live = map[slug];
      if (live && Array.isArray(live.previewLines) && live.previewLines.length) {
        return { header: `$${slug} · 实时读取 SKILL.md`, type: 'list', lines: live.previewLines };
      }
      return {
        header: `$${slug} · 已挂载本地 Skill`,
        type: 'text',
        text: mode.hint || '开启后将注入该 Skill 调用指令，由 Agent 读取完整 SKILL.md 执行。'
      };
    }
    return {
      header: `${mode.title} · 自定义开局提示词`,
      type: 'text',
      text: String(mode.promptText || '').trim() || '（尚未填写提示词正文，点击“编辑”补充）'
    };
  }

  // 手动复制与协作对话使用同一份策略和角色分工。
  function composeMultiAgentBrief() {
    return control('brief', sharedSettings());
  }

  function sharedSettings() {
    return {
      roles: state.roles.filter(r=>r && r.enabled !== false),
      policy: { economy: budgetMode.checked, parallel: Number(budgetLimit.value) },
      limit: limitInput.valueAsNumber
    };
  }

  /** 单条提示词 / 单条 Skill 的独立复制文本（与「多Agent协作指令」无关） */
  function composePrompt(opts) {
    const kickoffModes = (opts && Array.isArray(opts.kickoffModes) ? opts.kickoffModes : state.kickoffModes).filter((m) => m && m.enabled);
    const skillMap = (opts && opts.skillMap) || state.localSkillMap || {};
    const lines = [];
    for (const m of kickoffModes) {
      if (m.kind === 'builtin' && m.skillSlug === 'orca-deep-ask') {
        const pv = getModePreviewData(m, skillMap);
        const rules = pv.type === 'list' ? pv.lines : DEEP_ASK_RULES;
        lines.push(
          '$orca-deep-ask',
          '【开局硬门控：先完整执行 $orca-deep-ask 六条铁律，在获得我明确确认前，严禁写代码、严禁建 Run 或启动任何子代理（若我明确说“直接做”则跳过门控）】',
          ...rules.map((rule, i) => `${i + 1}. ${rule}`)
        );
      } else if (m.kind === 'skill' && m.skillSlug) {
        const live = skillMap[m.skillSlug];
        lines.push(`$${m.skillSlug}`);
        if (live && live.rawSnippet) {
          lines.push(`【挂载模式：${m.title}（严格遵循 $${m.skillSlug}）】`, live.rawSnippet);
        } else if (m.hint) {
          lines.push(`【挂载模式：${m.title}】${m.hint}`);
        }
      } else if (m.kind === 'custom') {
        const body = String(m.promptText || '').trim();
        if (body) lines.push(`【开局模式：${m.title}】`, body);
      }
      lines.push('');
    }
    return lines.join('\n').trim();
  }

  function buildPrompt() {
    return composeMultiAgentBrief();
  }

  window.__yeyePromptComposer = { composePrompt, composeMultiAgentBrief, getModePreviewData, DEEP_ASK_RULES };


  function flashButton(btn, labelText, stateClass) {
    const lbl = btn.querySelector('.btn-label');
    if (!lbl) return;
    // 检查更新按钮的状态由 syncCheckBtnState 统一管理，不能在这里覆盖它的 origLabel，
    // 否则「待更新 (N)」会被重置回「检查更新」。
    if (!btn.dataset.origLabel) btn.dataset.origLabel = lbl.textContent;
    clearTimeout(Number(btn.dataset.timer || 0));
    lbl.textContent = labelText;
    btn.classList.remove('state-ok', 'state-danger', 'state-update');
    if (stateClass) btn.classList.add(stateClass);
    const t = setTimeout(() => {
      lbl.textContent = btn.dataset.origLabel;
      btn.classList.remove('state-ok', 'state-danger');
      // 复位时按最新数据重建按钮态：有剩余更新项要保持在「待更新」，不要退回「检查更新」
      if (btn.dataset.updReady === '1') btn.classList.add('state-update');
      syncHeaderButtons();
    }, 2100);
    btn.dataset.timer = String(t);
  }

  function syncHeaderButtons() {
    const scanBtn = $('scanBtn');
    if (!scanBtn) return;
    const aCnt = state.env.agents.length;
    const cCnt = (state.env.modelsByAgent.codex || []).length;
    const dCnt = (state.env.modelsByAgent.dsh || []).length;
    const oCnt = (state.env.modelsByAgent.opencode || []).length;
    const parts = [];
    if (aCnt) parts.push(`${aCnt} 个 Agent`);
    if (cCnt) parts.push(`Codex ${cCnt} 个模型`);
    if (dCnt) parts.push(`DeepSeek Harness ${dCnt} 个模型`);
    if (oCnt) parts.push(`OpenCode ${oCnt} 个模型`);
    const sCnt = Array.isArray(state.localSkills) ? state.localSkills.length : 0;
    if (sCnt) parts.push(`本地 Skill ${sCnt} 个`);
    scanBtn.title = parts.length
      ? `已自动探测：${parts.join(' · ')}（点击重扫本机 Agent：重新识别本机已安装的 Agent 与可用模型，更新下方分工卡片的可选项）`
      : '重新识别本机已安装的 Agent 与可用模型，更新下方分工卡片的可选项';
  }

  function formatRoleBrief(r) {
    const modelId = String(r.model || '').trim();
    if (!modelId) return '未指定模型';
    const detected = getDetectedModels(r.agent);
    const found = detected.find((m) => m.id === modelId);
    let modelLabel = found && found.label ? found.label : modelId;
    if (/^(auto|default)$/i.test(modelLabel.trim())) {
      const ag = (state.env.agents || []).find((a) => a.id === r.agent);
      const prefix = ag && ag.name ? ag.name.replace(/^GitHub\s+/i, '') : String(r.agent || '').trim();
      if (prefix) modelLabel = `${prefix} ${modelLabel}`;
    }
    const effStr = r.effort && r.effort !== 'auto' && !isEffortUnsupported(r.agent, r.model) ? ` · ${r.effort}` : '';
    return `${modelLabel}${effStr}`;
  }

  function renderRoles() {
    const container = $('rolesList');
    container.innerHTML = state.roles
      .map((r) => {
        const isOn = r.enabled !== false;
        const isOC = r.agent === 'opencode';
        const isExpanded = state.expandedRoles.has(r.id);

        const agentOpts = getAgentOptions(r.agent);
        const isModelUnsupported =
          Array.isArray(state.env.modelUnsupportedAgents) &&
          state.env.modelUnsupportedAgents.includes(r.agent);
        const modelOpts = getModelOptions(r.agent);
        const isKnownModel = modelOpts.some((o) => o.value === r.model && o.value !== '__custom__');
        const showCustom = !isModelUnsupported && (state.customRoles.has(r.id) || !isKnownModel);
        const selectedModelOpt = showCustom ? '__custom__' : r.model;
        const effortUnsupported = isEffortUnsupported(r.agent, r.model);
        const effortOpts = getEffortOptions(r.agent, r.model);
        const brief = isModelUnsupported && !r.model ? '该 Agent 不支持启动时指定模型' : formatRoleBrief(r);

        return (
          `<article class="role-card lg-glass is-sortable${isOn ? '' : ' paused'}${isExpanded ? ' expanded' : ''}" data-role="${esc(r.id)}">` +
            `<div class="role-top" data-toggle-expand="${esc(r.id)}" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}">` +
              `<button type="button" class="role-drag-handle" data-rdrag="${esc(r.id)}" title="拖动排序" aria-label="拖动排序">⠿</button>` +
              `<div class="role-left">` +
                `<div class="role-head-row">` +
                  `<span class="role-name">${esc(r.label || '未命名任务')}</span>` +
                  `<span class="agent-pill ${agentClass(r.agent)}">${esc(r.agent)}</span>` +
                `</div>` +
                `<div class="role-brief" title="${esc(brief)}">${esc(brief)}</div>` +
              `</div>` +
              `<div class="role-right">` +
                `<span class="role-chev" aria-hidden="true">▾</span>` +
                `<label class="switch" title="${isOn ? '点击暂停该角色' : '点击启用该角色'}">` +
                  `<input type="checkbox" data-toggle="${esc(r.id)}" ${isOn ? 'checked' : ''}>` +
                  `<span class="switch-track"></span>` +
                `</label>` +
              `</div>` +
            `</div>` +
            (isExpanded
              ? `<div class="role-form">` +
                  `<div class="field">` +
                    `<label>任务名称（拖拽卡片可调优先级）</label>` +
                    `<input class="role-input" type="text" data-field="label" data-id="${esc(r.id)}" value="${esc(r.label)}" placeholder="例如：UI 审美 / 生图 / 后端核心">` +
                  `</div>` +
                  `<div class="field">` +
                    `<label>触发边界 / 派单说明（选填）</label>` +
                    `<input class="role-input" type="text" data-field="scope" data-id="${esc(r.id)}" value="${esc(r.scope || '')}" placeholder="例如：配色排版微动效、生图及视觉复刻一律走此档，禁止降级" ${isOn ? '' : 'disabled'}>` +
                  `</div>` +
                  `<div class="field">` +
                    `<label>Agent（自动探测本机）</label>` +
                    `<select class="role-select" data-field="agent" data-id="${esc(r.id)}" ${isOn ? '' : 'disabled'}>` +
                      agentOpts.map((o) => `<option value="${esc(o.value)}" ${o.value === r.agent ? 'selected' : ''}>${esc(o.label)}</option>`).join('') +
                    `</select>` +
                  `</div>` +
                  `<div class="field">` +
                    `<label>模型</label>` +
                    (isModelUnsupported
                      ? `<input class="role-input" type="text" value="该 Agent 不支持启动时指定模型" disabled>`
                      : `<select class="role-select" data-field="modelPreset" data-id="${esc(r.id)}" ${isOn ? '' : 'disabled'}>` +
                          modelOpts.map((o) => `<option value="${esc(o.value)}" ${o.value === selectedModelOpt ? 'selected' : ''}>${esc(o.label)}</option>`).join('') +
                        `</select>`) +
                  `</div>` +
                  (showCustom
                    ? `<div class="field">` +
                        `<label>自定义模型 ID</label>` +
                        `<input class="role-input" type="text" data-field="modelCustom" data-id="${esc(r.id)}" value="${esc(r.model)}" placeholder="输入 provider/model 或模型 ID" ${isOn ? '' : 'disabled'}>` +
                      `</div>`
                    : '') +
                  `<div class="field">` +
                    `<label>${isOC ? '思考强度（OpenCode --variant）' : '思考强度（Orca 原生 --effort）'}</label>` +
                    (effortUnsupported
                      ? `<input class="role-input" type="text" value="该模型不支持指定思考强度" disabled>`
                      : `<select class="role-select" data-field="effort" data-id="${esc(r.id)}" ${isOn ? '' : 'disabled'}>` +
                          effortOpts.map((o) => `<option value="${esc(o.value)}" ${o.value === (r.effort || 'auto') ? 'selected' : ''}>${esc(o.label)}</option>`).join('') +
                        `</select>`) +
                  `</div>` +
                  `<div class="role-card-actions">` +
                    `<button type="button" class="btn btn-sm btn-danger-ghost" data-delete-role="${esc(r.id)}">删除任务</button>` +
                  `</div>` +
                `</div>`
              : '') +
          `</article>`
        );
      })
      .join('');
    if (window.HXGlisse && window.HXGlisse.scan) {
      requestAnimationFrame(() => window.HXGlisse.scan(container));
    }
  }


  function renderAll() {
    syncHeaderButtons();
    renderRoles();
  }

  function applyConfig(cfg) {
    state.roles = (cfg.roles || [])
      .filter((r) => r && r.id !== 'coordinator')
      .map((r) => {
        let model = String(r.model || '').trim();
        if (!model || model === 'default') {
          model = pickConcreteModel(r.agent, r.id === 'light' ? 'fast' : 'pro') || model;
        }
        return {
          ...r,
          model,
          effort: r.effort || 'auto',
          enabled: r.enabled !== false
        };
      });
    state.presetId = cfg.presetId || 'custom';
    state.kickoffModes = ensureKickoffModes(cfg.kickoffModes, cfg.deepBrief);
    state.deepBrief = state.kickoffModes.some((m) => m.id === DEFAULT_DEEP_ASK_ID && m.enabled);
    state.dirty = false;
    state.confirmReset = false;
    state.customRoles.clear();
    renderKickoffModes();
    renderAll();
  }

  const SKILL_ZH_META = {
    'yeye-mobile-emulator-verify': {
      title: '手机模拟器验收',
      hint: 'Android Chrome 真触控、横竖屏与物理截图目视验收'
    },
    'orca-computer-use': {
      title: '后台操控桌面软件',
      hint: '后台驱动本机窗口/浏览器 GUI 操作，不抢键鼠'
    },
    'yeye-e2e-verify': {
      title: '全角色真实验收',
      hint: '5 级角色 6 专用号（devtest/admintest/ceshi/2026990001&2026990002/othertest）线上闭环与越权验收'
    }
  };

  function modesByKind(kind) {
    return state.kickoffModes.filter((m) => {
      if (!m) return false;
      if (kind === 'prompt') return m.kind === 'custom';
      return m.kind === 'skill' || m.kind === 'builtin';
    });
  }

  function kickoffItemHtml(m, opts) {
    // showSwitch=false 用于「挂载提示词」：提示词不被任何批量指令消费，开关没有意义，故不渲染
    const showSwitch = !opts || opts.showSwitch !== false;
    const showDragHandle = !!(opts && opts.draggable) && (m.kind === 'skill' || m.kind === 'builtin');
    const dragHandleHtml = showDragHandle
      ? `<button type="button" class="kickoff-drag-handle" data-kdrag="${esc(m.id)}" title="拖动排序" aria-label="拖动排序">⠿</button>`
      : '';
    const tagHtml = m.kind === 'builtin'
      ? `<span class="kickoff-tag tag-skill">$orca-deep-ask</span>`
      : m.kind === 'skill'
        ? `<span class="kickoff-tag tag-skill">$${esc(m.skillSlug || '')}</span>`
        : `<span class="kickoff-tag">自定义</span>`;
    const copyBtnHtml = `<button type="button" class="kickoff-act-btn kickoff-copy-btn" data-kact="copy" data-kid="${esc(m.id)}" title="单独复制该条提示词">复制</button>`;
    const actionsHtml = copyBtnHtml + (m.kind === 'builtin'
      ? `<span class="kickoff-act-btn kickoff-act-spacer" aria-hidden="true">删</span>`
      : (m.kind === 'custom' ? `<button type="button" class="kickoff-act-btn" data-kact="edit" data-kid="${esc(m.id)}">编辑</button>` : '') +
        `<button type="button" class="kickoff-act-btn" data-kact="del" data-kid="${esc(m.id)}">删</button>`);
    const switchHtml = showSwitch
      ? `<label class="switch" aria-label="开关：${esc(m.title)}">` +
          `<input type="checkbox" data-ktoggle="${esc(m.id)}"${m.enabled ? ' checked' : ''}>` +
          `<span class="switch-track"></span>` +
        `</label>`
      : '';
    return (
      `<div class="kickoff-item${showSwitch && m.enabled ? ' is-on' : ''}${showDragHandle ? ' is-sortable' : ''}" data-kid="${esc(m.id)}" data-kind="${esc(m.kind || '')}">` +
        dragHandleHtml +
        `<div class="kickoff-copy">` +
          `<div class="kickoff-title-row">` +
            `<span class="kickoff-title" data-ktitle="${esc(m.id)}" title="双击修改显示名称">${esc(m.title)}</span>` +
            tagHtml +
          `</div>` +
          (m.hint ? `<span class="kickoff-hint">${esc(m.hint)}</span>` : '') +
        `</div>` +
        `<div class="kickoff-right">` +
          actionsHtml +
          switchHtml +
        `</div>` +
      `</div>`
    );
  }

  function renderKickoffModes() {
    const box = $('kickoffList');
    if (!box) return;
    let migrated = false;
    state.kickoffModes = state.kickoffModes.map((m) => {
      if (m.kind === 'skill' && m.skillSlug && SKILL_ZH_META[m.skillSlug]) {
        const zh = SKILL_ZH_META[m.skillSlug];
        if (!m.title || m.title === m.skillSlug) {
          migrated = true;
          return { ...m, title: zh.title, hint: zh.hint };
        }
      }
      return m;
    });
    if (migrated) scheduleAutoSave();

    // 方框一：挂载提示词 —— 只放自定义提示词，不带开关（提示词不会被任何批量指令消费）
    const prompts = modesByKind('prompt');
    box.innerHTML = prompts.map((m) => kickoffItemHtml(m, { showSwitch: false })).join('');
    const emptyTip = $('promptEmptyTip');
    if (emptyTip) emptyTip.hidden = prompts.length > 0;

    // 方框三：挂载 Skill —— 只放 Skill（含内置），开关保持不变
    const skillBox = $('skillMountList');
    if (skillBox) {
      const skills = modesByKind('skill');
      skillBox.innerHTML = skills.length
        ? skills.map((m) => kickoffItemHtml(m, { showSwitch: true, draggable: true })).join('')
        : '<p class="zone-empty-tip">还没有挂载 Skill。点「挂载 Skills」从本机已安装的 Skill 里挑一个。</p>';
    }
    syncUseSkillsBtn();
  }

  /** 「使用下面的 Skills」按钮：显示当前已开启（开关打开）的 Skill 个数 */
  function syncUseSkillsBtn() {
    const btn = $('useSkillsBtn');
    if (!btn) return;
    const on = modesByKind('skill').filter((m) => m.enabled);
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = on.length ? `使用下面的 Skills (${on.length})` : '使用下面的 Skills';
    btn.disabled = on.length === 0;
    btn.title = on.length
      ? `复制当前已开启的 ${on.length} 个 Skill 调用清单`
      : '下方没有打开开关的 Skill';
  }

  function updateRole(id, patch, reRender = true) {
    state.roles = state.roles.map((r) => {
      if (r.id !== id) return r;
      const next = { ...r, ...patch };
      if (patch.agent && patch.agent !== r.agent) {
        if (!patch.model) {
          next.model = pickConcreteModel(patch.agent, id === 'light' ? 'fast' : 'pro');
          state.customRoles.delete(id);
        }
      }
      if (next.effort && next.effort !== 'auto') {
        const allowed = getEffortOptions(next.agent, next.model).map((o) => o.value);
        if (!allowed.includes(next.effort)) next.effort = allowed.includes('high') ? 'high' : 'auto';
      }
      return next;
    });
    state.presetId = 'custom';
    state.dirty = true;
    state.confirmReset = false;
    if (reRender) renderAll();
    else {
      syncHeaderButtons();
    }
    scheduleAutoSave();
  }

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(async () => {
      state.deepBrief = state.kickoffModes.some((m) => m.id === DEFAULT_DEEP_ASK_ID && m.enabled);
      const payload = {
        roles: state.roles,
        presetId: state.presetId,
        deepBrief: state.deepBrief,
        kickoffModes: state.kickoffModes
      };
      writeCache(CACHE_CFG_KEY, payload);
      if (!orcaApi || !orcaApi.plugin) return;
      isAutoSaving = true;
      try {
        const saved = await orcaApi.plugin.request('routing.save', payload);
        if (saved && Array.isArray(saved.roles)) {
          writeCache(CACHE_CFG_KEY, saved);
        }
        state.dirty = false;
      } catch {
        // 静默自动保存，不打断用户操作
      } finally {
        isAutoSaving = false;
      }
    }, 300);
  }

  $('rolesList').addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('input[data-toggle]')) {
      updateRole(t.getAttribute('data-toggle'), { enabled: t.checked });
      return;
    }
    const field = t.getAttribute('data-field');
    const id = t.getAttribute('data-id');
    if (!field || !id) return;

    if (field === 'agent') {
      updateRole(id, { agent: t.value });
    } else if (field === 'modelPreset') {
      if (t.value === '__custom__') {
        state.customRoles.add(id);
        renderRoles();
        const inp = $('rolesList').querySelector(`input[data-field="modelCustom"][data-id="${id}"]`);
        if (inp) inp.focus();
      } else {
        state.customRoles.delete(id);
        updateRole(id, { model: t.value });
      }
    } else if (field === 'effort') {
      updateRole(id, { effort: t.value });
    }
  });

  $('rolesList').addEventListener('click', (e) => {
    const delBtn = e.target.closest('button[data-delete-role]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-delete-role');
      state.roles = state.roles.filter((r) => r.id !== id);
      state.expandedRoles.delete(id);
      state.customRoles.delete(id);
      state.presetId = 'custom';
      state.dirty = true;
      renderAll();
      scheduleAutoSave();
      return;
    }
    if (e.target.closest('.switch') || e.target.closest('.role-drag-handle')) return;
    const head = e.target.closest('.role-top[data-toggle-expand]');
    if (!head) return;
    const id = head.getAttribute('data-toggle-expand');
    if (state.expandedRoles.has(id)) state.expandedRoles.delete(id);
    else state.expandedRoles.add(id);
    renderRoles();
  });

  $('rolesList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.switch') || e.target.closest('.role-drag-handle')) return;
    const head = e.target.closest('.role-top[data-toggle-expand]');
    if (!head || e.target !== head) return;
    e.preventDefault();
    const id = head.getAttribute('data-toggle-expand');
    if (state.expandedRoles.has(id)) state.expandedRoles.delete(id);
    else state.expandedRoles.add(id);
    renderRoles();
  });

  // 多 Agent 任务拆分卡片拖动排序
  (function initRoleDragSort() {
    const list = $('rolesList');
    if (!list) return;
    let dragId = null;
    let pointerId = null;
    let draggingCard = null;
    let targetCard = null;
    let placeAfter = false;

    const clearTarget = () => {
      if (targetCard) targetCard.classList.remove('drop-before', 'drop-after');
      targetCard = null;
      placeAfter = false;
    };
    const applyRoleOrder = (fromId, toId, after) => {
      const fromIdx = state.roles.findIndex((r) => r && r.id === fromId);
      if (fromIdx < 0) return false;
      const next = state.roles.filter((r) => !r || r.id !== fromId);
      const toIdx = next.findIndex((r) => r && r.id === toId);
      if (toIdx < 0) return false;
      next.splice(toIdx + (after ? 1 : 0), 0, state.roles[fromIdx]);
      if (next.every((r, i) => r && state.roles[i] && r.id === state.roles[i].id)) return false;
      state.roles = next;
      return true;
    };
    const onMove = (e) => {
      if (pointerId !== null && e.pointerId !== pointerId) return;
      if (e.cancelable) e.preventDefault();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const card = el && el.closest ? el.closest('.role-card.is-sortable') : null;
      if (!card || !list.contains(card) || card.dataset.role === dragId) return;
      const rect = card.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      if (targetCard === card && placeAfter === after) return;
      clearTarget();
      targetCard = card;
      placeAfter = after;
      card.classList.add(after ? 'drop-after' : 'drop-before');
    };
    const cleanup = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      clearTarget();
      if (draggingCard) draggingCard.classList.remove('is-dragging');
      draggingCard = null;
      dragId = null;
      pointerId = null;
    };
    const onUp = (e) => {
      if (pointerId !== null && e.pointerId !== pointerId) return;
      const fromId = dragId;
      const toId = targetCard ? targetCard.dataset.role : '';
      const after = placeAfter;
      cleanup();
      if (fromId && toId && applyRoleOrder(fromId, toId, after)) {
        state.dirty = true;
        renderRoles();
        scheduleAutoSave();
      }
    };
    const onCancel = () => cleanup();

    list.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest ? e.target.closest('.role-drag-handle') : null;
      if (!handle || !list.contains(handle)) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const card = handle.closest('.role-card.is-sortable');
      if (!card || !card.dataset.role) return;
      e.preventDefault();
      dragId = card.dataset.role;
      pointerId = e.pointerId;
      draggingCard = card;
      card.classList.add('is-dragging');
      document.addEventListener('pointermove', onMove, { passive: false });
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
    });
  })();

  $('rolesList').addEventListener('input', (e) => {
    const t = e.target;
    const field = t.getAttribute('data-field');
    const id = t.getAttribute('data-id');
    if (!field || !id) return;
    if (field === 'label') {
      updateRole(id, { label: t.value }, false);
      const card = t.closest('.role-card');
      const nameEl = card && card.querySelector('.role-name');
      if (nameEl) nameEl.textContent = t.value || '未命名任务';
    } else if (field === 'scope') {
      updateRole(id, { scope: t.value }, false);
    } else if (field === 'modelCustom') {
      updateRole(id, { model: t.value }, false);
      const card = t.closest('.role-card');
      const briefEl = card && card.querySelector('.role-brief');
      const r = state.roles.find((x) => x.id === id);
      if (briefEl && r) {
        const b = formatRoleBrief(r);
        briefEl.textContent = b;
        briefEl.title = b;
      }
    }
  });

  if ($('addRoleBtn')) {
    $('addRoleBtn').addEventListener('click', () => {
      const list = state.env.agents.length > 0 ? state.env.agents : FALLBACK_AGENTS;
      const defaultAgent = (list.find((a) => a.isDefault) || list[0] || FALLBACK_AGENTS[0]).id;
      const defaultModel = pickConcreteModel(defaultAgent, 'pro');
      const id = 'custom_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      state.roles.push({
        id,
        label: '自定义任务',
        agent: defaultAgent,
        model: defaultModel,
        effort: defaultAgent === 'opencode' ? 'auto' : 'high',
        scope: '',
        enabled: true
      });
      state.expandedRoles.add(id);
      state.presetId = 'custom';
      state.dirty = true;
      renderAll();
      scheduleAutoSave();
      const inp = $('rolesList').querySelector(`input[data-field="label"][data-id="${id}"]`);
      if (inp) {
        inp.focus();
        inp.select();
      }
    });
  }

  /* 双轨开局模式交互：开关、挂载本地 Skill、新建/编辑/双击确认删除自定义模式 */
  async function loadLocalSkillPreviews() {
    if (!orcaApi || !orcaApi.plugin) return;
    try {
      const list = await orcaApi.plugin.request('kickoff.listSkills');
      if (Array.isArray(list)) {
        state.localSkills = list;
        const map = {};
        for (const s of list) {
          if (s && s.slug) map[s.slug] = s;
        }
        state.localSkillMap = map;
        renderSkillPicker();
      }
    } catch { /* ignore */ }
  }

  function renderSkillPicker() {
    const box = $('kickoffSkillPicker');
    if (!box) return;
    const q = String(($('kickoffSkillSearch') && $('kickoffSkillSearch').value) || '').trim().toLowerCase();
    const mounted = new Set(state.kickoffModes.map((m) => m.skillSlug).filter(Boolean));
    const all = state.localSkills.filter((s) => s && s.slug);
    const hit = (s) => !q || s.slug.toLowerCase().includes(q) || String(s.title || '').toLowerCase().includes(q);
    const list = all.filter((s) => !mounted.has(s.slug) && hit(s));
    // 已挂载但同样命中搜索词的项：不重复列出来，但要告诉用户「它们在上面」，否则会被当成索引缺失
    const mountedHits = q ? all.filter((s) => mounted.has(s.slug) && hit(s)) : [];
    const totalAvail = all.filter((s) => !mounted.has(s.slug)).length;
    const searchInp = $('kickoffSkillSearch');
    if (searchInp) {
      searchInp.placeholder = totalAvail > 0
        ? `搜索本机 Skill 挂载（共 ${totalAvail} 项可选 · 不含已挂载）…`
        : '搜索本机已安装 Skill 挂载为开局模式…';
    }
    const hint = (text) => `<div class="kickoff-hint mount-picker-hint">${esc(text)}</div>`;
    if (!list.length) {
      if (!all.length) { box.innerHTML = hint('正在探测本机 Skill…'); return; }
      if (mountedHits.length) {
        // ① 搜到的都被挂载了：不是没搜到，而是已经在上方开关列表里
        box.innerHTML = hint(`匹配到的都已挂载：${mountedHits.map((s) => s.slug).join('、')}（见上方开关列表，不会重复出现）`);
      } else if (q) {
        // ② 本机确实没有这个 Skill
        box.innerHTML = hint(`本机没有名为「${q}」的 Skill`);
      } else {
        box.innerHTML = hint('本机 Skill 都已挂载，见上方开关列表');
      }
      return;
    }
    const skipTip = mountedHits.length
      ? `<div class="kickoff-hint mount-picker-hint">另有 ${mountedHits.length} 项已挂载：${esc(mountedHits.map((s) => s.slug).join('、'))}（已在上方开关列表，不会重复出现）</div>`
      : '';
    const BUILTIN_CN_DESC = {
      'generative_ui': ['交互式界面生成', '在聊天内或独立产物中渲染交互式 HTML 图表、可视化看板、控件与教学演示'],
      'document_deliverables': ['文档交付物生成', '生成高质量结构化报告、方案、手册等可交付文档'],
      'ego-browser': ['Ego 浏览器自动化', '使用带登录态的 Chromium 浏览器打开网页、填表、截图、抓数与 QA 验收'],
      'orca-cli': ['Orca CLI 工作树与终端', '操作 Orca 工作树、文件夹上下文、终端、自动化与内置浏览器'],
      'orca-computer-use': ['后台操控桌面软件', '通过无障碍树在后台点击、输入、截图操作本地原生软件和外部浏览器，不抢键鼠'],
      'orchestration': ['Orca 多 Agent 编排', '在独立 Orca 工作树中拉起多个 Agent（如 Codex / Claude）并行协作并回收结果'],
      'orca-per-workspace-env': ['工作区环境配方', '配置与排障 Orca 按工作区隔离的容器/沙箱/VM 运行环境配方'],
      'run-workflow': ['Python 多 Agent 工作流', '编写并运行 Python 编排脚本，扇出并行调度大量 Agent 与工具任务'],
      'agy-customizations': ['Antigravity 自定义指南', '创建与排查 Antigravity 的 Skill、规则、插件、Hook 与 MCP 服务'],
      'antigravity-guide': ['Antigravity 使用手册', 'Antigravity CLI、IDE、快捷键与配置体系速查'],
      'antigravity_guide': ['Antigravity 使用手册', 'Antigravity CLI、IDE、快捷键与配置体系速查'],
      'automation': ['自动化任务编排', '创建与管理定时、触发式自动化工作流'],
      'conversations': ['会话管理接口', '通过本地 HTTP 接口列出、新建、重命名、归档、置顶或删除对话'],
      'mcp-app-development': ['MCP 应用开发', '开发、调试与接入 Model Context Protocol (MCP) 工具与服务'],
      'match-settings-to-the-task': ['按任务匹配配置', '根据当前任务复杂度自动匹配合适的模型与运行参数'],
      'migrate-agent-settings': ['迁移 Agent 配置', '将旧版 Agent 配置与规则迁移到新版格式'],
      'migrate-workflows': ['迁移旧版工作流', '将旧版静态工作流文件迁移为新版动态工作流'],
      'native_swarm': ['原生蜂群协作', '启动多 Agent 共享消息板协作蜂群，分工处理大型任务'],
      'native_swarm_coordination': ['蜂群协调调度', '协调多 Agent 蜂群成员分工、状态同步与成果合并'],
      'native_swarm_sizing': ['蜂群规模规划', '按任务体量合理规划蜂群 Worker 数量与职责拆分'],
      'permissioned-github': ['GitHub 权限交互规范', '在受限环境下操作 GitHub 并按规范向用户申请授权'],
      'plugin': ['Orca 插件开发指南', '开发、打包、调试与发布 Orca 侧边栏及扩展插件'],
      'swarm_monitor': ['蜂群监控巡检', '定时巡检蜂群是否卡住并唤醒对应成员推进'],
      'swarm_narrator': ['蜂群进度播报', '汇总并向用户播报多 Agent 蜂群的阶段性进展'],
      'swarm_pane': ['蜂群总览面板', '维护蜂群 UI 总览的目标、任务分组与进度时间线'],
      'theme': ['主题外观定制', '定制与调试编辑器及界面配色主题'],
      'ui-plugin-navigation': ['插件界面导航规范', '设计 Orca 侧边栏插件的页面切换、导航与交互结构'],
      'create-statusline': ['状态栏定制', '自定义终端/工作区底部状态栏显示内容与指标'],
      'imagegen': ['AI 图像生成', '根据提示词生成或编辑高质量图片素材'],
      'openai-docs': ['OpenAI 官方文档速查', '查询与核对 OpenAI API、SDK 与模型最新官方文档'],
      'review-agent': ['代码复核代理', '专门负责审查代码变更、排查漏洞与边界问题'],
      'skill-creator': ['Skill 创建助手', '按规范从零设计、编写并打包新的 Agent Skill'],
      'skill-installer': ['Skill 安装助手', '从本地或远程仓库安装并配置 Agent Skill'],
      'quiz-pages-release': ['题库 Pages 发布', '发布本地 GitHub Pages 刷题应用并校验缓存版本与线上可见版本']
    };
    box.innerHTML = skipTip + list.map((s) => {
      const cn = BUILTIN_CN_DESC[s.slug];
      const dispName = (cn && cn[0]) || s.title || s.slug;
      const dispDesc = (cn && cn[1]) || s.desc || s.summary || '';
      const tip = [dispName, `$${s.slug}`, dispDesc].filter(Boolean).join('\n');
      return (
        `<button type="button" class="kickoff-skill-opt" data-mount-slug="${esc(s.slug)}" title="${esc(tip)}">` +
          `<span class="kickoff-skill-opt-meta">` +
            `<span class="kickoff-skill-opt-name">${esc(dispName)}</span>` +
            `<span class="kickoff-skill-opt-slug">$${esc(s.slug)}</span>` +
          `</span>` +
          `<span class="kickoff-mini-btn">挂载</span>` +
        `</button>`
      );
    }).join('');
  }

  function openCustomDrawer(editMode) {
    if ($('kickoffSkillDrawer')) $('kickoffSkillDrawer').hidden = true;
    const drawer = $('kickoffCustomDrawer');
    if (!drawer) return;
    $('customModeId').value = editMode ? editMode.id : '';
    $('customModeTitle').value = editMode ? editMode.title : '';
    $('customModeHint').value = editMode ? (editMode.hint || '') : '';
    $('customModePrompt').value = editMode ? (editMode.promptText || '') : '';
    drawer.hidden = false;
    $('customModeTitle').focus();
  }

  if ($('mountSkillBtn')) {
    $('mountSkillBtn').addEventListener('click', async () => {
      if ($('kickoffCustomDrawer')) $('kickoffCustomDrawer').hidden = true;
      const drawer = $('kickoffSkillDrawer');
      if (!drawer) return;
      const willOpen = drawer.hidden;
      drawer.hidden = !willOpen;
      if (willOpen) {
        renderSkillPicker();
        void loadLocalSkillPreviews();
        if ($('kickoffSkillSearch')) $('kickoffSkillSearch').focus();
      }
    });
  }
  if ($('closeSkillDrawerBtn')) {
    $('closeSkillDrawerBtn').addEventListener('click', () => {
      if ($('kickoffSkillDrawer')) $('kickoffSkillDrawer').hidden = true;
    });
  }
  if ($('kickoffSkillSearch')) {
    $('kickoffSkillSearch').addEventListener('input', renderSkillPicker);
  }
  if ($('kickoffSkillPicker')) {
    $('kickoffSkillPicker').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mount-slug]');
      if (!btn) return;
      const slug = btn.dataset.mountSlug;
      const info = state.localSkillMap[slug];
      if (!slug) return;
      state.kickoffModes.push({
        id: 'skill_' + slug + '_' + Date.now().toString(36),
        kind: 'skill',
        title: (info && info.title) ? info.title : slug,
        hint: (info && info.summary) ? info.summary.slice(0, 48) : `挂载本地 $${slug}`,
        enabled: true,
        skillSlug: slug
      });
      state.dirty = true;
      renderKickoffModes();
      renderSkillPicker();
      scheduleAutoSave();
    });
  }

  if ($('addCustomModeBtn')) {
    $('addCustomModeBtn').addEventListener('click', () => {
      const drawer = $('kickoffCustomDrawer');
      if (drawer && !drawer.hidden && !$('customModeId').value) {
        drawer.hidden = true;
      } else {
        openCustomDrawer(null);
      }
    });
  }
  if ($('cancelCustomModeBtn')) {
    $('cancelCustomModeBtn').addEventListener('click', () => {
      if ($('kickoffCustomDrawer')) $('kickoffCustomDrawer').hidden = true;
    });
  }
  const CUSTOM_MODE_TEMPLATES = {
    scaffold: {
      title: '项目架构初始化',
      hint: '建立项目规则 AGENTS.md 和交接记录 SESSION-STATE.md',
      prompt: [
        '我现在已经进入一个新工程项目的工作区。',
        '',
        '请你先不要写业务代码，先帮我建立并完善本项目的协作架构。你可以主动询问我项目定位、使用对象、技术栈、启动方式、部署方式、数据库、仓库地址及禁止事项；一次只问一个关键问题，等我回答后再继续。',
        '',
        '请按以下顺序执行：',
        '',
        '1. 先检查当前工作区根目录已有文件和目录。',
        '2. 判断这是新项目还是已有项目。',
        '3. 依次读取已有的上级 AGENTS.md、项目 AGENTS.md、SESSION-STATE.md，再结合 README.md 和实际代码核对信息。',
        '4. 在当前工作区根目录建立或完善以下两个核心文件，不另建规则副本：',
        '',
        '- AGENTS.md',
        '  - 项目定位',
        '  - 项目边界：负责什么、不负责什么',
        '  - 技术栈与入口',
        '  - 专属口径',
        '  - 运维与部署',
        '  - 禁止事项',
        '',
        '- SESSION-STATE.md（标注上海时间 YYYY-MM-DD HH:mm）',
        '  - 现在做到哪',
        '  - 已验证 / 未验证',
        '  - 下一步',
        '  - 卡点与失败尝试',
        '',
        '5. 所有文件使用 UTF-8 无 BOM、LF 换行。',
        '6. 不编造技术栈、命令、数据库、账号、域名或部署信息；不知道的内容明确写“待补充”。',
        '7. 不读取、不记录、不打印密码、令牌、数据库连接串、service_role key 或真实学生隐私信息。',
        '8. 不删除、不移动、不覆盖已有用户文件；如果发现冲突，先询问我。',
        '9. 完成后逐个检查两个文件是否存在，并报告：文件路径、文件大小、是否符合结构要求、哪些内容已经确认、哪些内容仍待我补充。',
        '10. 最后更新 SESSION-STATE.md，记录本次初始化和验证证据。',
        '',
        '注意：',
        '',
        '- 你只操作当前工作区，不要假设任何固定的父级目录。',
        '- 不要自动创建 GitHub 仓库、发布网站、连接数据库或执行破坏性操作。',
        '- 如果缺少关键信息，先询问我，不要自行猜测。'
      ].join('\n')
    },
    review: {
      title: '严格代码复核',
      hint: '只找真问题，不夸不凑数，逐条给文件行号与证据',
      prompt: '请以严格代码复核视角检查本次改动：只列真实风险、边界漏洞、回归隐患与未同步项，每条必须附具体文件路径、行号与可复现证据，不要客套凑字数。'
    },
    release: {
      title: '发版前自检',
      hint: '语法检查 + 构建校验 + 线上回归，不留未验项',
      prompt: '发布前请逐项完成：1）语法与构建校验；2）确认敏感文件未入 git；3）线上真实验证核心链路；4）按证据覆盖矩阵逐项汇报结果，未测项必须标 [未验证]。'
    },
    bugfix: {
      title: '只修根因不乱改',
      hint: '先定位源头再动手，排查同类隐患一次根除',
      prompt: '请先定位报错或异常的真实根因，再一次性把同类源头隐患和上下游写入点彻底修干净；不要做表面打补丁，也不要顺手改动无关功能。'
    },
    starter: {
      title: '开局通用提示词',
      hint: '已有项目的新窗口接手：先读规则与交接文档，再定位改动位置',
      prompt: [
        '【新窗口开局 · 接手与开工准备】',
        '',
        '我现在已经进入一个**已有项目**的工作区。这个项目有自己的规则文件、状态文档和交接文档，你不了解它的历史和细节，这是正常的。',
        '',
        '请严格按下面顺序执行。**任何一步没做完，不许进入下一步动手改代码。**',
        '',
        '## 第一步：先读规则，不要先读代码',
        '',
        '1. 先列出当前工作区根目录的文件和目录，确认项目根在哪。',
        '2. 读取上级目录的 ../AGENTS.md（如有）。',
        '3. 读取项目根目录下的项目规则：`AGENTS.md`。',
        '4. 读取 SESSION-STATE.md，缺失时说明情况。随后用代码、Git 状态和验证结果核对记录，指出差异。',
        '5. 如果存在 `TASKS/` 目录，列出其中的交接文档，并读取与本任务相关的那一份。',
        '6. 如果存在 `README.md` 并且项目较复杂，也读一下。',
        '',
        '读完后，用不超过 10 行向我复述：这个项目的定位、技术栈入口、当前阶段、已知卡点。**如果我说的任务和这些文件里的信息冲突，先问我，不要自行选择执行哪一边。**',
        '',
        '## 第二步：我告诉你任务之后，先定位，再提方案',
        '',
        '我不知道具体要在哪个文件改，**你要自己定位，并且把定位过程说清楚**：',
        '',
        '- 明确这个任务落在哪个目录、哪个文件、哪个函数或哪一段样式；',
        '- 用搜索（例如按关键字全仓检索）找到真实位置，**不要靠猜文件名**；',
        '- 如果同一个功能有多处实现（前端、后端、插件、生成物），全部列出来，说明哪些必须一起改，哪些不要动；',
        '- 把定位结果先发给我确认，我确认后再动手。',
        '',
        '## 第三步：动手前的三件事',
        '',
        '1. **确认改动范围**：列清楚要改的文件清单（绝对路径），以及明确不改的文件。',
        '2. **确认验收方式**：每一条需求对应一条可执行的验证命令或可观察的结果，不要说「弄好点」。',
        '3. **确认破坏性操作**：涉及删除文件、改数据库、动令牌或隐私数据，一律先问我。',
        '',
        '## 第四步：执行与交付',
        '',
        '- 一次做完，不做「先做一半看看」。',
        '- 遇到报错或权限拦截，说明原因并给出下一步，不要静默跳过。',
        '- 收尾时更新 `SESSION-STATE.md`：现在做到哪、已验证、未验证、下一步、卡点。',
        '- 最终汇报必须给**总账**：一共几条任务、做完几条、卡住几条（分别是什么）。',
        '- 只有真跑过验证命令的才写「已验证」，没跑的必须写「未验证」。',
        '',
        '## 硬性约束',
        '',
        '- 不读取、不打印、不写入任何密码、令牌、数据库连接串、密钥。',
        '- 不删除或移动已有文件，除非我明确要求，且删除前先确认绝对路径。',
        '- 不编造技术栈、命令、路径、账号或部署信息；不知道就写「待确认」并问我。',
        '- 全部中文回复。',
        '',
        '现在请先完成第一步，把规则文件读到位的结论告诉我，然后等我给任务。'
      ].join('\n')
    }
  };

  if ($('copyStarterPromptBtn')) {
    $('copyStarterPromptBtn').addEventListener('click', async () => {
      const btn = $('copyStarterPromptBtn');
      const tpl = CUSTOM_MODE_TEMPLATES.starter;
      let text = composePrompt({
        mode: 'single',
        roles: state.roles,
        kickoffModes: [{ id: 'builtin_starter', kind: 'custom', title: tpl.title, enabled: true, promptText: tpl.prompt }],
        skillMap: state.localSkillMap
      });
      if (!text) return;
      const mountedRules = window.__yeyePromptComposer.getMountedRulesText();
      if (mountedRules) text = `${text}\n\n${mountedRules}`;
      const res = await orcaApi.plugin.request('clipboard.copy', { text });
      const ok = !!(res && res.ok);
      flashButton(btn, ok ? '已复制 ✓' : '复制失败', ok ? 'state-ok' : 'state-danger');
    });
  }

  if ($('copyScaffoldPromptBtn')) {
    $('copyScaffoldPromptBtn').addEventListener('click', async () => {
      const btn = $('copyScaffoldPromptBtn');
      const tpl = CUSTOM_MODE_TEMPLATES.scaffold;
      const text = composePrompt({
        mode: 'single',
        roles: state.roles,
        kickoffModes: [{ id: 'builtin_scaffold', kind: 'custom', title: tpl.title, enabled: true, promptText: tpl.prompt }],
        skillMap: state.localSkillMap
      });
      if (!text) return;
      const res = await orcaApi.plugin.request('clipboard.copy', { text });
      const ok = !!(res && res.ok);
      flashButton(btn, ok ? '已复制 ✓' : '复制失败', ok ? 'state-ok' : 'state-danger');
    });
  }

  if ($('kickoffTplRow')) {
    $('kickoffTplRow').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-ktpl]');
      if (!chip) return;
      const tpl = CUSTOM_MODE_TEMPLATES[chip.dataset.ktpl];
      if (!tpl) return;
      $('customModeTitle').value = tpl.title;
      $('customModeHint').value = tpl.hint;
      $('customModePrompt').value = tpl.prompt;
      $('customModePrompt').focus();
    });
  }

  if ($('saveCustomModeBtn')) {
    $('saveCustomModeBtn').addEventListener('click', () => {
      const editId = String($('customModeId').value || '').trim();
      const title = String($('customModeTitle').value || '').trim();
      const hint = String($('customModeHint').value || '').trim();
      const promptText = String($('customModePrompt').value || '').trim();
      if (!title || !promptText) {
        flashButton($('saveCustomModeBtn'), '请填名称与正文', 'state-danger');
        return;
      }
      if (editId) {
        state.kickoffModes = state.kickoffModes.map((m) => (
          m.id === editId ? { ...m, title, hint, promptText } : m
        ));
      } else {
        state.kickoffModes.push({
          id: 'custom_mode_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
          kind: 'custom',
          title,
          hint: hint || promptText.slice(0, 32),
          enabled: true,
          promptText
        });
      }
      if ($('kickoffCustomDrawer')) $('kickoffCustomDrawer').hidden = true;
      state.dirty = true;
      renderKickoffModes();
      scheduleAutoSave();
    });
  }

  // 两个列表（挂载提示词 / 挂载 Skill）都用 data-k* 标记，统一绑在容器上代理
  if ($('dispatchHub')) {
    $('dispatchHub').addEventListener('change', (e) => {
      const inp = e.target.closest('input[data-ktoggle]');
      if (!inp) return;
      const kid = inp.dataset.ktoggle;
      state.kickoffModes = state.kickoffModes.map((m) => (m.id === kid ? { ...m, enabled: Boolean(inp.checked) } : m));
      state.deepBrief = state.kickoffModes.some((m) => m.id === DEFAULT_DEEP_ASK_ID && m.enabled);
      state.dirty = true;
      renderKickoffModes();
      scheduleAutoSave();
    });

    $('dispatchHub').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-kact]');
      if (!btn) return;
      const act = btn.dataset.kact;
      const kid = btn.dataset.kid;
      const target = state.kickoffModes.find((m) => m.id === kid);
      if (!target) return;
      if (act === 'copy') {
        const text = composePrompt({
          mode: 'single',
          roles: state.roles,
          kickoffModes: [{ ...target, enabled: true }],
          skillMap: state.localSkillMap
        });
        if (!text) return;
        const res = await orcaApi.plugin.request('clipboard.copy', { text });
        clearTimeout(Number(btn.dataset.copyTimer || 0));
        const ok = !!(res && res.ok);
        btn.textContent = ok ? '已复制 ✓' : '失败';
        btn.classList.remove('is-copied', 'confirm-del');
        btn.classList.add(ok ? 'is-copied' : 'confirm-del');
        btn.dataset.copyTimer = String(setTimeout(() => {
          if (btn.isConnected) {
            btn.textContent = '复制';
            btn.classList.remove('is-copied', 'confirm-del');
          }
        }, 1800));
        return;
      }
      if (act === 'edit') {
        openCustomDrawer(target);
        return;
      }
      if (act === 'del') {
        if (btn.dataset.confirm !== '1') {
          btn.dataset.confirm = '1';
          btn.textContent = '再点确认';
          btn.classList.add('confirm-del');
          setTimeout(() => {
            if (btn.isConnected && btn.dataset.confirm === '1') {
              btn.dataset.confirm = '';
              btn.textContent = '删';
              btn.classList.remove('confirm-del');
            }
          }, 2600);
          return;
        }
        state.kickoffModes = state.kickoffModes.filter((m) => m.id !== kid);
        state.dirty = true;
        renderKickoffModes();
        renderSkillPicker();
        scheduleAutoSave();
      }
    });

    $('dispatchHub').addEventListener('dblclick', (e) => {
      const titleEl = e.target.closest('.kickoff-title[data-ktitle]');
      if (!titleEl) return;
      const kid = titleEl.dataset.ktitle;
      const target = state.kickoffModes.find((m) => m.id === kid);
      if (!target) return;
      const orig = target.title || '';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'kickoff-title-edit';
      inp.value = orig;
      titleEl.replaceWith(inp);
      inp.focus();
      inp.select();
      let done = false;
      const commit = (save) => {
        if (done) return;
        done = true;
        const next = save ? inp.value.trim() : '';
        if (next && next !== orig) {
          state.kickoffModes = state.kickoffModes.map((m) => (m.id === kid ? { ...m, title: next } : m));
          state.dirty = true;
          scheduleAutoSave();
        }
        renderKickoffModes();
      };
      inp.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') { ke.preventDefault(); commit(true); }
        else if (ke.key === 'Escape') { ke.preventDefault(); commit(false); }
      });
      inp.addEventListener('blur', () => commit(true));
    });

    // Skill 卡片拖动排序：仅重排 kind==='skill' 的项，其他 kind 位置与顺序保持不变
    (function initSkillDragSort() {
      const hub = $('dispatchHub');
      const list = $('skillMountList');
      if (!hub || !list) return;
      let dragId = null;
      let pointerId = null;
      let draggingCard = null;
      let targetCard = null;
      let placeAfter = false;

      const clearTarget = () => {
        if (targetCard) targetCard.classList.remove('drop-before', 'drop-after');
        targetCard = null;
        placeAfter = false;
      };
      const applySkillOrder = (fromId, toId, after) => {
        const skills = state.kickoffModes.filter((m) => m && (m.kind === 'skill' || m.kind === 'builtin'));
        const fromIdx = skills.findIndex((m) => m.id === fromId);
        if (fromIdx < 0) return false;
        const next = skills.filter((m) => m.id !== fromId);
        const toIdx = next.findIndex((m) => m.id === toId);
        if (toIdx < 0) return false;
        next.splice(toIdx + (after ? 1 : 0), 0, skills[fromIdx]);
        if (next.every((m, i) => m.id === skills[i].id)) return false;
        let cursor = 0;
        state.kickoffModes = state.kickoffModes.map((m) => ((m && (m.kind === 'skill' || m.kind === 'builtin')) ? next[cursor++] : m));
        return true;
      };
      const onMove = (e) => {
        if (pointerId !== null && e.pointerId !== pointerId) return;
        if (e.cancelable) e.preventDefault();
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const card = el && el.closest ? el.closest('.kickoff-item.is-sortable') : null;
        if (!card || !list.contains(card) || card.dataset.kid === dragId) return;
        const rect = card.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        if (targetCard === card && placeAfter === after) return;
        clearTarget();
        targetCard = card;
        placeAfter = after;
        card.classList.add(after ? 'drop-after' : 'drop-before');
      };
      const cleanup = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        clearTarget();
        if (draggingCard) draggingCard.classList.remove('is-dragging');
        draggingCard = null;
        dragId = null;
        pointerId = null;
      };
      const onUp = (e) => {
        if (pointerId !== null && e.pointerId !== pointerId) return;
        const fromId = dragId;
        const toId = targetCard ? targetCard.dataset.kid : '';
        const after = placeAfter;
        cleanup();
        if (fromId && toId && applySkillOrder(fromId, toId, after)) {
          state.dirty = true;
          renderKickoffModes();
          renderSkillPicker();
          scheduleAutoSave();
        }
      };
      const onCancel = () => cleanup();

      hub.addEventListener('pointerdown', (e) => {
        const handle = e.target.closest ? e.target.closest('.kickoff-drag-handle') : null;
        if (!handle || !list.contains(handle)) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const card = handle.closest('.kickoff-item.is-sortable');
        if (!card || !card.dataset.kid) return;
        e.preventDefault();
        dragId = card.dataset.kid;
        pointerId = e.pointerId;
        draggingCard = card;
        card.classList.add('is-dragging');
        document.addEventListener('pointermove', onMove, { passive: false });
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onCancel);
      });
    })();
  }

  /* 悬停 1000ms Hover Intent + Viewport Collision Clamping 完整提示词预览浮层 */
  (function initKickoffHoverPreview() {
    const listEl = $('dispatchHub');
    const pop = $('deepBriefPreview');
    if (!listEl || !pop) return;
    const HOVER_INTENT_MS = 1500;
    const GRACE_MS = 200;
    let showTimer = null;
    let hideTimer = null;
    let hoveredItem = null;

    function renderModePreview(mode) {
      const pv = getModePreviewData(mode, state.localSkillMap);
      const bodyHtml = pv.type === 'list'
        ? `<ol class="deep-brief-preview-list">${pv.lines.map((r) => `<li>${esc(r)}</li>`).join('')}</ol>`
        : `<pre class="deep-brief-preview-text">${esc(pv.text)}</pre>`;
      pop.innerHTML =
        `<div class="deep-brief-preview-head">` +
          `<span>${esc(pv.header)}</span>` +
          `<span>${mode.enabled ? '已开启' : '未开启'}</span>` +
        `</div>` +
        bodyHtml;
    }

    function positionPreviewClamped(anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;
      pop.style.maxHeight = `${Math.max(120, Math.min(Math.round(vh * 0.62), vh - margin * 2))}px`;
      pop.style.left = `${Math.min(12, Math.max(6, Math.round(vw * 0.03)))}px`;
      pop.style.right = `${Math.min(12, Math.max(6, Math.round(vw * 0.03)))}px`;
      pop.style.visibility = 'hidden';
      pop.hidden = false;
      const popH = pop.offsetHeight || 180;
      const spaceBelow = vh - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      let top = rect.bottom + 6;
      if (popH + 6 > spaceBelow && spaceAbove > spaceBelow) {
        top = rect.top - 6 - popH;
      }
      top = Math.max(margin, Math.min(top, vh - popH - margin));
      pop.style.top = `${Math.round(top)}px`;
      pop.style.visibility = 'visible';
    }

    function hidePreviewNow() {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      showTimer = null;
      hideTimer = null;
      hoveredItem = null;
      pop.hidden = true;
    }

    function scheduleHide() {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      showTimer = null;
      hideTimer = setTimeout(() => {
        hideTimer = null;
        hoveredItem = null;
        pop.hidden = true;
      }, GRACE_MS);
    }

    listEl.addEventListener('mouseover', (e) => {
      if (listEl.querySelector('.kickoff-title-edit')) { hidePreviewNow(); return; }
      const item = e.target.closest('.kickoff-item');
      if (!item) return;
      clearTimeout(hideTimer);
      hideTimer = null;
      if (item === hoveredItem && (showTimer !== null || !pop.hidden)) return;
      hoveredItem = item;
      clearTimeout(showTimer);
      const kid = item.dataset.kid;
      showTimer = setTimeout(() => {
        showTimer = null;
        if (listEl.querySelector('.kickoff-title-edit')) return;
        if (hoveredItem !== item || !item.isConnected) return;
        const mode = state.kickoffModes.find((m) => m.id === kid);
        if (!mode) return;
        renderModePreview(mode);
        positionPreviewClamped(item);
      }, HOVER_INTENT_MS);
    });

    listEl.addEventListener('dblclick', hidePreviewNow, true);
    listEl.addEventListener('mousedown', (e) => {
      if (e.target.closest('.kickoff-title')) hidePreviewNow();
    }, true);

    listEl.addEventListener('mouseout', (e) => {
      if (!hoveredItem) return;
      const related = e.relatedTarget;
      if (related && (hoveredItem.contains(related) || pop.contains(related))) return;
      scheduleHide();
    });

    listEl.addEventListener('click', (e) => {
      if (e.target.closest('.switch') || e.target.closest('[data-kact]')) {
        hidePreviewNow();
      }
    });

    pop.addEventListener('mouseenter', () => { clearTimeout(hideTimer); });
    pop.addEventListener('mouseleave', scheduleHide);
    window.addEventListener('scroll', hidePreviewNow, true);
  })();

  // 实际派发与剪贴板模式独立。
  let chain = null;
  let captain = true;
  let follow = true;
  let projects = [];
  let focused = null;
  let busyManaged = false;
  let epoch = 0;
  const space = $('managedSpace'), strategy = $('managedRole'), limitInput = $('managedLimit');
  const message = $('managedStatus');
  const task = $('managedTask');
  async function control(action, fields = {}) {
    const r = await orcaApi.plugin.request('managed.control',{action,...fields});
    if (!r?.ok) throw new Error(r?.error || '未收到宿主回执，请核对会话');
    return r.data;
  }
  function strategies() {
    const prior = strategy.value || readCache('managed-role');
    const roles = state.roles.filter(r=>r.enabled !== false);
    strategy.replaceChildren(new Option('Codex · 自动选择思考档位','codex-auto'),new Option('按下方角色分工匹配','roles'),
      ...roles.map(r=>new Option(r.label+' · '+r.agent,r.id)));
    if ([...strategy.options].some(o=>o.value === prior)) strategy.value = prior;
  }
  let queueBusy = false, queueProject = '';
  let changingQueue=false;
  function queueActions(row,t,project) {
    const tools=document.createElement('div');
    tools.className='queue-tools';
    const feedback=$('queueFeedback');
    function add(label,op) {
      const b=document.createElement('button');
      b.type='button';
      b.textContent=label;
      b.setAttribute('aria-label',label+' '+t.title);
      if(op==='stop'||op==='cancel') b.className='queue-danger';
      b.onclick=async()=>{
        if(changingQueue || project!==space.value) return;
        if(op==='stop'||op==='cancel'){
          const yes=document.createElement('button'),no=document.createElement('button');
          yes.type=no.type='button';
          yes.textContent=op==='stop'?'确认终止':'确认取消';
          yes.className='queue-danger';
          no.textContent='返回';
          feedback.replaceChildren(document.createTextNode(t.title+'：'+(op==='stop'?'终止会停止此任务和相关子进程，已写入的更改不会撤销。':'取消后不会自动重派。')),yes,no);
          no.onclick=()=>feedback.replaceChildren();
          yes.onclick=()=>apply(op);
        } else await apply(op);
      };
      tools.append(b);
    }
    async function apply(op) {
      if(changingQueue || project!==space.value) return;
      changingQueue=true;
      feedback.textContent='正在核对任务…';
      try {
        const r=await control('queueChange',{workspace:project,ticket:t.ticket,dispatch:t.dispatch||'',neighbor:t[op],op});
        if(project===space.value) feedback.textContent=t.title+' · '+r.message;
      } catch {
        if(project===space.value) feedback.textContent='操作未确认，请核对任务状态。';
      } finally {
        changingQueue=false;
        void refreshQueue();
      }
    }
    if(t.controllable) {
      if(t.up) add('上移','up')
      if(t.down) add('下移','down')
      if(t.state==='paused') add('恢复','resume');
      else add('暂停','pause');
      add('取消','cancel');
    } else if(['running','blocked'].includes(t.state)) add('终止','stop');
    else return;
    if(t.up || t.down) row.classList.add('queue-sortable');
    row.append(tools);
  }
  async function refreshQueue() {
    const project = space.value;
    const list = $('queueList'), counts = $('queueCounts');
    if (project !== queueProject) {
      queueProject = project;
      $('queueFeedback').replaceChildren();
      list.replaceChildren();
      $('queueTime').textContent='';
      counts.textContent = project ? '读取中…' : '请选择项目';
    }
    if (!project || changingQueue || queueBusy || document.hidden || $('paneDispatch').hidden) return;
    queueBusy = true;
    try {
      const tasks = await control('snapshot',{workspace:project});
      if (project !== space.value) return;
      const running = tasks.filter(t=>t.state==='running').length;
      const queued = tasks.filter(t=>t.state==='queued').length;
      const paused = tasks.filter(t=>t.state==='paused').length;
      const other = tasks.length-running-queued-paused;
      counts.textContent = tasks.length ? '执行 '+running+' · 排队 '+queued+(paused?' · 暂停 '+paused:'')+(other?' · 其他 '+other:'') : '暂无任务';
      const labels = {paused:'已暂停',running:'执行中',starting:'启动中',blocked:'待确认',unknown:'待核对'};
      const rows = tasks.map(t=>{
        const row = document.createElement('div');
        row.className = 'queue-row';
        const badge = document.createElement('span');
        badge.dataset.state = t.state;
        badge.textContent = t.state==='queued' ? '排队 '+t.position : labels[t.state];
        const name = document.createElement('div');
        name.textContent = t.title;
        const meta = document.createElement('small');
        meta.textContent = [t.agent,t.effort].filter(Boolean).join(' · ');
        name.append(meta);
        row.append(badge,name);
        queueActions(row,t,project);
        return row;
      });
      list.replaceChildren(...rows);
      $('queueTime').textContent = '仅显示本项目的插件派工 · '+new Date().toLocaleTimeString('zh-CN',{hour12:false});
    } catch {
      if(project===space.value) {
        counts.textContent='读取失败';
        list.replaceChildren();
        $('queueTime').textContent='请检查 Node 24 和 Orca，稍后自动重试';
      }
    } finally { queueBusy=false; }
  }
  setInterval(refreshQueue,3000);
  document.addEventListener('visibilitychange',refreshQueue);
  function showProjects() {
    const picked = chain?.workspace || (follow ? focused?.id : space.value);
    const rows = projects.slice();
    if (focused && !rows.some(w=>w.id===focused.id)) rows.unshift(focused);
    if (picked && !rows.some(w=>w.id===picked)) rows.push({id:picked,path:picked});
    const opts = rows.map(w=>{
      const name = w.path.split(/[\\/]/).pop();
      const opt = new Option(w.path,w.id);
      if (w.id===picked) opt.textContent = (chain ? '已绑定 · ' : follow ? '当前 · ' : '指定 · ') + name;
      opt.title = w.path;
      return opt;
    });
    space.replaceChildren(new Option(focused ? '跟随当前项目' : '请选择项目…',''), ...opts);
    space.value = picked || '';
    void refreshQueue();
    space.title = (chain ? '已锁定本次任务的项目' : follow ? '跟随 Orca 当前选中的工作区，启动后锁定' : '已手动指定项目') + '\n' + (rows.find(w=>w.id===picked)?.path || '请手动选择项目');
  }
  function drawManaged(s) {
    const before = chain;
    chain = s || null;
    if (chain) {
      captain = !!chain.captain;
      limitInput.value = chain.limit;
    }
    if (before && !chain) follow = true;
    if (before?.workspace !== chain?.workspace) showProjects();
    const locked = busyManaged || !!chain;
    const running = ['pending','running'].includes(chain?.phase);
    $('managedBadge').textContent = busyManaged ? '处理中' : ({running:'执行中',ready:'已就绪',pending:'待核对',paused:'已暂停'}[s?.phase] || '未启动');
    $('managedBadge').classList.toggle('live',!!s && ['running','ready'].includes(s.phase));
    space.disabled = limitInput.disabled = locked;
    budgetMode.disabled = budgetLimit.disabled = busyManaged || !!s?.captain;
    if (s?.captain && s.policy) {
      budgetMode.checked = s.policy.economy;
      budgetLimit.value = String(s.policy.parallel);
      syncBudget();
    }
    $('mcModes').hidden = !!s;
    $('mcCaptain').setAttribute('aria-pressed',String(captain));
    $('mcDirect').setAttribute('aria-pressed',String(!captain));
    $('mcCaptain').disabled = $('mcDirect').disabled = busyManaged;
    $('mcDirectFields').hidden = captain;
    syncBudget();
    $('mcHint').textContent = captain ? (s ? '在协作对话里继续发任务。停止跟踪只关掉自动换窗。' :
      '直接在新对话里说任务。主助手按角色分工，验收成功后释放临时助手。') :
      '在下方提交给一个助手。同档继续对话，换档会开启新窗口。';
    $('managedStart').hidden = !!s && captain;
    $('managedStart').textContent = busyManaged ? '请稍候…' : captain ? '开启协作对话' : s ? '继续派发' : '执行任务';
    $('managedStart').disabled = busyManaged || !space.value || running || (!captain && !task.value.trim());
    $('mcActions').hidden = $('mcProgress').hidden = !s;
    $('managedRotate').disabled = busyManaged || s?.phase !== 'ready';
    $('managedStop').disabled = busyManaged;
    $('mcLimitText').textContent = +limitInput.value ? limitInput.value + ' 轮后' : '已关闭';
    if (s) {
      $('mcAgent').textContent = s.model+' · '+s.effort;
      $('mcCount').textContent = s.turns+(s.limit ? ' / '+s.limit : '')+' 轮';
      $('mcBar').hidden = !s.limit;
      $('mcBar').max = s.limit || 1;
      $('mcBar').value = s.turns;
    }
    if (s?.error) message.textContent = s.error;
  }
  async function syncManaged(initial=false) {
    if (busyManaged) return;
    const stamp=++epoch;
    try {
      const s=await control('status');
      if (message.textContent.includes('activation')) message.textContent='';
      if (stamp!==epoch) return;
      if (initial || !projects.length) {
        const rows=await control('spaces');
        if (stamp!==epoch) return;
        projects=rows;
        if (!s && !follow) showProjects();
      }
      if (!s && follow) {
        const w=await control('active').catch(()=>null);
        if (stamp!==epoch) return;
        if (initial || w?.id!==focused?.id || !space.value) {
          focused=w;
          if (!w && !message.textContent) message.textContent='请先选择项目，启动后会锁定该项目。';
          else if (w && (message.textContent.startsWith('请先选择项目') || message.textContent.includes('activation'))) message.textContent='';
          showProjects();
        }
      }
      drawManaged(s);
    } catch(e) { if(stamp===epoch) message.textContent=e.message; }
  }
  strategies();
  strategy.addEventListener('focus',strategies);
  space.onchange=()=>{ follow=!space.value; message.textContent=''; showProjects(); drawManaged(chain); if(follow) void syncManaged(); };
  limitInput.oninput=()=>{ if(limitInput.checkValidity() && limitInput.value) writeCache('managed-limit',+limitInput.value); drawManaged(chain); };
  limitInput.value=readCache('managed-limit') ?? 25;
  task.oninput=()=>drawManaged(chain);
  for (const id of ['mcDirect','mcCaptain']) $(id).onclick=()=>{
    captain=id==='mcCaptain';
    message.textContent='';
    if (!captain) strategies();
    drawManaged(chain);
  };
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) void syncManaged(true);});
  setInterval(()=>{if(!document.hidden && !(window.CSS?.supports('selector(:open)') && space.matches(':open')) && (chain || follow)) void syncManaged();},5000);
  for (const [id,action] of [['managedStart','start'],['managedRotate','rotate'],['managedStop','stop']]) {
    $(id).onclick=async()=>{
      if (busyManaged) return;
      if(action==='start' && (!limitInput.value || !limitInput.checkValidity())) {
        $('mcOptions').open=true;
        message.textContent='请输入 0 到 30 的整数。';
        return;
      }
      const text=captain ? '' : task.value;
      const expected=chain?.id || '';
      ++epoch;
      busyManaged=true;
      drawManaged(chain);
      message.textContent='';
      try {
        const s=await control(action,action==='start' ? {workspace:space.value,follow:!chain&&follow,
          ...sharedSettings(),role:captain?'captain':strategy.value,text,expected} : {expected});
        if(action==='start' && !captain) {
          if(text===task.value) task.value='';
          writeCache('managed-role',strategy.value);
        }
        drawManaged(s);
        if(action==='stop') message.textContent='已停止跟踪，原对话仍保留。';
      } catch(e) {
        try {drawManaged(await control('status'));} catch {}
        message.textContent=e.message;
      } finally { busyManaged=false; drawManaged(chain); if(!chain && follow) void syncManaged(); }
    };
  }

  const budgetKey = 'yeye-router:budget-v1';
  const savedBudget = readCache(budgetKey);
  const budgetMode = $('budgetMode');
  const budgetLimit = $('budgetLimit');
  budgetMode.checked = savedBudget?.enabled !== false;
  if (['1', '2', '3'].includes(savedBudget?.limit)) budgetLimit.value = savedBudget.limit;
  function syncBudget() {
    $('budgetTip').textContent = !captain ? '并发设置仅用于协作对话和复制指令。' : budgetMode.checked ? '简单任务直接做，大任务按需分工。' : '执行任务交给子代理，主助手负责验收。';
    if (captain) $('budgetTip').textContent += ' 插件派工满额后自动排队。'
    $('copyBtn').title = budgetMode.checked ? '复制省额调度策略与已启用角色' : '复制标准派工指令与已启用角色';
  }
  syncBudget();
  void syncManaged(true);
  for (const control of [budgetMode, budgetLimit]) {
    control.addEventListener('change', () => {
      syncBudget();
      writeCache(budgetKey, { enabled: budgetMode.checked, limit: budgetLimit.value });
    });
  }
  const handoffPrompt = [
    '【换窗交接】暂停新增派工，核对任务、工作区和验收结果。运行中的任务注明负责人、Run 与任务编号及恢复方法，不中断、不重复派发。',
    '按项目规则更新 SESSION-STATE.md，标注上海时间。四段分别写阶段目标、进度与关键决策；已验证证据和未验证项；下一步及验收条件；卡点与失败尝试。保留未结事项，不粘贴日志、敏感信息或整段代码。',
    '核对保存结果，再给我一段可粘贴到新会话的接手指令，包含目标、规则和状态文件路径、首个动作及禁止重复的操作。无法保存时明确说明并提供交接摘要。'
  ].join('\n');
  $('handoffBtn').addEventListener('click', async () => {
    const res = await orcaApi.plugin.request('clipboard.copy', { text: handoffPrompt }).catch(() => null);
    flashButton($('handoffBtn'), res?.ok ? '已复制 ✓' : '复制失败', res?.ok ? 'state-ok' : 'state-danger');
  });

  $('copyBtn').addEventListener('click', async () => {
    const text = await buildPrompt().catch(()=>null);
    if (text === null) return flashButton($('copyBtn'), '请检查设置', 'state-danger');
    if (!text) return flashButton($('copyBtn'), '请先启用角色', 'state-danger');
    const res = await orcaApi.plugin.request('clipboard.copy', { text }).catch(() => null);
    flashButton($('copyBtn'), res && res.ok ? '已复制 ✓' : '复制失败', res && res.ok ? 'state-ok' : 'state-danger');
  });

  // 使用下面的 Skills：只把已开开关的 Skill 调用清单复制出来（与「多Agent协作指令」完全独立）
  if ($('useSkillsBtn')) {
    $('useSkillsBtn').addEventListener('click', async () => {
      const btn = $('useSkillsBtn');
      const on = modesByKind('skill').filter((m) => m.enabled);
      if (!on.length) {
        flashButton(btn, '下方没有打开的 Skill', 'state-danger');
        return;
      }
      const lines = [];
      for (const m of on) {
        if (m.kind === 'builtin' && m.skillSlug === 'orca-deep-ask') {
          lines.push('$orca-deep-ask', '【开局硬门控：先完整执行 $orca-deep-ask 六条铁律，未获确认前不写代码、不改文件、不启动子代理（若我明确说“直接做”则跳过门控）】');
          lines.push(...DEEP_ASK_RULES.map((r, i) => `${i + 1}. ${r}`));
        } else if (m.kind === 'skill' && m.skillSlug) {
          const live = state.localSkillMap[m.skillSlug];
          lines.push(`$${m.skillSlug}`);
          if (live && live.rawSnippet) lines.push(`【挂载模式：${m.title}（严格遵循 $${m.skillSlug}）】`, live.rawSnippet);
          else if (m.hint) lines.push(`【挂载模式：${m.title}】${m.hint}`);
        }
        lines.push('');
      }
      const text = lines.join('\n').trim();
      const res = await orcaApi.plugin.request('clipboard.copy', { text });
      flashButton(btn, res && res.ok ? `已复制 ${on.length} 个 ✓` : '复制失败', res && res.ok ? 'state-ok' : 'state-danger');
    });
  }

  $('scanBtn').addEventListener('click', async () => {
    const btn = $('scanBtn');
    const lbl = btn.querySelector('.btn-label');
    btn.classList.add('spin');
    btn.classList.remove('ok', 'state-danger');
    btn.disabled = true;
    if (lbl) lbl.textContent = '重扫中…';
    try {
      const [env] = await Promise.all([
        orcaApi.plugin.request('env.detect'),
        loadLocalSkillPreviews()
      ]);
      state.env = env;
      renderKickoffModes();
      renderAll();
      btn.classList.add('ok');
      if (lbl) lbl.textContent = '已重扫 ✓';
      setTimeout(() => {
        btn.classList.remove('ok');
        if (lbl) lbl.textContent = btn.dataset.origLabel || '重扫本机 Agent';
      }, 1800);
    } catch {
      // 重扫失败必须给红色反馈，不能只留「重扫中…」让用户以为卡住
      btn.classList.remove('ok');
      btn.classList.add('state-danger');
      if (lbl) lbl.textContent = '重扫失败';
      setTimeout(() => {
        btn.classList.remove('state-danger');
        if (lbl && !btn.classList.contains('ok')) lbl.textContent = btn.dataset.origLabel || '重扫本机 Agent';
      }, 2100);
    } finally {
      btn.classList.remove('spin');
      btn.disabled = false;
      if (lbl && !btn.classList.contains('ok') && !btn.classList.contains('state-danger')) {
        lbl.textContent = btn.dataset.origLabel || '重扫本机 Agent';
      }
    }
  });

  function countAvailableUpdates(upd) {
    let n = 0;
    if (upd && upd.pluginUpdate && upd.pluginUpdate.hasUpdate) n += 1;
    if (upd && Array.isArray(upd.skillUpdates)) {
      n += upd.skillUpdates.filter((s) => s.hasUpdate).length;
    }
    return n;
  }

  function syncCheckBtnState(upd) {
    const btn = $('checkUpdBtn');
    if (!btn) return;
    const n = countAvailableUpdates(upd);
    const lbl = btn.querySelector('.btn-label');
    btn.classList.remove('state-checking', 'state-updating', 'state-update', 'state-ok', 'state-danger');
    if (n > 0) {
      // 有待更新：按钮进入「待更新」常驻态，不再弹回「检查更新」。
      // 此时按钮的点击语义变成「执行更新」，由 checkUpdBtn 的 updReady 分支接管。
      btn.dataset.updReady = '1';
      btn.dataset.origLabel = '更新到最新版';
      if (lbl) lbl.textContent = '更新到最新版';
      btn.classList.add('state-update');
      btn.title = `发现 ${n} 项新版本，点击即从 GitHub 拉取并同步到本机各 Agent`;
    } else {
      delete btn.dataset.updReady;
      btn.dataset.origLabel = '检查更新';
      if (lbl) lbl.textContent = '检查更新';
      btn.title = '检查更新：检查 GitHub 仓库是否有新版本';
    }
  }

  async function runUpdateAll(btn) {
    const upd = state.lastUpd;
    const skills = (upd && Array.isArray(upd.skillUpdates)) ? upd.skillUpdates.filter((s) => s.hasUpdate) : [];
    const pluginUpd = (upd && upd.pluginUpdate && upd.pluginUpdate.hasUpdate) ? upd.pluginUpdate : null;
    // 注意：这里**不再**提前 delete updReady。
    // 它决定「点一下是继续更新」还是「重新检查」，也决定 flashButton 复位后要不要恢复琥珀高亮；
    // 每个终态分支负责把它设成正确值（refreshed 走 syncCheckBtnState，检查失败走回滚）。
    if (!skills.length && !pluginUpd) {
      syncCheckBtnState(null);
      return;
    }
    btn.disabled = true;
    btn.classList.remove('state-checking', 'state-update', 'state-ok', 'state-danger');
    btn.classList.add('loading', 'state-updating');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '更新中…';
    let anyFail = false;
    let pluginInstalled = false;
    let needApprove = false;
    try {
      for (const s of skills) {
        const res = await orcaApi.plugin.request('updates.applySkill', {
          slug: s.slug,
          version: s.remoteVersion,
          zipUrl: s.zipUrl,
          sourceType: s.sourceType === 'github' ? 'github' : 'community',
          githubRepo: s.githubRepo || undefined,
          remoteSha: s.remoteSha || undefined
        });
        if (!res || !res.ok) anyFail = true;
      }
      if (pluginUpd) {
        const res = await orcaApi.plugin.request('updates.applyPlugin', {
          slug: pluginUpd.slug,
          version: pluginUpd.remoteVersion,
          zipUrl: pluginUpd.zipUrl
        });
        if (res && res.ok) {
          if (res.installed) pluginInstalled = true;
          else needApprove = true;
        } else {
          anyFail = true;
        }
      }
      if (pluginInstalled) {
        // 只有真的装上/覆盖了新版本，才允许说「更新成功」
        try { localStorage.setItem('yeye_just_updated', '1'); } catch {}
        btn.classList.remove('loading', 'state-updating');
        btn.classList.add('state-ok');
        if (lbl) lbl.textContent = '更新成功 ✓';
        setTimeout(() => { location.reload(); }, 900);
        return;
      }
      const refreshed = await orcaApi.plugin.request('updates.check').catch(() => null);
      // 先算剩余条数再渲染：renderUpdates 会把按钮重置为「检查更新 / 待更新」，
      // 必须让 syncCheckBtnState 先跑完，后面的 flashButton 才能覆盖成结果文案。
      const after = refreshed ? countAvailableUpdates(refreshed) : 0;
      if (refreshed) renderUpdates(refreshed);
      else {
        // 检查失败 ≠ 已是最新：按更新前的快照把「待更新 (N)」和点击语义（点=继续更新）原样恢复，
        // 否则按钮会掉回「检查更新」，用户点一下变成重新检查，看起来像什么都没做。
        syncCheckBtnState(state.lastUpd);
      }
      btn.classList.remove('state-updating');
      if (needApprove) {
        flashButton(btn, '新权限需授权(已复制命令)', 'state-danger');
      } else if (anyFail) {
        flashButton(btn, '部分更新失败', 'state-danger');
      } else if (!refreshed) {
        // 更新动作跑完了，但复查失败：说清是「检查失败」，不许说成「已是最新」
        flashButton(btn, '检查失败，请重试', 'state-danger');
      } else if (after > 0) {
        // 跑了更新但仍有剩余：说清还剩几项（旧的含糊说法已删除）
        const names = [];
        if (refreshed && refreshed.pluginUpdate && refreshed.pluginUpdate.hasUpdate) names.push('插件本体');
        if (refreshed && Array.isArray(refreshed.skillUpdates)) {
          refreshed.skillUpdates.filter((s) => s.hasUpdate).forEach((s) => names.push(s.slug || s.name || 'Skill'));
        }
        btn.title = `仍有未更新项：${names.join('、')}（共 ${after} 项）`;
        flashButton(btn, '更新到最新版', 'state-update');
      } else {
        flashButton(btn, '已是最新 ✓', 'state-ok');
      }
    } catch {
      btn.classList.remove('state-updating');
      flashButton(btn, '更新失败', 'state-danger');
    } finally {
      btn.classList.remove('loading', 'state-updating');
      if (!pluginInstalled) btn.disabled = false;
    }
  }

  $('checkUpdBtn').addEventListener('click', async () => {
    const btn = $('checkUpdBtn');
    if (btn.dataset.updReady === '1') {
      await runUpdateAll(btn);
      return;
    }
    btn.disabled = true;
    btn.classList.remove('state-update', 'state-updating', 'state-ok', 'state-danger');
    btn.classList.add('loading', 'state-checking');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '检查中…';
    const t0 = Date.now();
    try {
      const upd = await orcaApi.plugin.request('updates.check');
      const wait = Math.max(0, 420 - (Date.now() - t0));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      btn.classList.remove('state-checking');
      const updCount = countAvailableUpdates(upd);
      if (!upd || !upd.ok) {
        if (upd) renderUpdates(upd);
        flashButton(btn, '网络异常', 'state-danger');
      } else {
        // renderUpdates 内部已调用 syncCheckBtnState：
        // 有待更新 → 按钮停在「待更新 (N)」；没有 → 停在「检查更新」。
        renderUpdates(upd);
        if (updCount === 0) flashButton(btn, '已是最新 ✓', 'state-ok');
      }
    } catch (e) {
      btn.classList.remove('state-checking');
      btn.title = (e && e.message) ? String(e.message) : '检查失败';
      flashButton(btn, '检查失败', 'state-danger');
    } finally {
      btn.classList.remove('loading', 'state-checking');
      btn.disabled = false;
    }
  });

  function switchTab(tab) {
    state.activeTab = tab;
    if (tab === 'skills') {
      state.seenSkillsTab = true;
      const badge = $('skillsBadge');
      if (badge) badge.hidden = true;
    }
    $('paneDispatch').hidden = tab !== 'dispatch';
    $('paneSkills').hidden = tab !== 'skills';
    if ($('paneRules')) $('paneRules').hidden = tab !== 'rules';
    document.querySelectorAll('.top-tabs .tab-btn').forEach((b) => {
      const on = b.getAttribute('data-tab') === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const ind = $('tabIndicator');
    if (ind) {
      const offset = tab === 'skills' ? '100%' : (tab === 'rules' ? '200%' : '0');
      ind.style.transform = `translateX(${offset})`;
    }
    if (window.HXGlisse && window.HXGlisse.scan) {
      requestAnimationFrame(() => window.HXGlisse.scan(document));
    }
  }

  document.querySelector('.top-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    const tab = b.getAttribute('data-tab');
    switchTab(tab);
    if (tab === 'skills' && !state.lastUpd) {
      $('rescanSkillsBtn').click();
    }
  });

  $('skillSearch').addEventListener('input', (e) => {
    state.skillQuery = e.target.value || '';
    renderStore(state.lastUpd);
  });

  async function runGithubImport() {
    const inp = $('ghImportInput');
    const btn = $('ghImportBtn');
    if (!inp || !btn || btn.disabled) return;
    const url = inp.value.trim();
    if (!url) {
      flashButton(btn, '请粘贴链接', 'state-danger');
      inp.focus();
      return;
    }
    btn.disabled = true;
    inp.disabled = true;
    btn.classList.add('loading');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '导入中…';
    try {
      const res = await orcaApi.plugin.request('updates.importGithub', { url });
      if (res && res.ok) {
        inp.value = '';
        const cnt = Array.isArray(res.imported) ? res.imported.length : 0;
        const upd = await orcaApi.plugin.request('updates.check').catch(() => null);
        if (upd) renderUpdates(upd);
        flashButton(btn, `已导入 ${cnt} 项 ✓`, 'state-ok');
      } else {
        const msg = (res && res.error) ? String(res.error) : '导入失败';
        btn.title = msg;
        flashButton(btn, msg.length > 16 ? '导入失败' : msg, 'state-danger');
      }
    } catch (err) {
      const msg = err && err.message ? String(err.message) : '导入失败';
      btn.title = msg;
      flashButton(btn, '导入失败', 'state-danger');
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
      inp.disabled = false;
    }
  }

  if ($('ghImportBtn')) {
    $('ghImportBtn').addEventListener('click', runGithubImport);
  }
  if ($('ghImportInput')) {
    $('ghImportInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runGithubImport();
      }
    });
  }

  $('skillFilterRow').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sf]');
    if (!b) return;
    state.skillFilter = b.getAttribute('data-sf');
    $('skillFilterRow').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    renderStore(state.lastUpd);
  });

  if ($('skillToolFilterRow')) {
    $('skillToolFilterRow').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tf]');
      if (!b) return;
      state.skillToolFilter = b.getAttribute('data-tf') || 'all';
      renderStore(state.lastUpd);
    });
  }

  $('radarPills').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-toggle-target]');
    if (!btn) return;
    const name = btn.getAttribute('data-toggle-target');
    btn.disabled = true;
    try {
      await orcaApi.plugin.request('updates.toggleTarget', { name });
      const upd = await orcaApi.plugin.request('updates.check');
      renderUpdates(upd);
    } finally {
      btn.disabled = false;
    }
  });

  $('pruneBtn').addEventListener('click', async () => {
    const btn = $('pruneBtn');
    if (btn.dataset.confirmPrune !== '1') {
      btn.dataset.confirmPrune = '1';
      flashButton(btn, '再点确认清理', 'state-danger');
      setTimeout(() => { delete btn.dataset.confirmPrune; }, 2500);
      return;
    }
    delete btn.dataset.confirmPrune;
    btn.disabled = true;
    btn.classList.add('loading');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '清理中…';
    try {
      const res = await orcaApi.plugin.request('updates.pruneDisabled');
      if (res && res.ok) {
        flashButton(btn, `已清理 ${res.removedCount} 处 ✓`, 'state-ok');
        setTimeout(() => {
          orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
        }, 900);
      } else {
        flashButton(btn, '清理失败', 'state-danger');
      }
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  });

  function renderResidualSkills(res) {
    const list = $('residualList');
    const sum = $('residualSummary');
    if (!list || !sum) return;
    if (!res || !res.ok) {
      sum.textContent = '未纳管目录扫描失败：' + ((res && res.error) || '未知错误');
      list.hidden = true;
      list.innerHTML = '';
      return;
    }
    const dirs = Array.isArray(res.dirs) ? res.dirs : [];
    if (!dirs.length) {
      sum.textContent = '未发现未纳管的 Skill 目录';
      list.hidden = true;
      list.innerHTML = '';
      return;
    }
    const total = dirs.reduce((n, d) => n + (Array.isArray(d.skills) ? d.skills.length : 0), 0);
    sum.textContent = `发现 ${dirs.length} 处未纳管 Skill 目录（共 ${total} 个 Skill），请确认来源后逐个清理`;
    list.hidden = false;
    list.innerHTML = dirs.map((d) => (
      `<div class="residual-item">` +
        `<div class="residual-info">` +
          `<div class="residual-path" title="${esc(d.dir)}">${esc(d.display || d.dir)}</div>` +
          `<div class="residual-skills">${esc((d.skills || []).join('、'))}</div>` +
        `</div>` +
        `<button type="button" class="btn btn-sm btn-ghost" data-orig-label="清理此目录" data-residual-clean="${esc(d.dir)}"><span class="btn-label">清理此目录</span></button>` +
      `</div>`
    )).join('');
  }

  if ($('residualScanBtn')) {
    $('residualScanBtn').addEventListener('click', async () => {
      const btn = $('residualScanBtn');
      btn.disabled = true;
      const lbl = btn.querySelector('.btn-label');
      if (lbl) lbl.textContent = '扫描中…';
      try {
        const res = await orcaApi.plugin.request('updates.scanResidualSkills');
        renderResidualSkills(res);
        if (res && res.ok) flashButton(btn, res.dirs && res.dirs.length ? `发现 ${res.dirs.length} 处` : '无残留 ✓', res.dirs && res.dirs.length ? 'state-ok' : 'state-ok');
        else flashButton(btn, '扫描失败', 'state-danger');
      } catch {
        flashButton(btn, '扫描失败', 'state-danger');
      } finally {
        btn.disabled = false;
      }
    });
  }
  if ($('residualList')) {
    $('residualList').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-residual-clean]');
      if (!btn) return;
      const dir = btn.getAttribute('data-residual-clean') || '';
      if (!dir) return;
      if (btn.dataset.confirmDel !== '1') {
        btn.dataset.confirmDel = '1';
        flashButton(btn, '再点确认清理', 'state-danger');
        setTimeout(() => { delete btn.dataset.confirmDel; }, 2500);
        return;
      }
      delete btn.dataset.confirmDel;
      btn.disabled = true;
      const lbl = btn.querySelector('.btn-label');
      if (lbl) lbl.textContent = '清理中…';
      try {
        const res = await orcaApi.plugin.request('updates.cleanResidualSkills', { dirs: [dir] });
        if (res && res.ok) {
          flashButton(btn, `已清理 ${res.removedSkills || 0} 个 ✓`, 'state-ok');
          const again = await orcaApi.plugin.request('updates.scanResidualSkills').catch(() => null);
          if (again) renderResidualSkills(again);
        } else {
          flashButton(btn, '清理失败', 'state-danger');
        }
      } catch {
        flashButton(btn, '清理失败', 'state-danger');
      } finally {
        btn.disabled = false;
      }
    });
  }

  $('rescanSkillsBtn').addEventListener('click', async () => {
    const btn = $('rescanSkillsBtn');
    btn.disabled = true;
    btn.classList.add('loading');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '扫描中…';
    const t0 = Date.now();
    try {
      const upd = await orcaApi.plugin.request('updates.check');
      const wait = Math.max(0, 350 - (Date.now() - t0));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      renderUpdates(upd);
      flashButton(btn, '已刷新 ✓', 'state-ok');
    } catch (err) {
      flashButton(btn, '扫描失败', 'state-danger');
      const listEl = $('storeList');
      if (listEl) listEl.innerHTML = `<div class="store-empty">扫描出错：${esc(err && err.message ? err.message : String(err))}</div>`;
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  });

  $('syncAllBtn').addEventListener('click', async () => {
    const btn = $('syncAllBtn');
    btn.disabled = true;
    btn.classList.add('loading');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '补齐中…';
    try {
      const res = await orcaApi.plugin.request('updates.syncAllMissing');
      if (res && res.ok) {
        const msg = res.totalMissing === 0
          ? '已全端同步 ✓'
          : `已补齐 ${res.fixedSkills} 项 ✓`;
        flashButton(btn, msg, 'state-ok');
        setTimeout(() => {
          orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
        }, 900);
      } else if (res && res.fixedSkills > 0 && res.failedSkills > 0) {
        flashButton(btn, `补齐 ${res.fixedSkills} / 失败 ${res.failedSkills}`, 'state-danger');
        const sum = $('missingSummary');
        if (sum && res.error) sum.textContent = res.error;
        setTimeout(() => {
          orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
        }, 1200);
      } else {
        flashButton(btn, res && res.failedSkills ? `补齐失败 (${res.failedSkills})` : '补齐失败', 'state-danger');
        const sum = $('missingSummary');
        if (sum && res && res.error) sum.textContent = res.error;
      }
    } catch (err) {
      flashButton(btn, '补齐出错', 'state-danger');
      const sum = $('missingSummary');
      if (sum) sum.textContent = `补齐出错：${err && err.message ? err.message : String(err)}`;
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  });

  function renderStore(upd) {
    const listEl = $('storeList');
    if (!listEl) return;
    state.updates = upd;
    const catalog = (upd && Array.isArray(upd.skillsCatalog)) ? upd.skillsCatalog : [];
    const targets = (upd && Array.isArray(upd.syncedAgentNames)) ? upd.syncedAgentNames : [];
    const newAgents = (upd && Array.isArray(upd.newAgentsDetected)) ? upd.newAgentsDetected : [];
    const fullMask = (1 << targets.length) - 1;
    const isMissing = (x) => x.status !== 'not_installed' && typeof x.covMask === 'number' && x.covMask !== fullMask;
    const missingCnt = catalog.filter(isMissing).length;
    const updateCnt = catalog.filter((x) => x.status === 'update_available').length;

    // Tab 2 首次提醒角标（点进 Skill 管家后即消除，不再挤占空间）
    const missingItems = catalog.filter(isMissing);
    const missingTargets = [...new Set(missingItems.flatMap((x) => {
      const m = typeof x.covMask === 'number' ? x.covMask : 0;
      return targets.filter((t, i) => (m & (1 << i)) === 0);
    }))];
    const missingTip = missingCnt
      ? `${missingCnt} 项待补齐（缺于 ${missingTargets.join('、') || '部分目标'}）：${missingItems.map((x) => x.slug).join('、')}`
      : '';
    const badge = $('skillsBadge');
    if (badge) {
      badge.title = '';
      if (state.seenSkillsTab || state.activeTab === 'skills') {
        badge.hidden = true;
      } else if (newAgents.length > 0) {
        badge.textContent = '新端';
        badge.title = `检测到新安装的 Agent：${newAgents.join('、')}`;
        badge.hidden = false;
      } else if (updateCnt > 0) {
        badge.textContent = `更新 ${updateCnt}`;
        badge.title = `${updateCnt} 项有新版本待更新`;
        badge.hidden = false;
      } else if (missingCnt > 0) {
        // 旧文案只有一个「缺 9」，看不出缺什么、缺在哪，容易被当成索引损坏
        badge.textContent = `${missingCnt} 项待补齐`;
        badge.title = missingTip;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }

    // 雷达卡片（支持点击屏蔽残留目录）
    const allNames = (upd && Array.isArray(upd.allDetectedNames) && upd.allDetectedNames.length)
      ? upd.allDetectedNames
      : targets;
    const disabled = (upd && Array.isArray(upd.disabledTargets)) ? upd.disabledTargets : [];
    $('radarTitle').textContent = `已适配本机 Agent（${targets.length}/${allNames.length} 端 · 点击可开关）`;
    $('radarPills').innerHTML = allNames
      .map((t) => {
        const isOff = disabled.includes(t);
        return `<button type="button" class="radar-pill${isOff ? ' off' : ''}" data-toggle-target="${esc(t)}" title="${isOff ? '点击重新启用该目录同步' : '若未安装该软件（仅卸载残留目录），点击可屏蔽'}">${isOff ? '× ' : '✓ '}${esc(t)}</button>`;
      })
      .join('');

    const notice = $('newAgentNotice');
    if (newAgents.length > 0) {
      notice.textContent = `检测到新安装的 Agent：${newAgents.join('、')}，建议点击下方一键补齐全部 Skill。`;
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }

    const syncRow = $('syncAllRow');
    if (missingCnt > 0) {
      $('missingSummary').textContent = `发现 ${missingCnt} 个 Skill 存在 Agent 目录遗漏`;
      syncRow.hidden = false;
    } else {
      syncRow.hidden = true;
    }

    const pruneRow = $('pruneRow');
    if (disabled.length > 0) {
      $('pruneSummary').textContent = `已屏蔽 ${disabled.join('、')}，可一键剔除这些目录内的冗余副本`;
      pruneRow.hidden = false;
    } else {
      pruneRow.hidden = true;
    }

    const staleCnt = catalog.filter((x) => !x.protected && typeof x.daysAgo === 'number' && x.daysAgo >= 14).length;
    const userCnt = catalog.filter((x) => x.originTag === 'user' && x.sourceType !== 'github').length;
    const builtinCnt = catalog.filter((x) => x.protected).length;
    const githubCnt = catalog.filter((x) => x.sourceType === 'github').length;
    $('sfAll').textContent = String(catalog.length);
    $('sfUser').textContent = String(userCnt);
    $('sfBuiltin').textContent = String(builtinCnt);
    $('sfMissing').textContent = String(missingCnt);
    $('sfStale').textContent = String(staleCnt);
    if ($('cntGithub')) $('cntGithub').textContent = String(githubCnt);
    if ($('sfUpd')) $('sfUpd').textContent = String(catalog.filter((x) => x.status === 'update_available').length);
    // 「GitHub 索引」= 网站收录、指向 GitHub 仓库的条目（网站已不含 ZIP，只有引用）
    if ($('sfComm')) $('sfComm').textContent = String(catalog.filter((x) => x.originTag === 'community' || x.source === 'community').length);

    const toolCounts = new Map();
    for (const x of catalog) {
      const t = x.toolTag || '通用';
      toolCounts.set(t, (toolCounts.get(t) || 0) + 1);
    }
    const toolOrder = ['HyperFrames', 'Orca', 'Codex', 'Antigravity', '浏览器', '教学课件', '前端 UI', '刷题站', '通用'];
    const toolKeys = Array.from(toolCounts.keys()).sort((a, b) => {
      const ia = toolOrder.indexOf(a);
      const ib = toolOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, 'zh-CN');
    });
    if (state.skillToolFilter !== 'all' && !toolCounts.has(state.skillToolFilter)) {
      state.skillToolFilter = 'all';
    }
    const toolFilterRow = $('skillToolFilterRow');
    if (toolFilterRow) {
      if (toolKeys.length > 1) {
        toolFilterRow.hidden = false;
        toolFilterRow.innerHTML =
          `<button type="button" class="filter-pill${state.skillToolFilter === 'all' ? ' active' : ''}" data-tf="all">全部工具 <b>${catalog.length}</b></button>` +
          toolKeys.map((t) => `<button type="button" class="filter-pill${state.skillToolFilter === t ? ' active' : ''}" data-tf="${esc(t)}">${esc(t)} <b>${toolCounts.get(t)}</b></button>`).join('');
      } else {
        toolFilterRow.hidden = true;
        toolFilterRow.innerHTML = '';
      }
    }

    const kw = state.skillQuery.trim().toLowerCase();
    const filtered = catalog.filter((it) => {
      if (state.skillFilter === 'updatable' && it.status !== 'update_available') return false;
      if (state.skillFilter === 'user' && (it.originTag !== 'user' || it.sourceType === 'github')) return false;
      if (state.skillFilter === 'builtin' && !it.protected) return false;
      if (state.skillFilter === 'missing' && !isMissing(it)) return false;
      if (state.skillFilter === 'stale' && (it.protected || typeof it.daysAgo !== 'number' || it.daysAgo < 14)) return false;
      if (state.skillFilter === 'github' && it.sourceType !== 'github') return false;
      if (state.skillFilter === 'community' && !(it.originTag === 'community' || it.source === 'community')) return false;
      if (state.skillToolFilter !== 'all' && (it.toolTag || '通用') !== state.skillToolFilter) return false;
      if (!kw) return true;
      return `${it.slug} ${it.title} ${it.desc || ''} ${it.origDesc || ''} ${it.toolTag || ''}`.toLowerCase().includes(kw);
    });
    if (state.skillFilter === 'stale') {
      filtered.sort((a, b) => (b.daysAgo || 0) - (a.daysAgo || 0));
    } else {
      filtered.sort((a, b) => {
        const ua = a.status === 'update_available' ? 0 : 1;
        const ub = b.status === 'update_available' ? 0 : 1;
        if (ua !== ub) return ua - ub;
        return String(a.slug || '').localeCompare(String(b.slug || ''), 'en');
      });
    }

    if (!filtered.length) {
      listEl.innerHTML = '<div class="store-empty">当前筛选条件下没有 Skill。</div>';
      return;
    }

    function fmtDaysAgo(d) {
      if (typeof d !== 'number' || d < 0) return '';
      if (d === 0) return '<span class="used-tag">今天用过</span>';
      if (d === 1) return '<span class="used-tag">昨天用过</span>';
      if (d >= 14) return `<span class="used-tag stale">${d} 天未用</span>`;
      return `<span class="used-tag">${d} 天前用过</span>`;
    }

    function renderOriginBadge(it) {
      if (it.originTag === 'orca-builtin') return '<span class="src-tag orca-b" title="Orca 官方内置 Skill，不可删除">Orca 内置</span>';
      if (it.originTag === 'codex-builtin') return '<span class="src-tag codex-b" title="Codex CLI 官方内置 Skill（只读，不可删除）">Codex 内置</span>';
      if (it.originTag === 'antigravity-builtin') return '<span class="src-tag agy-b" title="Antigravity 官方内置 Skill（只读，不可删除）">Antigravity 内置</span>';
      if (it.originTag === 'plugin-core') return '<span class="src-tag builtin" title="本插件配套核心 Skill，不建议删除">插件配套</span>';
      if (it.originTag === 'app-builtin') return '<span class="src-tag builtin" title="软件内置核心 Skill，不建议删除">软件内置</span>';
      if (it.originTag === 'community') {
        const repo = it.githubRepo ? ` · ${it.githubRepo}` : '';
        return `<span class="src-tag github" title="来自网站 Skill 索引的 GitHub 引用${esc(repo)}">GitHub 索引</span>`;
      }
      if (it.sourceType === 'github') return `<span class="src-tag github" title="GitHub 来源：${esc(it.githubRepo || '')}${it.isGitRepo ? ' (git 仓库)' : ''}">GitHub</span>`;
      return '<span class="src-tag user" title="非 GitHub 源的本地/第三方导入 Skill，可放心卸载">第三方</span>';
    }

    function renderToolBadge(it) {
      const tool = String(it.toolTag || '').trim();
      if (!tool) return '';
      const clsMap = {
        HyperFrames: 'tool-hyperframes',
        Orca: 'tool-orca',
        Codex: 'tool-codex',
        Antigravity: 'tool-antigravity',
        浏览器: 'tool-browser',
        教学课件: 'tool-teach',
        '前端 UI': 'tool-ui'
      };
      const cls = clsMap[tool] || 'tool-common';
      return `<span class="tool-tag ${cls}" title="所属工具：${esc(tool)}">${esc(tool)}</span>`;
    }

    listEl.innerHTML = filtered
      .map((it) => {
        const srcBadge = renderOriginBadge(it);
        const toolBadge = renderToolBadge(it);

        const presentIn = [];
        const missingIn = [];
        if (it.status !== 'not_installed') {
          targets.forEach((n, idx) => {
            if ((it.covMask & (1 << idx)) !== 0) presentIn.push(n);
            else missingIn.push(n);
          });
        }
        const tipHtml =
          `<span class="sync-tip-bubble" role="tooltip">` +
            `<span class="sync-tip-line"><span class="sync-tip-ok">已同步（${presentIn.length}）：</span>${esc(presentIn.join('、') || '无')}</span>` +
            `<span class="sync-tip-line"><span class="sync-tip-miss">待补齐（${missingIn.length}）：</span>${esc(missingIn.join('、') || '无')}</span>` +
          `</span>`;

        const useBtn = `<button type="button" class="btn btn-sm btn-outline" data-orig-label="使用" data-store-act="use" data-slug="${esc(it.slug)}" title="复制调用提示词，粘贴到对话即可启用该 Skill"><span class="btn-label">使用</span></button>`;
        const delBtn = it.protected
          ? ''
          : `<button type="button" class="btn btn-sm btn-ghost" data-orig-label="卸载" data-store-act="remove" data-slug="${esc(it.slug)}"><span class="btn-label">卸载</span></button>`;

        const ghAttrs =
          ` data-source-type="${esc(it.sourceType || it.source || 'community')}"` +
          (it.githubRepo ? ` data-github-repo="${esc(it.githubRepo)}"` : '') +
          (it.remoteSha ? ` data-remote-sha="${esc(it.remoteSha)}"` : '');

        let opsHtml = '';
        if (it.status === 'not_installed') {
          opsHtml = `<button type="button" class="btn btn-sm btn-primary" data-orig-label="一键安装" data-store-act="install" data-slug="${esc(it.slug)}" data-ver="${esc(it.remoteVersion)}" data-url="${esc(it.zipUrl)}"${ghAttrs}><span class="btn-label">一键安装</span></button>`;
        } else if (it.status === 'update_available') {
          opsHtml =
            useBtn +
            `<button type="button" class="btn btn-sm btn-primary" data-orig-label="更新到本地" data-store-act="update" data-slug="${esc(it.slug)}" data-ver="${esc(it.remoteVersion)}" data-url="${esc(it.zipUrl)}"${ghAttrs}><span class="btn-label">更新到本地</span></button>` +
            delBtn;
        } else if (it.status === 'missing_targets') {
          opsHtml =
            useBtn +
            `<span class="sync-tip-wrap">` +
              `<button type="button" class="btn btn-sm btn-primary" data-orig-label="补齐 (${presentIn.length}/${targets.length})" data-store-act="sync" data-slug="${esc(it.slug)}"><span class="btn-label">补齐 (${presentIn.length}/${targets.length})</span></button>` +
              tipHtml +
            `</span>` +
            delBtn;
        } else if (it.originTag === 'codex-builtin' || it.originTag === 'antigravity-builtin') {
          opsHtml = useBtn + `<span class="store-done">内置只读</span>`;
        } else {
          opsHtml = useBtn + `<span class="store-done">已全端同步 ✓</span>` + delBtn;
        }

        const showSubSlug = it.title !== it.slug && !/^\d+$/.test(it.slug);
        let verPartHtml = '';
        if (it.source === 'community' && it.githubRepo) {
          // 网站条目现在只给 GitHub 引用：优先显示可点击仓库（带 SHA 对比），没有版本号可显示
          const shaText = it.status === 'update_available' && it.localVersion && it.remoteVersion
            ? ` (${it.localVersion} → ${it.remoteVersion})`
            : '';
          verPartHtml = `<a class="gh-repo-link" href="https://github.com/${esc(it.githubRepo)}" target="_blank" rel="noopener noreferrer" title="在 GitHub 打开 ${esc(it.githubRepo)}">${esc(it.githubRepo)} ↗</a>${esc(shaText)}`;
        } else if (it.source === 'community') {
          const verStr = it.status === 'update_available' && it.localVersion && it.remoteVersion
            ? `${it.localVersion} → ${it.remoteVersion}`
            : (it.remoteVersion || it.localVersion);
          if (verStr) verPartHtml = esc(verStr);
        } else if (it.sourceType === 'github' && it.githubRepo) {
          const shaText = it.status === 'update_available' && it.localSha && it.remoteSha
            ? ` (${it.localSha} → ${it.remoteSha})`
            : it.localSha
              ? ` (${it.localSha})`
              : '';
          verPartHtml = `<a class="gh-repo-link" href="https://github.com/${esc(it.githubRepo)}" target="_blank" rel="noopener noreferrer" title="在 GitHub 打开 ${esc(it.githubRepo)}" style="color:inherit;text-decoration:underline;text-underline-offset:2px;">${esc(it.githubRepo)} ↗</a>${esc(shaText)}`;
        }
        const usedHtml = it.status !== 'not_installed' ? fmtDaysAgo(it.daysAgo) : '';
        const metaParts = [];
        if (showSubSlug) metaParts.push(esc(it.slug));
        if (verPartHtml) metaParts.push(verPartHtml);
        if (usedHtml) metaParts.push(usedHtml);
        const metaHtml = metaParts.length ? `<span class="store-meta">${metaParts.join(' · ')}</span>` : '';

        const hasOrig = Boolean(it.origDesc && it.origDesc !== it.desc);
        const needTip = (it.desc && it.desc.length > 38) || hasOrig;
        const origHtml = hasOrig ? `<span class="desc-orig-line">原文：${esc(it.origDesc)}</span>` : '';
        const descHtml = it.desc
          ? `<div class="desc-wrap"><p class="store-desc">${esc(it.desc)}</p>${needTip ? `<span class="desc-full-bubble" role="tooltip">${esc(it.desc)}${origHtml}</span>` : ''}</div>`
          : '';

        return (
          `<article class="store-card lg-glass">` +
            `<div class="store-top">` +
              `<div class="store-info">` +
                `<div class="store-title-row"><span class="store-name">${esc(it.title)}</span>${toolBadge}${srcBadge}</div>` +
                metaHtml +
              `</div>` +
              `<div class="store-ops">${opsHtml}</div>` +
            `</div>` +
            descHtml +
          `</article>`
        );
      })
      .join('');
  }

  function renderUpdates(upd) {
    state.lastUpd = upd;
    if (upd && upd.localVersion && $('verLabel')) {
      // 版本号放在页脚「检查更新」旁，只显示版本号本身，标签放到 title 里
      $('verLabel').textContent = `v${upd.localVersion}`;
      $('verLabel').title = `当前插件版本 ${upd.localVersion}`;
    }
    renderStore(upd);
    syncCheckBtnState(upd);
    const bar = $('updateBar');
    if (bar) { bar.hidden = true; bar.innerHTML = ''; }
    return;
    const list = [];
    if (upd && upd.pluginUpdate && upd.pluginUpdate.hasUpdate) list.push(upd.pluginUpdate);
    if (upd && Array.isArray(upd.skillUpdates)) {
      for (const s of upd.skillUpdates) if (s.hasUpdate) list.push(s);
    }
    if (!list.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML = list
      .map((u) => {
        const tag = u.kind === 'plugin' ? '插件更新' : (u.sourceType === 'github' ? 'GitHub Skill 更新' : 'Skill 更新');
        const btnText = '现在更新';
        return (
          `<div class="upd-row">` +
            `<div class="upd-info">` +
              `<span class="upd-title">${tag} · ${esc(u.title)}</span>` +
              `<span class="upd-ver">${esc(u.localVersion)} → ${esc(u.remoteVersion)}</span>` +
            `</div>` +
            `<button type="button" class="btn btn-sm btn-primary" data-orig-label="${btnText}" data-upd-kind="${esc(u.kind)}" data-upd-slug="${esc(u.slug)}" data-upd-ver="${esc(u.remoteVersion)}" data-upd-url="${esc(u.zipUrl)}" data-source-type="${esc(u.sourceType || 'community')}" data-github-repo="${esc(u.githubRepo || '')}" data-remote-sha="${esc(u.remoteSha || '')}"><span class="btn-label">${btnText}</span></button>` +
          `</div>`
        );
      })
      .join('');
  }

  $('storeList').addEventListener('click', async (e) => {
    const ghLink = e.target.closest('a.gh-repo-link');
    if (ghLink) {
      e.preventDefault();
      const url = ghLink.getAttribute('href') || '';
      if (url) orcaApi.plugin.request('shell.openUrl', { url }).catch(() => {});
      return;
    }
    const btn = e.target.closest('button[data-store-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-store-act');
    const slug = btn.getAttribute('data-slug');
    if (act === 'use' && slug) {
      const promptText = `请先读取并严格遵循 $${slug} 技能规范，帮我处理以下任务：`;
      try {
        await navigator.clipboard.writeText(promptText);
        flashButton(btn, '已复制 ✓', 'state-ok');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = promptText;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        flashButton(btn, '已复制 ✓', 'state-ok');
      }
      return;
    }
    if (act === 'remove') {
      if (btn.dataset.confirmDel !== '1') {
        btn.dataset.confirmDel = '1';
        flashButton(btn, '再点确认卸载', 'state-danger');
        setTimeout(() => { delete btn.dataset.confirmDel; }, 2200);
        return;
      }
      delete btn.dataset.confirmDel;
    }
    btn.disabled = true;
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = act === 'remove' ? '卸载中…' : act === 'sync' ? '补齐中…' : act === 'update' ? '更新中…' : '安装中…';
    try {
      if (act === 'remove') {
        const res = await orcaApi.plugin.request('updates.removeSkill', { slug });
        if (res && res.ok) {
          const upd = await orcaApi.plugin.request('updates.check').catch(() => null);
          if (upd) renderUpdates(upd);
        } else {
          flashButton(btn, '卸载失败', 'state-danger');
        }
      } else if (act === 'sync') {
        const res = await orcaApi.plugin.request('updates.syncSkill', { slug });
        if (res && res.ok) {
          flashButton(btn, '已补齐 ✓', 'state-ok');
          setTimeout(() => {
            orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
          }, 800);
        } else {
          flashButton(btn, '补齐失败', 'state-danger');
        }
      } else {
        const version = btn.getAttribute('data-ver') || '';
        const zipUrl = btn.getAttribute('data-url') || '';
        const sourceType = btn.getAttribute('data-source-type') || 'community';
        const githubRepo = btn.getAttribute('data-github-repo') || '';
        const remoteSha = btn.getAttribute('data-remote-sha') || '';
        const res = await orcaApi.plugin.request('updates.applySkill', {
          slug,
          version,
          zipUrl,
          sourceType: sourceType === 'github' ? 'github' : 'community',
          githubRepo: githubRepo || undefined,
          remoteSha: remoteSha || undefined
        });
        if (res && res.ok) {
          flashButton(btn, act === 'update' ? '已更新 ✓' : '已装好 ✓', 'state-ok');
          setTimeout(() => {
            orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
          }, 900);
        } else {
          flashButton(btn, act === 'update' ? '更新失败' : '安装失败', 'state-danger');
        }
      }
    } finally {
      btn.disabled = false;
    }
  });

  $('updateBar').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-upd-kind]');
    if (!btn) return;
    const kind = btn.getAttribute('data-upd-kind');
    const slug = btn.getAttribute('data-upd-slug');
    const version = btn.getAttribute('data-upd-ver');
    const zipUrl = btn.getAttribute('data-upd-url');
    btn.disabled = true;
    btn.classList.add('loading');
    const lbl = btn.querySelector('.btn-label');
    if (lbl) lbl.textContent = '更新中…';
    try {
      if (kind === 'skill') {
        const sourceType = btn.getAttribute('data-source-type') || 'community';
        const githubRepo = btn.getAttribute('data-github-repo') || '';
        const remoteSha = btn.getAttribute('data-remote-sha') || '';
        const res = await orcaApi.plugin.request('updates.applySkill', {
          slug,
          version,
          zipUrl,
          sourceType: sourceType === 'github' ? 'github' : 'community',
          githubRepo: githubRepo || undefined,
          remoteSha: remoteSha || undefined
        });
        if (res && res.ok) {
          flashButton(btn, '已自动更新 ✓', 'state-ok');
          setTimeout(() => {
            orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
          }, 1600);
        } else {
          flashButton(btn, '更新失败', 'state-danger');
        }
      } else {
        const res = await orcaApi.plugin.request('updates.applyPlugin', { slug, version, zipUrl });
        if (res && res.ok) {
          if (res.installed) {
            try { localStorage.setItem('yeye_just_updated', '1'); } catch {}
            if (lbl) lbl.textContent = '更新成功，正在重载…';
            btn.classList.add('state-ok');
            setTimeout(() => { location.reload(); }, 1000);
            return;
          }
          flashButton(btn, '新权限需授权(已复制命令)', 'state-danger');
        } else {
          flashButton(btn, '更新失败', 'state-danger');
        }
      }
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  });


  async function requestWithRetry(name, input, tries = 3) {
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        return await orcaApi.plugin.request(name, input);
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    throw lastErr;
  }

  const CACHE_CFG_KEY = 'yeye-router:cfg-cache';
  const CACHE_ENV_KEY = 'yeye-router:env-cache';

  function readCache(key) {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : null; } catch { return null; }
  }
  function writeCache(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
  }

  async function init() {
    if (orcaApi && orcaApi.plugin) {
      orcaApi.plugin.on('routing.changed', (cfg) => {
        writeCache(CACHE_CFG_KEY, cfg);
        if (!isAutoSaving) applyConfig(cfg);
      });

      // 1. 0ms 秒开：先用上次本地缓存立刻渲染 4 张角色卡，绝不空白等待
      const cachedEnv = readCache(CACHE_ENV_KEY);
      if (cachedEnv && typeof cachedEnv === 'object') state.env = cachedEnv;
      const cachedCfg = readCache(CACHE_CFG_KEY);
      if (cachedCfg && Array.isArray(cachedCfg.roles) && cachedCfg.roles.length) {
        applyConfig(cachedCfg);
      }

      // 2. 毫秒级拉取真实配置（只读本地存储，不等慢速 CLI 探测）
      const cfgPromise = requestWithRetry('routing.get')
        .then((cfg) => {
          if (cfg && Array.isArray(cfg.roles)) {
            writeCache(CACHE_CFG_KEY, cfg);
            if (!state.dirty) applyConfig(cfg);
          }
        })
        .catch(() => {
          if (!state.roles.length) {
            applyConfig({ roles: buildAdaptivePresets()[0].roles, presetId: 'balanced', updatedAt: '' });
          }
        });

      // 3. 后台异步探测本机 Agent / 模型，探测完静默刷新下拉列表
      const envPromise = requestWithRetry('env.detect')
        .then((env) => {
          if (env && typeof env === 'object') {
            state.env = env;
            writeCache(CACHE_ENV_KEY, env);
            if (state.roles.length) renderRoles();
          }
        })
        .catch(() => {});

      await cfgPromise;
      void envPromise;
      void loadLocalSkillPreviews();

      // 4. 后台检查云端更新与 Skill 状态，不阻塞首屏
      requestWithRetry('updates.check')
        .then((upd) => renderUpdates(upd))
        .catch((err) => {
          const listEl = $('storeList');
          if (listEl) listEl.innerHTML = `<div class="store-empty">初始扫描失败：${esc(err && err.message ? err.message : String(err))}</div>`;
        });

      setInterval(() => {
        orcaApi.plugin.request('updates.check').then(renderUpdates).catch(() => {});
      }, 12 * 60 * 60 * 1000);
    }
  }

  void init();
})();

/* 插件真实装了新版本并重载后，保留「更新成功 ✓」过渡提示（只有装过才走这里） */
try {
  if (localStorage.getItem('yeye_just_updated') === '1') {
    localStorage.removeItem('yeye_just_updated');
    const b = document.getElementById('checkUpdBtn');
    if (b) {
      b.classList.add('state-ok');
      const l = b.querySelector('.btn-label');
      if (l) l.textContent = '更新成功 ✓';
      setTimeout(() => {
        b.classList.remove('state-ok');
        if (l) l.textContent = b.dataset.origLabel || '检查更新';
      }, 3500);
    }
  }
} catch {}

/* 2026-12-06：支持直接拖入 SKILL.md / .zip 到导入框一键全端安装 */
(function () {
  const row = document.getElementById('ghImportRow');
  const btn = document.getElementById('ghImportBtn');
  if (!row || !btn) return;
  row.addEventListener('dragover', (e) => {
    e.preventDefault();
    row.style.outline = '2px dashed #3b82f6';
    row.style.outlineOffset = '2px';
  });
  row.addEventListener('dragleave', () => { row.style.outline = ''; });
  row.addEventListener('drop', async (e) => {
    e.preventDefault();
    row.style.outline = '';
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (!lower.endsWith('.md') && !lower.endsWith('.zip')) {
      btn.classList.add('state-danger');
      const l = btn.querySelector('.btn-label');
      if (l) l.textContent = '仅支持.md/.zip';
      setTimeout(() => { btn.classList.remove('state-danger'); if (l) l.textContent = btn.dataset.origLabel || '导入'; }, 2200);
      return;
    }
    btn.disabled = true;
    const l = btn.querySelector('.btn-label');
    if (l) l.textContent = '导入中…';
    try {
      let payload;
      if (lower.endsWith('.md')) {
        payload = { fileName: f.name, text: await f.text() };
      } else {
        const buf = new Uint8Array(await f.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
        payload = { fileName: f.name, contentBase64: btoa(bin) };
      }
      const res = await window.orcaApi.plugin.request('updates.importFile', payload);
      if (res && res.ok) {
        btn.classList.add('state-ok');
        if (l) l.textContent = `已导入 ${(res.imported || []).length} 项 ✓`;
        const upd = await window.orcaApi.plugin.request('updates.check').catch(() => null);
        if (upd && typeof renderUpdates === 'function') renderUpdates(upd);
      } else {
        btn.classList.add('state-danger');
        if (l) l.textContent = (res && res.error) ? String(res.error).slice(0, 12) : '导入失败';
      }
    } catch {
      btn.classList.add('state-danger');
      if (l) l.textContent = '导入失败';
    } finally {
      btn.disabled = false;
      setTimeout(() => {
        btn.classList.remove('state-ok', 'state-danger');
        if (l) l.textContent = btn.dataset.origLabel || '导入';
      }, 2400);
    }
  });

})();

(function () {
  // ========== 规则库模块（纯本地自定义，不内置任何私人规则） ==========
  const $ = (id) => document.getElementById(id);
  const orcaApi = window.orca;
  const RULES_STORAGE_KEY = 'yeye_rules_v1';
  const RULE_NAME_SUFFIX_RE = /[\s·•・]+(?:项目规则|总规则)\s*$/;
  let ruleFilter = 'all';
  let editingRuleId = null;
  let rulesCache = null;

  function cleanRuleName(name) {
    const raw = String(name == null ? '' : name).trim();
    const cleaned = raw.replace(RULE_NAME_SUFFIX_RE, '').trim();
    return cleaned || raw;
  }

  function normalizeRuleNames(list) {
    let changed = false;
    const rules = (Array.isArray(list) ? list : []).map((r) => {
      if (!r || typeof r !== 'object') return r;
      const clean = cleanRuleName(r.name);
      if (clean !== r.name) {
        changed = true;
        return { ...r, name: clean };
      }
      return r;
    });
    return { rules, changed };
  }

  function compareRuleNames(a, b) {
    const an = cleanRuleName(a && a.name) || '未命名规则';
    const bn = cleanRuleName(b && b.name) || '未命名规则';
    return an.localeCompare(bn, 'zh-CN', { numeric: true, sensitivity: 'base' });
  }

  function loadRules() {
    if (Array.isArray(rulesCache)) return rulesCache;
    try {
      const raw = localStorage.getItem(RULES_STORAGE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      const normalized = normalizeRuleNames(arr);
      rulesCache = normalized.rules;
      if (normalized.changed) {
        try { localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(rulesCache)); } catch {}
        try {
          if (orcaApi && orcaApi.plugin) orcaApi.plugin.request('rules.save', { rules: rulesCache }).catch(() => {});
        } catch { /* ignore */ }
      }
      return rulesCache;
    } catch {
      rulesCache = [];
      return rulesCache;
    }
  }

  function saveRules(rules) {
    rulesCache = normalizeRuleNames(rules).rules;
    try {
      localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(rulesCache));
    } catch { /* ignore */ }
    try {
      orcaApi.plugin.request('rules.save', { rules: rulesCache }).catch(() => {});
    } catch { /* ignore */ }
  }

  async function hydrateRulesFromWorker() {
    try {
      if (!orcaApi || !orcaApi.plugin) return;
      const res = await orcaApi.plugin.request('rules.load', {});
      if (res && res.ok && Array.isArray(res.rules)) {
        const normalized = normalizeRuleNames(res.rules);
        if (normalized.changed) {
          saveRules(normalized.rules);
        } else {
          rulesCache = normalized.rules;
          try { localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(rulesCache)); } catch {}
        }
        renderRules();
      } else {
        const emptyEl = $('ruleEmptyTip');
        if (emptyEl) {
          emptyEl.hidden = false;
          emptyEl.textContent = '规则库加载失败：' + ((res && res.error) || 'Worker 未返回有效列表');
        }
      }
    } catch (err) {
      const emptyEl = $('ruleEmptyTip');
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.textContent = '规则库 RPC 异常：' + (err && err.message ? err.message : String(err));
      }
    }
  }

  window.__yeyePromptComposer.getMountedRulesText = getMountedRulesText;
  function getMountedRulesText() {
    const rules = loadRules().filter((r) => r && r.enabled && r.content && r.content.trim());
    if (!rules.length) return '';
    const ordered = [
      ...rules.filter((r) => r.scope === 'global').sort(compareRuleNames),
      ...rules.filter((r) => r.scope !== 'global').sort(compareRuleNames)
    ];
    return ordered.map((r) => {
      const tag = r.scope === 'global' ? '总规则' : '项目规则';
      const loc = r.folder ? `（${r.folder}）` : '';
      return `【${tag}：${cleanRuleName(r.name) || '未命名规则'}${loc}】\n${r.content.trim()}`;
    }).join('\n\n');
  }

  function escapeRuleHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function renderRules() {
    const listEl = $('ruleList');
    const emptyEl = $('ruleEmptyTip');
    if (!listEl || !emptyEl) return;
    const allRules = loadRules();
    const sourceRules = ruleFilter === 'all' ? allRules : allRules.filter((r) => r.scope === ruleFilter);
    const filtered = sourceRules.slice().sort(compareRuleNames);
    emptyEl.hidden = filtered.length > 0;
    listEl.innerHTML = '';

    filtered.forEach((rule) => {
      const card = document.createElement('div');
      card.className = 'rule-card-compact';
      const scopeLabel = rule.scope === 'global' ? '总规则' : '项目规则';
      const scopeCls = rule.scope === 'global' ? 'scope-global' : 'scope-project';
      const ruleName = cleanRuleName(rule.name) || '未命名规则';
      const preview = String(rule.content || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      card.title = `${ruleName}${rule.folder ? ' · ' + rule.folder : ''}\n${preview || '（空内容）'}`;
      card.innerHTML = `
        <div class="rule-card-info">
          <div class="rule-card-top">
            <span class="rule-scope-badge ${scopeCls}">${scopeLabel}</span>
            <span class="rule-card-name">${escapeRuleHtml(ruleName)}</span>
          </div>
          ${rule.folder ? `<div class="rule-card-folder">📁 ${escapeRuleHtml(rule.folder)}</div>` : ''}
        </div>
        <div class="rule-card-actions">
          <button type="button" class="btn btn-xs btn-sky" data-rule-act="copy" data-rule-id="${escapeRuleHtml(rule.id)}" title="复制规则全文发给 AI">复制</button>
          <button type="button" class="btn btn-xs btn-ghost" data-rule-act="edit" data-rule-id="${escapeRuleHtml(rule.id)}">编辑</button>
          <button type="button" class="btn btn-xs btn-ghost" data-rule-act="del" data-rule-id="${escapeRuleHtml(rule.id)}">删</button>
          <label class="switch" title="开启后随「开局通用提示词」一并复制">
            <input type="checkbox" data-rule-act="toggle" data-rule-id="${escapeRuleHtml(rule.id)}" ${rule.enabled ? 'checked' : ''}>
            <span class="slider"></span>
          </label>
        </div>
      `;
      listEl.appendChild(card);
    });
  }

  function openRuleModal(rule) {
    const bd = $('ruleModalBackdrop');
    if (!bd) return;
    editingRuleId = rule ? rule.id : null;
    $('ruleModalTitle').textContent = rule ? '编辑规则' : '新建规则';
    $('ruleNameInput').value = rule ? cleanRuleName(rule.name || '') : '';
    $('ruleScopeSelect').value = rule ? (rule.scope || 'project') : 'project';
    if ($('ruleFolderInput')) $('ruleFolderInput').value = rule ? (rule.folder || '') : '';
    $('ruleContentInput').value = rule ? (rule.content || '') : '';
    bd.hidden = false;
    $('ruleNameInput').focus();
  }

  function closeRuleModal() {
    const bd = $('ruleModalBackdrop');
    if (bd) bd.hidden = true;
    editingRuleId = null;
  }

  async function importRuleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => /\.(md|markdown|txt)$/i.test(f.name || ''));
    if (!files.length) return;
    const rules = loadRules();
    for (const file of files) {
      const content = await file.text();
      const baseName = cleanRuleName(file.name.replace(/\.(md|markdown|txt)$/i, ''));
      const existing = rules.find((r) => r && cleanRuleName(r.name) === baseName);
      if (existing) {
        existing.content = content;
        existing.updatedAt = Date.now();
      } else {
        const isGlobal = /总规则|多Agent协作/i.test(baseName);
        rules.unshift({
          id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: baseName,
          scope: isGlobal ? 'global' : 'project',
          folder: '',
          content,
          enabled: true,
          updatedAt: Date.now()
        });
      }
    }
    saveRules(rules);
    renderRules();
  }

  if ($('addRuleBtn')) {
    $('addRuleBtn').addEventListener('click', () => openRuleModal(null));
  }
  if ($('importRuleBtn') && $('ruleFileInput')) {
    $('importRuleBtn').addEventListener('click', () => $('ruleFileInput').click());
    $('ruleFileInput').addEventListener('change', async (e) => {
      await importRuleFiles(e.target.files);
      e.target.value = '';
    });
  }
  if ($('ruleDropZone')) {
    const dz = $('ruleDropZone');
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('is-dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz.addEventListener('drop', async (e) => {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      await importRuleFiles(e.dataTransfer && e.dataTransfer.files);
    });
  }
  document.querySelectorAll('.rule-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ruleFilter = btn.getAttribute('data-rule-filter') || 'all';
      document.querySelectorAll('.rule-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderRules();
    });
  });
  if ($('ruleList')) {
    $('ruleList').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-rule-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-rule-act');
      const id = btn.getAttribute('data-rule-id');
      const rules = loadRules();
      const idx = rules.findIndex((r) => r.id === id);
      if (idx < 0) return;
      if (act === 'copy') {
        const res = await orcaApi.plugin.request('clipboard.copy', { text: rules[idx].content || '' });
        const ok = !!(res && res.ok);
        const orig = btn.textContent;
        btn.textContent = ok ? '已复制 ✓' : '复制失败';
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } else if (act === 'edit') {
        openRuleModal(rules[idx]);
      } else if (act === 'del') {
        rules.splice(idx, 1);
        saveRules(rules);
        renderRules();
      }
    });
    $('ruleList').addEventListener('change', (e) => {
      const inp = e.target.closest('input[data-rule-act="toggle"]');
      if (!inp) return;
      const id = inp.getAttribute('data-rule-id');
      const rules = loadRules();
      const target = rules.find((r) => r.id === id);
      if (target) {
        target.enabled = !!inp.checked;
        saveRules(rules);
      }
    });
  }
  if ($('ruleModalClose')) $('ruleModalClose').addEventListener('click', closeRuleModal);
  if ($('ruleModalCancel')) $('ruleModalCancel').addEventListener('click', closeRuleModal);
  if ($('ruleModalSave')) {
    $('ruleModalSave').addEventListener('click', () => {
      const name = cleanRuleName(($('ruleNameInput').value || '').trim()) || '未命名规则';
      const scope = $('ruleScopeSelect').value === 'global' ? 'global' : 'project';
      const folder = $('ruleFolderInput') ? ($('ruleFolderInput').value || '').trim() : '';
      const content = $('ruleContentInput').value || '';
      const rules = loadRules();
      if (editingRuleId) {
        const target = rules.find((r) => r.id === editingRuleId);
        if (target) {
          target.name = name;
          target.scope = scope;
          target.folder = folder;
          target.content = content;
          target.updatedAt = Date.now();
        }
      } else {
        rules.unshift({
          id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name,
          scope,
          folder,
          content,
          enabled: true,
          updatedAt: Date.now()
        });
      }
      saveRules(rules);
      closeRuleModal();
      renderRules();
    });
  }
  // 编辑规则弹窗内支持点击选择 & 拖拽 .md 文件直接覆盖正文
  async function loadMdIntoModal(file) {
    if (!file) return;
    const text = await file.text();
    if ($('ruleContentInput')) $('ruleContentInput').value = text;
    if ($('ruleNameInput') && !$('ruleNameInput').value.trim()) {
      $('ruleNameInput').value = cleanRuleName(String(file.name || '').replace(/\.(md|markdown|txt)$/i, ''));
    }
  }
  if ($('ruleModalImportBtn') && $('ruleModalFileInput')) {
    $('ruleModalImportBtn').addEventListener('click', () => $('ruleModalFileInput').click());
    $('ruleModalFileInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) await loadMdIntoModal(f);
      e.target.value = '';
    });
  }
  const modalCardEl = document.querySelector('#ruleModalBackdrop .rule-modal-card');
  if (modalCardEl) {
    ['dragenter', 'dragover'].forEach((ev) => {
      modalCardEl.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        modalCardEl.classList.add('rule-modal-drop-active');
      });
    });
    ['dragleave', 'drop'].forEach((ev) => {
      modalCardEl.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        modalCardEl.classList.remove('rule-modal-drop-active');
      });
    });
    modalCardEl.addEventListener('drop', async (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) await loadMdIntoModal(f);
    });
  }
  renderRules();
  hydrateRulesFromWorker();
})();
