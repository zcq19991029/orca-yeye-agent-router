# 夜夜 Agent 工作台 · 当前状态

更新时间 2026-12-28 15:54（Asia/Shanghai）

## 1. 现在做到哪

2026.12.27-0163 重构顶部智能调度区。默认开启低档协作对话，直接派发和复制指令分开。角色配置在开启协作时载入。成功临时 Worker 的释放由主助手按约定执行，主聊天保留。

## 2. 已验证 ✅ / 未验证 ⚠️

- ✅ Orca 1.4.324 实测。只读任务 ctx_593c3bf082ad 完成后处于 reclaimable，显式释放返回 released、transcript captured。真实 CLI 配模拟插件存储及测试角色开启协作主对话，主助手派出 ctx_63c9affad4cf 并释放，独立 worker-show 确认 succeeded、exited、released。
- ✅ Node 24 执行 node --test test/managed.mjs 三组通过。jsdom 检查协作空任务启动、双击、切换模式、手动指定项目。Orca plugin shot 检查窄屏。
- ⚠️ 未逐个实测其他模型、长周期换窗、异常恢复。已有普通聊天不能用 worker-release 处理，七个旧测试聊天未归档。

## 3. 下一步

核对新增 workspace:read 授权后再用真实侧栏验证跟随工作区。切换项目或无法识别时不要猜测路径。

## 4. 卡点与失败尝试

命令行 worktree show active 能识别项目，插件进程中返回 selector_not_found。当前未新增权限，提供手选项目。电脑操作接口未连接，未对已有聊天进行界面操作。
