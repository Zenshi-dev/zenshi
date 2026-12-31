<h1 align="center">Zenshi</h1>

<p align="center">
  在自己的机器上运行 AI 编码 Agent，接入 OpenAI、Anthropic、Gemini、DeepSeek、OpenRouter 或 Ollama。<br/>
  支持单供应商多 Key 池化与 429/5xx 自动故障转移、多子智能体并行与蜂群协作，以及带文件差异预览的按轮次撤销。<br/>
  提供 Windows、macOS、Linux 桌面端，也可通过 CLI、JSON-RPC 2.0、ACP 或 TypeScript SDK 调用同一套引擎。
</p>

<p align="center">
  <a href="https://github.com/Zenshi-dev/zenshi/releases/latest">下载桌面端</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://github.com/Zenshi-dev/zenshi-plugins">插件仓库</a> ·
  <a href="./README.md">English</a>
</p>

<p align="center">
  <a href="./docs/assets/shot-hero-workbench.png"><img src="./docs/assets/shot-hero-workbench.png" alt="Zenshi 桌面端主界面，展示对话区、模型路由与侧边栏" width="960"/></a>
</p>

<p align="center">
  <a href="https://github.com/Zenshi-dev/zenshi/releases/latest"><img src="https://img.shields.io/github/v/release/Zenshi-dev/zenshi?style=flat-square&color=2563C9" alt="最新版本"/></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-2563C9?style=flat-square" alt="Apache-2.0 协议"/></a>
  <a href="https://github.com/Zenshi-dev/zenshi/stargazers"><img src="https://img.shields.io/github/stars/Zenshi-dev/zenshi?style=flat-square&color=111215" alt="GitHub Stars"/></a>
</p>

**下载安装**：前往 [GitHub Releases](https://github.com/Zenshi-dev/zenshi/releases/latest) 直接获取 Windows（`.exe` 安装版与便携版）、macOS（Apple Silicon `.dmg` / `.zip`）或 Linux（`.AppImage` / `.deb`）安装包。每个版本均预打包编译好的 Rust `zenshi-native` 原生组件，并支持应用内流式自动更新，无需自行编译。

## 界面预览

| 模型控制台与思考强度 | 多智能体蜂群看板 |
| --- | --- |
| [![模型选择器、Orchestrator 双模、思考滑块与持续推理开关](./docs/assets/shot-model-picker-sakura.png)](./docs/assets/shot-model-picker-sakura.png) | [![深色模式工作台中的 Swarm 协调器与实时节点拓扑图](./docs/assets/shot-swarm-board.png)](./docs/assets/shot-swarm-board.png) |
| 切换单模型或双模 Orchestrator，调节思考强度滑块，或开启持续推理（`∞`）。 | 在共享看板中协调多个并行子智能体，查看实时拓扑图，并使用 Git Worktree 隔离修改。 |

<details>
<summary>展开更多界面：智能路由与节点编排、插件市场</summary>

<br/>

| 智能路由与节点容灾顺序 | 插件市场与本地扩展 |
| --- | --- |
| [![智能路由策略、实时路由拓扑图与节点容灾排序](./docs/assets/shot-route-graph.png)](./docs/assets/shot-route-graph.png) | [![插件市场中的审核筛选、榜单排序与本地加载入口](./docs/assets/shot-plugins-market.png)](./docs/assets/shot-plugins-market.png) |
| 支持 `smart`、`orchestrator`、`sequential`、`round-robin`、`weighted` 及扩展策略，可在对话页开启可拖拽的悬浮路由 HUD，或自由调整主备节点顺序。 | 浏览官方与社区插件，按最热、点赞数或使用人数排序，按已审核/未审核筛选，支持直接加载本地目录或从 Git 地址安装。 |

</details>

## Zenshi 能做什么

| 模块 | 说明 |
| --- | --- |
| 编码 Agent 与长期记忆 | 基于 `read`、`write`、`edit`、`bash` 4 个核心工具运行，带确定性输出截断预算、执行中实时折叠思考与工具步骤、Steering / Follow-up 排队，以及跨会话记忆（`~/.zenshi/USER.md` 与 `.zenshi/MEMORY.md`）。后台记忆提炼按“用户指定辅助模型 → 池内最快/免费模型 → 单模型关闭推理低开销复用”三层自动回落，支持去重、超预算自动合并与审计历史。 |
| 多协议模型路由与容灾 | 统一流式中间层，双向适配 OpenAI Chat、OpenAI Responses、Anthropic Messages 与 Gemini 四种协议。支持单供应商配置多个 API Key 轮换与独立冷却、429/5xx 自动切换备用节点、多种路由策略、实时悬浮路由追踪 HUD 与流式密钥脱敏。 |
| 蜂群与子智能体协作 | 启动相互隔离的并行子智能体，可为不同子智能体单独指定模型与思考档位；也可开启多智能体 Swarm 协作，提供共享消息板、实时拓扑图与 Git Worktree 分支隔离。 |
| 差异预览撤销与系统沙箱 | 在任意一条用户消息上点击“撤销到此处”，弹窗预览受影响的新增、修改和删除文件及只读 Diff，可选择只回退对话或连同工作区文件一并还原，并将原消息和附件填回输入框。内置 Rust（`crates/zenshi-native`）提供操作系统级写隔离沙箱与常驻 `glob` / `grep` / 代码符号索引。 |
| 插件、技能与 MCP | 提供版本化 `apiVersion: "1.0"` 插件 SDK，开放 `request:beforeSend`、`context:transform`、`turn:before`、`turn:after`、自定义工具与斜杠命令。可将本地 `.ts` 脚本放入 `.zenshi/extensions/` 后执行 `/reload` 热加载，也可从[插件市场仓库](https://github.com/Zenshi-dev/zenshi-plugins)安装签名 `.lpkg` 插件、接入 MCP Server，或使用内置的 16 个技能。 |
| 桌面工具与主播隐私模式 | 内置沙箱预览浏览器、多标签代码编辑器、持久化终端、定时任务、语音输入、30 种语言与浅色 / 樱花粉 / 深色主题。开启主播模式后，自动隐藏密钥、邮箱与 IP，并对本机路径、文件名和用户名做悬停可见的轻量模糊打码。 |
| 资源占用 | 基础系统提示词严格控制在 1,000 Token 以内（CI 门禁校验），桌面端 4 进程空闲总内存约 237 MB，Windows 安装包约 94 MB，Sidecar 差量热更新约 210 KB。具体架构与实测项见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。 |

## 支持的模型与运行形态

- **模型服务商**：OpenAI、Anthropic、Google Gemini、DeepSeek、OpenRouter、Ollama，以及任意自定义 OpenAI 或 Anthropic 兼容接口。
- **桌面客户端**：Windows、macOS、Linux 原生安装包，自动继承系统代理进行流式更新。
- **命令行与嵌入式接口**：
  - `node packages/cli/dist/bin.js`（交互式终端界面）
  - `node packages/cli/dist/bin.js -p "Inspect src/index.ts"`（单次无头输出）
  - `node packages/cli/dist/bin.js --mode json -p "Summarize repo"`（NDJSON 结构化事件流）
  - `node packages/cli/dist/bin.js --mode rpc`（JSON-RPC 2.0 双向 stdio 服务）
  - `node packages/cli/dist/bin.js --mode acp`（Agent Client Protocol stdio 适配）
  - `import { createAgentSession } from "@zenshi/cli"`（进程内 TypeScript SDK）

## 快速开始

### 直接使用桌面端

前往 [GitHub Releases](https://github.com/Zenshi-dev/zenshi/releases/latest) 下载对应系统安装包，打开后填入任意模型服务商 API Key（或连接本地 Ollama），选择工作目录即可开始使用。

### 从源码运行

环境要求：Node.js 22+、pnpm 9+（仅在重新编译 `crates/zenshi-native` 时需要 Rust 1.85+）。

```bash
pnpm install
pnpm build

# 启动桌面端开发模式
pnpm --filter @zenshi/desktop dev

# 构建 Electron 生产产物
pnpm --filter @zenshi/desktop build:electron
```

在 Windows PowerShell 5.1 中请使用 `pnpm.cmd` 代替 `pnpm`。

## 仓库结构

| 目录 | 说明 |
| --- | --- |
| `packages/ai/` | 流式中间表示、4 协议转换、多 Key 智能路由器、故障转移与密钥脱敏 |
| `packages/session/` | 追加写 JSONL 会话树、分支回溯（`forkAt`）与工具边界安全压缩 |
| `packages/core/` | 4 工具核心循环、`<1K` Token 前缀稳定提示词构造与队列调度 |
| `packages/cli/` | 6 模式 CLI、JSON-RPC / ACP 服务端、文件检查点、长期记忆与嵌入式 SDK |
| `packages/desktop/` | Electron + React 19 + Tailwind v4 桌面端、蜂群看板、路由拓扑、浏览器、编辑器与更新器 |
| `packages/plugin-sdk/` | 版本化 `apiVersion: "1.0"` 公共插件 SDK 与测试宿主 |
| `packages/plugin-host/` | 插件加载器、兼容性协商、签名校验与故障隔离 |
| `packages/skills/` | 渐进式技能加载器、规则 Token 预算与生命周期钩子 |
| `bundles/` | 可选能力模块：`mcp-client`、`sandbox`、`scheduler`、`search`、`swarm`、`ui-slop-linter`、`ui-playwright-audit` |
| `crates/zenshi-native/` | Rust 2024 操作系统沙箱与常驻文件检索 / 符号大纲 Worker |
| `skills/` 与 `profiles/` | 16 个内置技能与声明式运行配置 |
| `docs/` | 架构说明、插件开发、技能与钩子、智能路由与发布指南 |

## 测试与检查

```bash
pnpm check:all       # 品牌卫生检查、<1K Token 预算、全仓类型检查与 Vitest 单测
pnpm check:licenses  # Apache-2.0 依赖许可证合规检查
```

## 文档

- [系统架构与包边界](./docs/ARCHITECTURE.md)
- [插件开发与兼容性指南](./docs/PLUGIN-DEVELOPMENT.md)
- [技能与生命周期钩子](./docs/SKILLS-GUIDE.md)
- [智能路由与故障转移](./docs/SMART-ROUTING.md)
- [发布与 QA 流程](./docs/RELEASE-AND-QA-WORKFLOW.md)
- [参与贡献](./CONTRIBUTING.md) · [第三方声明](./THIRD-PARTY-NOTICES.md)

## 开源协议

基于 [Apache License, Version 2.0](./LICENSE) 开源。Copyright 2026 `koko <kokozenshii0308@gmail.com>`。
