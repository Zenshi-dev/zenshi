<h1 align="center">Zenshi</h1>

<p align="center">在 Windows、macOS 和 Linux 上使用的编程助手。<br/>打开项目，选好模型。改了哪些文件、哪些改动要留下，都能逐项查看。</p>

<p align="center">
  <a href="https://github.com/Zenshi-dev/zenshi/releases/latest">下载桌面端</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://github.com/Zenshi-dev/zenshi-plugins">插件仓库</a> ·
  <a href="./README.md">English</a>
</p>

<p align="center">
  <a href="./docs/assets/shot-hero-workbench.png"><img src="./docs/assets/shot-hero-workbench.png" alt="Zenshi 工作台，左侧是会话列表，输入框下方可选择项目、分支和权限" width="960"/></a>
</p>

<p align="center">
  <a href="https://github.com/Zenshi-dev/zenshi/releases/latest"><img src="https://img.shields.io/github/v/release/Zenshi-dev/zenshi?style=flat-square&color=2563C9" alt="最新版本"/></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-2563C9?style=flat-square" alt="Apache License 2.0"/></a>
</p>

## 快速开始

在 [GitHub Releases](https://github.com/Zenshi-dev/zenshi/releases/latest) 下载对应版本。Windows x64 提供安装版和便携版，Apple 芯片的 Mac 选择 `.dmg`，Linux x64 可选 `.AppImage` 或 `.deb`。

1. 打开「设置 → 模型」，添加模型服务商，或连接本机的 Ollama。
2. 打开项目文件夹，选好这次对话使用的模型和操作权限。
3. 先问一个能对照代码核实的问题，比如「草稿存在哪儿？找出保存和恢复的调用位置，再看看有没有覆盖重启场景的测试。」

需要撤销时，回到对应的消息，选择「撤销到此处」。预览里会列出新增、修改和删除的文件。你可以只回退对话，也可以一起恢复文件。

## 让两个项目里的会话直接沟通

假设前端和 API 分别在两个会话里。你正在改前端，想知道接口用哪个字段表示下一页。右键侧边栏里的 API 会话，选「发送消息」，让它在自己的项目里查一下，再把结论回给前端。也可以在输入框里键入 `@`，点会话旁的发送按钮，原来的草稿会保留。

- **只读消息**适合查接口、核对版本、确认某个函数的行为。对方可以在自己的项目里查阅并回复，无需转发整段聊天记录。
- **任务**需要接收方确认。改文件、运行命令还要逐项审批。「已送达」只表示消息已交给对方，任务结果会单独回复。
- 右键当前会话，打开「会话协作」，可以查看收件箱、暂停接收、信任或屏蔽某个会话。默认每次询问，跨项目消息始终需要确认。

如果只是想在同一段对话里并行排查几个问题，可以让子代理分头查。需要共享看板、各自使用独立 Git 工作树时，可以用蜂群（Swarm）。子代理面板默认跟随当前会话，想同时查看多个会话时，可在「设置 → 外观」中开启共享视图。

## 模型和路由

希望整个会话都用同一个节点，可以直接选定它。希望遇到超时或限流时尝试备用节点，可以选择路由组。刷新服务商配置会保留会话里明确选定的模型，模型详情里能看到上次实际响应的节点。

Zenshi 支持 OpenAI Chat、OpenAI Responses、Anthropic Messages、Gemini 及兼容接口。每个服务商可以配置多个密钥。若接口明确拒绝持续推理，自动模式可在尚未输出内容时用同一节点的普通推理继续，后续请求仍保留你的持续推理偏好。

## 电脑控制

在「设置 → 电脑控制」中启用功能，选择允许操作的应用。桌面提示会区分查看屏幕、等待授权和正在操作。执行输入时，屏幕四周会出现流动光晕。开启减少动态效果后，边框保持静止。

点「立即停止」可中断 Zenshi 管理的电脑操作，并阻止当前回合继续操作。Esc 快捷键注册成功时会显示在停止按钮旁。独立运行的外部脚本可能仍在执行。

输入中文时，Zenshi 会先核对目标窗口和焦点，再通过控件或系统的 Unicode 接口输入原文，保留剪贴板内容。能否输入取决于应用和辅助功能权限。Linux 文字输入需要 X11、`wmctrl`、`xdotool`、Python 3 和 AT-SPI 的 GI 绑定。

## 界面预览

| 选择模型和推理强度 | 查看蜂群进度 |
| --- | --- |
| [![樱花主题下的模型选择器](./docs/assets/shot-model-picker-sakura.png)](./docs/assets/shot-model-picker-sakura.png) | [![蜂群协调者、成员和任务拓扑](./docs/assets/shot-swarm-board.png)](./docs/assets/shot-swarm-board.png) |
| 调整路由与备用节点顺序 | 浏览插件 |
| [![路由拓扑与故障转移顺序](./docs/assets/shot-route-graph.png)](./docs/assets/shot-route-graph.png) | [![插件市场和筛选器](./docs/assets/shot-plugins-market.png)](./docs/assets/shot-plugins-market.png) |

## 插件和扩展

打开「插件」浏览市场，或到[插件仓库](https://github.com/Zenshi-dev/zenshi-plugins)提交自己的插件。常用动作可以固定到输入框旁。右键固定的按钮，就能打开插件关联的设置，或隐藏「+」里的重复入口。安装第三方插件前，建议先查看源码和所需权限。

项目专用的 TypeScript 扩展可以放在 `.zenshi/extensions/`，执行 `/reload` 加载。[插件开发指南](./docs/PLUGIN-DEVELOPMENT.md)介绍了草稿操作、设置保存、会话信息和请求钩子。也可以[接入 MCP 服务](./docs/MCP.md#连接-mcp-服务器)或使用技能。

## 从源码运行

需要 Node.js 22.12+ 和 pnpm 9+。重新编译原生程序时还需要 Rust 1.85+。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @zenshi/desktop dev
```

在 Windows PowerShell 中使用 `pnpm.cmd`。`pnpm build:native` 编译原生程序，`pnpm check:all` 运行仓库检查，`pnpm --filter @zenshi/desktop build:electron` 构建桌面端。

命令行和桌面端共用一套引擎。运行 `node packages/cli/dist/bin.js` 进入交互模式，加上 `-p` 可以只问一次。还支持 `--mode json`、`--mode rpc` 和 `--mode acp`。TypeScript 项目可以从 `@zenshi/cli` 导入 `createAgentSession`。

## 文档

[系统架构](./docs/ARCHITECTURE.md) · [智能路由与故障转移](./docs/SMART-ROUTING.md) · [技能与钩子](./docs/SKILLS-GUIDE.md) · [发布检查](./docs/RELEASE-AND-QA-WORKFLOW.md) · [参与贡献](./CONTRIBUTING.md) · [第三方声明](./THIRD-PARTY-NOTICES.md)

基于 [Apache License 2.0](./LICENSE) 开源。Copyright 2026 `koko <kokozenshii0308@gmail.com>`。
