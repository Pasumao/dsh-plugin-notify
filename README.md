<p align="center">
  <img src="docs/banner.svg" alt="dsh-notify banner" width="100%">
</p>

# dsh-notify

![npm version](https://img.shields.io/npm/v/dsh-notify)
![npm downloads](https://img.shields.io/npm/dm/dsh-notify)
![License](https://img.shields.io/github/license/Pasumao/dsh-plugin-notify)
![Stars](https://img.shields.io/github/stars/Pasumao/dsh-plugin-notify?style=social)
![AI Assisted](https://img.shields.io/badge/AI-Assisted-8A2BE2)

[**中文**](./README.md) | [English](./README.en.md)

**Windows 原生通知插件**：agent 不再运行时（完成 / 停止 / 出错 / 等你选择 / 会话关闭）自动弹原生 Toast，正文第一行 `会话:xxx`、第二行 `工作区:xxx`（等你选择时为 `摘要:xxx`、`会话:xxx`）；点击通知会直接跳回对应的 DSH 会话对话——跑长任务时切走窗口，瞄一眼就知道跑完了没，点一下就能回去看结果。

零运行时依赖、零构建（host 端 ESM + 手写浏览器半区），`dsh plugin add` 一条命令装完即用。

## 通知正文

普通通知（Windows 原生 Toast，标题示例 `dsh · 任务完成`，正文两行）：

```text
会话:查询当前运行的dsh版本
工作区:dsh-notify
```

等你选择通知（标题示例 `dsh · 在等你选择`，正文两行）：

```text
摘要:修复通知里会话名展示
会话:查询当前运行的dsh版本
```

## 功能

- **Windows 原生 Toast 通知**：agent 不再运行时（完成 / 停止 / 出错 / 达到输出上限 / 等你选择 / 会话关闭）自动弹系统通知；普通通知固定两行——第一行 `会话:xxx`、第二行 `工作区:xxx`；等你选择通知固定三行——标题、`摘要:xxx`、`会话:xxx`（不显示工作区），不再重复任务标题与时间；
- **点击通知跳回会话**：点击任意一条通知，Windows 通过当前用户级的 `dshnotify://` 协议处理器写入点击信箱并聚焦 DSH，页面随即用 `uiWorkspace.openSession()` 切回通知对应的会话对话（10 分钟有效的点击在 1 秒内完成跳转；会话已失效或 DSH 未注册 `dsh://open` 时安全忽略/仅聚焦窗口，不影响通知）；
- **防刷屏**：`rootsOnly` 默认仅根会话通知，子代理不刷屏；`cooldownMs` 同会话同类型两次通知最小间隔；
- **安全加固**：弹通知的子进程环境变量经清洗（剔除含 KEY / SECRET / TOKEN / PASSWORD 的变量），不残留凭据与多余进程；
- **Windows 环境系统提示段落**：向 agent 系统提示词注入一段 Windows 环境要点（编码 / 路径 / 进程防坑提示），随总开关 `enabled` 一并启停；
- **零运行时依赖、零构建**，`dsh plugin add` 一条命令装完即用。

## 使用场景

- **跑长任务时切走窗口**：LLM 长生成 / 批处理跑着，切到别的应用，任务结束弹通知，瞄一眼就知道结果；
- **挂机批量任务**：一晚上跑多轮任务，全部结束后收到 Toast，不用守着页面；
- **会话多开**：同时跑多个工作区会话，通知正文带会话名与工作区标注，不会搞混；
- **子代理观察**：希望只关注根会话结果时保持 `rootsOnly: true` 默认值，需要观察子代理时再关掉。

## 安装

```powershell
dsh plugin --profile <你的 profile> add dsh-notify
```

GitHub 安装：`dsh plugin --profile <你的 profile> add github:Pasumao/dsh-plugin-notify`

源码安装（本地开发 / 调试）：

```bash
git clone https://github.com/Pasumao/dsh-plugin-notify.git
cd dsh-plugin-notify
npm install
# 以 link: 方式挂载进 profile（包名 dsh-notify）
```

装完重启 dsh 即生效（DSH Desktop 用户重启应用即可）。插件加载时会自动在当前用户注册表写入 `HKCU\Software\Classes\dshnotify` 协议处理器；点击处理脚本用 `conhost --headless` 运行 PowerShell 5.1，不弹控制台窗口。

> 兼容性：Windows 10 1809+ / Windows 11 · Node ≥ 22.5 · 0.3.0-rc.5 经全部宿主 API 核对无破坏。

## 配置

在 profile 的 `cordis.patch.yml` 按 id `dsh-plugin-notify` 覆盖 config。常用项：

| key | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 插件总开关：同时控制 Toast 通知与系统提示段落注入 |
| `cooldownMs` | `10000` | 同会话同类型两次通知的最小间隔（毫秒） |
| `rootsOnly` | `true` | 仅根会话通知，子代理不刷屏 |
| `titlePrefix` | `'dsh'` | 通知标题前缀 |

## 测试

```powershell
node scripts/selfcheck.mjs      # 结构自检（离线、零依赖）
node scripts/test-format.mjs    # 文案/标签解析离线单测（不弹 Toast）
node scripts/test-click.mjs     # 通知点击跳转离线单测（不弹 Toast、不写注册表）
node scripts/test-harness.mjs   # 弹三条真实 Toast 自测
```

## 常见问题

- **收不到通知？** 检查 Windows「设置 → 系统 → 通知」是否允许 PowerShell 显示通知，
  以及是否处于专注助手 / 勿扰时段；
- **只想根会话通知？** 保持默认 `rootsOnly: true`；需要观察子代理时再改为 `false`；
- **通知太频繁？** 调大 `cooldownMs`（默认 10000ms）即可。
- **点击通知没跳回会话？** 先确认插件加载完成后 DSH 已重启；再检查注册表 `HKCU\Software\Classes\dshnotify\shell\open\command` 是否存在。若曾用旧版覆盖安装，重启 DSH 会重新注册。卸载插件后如需清理协议项：

  ```powershell
  reg delete HKCU\Software\Classes\dshnotify /f
  ```

## 相关插件

本插件属于 **Pasumao 的 dsh 插件生态**，同系列已发布插件可搭配使用：

| 插件（npm） | GitHub | 说明 |
|---|---|---|
| [dsh-plugin-dev-kb](https://www.npmjs.com/package/dsh-plugin-dev-kb) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-dev-kb) | 插件开发知识库（官方文档完整镜像 + 技能） |
| [dsh-plugin-image-tools](https://www.npmjs.com/package/dsh-plugin-image-tools) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-image-tools) | 图片选择卡 + 回复内嵌图片 + 盲模型收图 |
| [dsh-plugin-table-zoom](https://www.npmjs.com/package/dsh-plugin-table-zoom) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-table-zoom) | 聊天长表格浮窗查看 + 一键复制 Markdown |
| [dsh-plugin-windows-guard](https://www.npmjs.com/package/dsh-plugin-windows-guard) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-windows-guard) | Windows 环境防坑：守则技能 + 乱码检测 / 危险写拦截 / 编码诊断修复 |
| [dsh-plugin-context-trim](https://www.npmjs.com/package/dsh-plugin-context-trim) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-context-trim) | 会话注入门控：skill / tool / 提示词段落按会话裁剪 |
| [dsh-plugin-future-session](https://www.npmjs.com/package/dsh-plugin-future-session) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-future-session) | 现实/未来会话：工具调用由继承全部上下文的未来会话代执行，主上下文只保留「一次调用+一份结论」 |
| [dsh-plugin-agentos](https://www.npmjs.com/package/dsh-plugin-agentos) | [GitHub 仓库](https://github.com/Pasumao/dsh-plugin-agentos) | Agent OS 调度网关：并发/队列/重试/优雅停机 + 混合通道智能调度 |
> 本系列其余插件见 [Pasumao · dsh 插件](https://github.com/Pasumao)；觉得好用欢迎到 GitHub 点 ⭐。

## AI 生成声明

代码与文档由 AI 辅助生成（DeepSeek Harness），均经人工审查与实机验证
（`scripts/test-harness.mjs` 弹真实 Toast 自测）。

## License

[MIT](./LICENSE)
