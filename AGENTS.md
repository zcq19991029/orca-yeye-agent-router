<!-- orca-yeye-agent-router · 本地唯一规则文件（完整总规则与项目规则已迁入 Orca「夜夜 Agent 工作台 → 规则库」插件） -->

# orca-yeye-agent-router · 项目规则

> 更新时间：2026-12-13 ｜ 插件规则流 + 本地唯一 `AGENTS.md` + `SESSION-STATE.md`

---

## 1. 项目定位

**夜夜 Agent 工作台（`yeye-agent-router`）** 是 Orca 右侧边栏插件，已从原 `yeye-tools` 仓库剥离为独立仓库与独立 Orca 工作区。
核心职责：自动探测本机已安装的 Agent 与真实可用模型；把「挂载提示词、多 Agent 任务拆分、挂载 Skill、规则库、Skill 管家」收在一页，一键复制成可粘进会话的指令，并提供基于 GitHub 仓库的插件自更新与 Skill 统筹能力。

---

## 2. 边界

**负责**
- Orca 侧边栏插件本体（`orca-plugin.json`、`src/worker.ts`、`src/panel.html`、`src/panel.js`、`src/panel.css`、`src/protocol.ts` 及根部同步源码）
- 规则库（总规则与各子项目规则的本机持久化、开关挂载、单条复制、拖拽 `.md` 覆盖更新）
- 插件自更新（GitHub Contents API 版本探测、ZIP 拉取与剥离顶层目录、免重新审批重启刷新）
- Skill 管家（本机多端 Skill 目录探测、GitHub 链接导入、全端补齐与版本对比）

**不负责**
- 技能社区站后端与静态站点（`zcq1029zjy1216.cn` 仅作只读索引，不存放 ZIP，不提供下载更新）
- 其他业务项目的源码、数据库与发布
- Orca 宿主本体或其他独立插件（如 `yeye-dev-tools`）

---

## 3. 技术栈与入口

- **运行时**：Orca Plugin API v1（`execution: "trusted-worker"`，`engines.orca >= 1.4.248`），TypeScript + 原生 HTML/CSS/JS（无框架构建链）
- **清单与入口**：
  - 插件清单：`orca-plugin.json`（`id: "yeye-agent-router"`，`publisher: "zcq19991029"`）
  - Worker 入口：`src/worker.ts`（根目录 `worker.ts` 保持同步）
  - 面板入口：`src/panel.html`（配合 `src/panel.js`、`src/panel.css`、`src/protocol.ts` 及根目录同步文件）
- **安装与重载命令**：
  - 安装：`orca plugin install https://github.com/zcq19991029/orca-yeye-agent-router`
  - 重启刷新：`orca plugin restart yeye-agent-router` + 打开面板（避免 `disable/enable` 触发重复权限审批）

---

## 4. 专属口径

| 项 | 值 / 规则 |
|---|---|
| 独立仓库 | `https://github.com/zcq19991029/orca-yeye-agent-router`（默认分支 `main`） |
| 插件 ID | `yeye-agent-router`（本机安装标识 `local.yeye-agent-router`） |
| 版本常量 | `LOCAL_PLUGIN_VERSION`（位于 `worker.ts` / `src/worker.ts` 顶部，格式 `YYYY.MM.DD-NNNN`，当前 `2026.12.13-0065`）；每次发版必须同步递增 |
| 规则库持久化 | 存于 `%APPDATA%\orca\plugins-data\local.yeye-agent-router\rules.json`（不进 git 源码，卸载/更新插件不丢失用户规则） |
| 远端版本探测 | 通过 GitHub Contents API 请求 `https://api.github.com/repos/zcq19991029/orca-yeye-agent-router/contents/src/worker.ts` 解析 `LOCAL_PLUGIN_VERSION` 与本地比较（避免 raw 缓存延迟） |
| ZIP 解压与剥离 | 拉取 `https://api.github.com/repos/<owner>/<repo>/zipball/HEAD` 解压时，必须自动剥离 GitHub 生成的顶层 `<owner>-<repo>-<sha>/` 目录，再覆盖写入目标目录 |
| 来源口径 | 一切 Skill 与插件更新均以 GitHub 仓库为准，界面禁止出现「社区更新」字样 |
| 文件编码 | 一律 **UTF-8 无 BOM + LF**（`.gitattributes` 已约束） |

---

## 5. 运维与部署

1. **版本递增**：修改功能或修复后，同步更新 `worker.ts` 与 `src/worker.ts` 中的 `LOCAL_PLUGIN_VERSION`（以及必要时 `orca-plugin.json` 的 `version`）。
2. **提交推送**：
   ```powershell
   git add -A
   git commit -m "<类型>: <中文说明> (v<LOCAL_PLUGIN_VERSION>)"
   git push origin main
   ```
3. **本机验收**：
   - 在 Orca 插件顶部点击「检查更新」，确认通过 GitHub Contents API 检测到新版本；
   - 点击「从 GitHub 拉取更新」，确认 ZIP 自动剥离顶层目录覆盖成功、重启并重新打开面板后版本号更新为最新，且 `rules.json` 数据完好。

---

## 6. 禁止事项

- 禁止将本机 `rules.json`、令牌、密码、账号凭据或学生真实信息提交进 git 仓库
- 禁止重新引入 `CLAUDE.md`、`<项目名>多Agent协作.md` 等旧多文件规则同步体系（本地仅保留 `AGENTS.md` + `SESSION-STATE.md`）
- 禁止改用社区站下载 ZIP 或恢复「社区更新」通道；所有更新必须直连 GitHub
- 禁止用 PowerShell 5.1 的 `Get-Content` / `Set-Content` 改写含中文的配置文件（防 BOM 与 GBK 乱码）
- 禁止只改 `worker.ts` 或只改 `src/worker.ts` 造成双份源码不一致
