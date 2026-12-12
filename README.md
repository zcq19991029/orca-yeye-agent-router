# 夜夜 Agent 工作台（`yeye-agent-router`）

Orca 右侧边栏插件。自动探测本机已安装的 Agent（Codex / Antigravity / DeepSeek Harness 等）与真实可用模型，
把「任务怎么拆、派给谁、带什么提示词、用哪些 Skill」收在一处，一键复制成可直接粘进会话的指令。

![夜夜 Agent 工作台预览](assets/preview.png)

## 页面结构

顶部是插件级信息（版本号 + 检查更新），不归属任何模块。下面两个标签页：

**派活与提示词**（三个模块方框）

| 模块 | 内容 |
| --- | --- |
| 挂载提示词 | 把常发给 AI 的固定要求存成一条条提示词，点「复制」单独发送 |
| 多Agent任务拆分 | 配置子代理分工表，一键复制「多Agent协作指令」；右侧刷新图标重新扫描本机 Agent 与模型 |
| 挂载 Skill | 从本机已装 Skill 里挑开关项，或一键复制已开启的 Skill 调用清单 |

**Skill 管家**：统筹本机 7 端 Skill 目录，支持 GitHub 链接一键导入、全端补齐与版本检测。

## 关于来源：一切以 GitHub 为准

技能社区站（`zcq1029zjy1216.cn`）**只做索引**——它记录每个 Skill / 插件指向哪个 GitHub 仓库，
本身不再存放 ZIP 安装包，也**不再提供从社区直接拉取更新**。

因此本插件面对的所有 Skill 与插件更新，都走同一条路：

1. 从 GitHub 仓库拉取源码；
2. 写入本机各 Agent 技能目录；
3. 在卡片上显示真实来源仓库与 SHA 对比。

界面上不会出现「社区更新」这类说法，标签显示为 `GitHub 索引`（表示由网站索引到 GitHub）或 `GitHub`（直接引用的仓库）。

## 安装方式

```bash
orca plugin install https://github.com/zcq19991029/orca-yeye-agent-router
```

## 更新

点顶部「检查更新」。有新版本时按钮变为「从 GitHub 拉取更新」，
即从 GitHub 仓库取最新源码覆盖本机，不再经过任何社区下载通道。
