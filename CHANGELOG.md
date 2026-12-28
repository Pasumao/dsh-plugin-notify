# Changelog

## [0.3.2] - 2026-12-28

- **DSH 0.4.0 宿主 API 适配**：
  - 工作区主目录改按 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 读取（0.4.0 移除 `Workspace.path`），旧宿主仍回退 `workspace.path`；`default-workspace` 标题映射为与界面一致的中文名 `默认工作区`，不再显示裸目录常量；
  - 0.4.0 timed `ask_user_question` 超时会以 `{ pending: true, ... }` 文本 JSON 写入 `tool/result`，此时不再清空等待态；迟到的用户回答（`user/message`，`source.kind = 'user-question-reply'`）才清除等待态；
  - `user/message` 只把 `source.kind = 'user'` 的真实用户输入记为任务摘要，过滤注入消息与回答消息；
  - 根会话判定优先 `header.origin`（`subagent` 即子会话），无 `origin` 时保留 `delegationDepth` 回退；`turn/end` 新增的 `forked` 结束原因映射为「任务已停止」；
- **测试**：新增 `scripts/test-events.mjs`（10 项，事件判定逻辑与配置规范化）；`test-format` 增至 17 项（environments 主目录、默认工作区中文名、旧宿主回退）；`npm test` 纳入 `test-events`；`test-harness` 的 `tool/result` fixture 对齐 0.4.0 文本 JSON 形状；
- **内部优化**：`cooldownMs`/`summaryMaxChars` 非法值回退默认值（原 `cooldownMs` 非法会被静默清成 0 失去防刷屏）；等待态清空与文本截断去重；`notify()` 移除死分支并复用已解析的工作区标签；激活播种只查一次状态；日志调用统一可选链；浏览器半区卸载后不再处理在途轮询回调；
- **文档与元数据**：README（中/英）、设计文稿同步 0.4.0 适配说明与测试命令；版本 0.3.1 → 0.3.2。

## [0.3.1] - 2026-12-26

- **移除 Windows 环境系统提示段落注入**（0.2.0 引入；社区 PR #5，讨论 #4）：删除 `inject` 中的 `systemPrompt` 声明、`WINDOWS_PROMPT_SECTION` 常量与 `ctx.systemPrompt.section()` 注册，插件回归「只做通知」。理由：该段落与通知职责无关，且其中「Shell 是 Windows PowerShell（5.1 兼容）」「`Set-Content -Encoding UTF8` 会写 BOM」「控制台输出默认 GBK」等断言在装有 PowerShell 7 / Git Bash 等第三方外壳的宿主上已经过期，会主动误导 agent；环境守则类注入应由专门插件按实际 shell 探测后再决定写什么；
- **inject 声明补齐（校对批 H3）**：`export const inject` 声明 `workspaceRegistry` / `sessionTitle` / `agents` 三服务（0.3.0 时只声明了 `systemPrompt`，通知文案实际用到的三个服务全部静默不可达）——cordis 下未声明的服务在插件 ctx 上不可达，此前 `ctx.workspaceRegistry`（工作区归属匹配）、`ctx.sessionTitle`（会话标题首选路径）与 `ctx.agents`（激活时播种已 running 的 agent）均静默降级（会话名/工作区名退兜底、播种跳过）；`connection` 仍属可选服务，维持 `ctx.inject(['connection'], …)` 动态等待（静态声明会让无 connection 的宿主整个插件不加载）；
- **兜底路径规范化**：`lib/format.js` 删除 `optionalService`/`ctx.get` 绕行写法，改为声明后的直访 `ctx.<name>`，保留「服务缺失/无方法/调用抛错 → 优雅降级」守卫（工作区退回 cwd 目录名，会话标题退回事件缓存与 `snapshotEvents()` 折日志），旧宿主缺服务不崩；agents 播种残段同走声明后的 `ctx.agents`（现行 `AgentRegistry.list(): Agent[]` 形状），守卫与 try/catch 保留；通知行为面不变，仅让声明的服务真正可达；
- **自检同步**：`selfcheck` 新增 inject 声明完整性检查（三服务齐备）与 format.js 绕行写法清除检查；`test-format` mock 改为 inject 声明后的直挂属性形态，新增「服务方法抛错 / 服务无 get / 直访抛错 / registry 无 list」降级守卫断言；`test-click` 与 `test-harness` 的 mock ctx 同步补齐三服务直挂形状；
- **文档与元数据**：README（中/英）删除系统提示段落功能条并把 `enabled` 说明改为「控制 Toast 通知、协议处理器注册与点击跳转」，npm description 去掉 “with a Windows-focused system prompt section”；版本 0.3.0 → 0.3.1。

## [0.3.0] - 2026-12-24

- **点击通知跳回对应会话**：Toast 改为 `activationType="protocol"`，点击目标为 `dshnotify://open?session=<sessionId>`；host 插件加载时自动注册当前用户级协议处理器 `HKCU\Software\Classes\dshnotify`，处理脚本 `scripts/toast-click.ps1` 由 `conhost --headless` + PowerShell 5.1 运行（无控制台窗口、不依赖 VBScript），校验会话 id 后原子写入点击信箱 `%LOCALAPPDATA%\dsh-notify\click.json`，再拉起 `dsh://open` 聚焦 DSH；
- **浏览器半区**：新增零构建手写 bundle `lib/client.js`（`dsh.client` + `exports["./client"]` 声明），每秒轮询 Host 新增的 `GET /api/notify.click` 路由（窗口重新聚焦时立即轮询），拿到 10 分钟内有效的会话 id 后调用 `uiWorkspace.openSession(sessionId)` 切回对应对话；未知/失效会话、Host 或页面服务缺失均容错降级，不影响通知本身；
- **测试与自检**：新增 `scripts/test-click.mjs`（8 项离线单测：会话 id 白名单与 protocol URI、conhost handler/注册表参数、点击信箱消费与过期/损坏丢弃、fetch 响应、`connection` 注入时路由注册）；`npm test` 改为依次运行 `test-format`、`test-click`、`selfcheck`；`selfcheck` 增加 client 入口与新增文件检查；
- **文档与元数据**：版本 0.2.2 → 0.3.0；README（中/英）、设计文稿补点击跳转说明、Windows 10 1809+ 兼容性、卸载清理注册表命令；package.json 增加 `./client` 导出与 `dsh.client` 元数据并更新 description；
- **校对补修（2026-12-26）**：恢复「等你选择」通知的问题文本提取（0.2.2 版式改造误删 extractQuestion，摘要恒显「暂无」）；user/message 摘要改读 UserMessage.content 本体（原多套一层 `data.message` 恒空）；tool/result 等待清除改比对 `toolCallId`（原 `callId` 永不命中，等待态不清除致空转误报）；test-harness fixture 对齐真实事件形状。

## [0.2.2] - 2026-12-24

- **通知版式修复**：标题与正文第一行不再重复任务状态，去掉括号、时间和任务摘要重复；普通通知固定为「标题 + `会话:xxx` + `工作区:xxx`」，等你选择通知固定为「标题 + `摘要:xxx` + `会话:xxx`」（不显示工作区），覆盖完成 / 停止 / 出错 / 达到输出上限 / 回合阻断 / 会话关闭全部类型；
- **修复 `#session` 短号兜底**：可选服务改为 `ctx.get('sessionTitle')` / `ctx.get('workspaceRegistry')` 读取（不再依赖未注入的 `ctx.sessionTitle` / `ctx.workspaceRegistry`）；会话标题解析顺序为 `sessionTitle` 服务 → 缓存的 `session/title` 事件 → `session.snapshotEvents()`（适配 0.3.0 不再提供 `session.events`）→ `未命名会话`，不再显示 `#sessionId`；
- **测试**：新增 `scripts/test-format.mjs`（12 项离线单测，`npm test`）并补 `test` npm script；`test-harness.mjs` 改用 `ctx.get` 与 `snapshotEvents()` mock，新增 `session/title` 缓存场景；
- **文档与元数据**：README（中/英）、设计文稿、npm description 同步新文案；兼容性说明更新为 0.3.0-rc.5 核对；版本 0.2.1 → 0.2.2。

## [0.2.1] - 2026-11-28

- 元数据：移除 `peerDependencies` 中的 `@deepseek-ai/cordis`——源码只用 Node 内置模块、从不 import cordis，该 peer 留着只会在全新 profile 安装时打印无意义的 peer 警告；本插件不声明 `engines.dsh` / dsh peer，兼容闸门不限宿主版本（保守策略不变）；
- 元数据：npm scripts 补 `selfcheck`（对应 `scripts/selfcheck.mjs`，此前只能手动跑）；版本 0.2.0 → 0.2.1；
- 兼容性体检（dsh 0.2.2-rc.5 类型声明逐符号核对，lib 代码零改动）：`ctx.systemPrompt.section()`（返回 disposer）、`agent/status` / `agent/disposed` 事件、`ctx.agents.list()`、`ctx.workspaceRegistry.list()`、`ctx.sessionTitle.get()`、`turn/end` 原因枚举（completed / aborted / error / interrupted / max-tokens / blocked）、`ask_user_question` 工具名、`delegationDepth` 字段——全部仍在、签名一致；
- 文档：README（中/英）安装命令去掉过时的 web profile 写法（改通用 `--profile <profile>`）、「重启 dsh web」改为「重启 dsh」、测试节补 selfcheck 用法、兼容性行补记 0.2.2-rc.5 核对结论。

## [0.2.0] - 2026-09-30

- **移除系统托盘图标功能（整体砍掉）**：删除 `tray` 配置项、`webUrl` 配置项、`scripts/tray.ps1`、`assets/dsh.ico` 及 lib 内全部托盘 spawn / 清理逻辑；插件只保留 Windows 原生 Toast 通知功能；
- **新增 Windows 环境系统提示段落注入**：经 `inject: ['systemPrompt']` 向 agent 系统提示词注入一段 Windows 环境要点（编码 / 路径 / 进程防坑提示），随总开关 `enabled` 启停；
- 文档与元数据同步：README（中/英）、banner、npm description / keywords 去除托盘相关内容，兼容性实测更新至 DSH 0.2.0-rc.2，相关插件表移除已弃用的 workbench。

## [0.1.7] - 2026-09-10

- 安全：spawn 子进程环境变量清洗——剔除变量名含 KEY / SECRET / TOKEN / PASSWORD 的环境变量，防止宿主凭据经子进程泄漏；
- 修复：卸载时托盘进程 kill 后等待其退出再结束，无残留进程；
- 文档：功能节补充安全加固说明；相关插件表格修复断行。

## [0.1.6] - 2026-08-29

- 文档：删除与 FAQ 重复的「排障/触发时机」节；新增兼容性行（Windows 10/11 · Node ≥ 22.5 · DSH 0.1.1-rc.2 实测）；
- 元数据：npm description 重写（唯一托盘 + workspace·session 标注），keywords 10 → 15；
- 新增英文版 README.en.md 与双语切换行；CHANGELOG.md 纳入 npm files。
## [0.1.5] - 2026-08-25

- 相关插件段新增 dsh-plugin-windows-guard（Windows 环境防坑守则 skill 插件，互相引流）。


## [0.1.4] - 2026-08-21

- README 新增「相关插件」互相引用段（列出同系列已发布插件，npm / GitHub 链接 + 一句话说明），互相引流。

## [0.1.3] - 2026-08-19

- Windows 原生通知 + 系统托盘常驻图标（dsh 生态唯一带托盘）。
- 触发时机：完成 / 停止 / 出错 / 等你选择 / 会话关闭。
- 发布 npm、GitHub topics、dsh-market 收录（issue #37/#41）。
